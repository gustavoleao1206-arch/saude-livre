import { runInTenantTransaction, type TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { isContention, isTimeout, limitTransaction } from './db-limits.js';
import {
  liveTenantBySlug,
  PlatformRefusedError,
  recordPlatformEvent,
  requireOperator,
  tenantBySlug,
} from './platform-ops.js';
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
 * 3. **Lacre** (`platform tenant-close`): numa transação REPEATABLE READ, com a linha da rede travada, a impressão é
 *    comparada com o banco. Se nada mudou, a rede é suspensa e lacrada (`closed_at`), na mesma transação. Se algo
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
}

/**
 * Envios externos reservados há menos de 10 minutos e ainda sem resultado: a NFS-e "em processamento", o registro da
 * RNDS "em processamento" e a mensagem com a tentativa sem resultado. O resultado deles ainda vai ser gravado (a nota
 * autorizada na Receita, o registro confirmado no Ministério, a mensagem enviada): o retrato e o lacre esperam.
 */
export async function inFlightWork(tx: TenantTransactionClient, tenantId: string, now: Date): Promise<InFlightWork> {
  const since = new Date(now.getTime() - IN_FLIGHT_MINUTES * MINUTE_MS);
  const [row] = await tx.$queryRaw<{ fiscal: bigint; rnds: bigint; messages: bigint }[]>`
    SELECT
      (SELECT count(*) FROM fiscal_documents
        WHERE tenant_id = ${tenantId}::uuid AND status = 'processing' AND processing_started_at > ${since}) AS fiscal,
      (SELECT count(*) FROM rnds_outbox
        WHERE tenant_id = ${tenantId}::uuid AND status = 'processing' AND processing_started_at > ${since}) AS rnds,
      (SELECT count(*) FROM outbound_message_events a
        WHERE a.tenant_id = ${tenantId}::uuid AND a.kind = 'attempt' AND a.created_at > ${since}
          AND NOT EXISTS (
            SELECT 1 FROM outbound_message_events r
            WHERE r.tenant_id = a.tenant_id AND r.message_id = a.message_id
              AND r.kind IN ('sent', 'retry', 'failed', 'cancelled') AND r.created_at >= a.created_at)) AS messages`;
  return { fiscal: Number(row?.fiscal ?? 0), rnds: Number(row?.rnds ?? 0), messages: Number(row?.messages ?? 0) };
}

export const describeInFlight = (w: InFlightWork): string =>
  [
    w.fiscal > 0 ? `${w.fiscal} NFS-e em emissão` : null,
    w.rnds > 0 ? `${w.rnds} registro(s) em envio à RNDS` : null,
    w.messages > 0 ? `${w.messages} mensagem(ns) em envio pelo WhatsApp` : null,
  ]
    .filter(Boolean)
    .join(', ');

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
    // A rede suspensa volta a aceitar o login, só para baixar e confirmar (M15-5 A: a entrega a uma rede suspensa).
    const updated = await tx.$executeRaw`
      UPDATE tenants SET closing_started_at = ${now}, status = 'active', suspended_at = NULL, suspend_reason = NULL,
        updated_at = ${now}
      WHERE id = ${tenant.id}::uuid AND closing_started_at IS NULL AND closed_at IS NULL AND purge_started_at IS NULL`;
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
    return { sessionsRevoked: sessions.count, requestId: request?.id ?? null };
  });
  await recordPlatformEvent(owner, operator, 'tenant.closing_started', tenant.id, {
    slug: input.slug,
    wasSuspended,
    sessionsRevoked: result.sessionsRevoked,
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

/** `platform tenant-close`: confere a exportação final contra o banco e lacra. Ver o comentário do módulo. */
export async function closeTenant(
  owner: PrismaClient,
  input: { slug: string; operator: string },
  now: Date = new Date(),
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
  const pre = await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) => exportsState(tx, tenant.id));
  const waiting = waitForExport(input.slug, tenant.closing_started_at, pre);
  if (waiting) return waiting;

  try {
    return await runInTenantTransaction(
      owner,
      { tenantId: tenant.id },
      async (tx): Promise<CloseResult> => {
        const { bound } = await limitTransaction(tx, CLOSE_TIMEOUT_MS);
        // A linha da rede, sem esperar: outra operação nela (um pedido de exportação, a reativação) desiste na hora.
        const [state] = await tx.$queryRaw<
          { closing_started_at: Date | null; closed_at: Date | null; purge_started_at: Date | null }[]
        >`
          SELECT closing_started_at, closed_at, purge_started_at FROM tenants
          WHERE id = ${tenant.id}::uuid FOR NO KEY UPDATE NOWAIT`;
        if (!state?.closing_started_at || state.closed_at || state.purge_started_at) {
          throw new PlatformRefusedError(`A rede "${input.slug}" mudou ao mesmo tempo. Nada foi gravado.`);
        }
        const exports = await exportsState(tx, tenant.id);
        const again = waitForExport(input.slug, state.closing_started_at, exports);
        if (again) return again;
        const reference = closingReference(exports, state.closing_started_at)!;
        const busy = await inFlightWork(tx, tenant.id, now);
        if (hasInFlight(busy)) {
          return {
            kind: 'wait',
            message:
              `Há envio externo em andamento em "${input.slug}" (${describeInFlight(busy)}): o resultado ainda vai ` +
              `ser gravado. Rode tenant-close de novo em ${IN_FLIGHT_MINUTES} minutos.`,
          };
        }
        const diff = await compareFingerprint(tx, tenant.id, reference.fingerprint, bound);
        if (diff.tables.length > 0 || diff.actions.length > 0) return { kind: 'changed', exportId: reference.id, diff };

        await bound();
        const eligibleAt = new Date(reference.deliveredAt.getTime() + PURGE_DAYS_AFTER_DELIVERY * DAY_MS);
        await tx.$executeRaw`
          UPDATE tenants SET status = 'inactive', suspended_at = ${now},
            suspend_reason = 'Encerramento da rede (ADR-0034)', closed_at = ${now},
            closing_export_id = ${reference.id}::uuid, updated_at = ${now}
          WHERE id = ${tenant.id}::uuid`;
        const sessions = await tx.session.updateMany({
          where: { tenantId: tenant.id, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'tenant_closed' },
        });
        await tx.platformEvent.create({
          data: {
            operator,
            action: 'tenant.closed',
            tenantId: tenant.id,
            details: {
              slug: input.slug,
              exportId: reference.id,
              exportReadyAt: reference.readyAt.toISOString(),
              deliveredAt: reference.deliveredAt.toISOString(),
              eligibleAt: eligibleAt.toISOString(),
              sessionsRevoked: sessions.count,
              // As contagens do lacre: a eliminação confere de novo antes de começar (só números).
              rows: diff.rows,
            },
          },
        });
        return { kind: 'closed', closedAt: now, exportId: reference.id, eligibleAt };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: CLOSE_TIMEOUT_MS, maxWait: 10_000 },
    );
  } catch (error) {
    if (error instanceof PlatformRefusedError) throw error;
    if (isContention(error)) {
      throw new PlatformRefusedError(
        `Outra operação estava mexendo na rede "${input.slug}" ao mesmo tempo. Rode tenant-close de novo. Nada foi ` +
          'gravado.',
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
