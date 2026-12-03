import { createHash, randomUUID } from 'node:crypto';
import { runInTenantTransaction } from '../../core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { PlatformRefusedError } from './platform-errors.js';
import { requireOperator, tenantBySlug } from './platform-ops.js';
import { generateExportPassword, type ZipSink, ZipAesWriter } from './tenant-export/zip-aes.js';

/**
 * O adendo das oposições (ADR-0034, B1 da quarta revisão). O SAIR que o paciente mandou depois da exportação final fica
 * guardado (`held_message_events`) e não está no arquivo entregue: a oposição (LGPD, art. 18 §2) não pode sumir com a
 * eliminação sem chegar à rede, que é a controladora.
 *
 * 1. `platform tenant-addendum --slug <rede> --output <arquivo.zip>`: a plataforma gera um ZIP cifrado (AES-256, como a
 *    exportação) só com as oposições ainda não entregues: a pessoa, o número mascarado, a data e a mensagem. A senha é
 *    mostrada uma vez e vai por outro canal. A rede lacrada não entra no sistema: o arquivo sai pelo mesmo caminho
 *    combinado para a entrega fora do sistema (mídia, e-mail cifrado), e a auditoria da plataforma guarda o SHA-256.
 * 2. `platform tenant-addendum --slug <rede> --delivered <id> --received-by "<quem recebeu>"`: a plataforma registra a
 *    confirmação do recebimento. A eliminação exige essa confirmação para toda oposição guardada.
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

/** O número só com o DDD e os 4 últimos dígitos: "(82) *****-1122". */
export function maskPhone(phone: string | null): string {
  const digits = (phone ?? '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (digits.length < 8) return '';
  return `(${digits.slice(0, 2)}) *****-${digits.slice(-4)}`;
}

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
    // Filtro explícito pela rede (o papel dono tem políticas próprias que alcançam todas).
    const rows = await tx.$queryRaw<
      {
        id: string;
        person_id: string;
        full_name: string;
        phone: string | null;
        received_at: Date;
        message_id: string;
        provider_message_id: string;
      }[]
    >`
      SELECT h.id, p.id AS person_id, p.full_name, coalesce(p.phone_1, p.phone_2) AS phone, h.received_at,
             h.message_id, h.provider_message_id
      FROM held_message_events h
      JOIN outbound_messages m ON m.tenant_id = h.tenant_id AND m.id = h.message_id
      JOIN patients p ON p.tenant_id = m.tenant_id AND p.id = m.recipient_person_id
      WHERE h.tenant_id = ${tenant.id}::uuid AND h.kind = 'reply' AND h.reply = 'opt_out'
        AND (h.addendum_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM platform_events e
          WHERE e.tenant_id = h.tenant_id AND e.action = 'tenant.addendum_delivered'
            AND e.details ->> 'addendumId' = h.addendum_id::text))
      ORDER BY h.received_at, h.id`;
    if (rows.length === 0) {
      throw new PlatformRefusedError(`A rede "${input.slug}" não tem oposição a entregar. Nada foi gerado.`);
    }
    const lines = ['pessoa_id;nome;telefone;recebido_em;mensagem_id;resposta_whatsapp'];
    for (const r of rows) {
      lines.push(
        [r.person_id, r.full_name, maskPhone(r.phone), r.received_at.toISOString(), r.message_id, r.provider_message_id]
          .map(csvCell)
          .join(';'),
      );
    }
    const readme = [
      `Adendo da exportação final da rede "${tenant.name}": as oposições às mensagens do serviço (SAIR) que chegaram`,
      'pelo WhatsApp depois do retrato do arquivo entregue. Elas não estão no arquivo e são entregues aqui antes da',
      'eliminação dos dados (ADR-0034). O telefone vai mascarado: a pessoa é identificada pelo id e pelo nome.',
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
  input: { slug: string; operator: string; addendumId: string; receivedBy: string },
  now: Date = new Date(),
): Promise<{ sha256: string; optOuts: number }> {
  const operator = requireOperator(input.operator);
  const receivedBy = input.receivedBy.trim();
  if (receivedBy.length < 3 || receivedBy.length > 200) {
    throw new PlatformRefusedError('Informe quem recebeu o adendo na rede (--received-by, de 3 a 200 caracteres).');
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
