import { runInTenantTransaction, type TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { isContention, isTimeout, limitTransaction } from './db-limits.js';
import { liveTenantBySlug, PlatformRefusedError, requireOperator, tenantBySlug } from './platform-ops.js';
import {
  compareFingerprint,
  type ExportFingerprint,
  FINGERPRINT_VERSION,
  type FingerprintDiff,
} from './tenant-export/fingerprint.js';

/**
 * Encerramento da rede (ADR-0034, quarta versão), depois do pedido da rede e antes da eliminação:
 *
 * 1. **Começo** (`platform tenant-close --start`): a rede entra em ENCERRAMENTO. Desde esse momento ela não recebe dado
 *    novo: as rotinas e as filas a pulam (`job_tenant_ids` e a conferência em cada transação), o webhook do WhatsApp
 *    guarda o que chega fora das tabelas da rede, o link .ics para, os comandos da plataforma recusam, e o login fica
 *    só para baixar e confirmar a exportação final (as outras telas recusam). As sessões abertas caem. O UPDATE da
 *    linha da rede espera as transações das rotinas em curso (elas travam a linha com `FOR SHARE`).
 * 2. **Exportação final** (`platform tenant-export`), a partir de 5 minutos depois do começo (as gravações da API que
 *    já estavam em curso terminam) e sem envio externo em andamento (NFS-e, RNDS, WhatsApp): o retrato do arquivo tem a
 *    impressão digital. O administrador baixa e confirma no sistema.
 * 3. **Lacre** (`platform tenant-close`): primeiro a marca de "lacrando", numa transação curta: daí em diante nada entra
 *    na rede (nem o login), e as sessões caem ali. Depois, numa transação REPEATABLE READ SEM travar a linha da rede
 *    (nada espera a comparação), a impressão é comparada com o banco; só no fim a linha é travada (se ela mudou desde o
 *    retrato, o banco recusa e nada é gravado). Se nada mudou, a rede é suspensa e lacrada (`closed_at`, pelo relógio
 *    do banco, no fim), na mesma transação. Se algo
 *    mudou, nada é gravado: a rede continua em encerramento, e basta uma exportação final nova (o processo converge:
 *    nada grava dado novo da rede enquanto ela está em encerramento).
 *
 * A reativação (`tenant-reactivate`) cancela o encerramento ou desfaz o lacre. Para encerrar de novo, tudo recomeça: o
 * lacre só aceita a exportação tirada durante o encerramento em curso.
 */

/** Espera entre o começo do encerramento e o retrato: a transação mais longa da API dura 120 s. */
export const CLOSING_SETTLE_MINUTES = 5;
/** Envio externo em andamento (a reserva das filas): o resultado ainda vai ser gravado. */
export const IN_FLIGHT_MINUTES = 10;
export const PURGE_DAYS_AFTER_DELIVERY = 30;
const CLOSE_TIMEOUT_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

const day = (at: Date): string => at.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

export interface ExportReference {
  readonly id: string;
  readonly fileName: string | null;
  readonly readyAt: Date;
  readonly deliveredAt: Date;
}

export interface ExportsState {
  /** Pedido aberto (esperando a geração, ou pronto para baixar). */
  readonly open: { readonly id: string; readonly status: string } | null;
  /** A última exportação com o recebimento confirmado. */
  readonly delivered: (ExportReference & { fingerprint: ExportFingerprint | null }) | null;
}

/** As exportações da rede: a aberta e a última entregue. */
export async function exportsState(tx: TenantTransactionClient, tenantId: string): Promise<ExportsState> {
  // Filtro explícito pela rede: o papel dono tem políticas próprias (a limpeza) que alcançam todas.
  const exports = await tx.$queryRaw<
    {
      id: string;
      status: string;
      file_name: string | null;
      ready_at: Date | null;
      delivered_at: Date | null;
      fingerprint: ExportFingerprint | null;
    }[]
  >`
    SELECT id, status, file_name, ready_at, delivered_at, fingerprint FROM tenant_exports
    WHERE tenant_id = ${tenantId}::uuid ORDER BY requested_at DESC`;
  const open = exports.find((e) => e.status === 'requested' || e.status === 'ready');
  const delivered = exports
    .filter((e) => e.status === 'delivered' && e.delivered_at && e.ready_at)
    .sort((a, b) => b.delivered_at!.getTime() - a.delivered_at!.getTime())[0];
  return {
    open: open ? { id: open.id, status: open.status } : null,
    delivered: delivered
      ? {
          id: delivered.id,
          fileName: delivered.file_name,
          readyAt: delivered.ready_at!,
          deliveredAt: delivered.delivered_at!,
          fingerprint: delivered.fingerprint,
        }
      : null,
  };
}

export interface InFlightWork {
  readonly fiscal: number;
  readonly rnds: number;
  readonly messages: number;
  /** As NFS-e e os registros "em processamento" há mais de 10 minutos: presos, só a fila os resolve. */
  readonly stuck: number;
}

/**
 * Envios externos ainda sem resultado: a NFS-e e o registro da RNDS "em processamento" (de qualquer idade: preso, ele
 * ficaria congelado no arquivo e sumiria na eliminação) e a mensagem com a tentativa sem resultado nos últimos 10
 * minutos. O resultado deles ainda vai ser gravado (a nota autorizada na Receita, o registro confirmado no Ministério, a
 * mensagem enviada): o retrato e o lacre esperam. O que está preso há mais de 10 minutos só sai com a fila: cancelar o
 * encerramento (tenant-reactivate) e recomeçar.
 */
export async function inFlightWork(tx: TenantTransactionClient, tenantId: string, now: Date): Promise<InFlightWork> {
  const since = new Date(now.getTime() - IN_FLIGHT_MINUTES * MINUTE_MS);
  const [row] = await tx.$queryRaw<{ fiscal: bigint; rnds: bigint; messages: bigint; stuck: bigint }[]>`
    SELECT
      (SELECT count(*) FROM fiscal_documents WHERE tenant_id = ${tenantId}::uuid AND status = 'processing') AS fiscal,
      (SELECT count(*) FROM rnds_outbox WHERE tenant_id = ${tenantId}::uuid AND status = 'processing') AS rnds,
      (SELECT count(*) FROM fiscal_documents
        WHERE tenant_id = ${tenantId}::uuid AND status = 'processing'
          AND (processing_started_at IS NULL OR processing_started_at <= ${since}))
      + (SELECT count(*) FROM rnds_outbox
        WHERE tenant_id = ${tenantId}::uuid AND status = 'processing'
          AND (processing_started_at IS NULL OR processing_started_at <= ${since})) AS stuck,
      (SELECT count(*) FROM outbound_message_events a
        WHERE a.tenant_id = ${tenantId}::uuid AND a.kind = 'attempt' AND a.created_at > ${since}
          AND NOT EXISTS (
            SELECT 1 FROM outbound_message_events r
            WHERE r.tenant_id = a.tenant_id AND r.message_id = a.message_id
              AND r.kind IN ('sent', 'retry', 'failed', 'cancelled') AND r.created_at >= a.created_at)) AS messages`;
  return {
    fiscal: Number(row?.fiscal ?? 0),
    rnds: Number(row?.rnds ?? 0),
    messages: Number(row?.messages ?? 0),
    stuck: Number(row?.stuck ?? 0),
  };
}

export const describeInFlight = (w: InFlightWork): string =>
  [
    w.fiscal > 0 ? `${w.fiscal} NFS-e em emissão` : null,
    w.rnds > 0 ? `${w.rnds} registro(s) em envio à RNDS` : null,
    w.messages > 0 ? `${w.messages} mensagem(ns) em envio pelo WhatsApp` : null,
  ]
    .filter(Boolean)
    .join(', ') +
  (w.stuck > 0
    ? `. ${w.stuck} está(ão) presa(s) há mais de ${IN_FLIGHT_MINUTES} minutos: só a fila resolve. Cancele o ` +
      'encerramento (tenant-reactivate), espere a fila e recomece'
    : '');

export const hasInFlight = (w: InFlightWork): boolean => w.fiscal + w.rnds + w.messages > 0;

/** A exportação entregue vale para o lacre: tem a impressão desta versão, tirada durante o encerramento em curso. */
export function closingReference(
  exports: ExportsState,
  closingStartedAt: Date,
): (ExportReference & { fingerprint: ExportFingerprint }) | null {
  const ref = exports.delivered;
  const fp = ref?.fingerprint;
  if (!ref || !fp || fp.version !== FINGERPRINT_VERSION) return null;
  const settled = closingStartedAt.getTime() + CLOSING_SETTLE_MINUTES * MINUTE_MS;
  if (new Date(fp.takenAt).getTime() < settled) return null;
  return { ...ref, fingerprint: fp };
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Começo do encerramento
// ---------------------------------------------------------------------------------------------------------------------

export interface ClosingStarted {
  readonly tenantId: string;
  /** A partir de quando a exportação final pode ser gerada. */
  readonly exportFrom: Date;
  readonly wasSuspended: boolean;
  readonly sessionsRevoked: number;
  /** O pedido de exportação aberto pela rede, se houver (o código para `tenant-export --request`). */
  readonly requestId: string | null;
}

/** `platform tenant-close --start`: a rede entra em encerramento. Ver o comentário do módulo. */
export async function startClosing(
  owner: PrismaClient,
  input: { slug: string; operator: string },
  now: Date = new Date(),
): Promise<ClosingStarted> {
  const operator = requireOperator(input.operator);
  const tenant = await liveTenantBySlug(owner, input.slug);
  const wasSuspended = tenant.status !== 'active';
  const result = await runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => {
    // A rede suspensa volta a aceitar o login, só para baixar e confirmar (M15-5 A: a entrega a uma rede suspensa); a
    // suspensão fica guardada, e o cancelamento do encerramento volta a ela. O UPDATE é condicionado ao que foi lido:
    // outra operação no meio faz nada mudar.
    const updated = await tx.$executeRaw`
      UPDATE tenants SET closing_started_at = ${now}, status = 'active', suspended_at = NULL, suspend_reason = NULL,
        pre_closing_suspended_at = suspended_at, pre_closing_suspend_reason = suspend_reason, updated_at = ${now}
      WHERE id = ${tenant.id}::uuid AND status = ${tenant.status} AND closing_started_at IS NULL AND closed_at IS NULL
        AND purge_started_at IS NULL`;
    if (updated !== 1) {
      throw new PlatformRefusedError(`A rede "${input.slug}" mudou ao mesmo tempo. Nada foi gravado.`);
    }
    // Filtro explícito pela rede (a política do dono lê as sessões de todas as redes para o login).
    const sessions = await tx.session.updateMany({
      where: { tenantId: tenant.id, revokedAt: null },
      data: { revokedAt: now, revokeReason: 'tenant_closing' },
    });
    const [request] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM tenant_exports WHERE tenant_id = ${tenant.id}::uuid AND status = 'requested' LIMIT 1`;
    await tx.platformEvent.create({
      data: {
        operator,
        action: 'tenant.closing_started',
        tenantId: tenant.id,
        details: { slug: input.slug, wasSuspended, sessionsRevoked: sessions.count },
      },
    });
    return { sessionsRevoked: sessions.count, requestId: request?.id ?? null };
  });
  return {
    tenantId: tenant.id,
    exportFrom: new Date(now.getTime() + CLOSING_SETTLE_MINUTES * MINUTE_MS),
    wasSuspended,
    ...result,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Lacre
// ---------------------------------------------------------------------------------------------------------------------

export type CloseResult =
  | { readonly kind: 'closed'; readonly closedAt: Date; readonly exportId: string; readonly eligibleAt: Date }
  /** Falta um passo antes do lacre (a exportação final, a entrega, o fim de um envio em andamento). */
  | { readonly kind: 'wait'; readonly message: string }
  /** A rede mudou depois do retrato da exportação final: nada foi gravado, e ela continua em encerramento. */
  | { readonly kind: 'changed'; readonly exportId: string; readonly diff: FingerprintDiff };

/** Só para os testes: o que acontece entre os passos do lacre. */
export interface CloseHooks {
  /** Depois da marca de "lacrando" e da queda das sessões, antes da comparação. */
  readonly afterMark?: () => Promise<void>;
  /** Depois da comparação, antes de travar a linha da rede e gravar o lacre. */
  readonly beforeSeal?: () => Promise<void>;
}

function waitForExport(slug: string, closingStartedAt: Date, exports: ExportsState): CloseResult | null {
  if (exports.open) {
    return {
      kind: 'wait',
      message:
        exports.open.status === 'requested'
          ? `A rede "${slug}" pediu a exportação, e ela ainda não foi gerada: tenant-export --slug ${slug} --request ` +
            `${exports.open.id}. Depois o administrador baixa e confirma, e você roda tenant-close de novo.`
          : `A exportação final de "${slug}" está pronta e ainda não teve o recebimento confirmado: o administrador ` +
            'baixa e confirma no sistema, e você roda tenant-close de novo.',
    };
  }
  if (!closingReference(exports, closingStartedAt)) {
    return {
      kind: 'wait',
      message:
        `Falta a exportação final de "${slug}", tirada durante o encerramento: o administrador pede em ` +
        'Administração > Exportação da rede, a plataforma gera (tenant-export), ele baixa e confirma, e você roda ' +
        'tenant-close de novo.',
    };
  }
  return null;
}

/** As iniciais do nome, para registrar quem confirmou sem guardar o nome (B3 da quarta revisão). */
const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .map((w) => `${w[0]!.toUpperCase()}.`)
    .join(' ');

/**
 * A prova da entrega, só com números e ids (fica na auditoria da plataforma, que a eliminação não apaga): quem confirmou
 * (as iniciais), quantas vezes baixou e os ids dos registros do download e da confirmação na auditoria da rede.
 */
export async function deliveryProof(
  tx: TenantTransactionClient,
  tenantId: string,
  exportId: string,
): Promise<{ deliveredBy: string; downloads: number; auditIds: string[] }> {
  const [row] = await tx.$queryRaw<{ name: string | null; downloads: number }[]>`
    SELECT u.name, e.downloads FROM tenant_exports e
    LEFT JOIN users u ON u.tenant_id = e.tenant_id AND u.id = e.delivered_by
    WHERE e.tenant_id = ${tenantId}::uuid AND e.id = ${exportId}::uuid`;
  const audits = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM audit_events
    WHERE tenant_id = ${tenantId}::uuid AND entity_type = 'tenant_export' AND entity_id = ${exportId}
      AND action IN ('tenant_export.downloaded', 'tenant_export.delivered')
    ORDER BY id`;
  return {
    deliveredBy: initials(row?.name ?? ''),
    downloads: Number(row?.downloads ?? 0),
    auditIds: audits.map((a) => a.id),
  };
}

/**
 * `platform tenant-close`: marca o lacre, confere a exportação final contra o banco e lacra. Ver o comentário do
 * módulo. A marca de "lacrando" sai se a comparação não lacrar (a rede volta a aceitar o login de quem baixa); se o
 * comando morrer no meio, ela fica, e o mesmo comando (ou a reativação) a resolve.
 */
export async function closeTenant(
  owner: PrismaClient,
  input: { slug: string; operator: string },
  now: Date = new Date(),
  hooks: CloseHooks = {},
): Promise<CloseResult> {
  const operator = requireOperator(input.operator);
  const tenant = await tenantBySlug(owner, input.slug);
  if (tenant.purged_at || tenant.purge_started_at) {
    throw new PlatformRefusedError(`A rede "${input.slug}" já está sendo ou foi eliminada. Nada foi feito.`);
  }
  if (tenant.closed_at) {
    throw new PlatformRefusedError(`A rede "${input.slug}" já está encerrada desde ${day(tenant.closed_at)}.`);
  }
  if (!tenant.closing_started_at) {
    throw new PlatformRefusedError(
      `A rede "${input.slug}" não está em encerramento: comece com tenant-close --slug ${input.slug} --start. Nada ` +
        'foi gravado.',
    );
  }
  const closingStartedAt = tenant.closing_started_at;
  const pre = await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) => exportsState(tx, tenant.id));
  const waiting = waitForExport(input.slug, closingStartedAt, pre);
  if (waiting) return waiting;

  try {
    await markSealing(owner, tenant.id, input.slug, now);
    await hooks.afterMark?.();
    const result = await compareAndSeal(owner, { id: tenant.id, slug: input.slug }, operator, now, hooks);
    if (result.kind !== 'closed') await clearSealing(owner, tenant.id);
    return result;
  } catch (error) {
    await clearSealing(owner, tenant.id).catch(() => undefined);
    if (error instanceof PlatformRefusedError) throw error;
    if (isContention(error)) {
      throw new PlatformRefusedError(
        `Outra operação estava mexendo na rede "${input.slug}" ao mesmo tempo (ou a trava não veio em poucos ` +
          'segundos). Rode tenant-close de novo. Nada foi gravado.',
      );
    }
    if (isTimeout(error)) {
      throw new PlatformRefusedError(
        'A conferência passou do prazo de 60 minutos e foi desfeita. Nada foi gravado. Rode de novo fora do horário ' +
          'de atendimento (o ensaio numa cópia do banco mede o tempo).',
      );
    }
    throw error;
  }
}

/**
 * A marca de "lacrando", numa transação curta (READ COMMITTED): o UPDATE espera as transações que gravam na rede (elas
 * travam a linha com `FOR SHARE` e conferem a fase), e as próximas a enxergam e recusam. As sessões caem aqui, fora do
 * retrato da comparação. Espera a trava no máximo 5 s.
 */
async function markSealing(owner: PrismaClient, tenantId: string, slug: string, now: Date): Promise<void> {
  await runInTenantTransaction(owner, { tenantId }, async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`);
    const updated = await tx.$executeRaw`
      UPDATE tenants SET sealing_started_at = clock_timestamp(), updated_at = ${now}
      WHERE id = ${tenantId}::uuid AND closing_started_at IS NOT NULL AND closed_at IS NULL
        AND purge_started_at IS NULL`;
    if (updated !== 1) throw new PlatformRefusedError(`A rede "${slug}" mudou ao mesmo tempo. Nada foi gravado.`);
    await tx.session.updateMany({
      where: { tenantId, revokedAt: null },
      data: { revokedAt: now, revokeReason: 'tenant_sealing' },
    });
  });
}

/** Tira a marca de "lacrando" (a rede volta ao encerramento, com o login de quem baixa). */
async function clearSealing(owner: PrismaClient, tenantId: string): Promise<void> {
  await runInTenantTransaction(
    owner,
    { tenantId },
    (tx) =>
      tx.$executeRaw`
      UPDATE tenants SET sealing_started_at = NULL WHERE id = ${tenantId}::uuid AND closed_at IS NULL`,
  );
}

async function compareAndSeal(
  owner: PrismaClient,
  tenant: { id: string; slug: string },
  operator: string,
  now: Date,
  hooks: CloseHooks,
): Promise<CloseResult> {
  return runInTenantTransaction(
    owner,
    { tenantId: tenant.id },
    async (tx): Promise<CloseResult> => {
      const { bound } = await limitTransaction(tx, CLOSE_TIMEOUT_MS);
      // Sem trava: a comparação não segura ninguém (o webhook, um pedido da API, outro comando).
      const [state] = await tx.$queryRaw<{ closing_started_at: Date | null; sealing_started_at: Date | null }[]>`
        SELECT closing_started_at, sealing_started_at FROM tenants WHERE id = ${tenant.id}::uuid`;
      if (!state?.closing_started_at || !state.sealing_started_at) {
        throw new PlatformRefusedError(`A rede "${tenant.slug}" mudou ao mesmo tempo. Nada foi gravado.`);
      }
      const exports = await exportsState(tx, tenant.id);
      const again = waitForExport(tenant.slug, state.closing_started_at, exports);
      if (again) return again;
      const reference = closingReference(exports, state.closing_started_at)!;
      const busy = await inFlightWork(tx, tenant.id, now);
      if (hasInFlight(busy)) {
        return {
          kind: 'wait',
          message:
            `Há envio externo em andamento em "${tenant.slug}" (${describeInFlight(busy)}): o resultado ainda vai ` +
            `ser gravado. Rode tenant-close de novo em ${IN_FLIGHT_MINUTES} minutos.`,
        };
      }
      const diff = await compareFingerprint(tx, tenant.id, reference.fingerprint, bound);
      if (diff.tables.length > 0 || diff.actions.length > 0) return { kind: 'changed', exportId: reference.id, diff };
      await hooks.beforeSeal?.();

      // Só agora a linha da rede, sem esperar: se ela mudou depois do retrato (a reativação, outro comando), o banco
      // recusa (REPEATABLE READ) e nada é gravado.
      await bound();
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenant.id}::uuid FOR NO KEY UPDATE NOWAIT`;
      const eligibleAt = new Date(reference.deliveredAt.getTime() + PURGE_DAYS_AFTER_DELIVERY * DAY_MS);
      const [sealed] = await tx.$queryRaw<{ closed_at: Date }[]>`
        UPDATE tenants SET status = 'inactive', suspended_at = clock_timestamp(),
          suspend_reason = 'Encerramento da rede (ADR-0034)', closed_at = clock_timestamp(),
          closing_export_id = ${reference.id}::uuid, purge_eligible_at = ${eligibleAt}, sealing_started_at = NULL,
          updated_at = clock_timestamp()
        WHERE id = ${tenant.id}::uuid AND sealing_started_at IS NOT NULL AND closed_at IS NULL
        RETURNING closed_at`;
      if (!sealed) throw new PlatformRefusedError(`A rede "${tenant.slug}" mudou ao mesmo tempo. Nada foi gravado.`);
      const proof = await deliveryProof(tx, tenant.id, reference.id);
      await tx.platformEvent.create({
        data: {
          operator,
          action: 'tenant.closed',
          tenantId: tenant.id,
          details: {
            slug: tenant.slug,
            exportId: reference.id,
            exportReadyAt: reference.readyAt.toISOString(),
            deliveredAt: reference.deliveredAt.toISOString(),
            eligibleAt: eligibleAt.toISOString(),
            // A prova da entrega (iniciais, downloads e ids da auditoria) e as contagens do lacre: só números.
            ...proof,
            rows: diff.rows,
          },
        },
      });
      return { kind: 'closed', closedAt: sealed.closed_at, exportId: reference.id, eligibleAt };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: CLOSE_TIMEOUT_MS, maxWait: 10_000 },
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. Reabrir o encerramento (desfazer o lacre sem sair do encerramento)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * `platform tenant-close --slug <rede> --reopen` (E2 da quinta revisão): desfaz o lacre e devolve a rede ao
 * encerramento, numa transação só. É o caminho quando a eliminação recusa por algo que mudou depois do lacre (ou quando
 * a rede pede uma exportação final nova): o login volta só para quem baixa e confirma, a rede continua sem receber dado
 * novo, e o lacre recomeça com uma exportação final nova (a anterior só vale se o banco ainda bater com ela). A
 * suspensão de antes do encerramento continua guardada: cancelar o encerramento depois a devolve. A rede em eliminação
 * não volta.
 */
export async function reopenClosing(
  owner: PrismaClient,
  input: { slug: string; operator: string },
): Promise<{ tenantId: string; exportId: string }> {
  const operator = requireOperator(input.operator);
  const tenant = await tenantBySlug(owner, input.slug);
  if (tenant.purged_at || tenant.purge_started_at) {
    throw new PlatformRefusedError(
      `A rede "${input.slug}" já está sendo ou foi eliminada: o encerramento não reabre. Nada foi feito.`,
    );
  }
  if (!tenant.closed_at || !tenant.closing_export_id) {
    throw new PlatformRefusedError(
      `A rede "${input.slug}" não está lacrada: não há lacre para desfazer (tenants mostra a situação). Nada foi feito.`,
    );
  }
  const closedAt = tenant.closed_at;
  const exportId = tenant.closing_export_id;
  await runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => {
    const updated = await tx.$executeRaw`
      UPDATE tenants SET status = 'active', suspended_at = NULL, suspend_reason = NULL, closed_at = NULL,
        closing_export_id = NULL, purge_eligible_at = NULL, sealing_started_at = NULL, updated_at = clock_timestamp()
      WHERE id = ${tenant.id}::uuid AND date_trunc('milliseconds', closed_at) = ${closedAt}
        AND purge_started_at IS NULL`;
    if (updated !== 1) throw new PlatformRefusedError(`A rede "${input.slug}" mudou ao mesmo tempo. Nada foi gravado.`);
    await tx.platformEvent.create({
      data: {
        operator,
        action: 'tenant.closing_reopened',
        tenantId: tenant.id,
        details: { slug: input.slug, closedAt: closedAt.toISOString(), exportId },
      },
    });
  });
  return { tenantId: tenant.id, exportId };
}
