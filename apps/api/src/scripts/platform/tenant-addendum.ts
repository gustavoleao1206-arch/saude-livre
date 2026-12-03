import { createHash, randomUUID } from 'node:crypto';
import { runInTenantTransaction, type TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { PlatformRefusedError } from './platform-errors.js';
import { requireOperator, tenantBySlug } from './platform-ops.js';
import { generateExportPassword, type ZipSink, ZipAesWriter } from './tenant-export/zip-aes.js';

/**
 * O adendo das oposições (ADR-0034, B1 da quarta revisão). O SAIR que o paciente mandou desde o começo do encerramento
 * fica guardado (`held_message_events`), fora das tabelas da agenda: o que chegou depois do retrato da exportação final
 * não está no arquivo, e o que chegou antes está nele só como uma linha de `held_message_events.csv`, que a rede
 * dificilmente reconhece como oposição. A oposição (LGPD, art. 18 §2) não pode sumir com a eliminação sem chegar à rede,
 * que é a controladora: o adendo leva TODAS, marcando as que também estão no arquivo (revisão final da sexta versão).
 *
 * 1. `platform tenant-addendum --slug <rede> --output <arquivo.zip>`: a plataforma gera um ZIP cifrado (AES-256, como a
 *    exportação) com as oposições guardadas ainda não entregues: a pessoa (id e nome), a data, os ids da mensagem e da
 *    resposta e se ela também está no arquivo. Sem número de telefone: o da ficha pode não ser o que respondeu. O arquivo é gravado antes do registro no banco (sem arquivo, nada é registrado). A senha é
 *    mostrada uma vez e vai por outro canal. A rede lacrada não entra no sistema: o arquivo sai pelo mesmo caminho
 *    combinado para a entrega fora do sistema (mídia, e-mail cifrado), e a auditoria da plataforma guarda o SHA-256.
 * 2. `platform tenant-addendum --slug <rede> --delivered <id> --sha256 <o que a rede calculou> --received-by "<nome>"`:
 *    a plataforma confere o SHA-256 do arquivo que a rede recebeu e registra a confirmação, com as iniciais de quem
 *    recebeu. A eliminação exige essa confirmação para toda oposição guardada.
 *
 * Os outros eventos guardados (a situação, as respostas de confirmar e remarcar) aparecem por tipo na conferência da
 * eliminação e somem com a rede: não são oposição, e a rede encerrada não atende mais.
 */

/** O arquivo em memória (o adendo é pequeno: só as oposições). */
class MemorySink implements ZipSink {
  private parts: Buffer[] = [];
  private size = 0;
  private readonly headers = new Map<number, number>();

  append(bytes: Buffer): Promise<void> {
    this.parts.push(Buffer.from(bytes));
    this.size += bytes.length;
    return Promise.resolve();
  }

  appendHeader(bytes: Buffer): Promise<number> {
    const ref = this.headers.size;
    this.headers.set(ref, this.size);
    return this.append(bytes).then(() => ref);
  }

  rewriteHeader(ref: number, bytes: Buffer): Promise<void> {
    const all = this.bytes();
    bytes.copy(all, this.headers.get(ref));
    this.parts = [all];
    return Promise.resolve();
  }

  bytes(): Buffer {
    return Buffer.concat(this.parts);
  }
}

/** As oposições guardadas que ainda não chegaram à rede num adendo com o recebimento confirmado (todas, no arquivo ou não). */
export async function undeliveredOptOuts(tx: TenantTransactionClient, tenantId: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT h.id::text AS id FROM held_message_events h
    WHERE h.tenant_id = ${tenantId}::uuid AND h.kind = 'reply' AND h.reply = 'opt_out'
      AND (h.addendum_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM platform_events p
        WHERE p.tenant_id = h.tenant_id AND p.action = 'tenant.addendum_delivered'
          AND p.details ->> 'addendumId' = h.addendum_id::text))
    ORDER BY h.received_at, h.id`;
  return rows.map((r) => r.id);
}

/** As iniciais do nome (o registro da plataforma fica depois da eliminação: só o necessário). */
const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .filter((w) => w.length > 2 || /^[A-ZÀ-Ý]/.test(w))
    .map((w) => `${w[0]!.toUpperCase()}.`)
    .join(' ');

const csvCell = (value: string): string => (/[;"\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

export interface AddendumGenerated {
  readonly addendumId: string;
  readonly fileName: string;
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly optOuts: number;
  /** Mostrada uma única vez pelo comando; não fica gravada em lugar nenhum. */
  readonly password: string;
}

/** Gera o adendo das oposições ainda não entregues da rede lacrada. Ver o comentário do módulo. */
export async function generateAddendum(
  owner: PrismaClient,
  input: { slug: string; operator: string },
  now: Date = new Date(),
  /** Grava o arquivo ANTES do registro no banco: se falhar, a transação desfaz e nada fica registrado. */
  write: (bytes: Buffer) => Promise<void> = () => Promise.resolve(),
): Promise<AddendumGenerated> {
  const operator = requireOperator(input.operator);
  const tenant = await tenantBySlug(owner, input.slug);
  if (tenant.purged_at || tenant.purge_started_at) {
    throw new PlatformRefusedError(`A rede "${input.slug}" já está sendo ou foi eliminada. Nada foi gerado.`);
  }
  if (!tenant.closed_at) {
    throw new PlatformRefusedError(
      `A rede "${input.slug}" não está lacrada: enquanto ela opera ou está em encerramento, a oposição entra no sistema ` +
        'dela (ou volta na reativação). Nada foi gerado.',
    );
  }
  const addendumId = randomUUID();
  const password = generateExportPassword();
  const fileName = `adendo-oposicoes-${input.slug}-${now.toISOString().slice(0, 10)}.zip`;
  return runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => {
    // A linha da rede travada: a eliminação não começa no meio (ela confere as oposições com a linha travada).
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenant.id}::uuid FOR NO KEY UPDATE NOWAIT`;
    const pending = await undeliveredOptOuts(tx, tenant.id);
    // Filtro explícito pela rede (o papel dono tem políticas próprias que alcançam todas).
    // As que estavam no retrato da exportação final lacrada (estão também no arquivo, em held_message_events.csv).
    const rows = await tx.$queryRaw<
      {
        id: string;
        person_id: string;
        full_name: string;
        received_at: Date;
        message_id: string;
        reply_id: string;
        in_file: boolean;
      }[]
    >`
      SELECT h.id::text AS id, p.id AS person_id, p.full_name, h.received_at, h.message_id,
             h.provider_message_id AS reply_id,
             coalesce((e.fingerprint -> 'heldOptOuts') @> to_jsonb(h.id::text), false) AS in_file
      FROM held_message_events h
      JOIN outbound_messages m ON m.tenant_id = h.tenant_id AND m.id = h.message_id
      JOIN patients p ON p.tenant_id = m.tenant_id AND p.id = m.recipient_person_id
      JOIN tenants t ON t.id = h.tenant_id
      LEFT JOIN tenant_exports e ON e.tenant_id = t.id AND e.id = t.closing_export_id
      WHERE h.tenant_id = ${tenant.id}::uuid AND h.id = ANY(${pending}::uuid[])
      ORDER BY h.received_at, h.id`;
    if (rows.length === 0) {
      throw new PlatformRefusedError(`A rede "${input.slug}" não tem oposição a entregar. Nada foi gerado.`);
    }
    const lines = ['pessoa_id;nome;recebido_em;mensagem_id;resposta_whatsapp;tambem_no_arquivo'];
    for (const r of rows) {
      lines.push(
        [r.person_id, r.full_name, r.received_at.toISOString(), r.message_id, r.reply_id, r.in_file ? 'sim' : 'nao']
          .map(csvCell)
          .join(';'),
      );
    }
    const readme = [
      `Adendo da exportação final da rede "${tenant.name}": as oposições às mensagens do serviço (SAIR) que chegaram`,
      'pelo WhatsApp desde o começo do encerramento e não entraram nas tabelas da agenda (a rede em encerramento não',
      'recebe dado novo). Cada linha é uma pessoa que pediu para não receber mais as mensagens do serviço: registre a',
      'oposição no sistema que a rede usar daqui em diante. Elas são entregues aqui antes da eliminação dos dados',
      '(ADR-0034).',
      '',
      'Colunas: pessoa_id e nome (a pessoa), recebido_em (quando a resposta chegou), mensagem_id (a mensagem do serviço',
      'que ela respondeu), resposta_whatsapp (o id da resposta no WhatsApp) e tambem_no_arquivo ("sim": a oposição',
      'também está na exportação final, como uma linha de held_message_events.csv com reply = opt_out; "nao": chegou',
      'depois do retrato e só está aqui).',
      '',
    ].join('\r\n');
    const sink = new MemorySink();
    const zip = new ZipAesWriter(sink, password, now);
    await zip.start('LEIA-ME.txt');
    await zip.write(readme);
    await zip.end();
    await zip.start('oposicoes.csv');
    // UTF-8 sem BOM, como os CSV da exportação.
    await zip.write(`${lines.join('\r\n')}\r\n`);
    await zip.end();
    await zip.finish();
    const bytes = sink.bytes();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await write(bytes);
    await tx.$executeRaw`
      UPDATE held_message_events SET addendum_id = ${addendumId}::uuid
      WHERE tenant_id = ${tenant.id}::uuid AND id = ANY(${rows.map((r) => r.id)}::uuid[])`;
    await tx.platformEvent.create({
      data: {
        operator,
        action: 'tenant.addendum_generated',
        tenantId: tenant.id,
        details: { slug: input.slug, addendumId, fileName, sha256, optOuts: rows.length, bytes: bytes.length },
      },
    });
    return { addendumId, fileName, bytes, sha256, optOuts: rows.length, password };
  });
}

/** Registra a confirmação do recebimento do adendo pela rede (quem recebeu, quando e o SHA-256 do arquivo). */
export async function confirmAddendum(
  owner: PrismaClient,
  input: { slug: string; operator: string; addendumId: string; receivedBy: string; sha256: string },
  now: Date = new Date(),
): Promise<{ sha256: string; optOuts: number }> {
  const operator = requireOperator(input.operator);
  const receivedBy = initialsOf(input.receivedBy.trim());
  if (input.receivedBy.trim().length < 3 || input.receivedBy.trim().length > 200 || receivedBy.length === 0) {
    throw new PlatformRefusedError('Informe quem recebeu o adendo na rede (--received-by, de 3 a 200 caracteres).');
  }
  const informed = input.sha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(informed)) {
    throw new PlatformRefusedError(
      'Informe o SHA-256 que a rede calculou do arquivo recebido (--sha256, 64 caracteres). Nada foi gravado.',
    );
  }
  const tenant = await tenantBySlug(owner, input.slug);
  if (!tenant.closed_at || tenant.purged_at || tenant.purge_started_at) {
    throw new PlatformRefusedError(`A rede "${input.slug}" não está lacrada à espera da eliminação. Nada foi gravado.`);
  }
  return runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => {
    const [generated] = await tx.$queryRaw<{ sha256: string; opt_outs: number }[]>`
      SELECT details ->> 'sha256' AS sha256, (details ->> 'optOuts')::int AS opt_outs FROM platform_events
      WHERE tenant_id = ${tenant.id}::uuid AND action = 'tenant.addendum_generated'
        AND details ->> 'addendumId' = ${input.addendumId}`;
    if (!generated) {
      throw new PlatformRefusedError(`A rede "${input.slug}" não tem o adendo ${input.addendumId}. Nada foi gravado.`);
    }
    if (generated.sha256 !== informed) {
      throw new PlatformRefusedError(
        `O SHA-256 informado não é o do adendo ${input.addendumId}: a rede recebeu outro arquivo (ou um arquivo ` +
          'corrompido). Entregue de novo e confira. Nada foi gravado.',
      );
    }
    const [covered] = await tx.$queryRaw<{ n: bigint }[]>`
      SELECT count(*)::bigint AS n FROM held_message_events
      WHERE tenant_id = ${tenant.id}::uuid AND addendum_id = ${input.addendumId}::uuid`;
    if (Number(covered?.n ?? 0) === 0) {
      throw new PlatformRefusedError(
        `O adendo ${input.addendumId} foi substituído por um mais novo: entregue e confirme o último. Nada foi gravado.`,
      );
    }
    await tx.platformEvent.create({
      data: {
        operator,
        action: 'tenant.addendum_delivered',
        tenantId: tenant.id,
        occurredAt: now,
        details: {
          slug: input.slug,
          addendumId: input.addendumId,
          sha256: generated.sha256,
          optOuts: generated.opt_outs,
          receivedBy,
        },
      },
    });
    return { sha256: generated.sha256, optOuts: generated.opt_outs };
  });
}
