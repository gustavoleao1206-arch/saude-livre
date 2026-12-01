import { runInTenantTransaction, type TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import {
  PlatformRefusedError,
  recordPlatformEvent,
  requireOperator,
  suspendTenant,
  tenantBySlug,
} from './platform-ops.js';
import {
  compareFingerprint,
  type ExportFingerprint,
  FINGERPRINT_VERSION,
  type FingerprintDiff,
} from './tenant-export/fingerprint.js';

/**
 * Encerramento da rede (ADR-0034), depois da exportação completa entregue (ADR-0027):
 *
 * 1. **Lacre** (`platform tenant-close`): com a rede suspensa há pelo menos 5 minutos (as transações que já estavam em
 *    curso terminam), a plataforma confere a impressão digital da exportação entregue contra o banco. Se nada mudou
 *    depois do retrato do arquivo, grava o lacre (`tenants.closed_at`). Dali em diante a rede não grava mais nada: o
 *    login é recusado, as rotinas param e os webhooks são ignorados. A reativação desfaz o lacre.
 * 2. **Eliminação** (`platform tenant-purge`, decisão M15-6 A): 30 dias depois da confirmação do recebimento, com o
 *    lacre de pé e sem atividade de pessoa da rede depois dele, apaga os dados da rede numa transação. A linha da rede
 *    em `tenants` fica, com `purged_at`, e a auditoria da plataforma também.
 *
 * A conferência pesada (a impressão digital) roda uma vez, no lacre, logo depois da entrega: a estrutura do banco
 * ainda é a do arquivo. A eliminação só confere o lacre, sem depender de que nenhum deploy mexa no banco por 30 dias.
 */

export const PURGE_DAYS_AFTER_DELIVERY = 30;
/** Espera depois da suspensão: a transação mais longa da API dura até 120 s (a exportação contábil). */
export const CLOSE_MIN_SUSPENDED_MINUTES = 5;
const CLOSE_TIMEOUT_MS = 60 * 60 * 1000;
const PURGE_TIMEOUT_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;
/** Trava sem esperar (NOWAIT), com novas tentativas em transações novas: nunca segura o sistema esperando ninguém. */
const DEFAULT_LOCK = { attempts: 20, pauseMs: 3_000 } as const;
/**
 * Índice temporário para a chave estrangeira sem índice só quando vale a pena: linhas da rede na tabela de cima ×
 * linhas da tabela de baixo (de todas as redes) acima disto. Abaixo, a conferência lendo a tabela é mais barata que
 * construir o índice sobre os dados de todas as redes.
 */
const TEMP_INDEX_THRESHOLD = 5_000_000;

/** Tabelas com `tenant_id` que não são dados da rede: a auditoria da plataforma fica (é dela, não da rede). */
const KEPT_TABLES: ReadonlySet<string> = new Set(['platform_events']);

export type PurgeBlockerCode =
  | 'tenant_active'
  | 'not_closed'
  | 'no_delivered_export'
  | 'export_in_progress'
  | 'export_without_fingerprint'
  | 'closing_export_mismatch'
  | 'too_early'
  | 'activity_after_close';

export interface PurgeBlocker {
  readonly code: PurgeBlockerCode;
  readonly message: string;
}

export interface ExportReference {
  readonly id: string;
  readonly fileName: string | null;
  readonly readyAt: Date;
  readonly deliveredAt: Date;
}

export interface PurgeCheck {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly suspendedAt: Date | null;
  readonly closedAt: Date | null;
  /** A exportação de referência: a última com o recebimento confirmado. */
  readonly export: ExportReference | null;
  /** A partir de quando a eliminação é permitida (30 dias depois da confirmação). */
  readonly eligibleAt: Date | null;
  /** Ações de pessoas da rede registradas depois do lacre (não deveria haver nenhuma). */
  readonly activityAfterClose: readonly { action: string; count: number }[];
  /** Linhas da rede em cada tabela (só as que têm alguma). Vazio quando a conferência não contou. */
  readonly tables: readonly { table: string; rows: number }[];
  readonly rows: number;
  /** Vazio: a eliminação pode seguir. */
  readonly blockers: readonly PurgeBlocker[];
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const quote = (name: string): string => {
  if (!IDENT.test(name)) throw new Error(`nome inesperado: ${name}`);
  return `"${name}"`;
};
const quoteAny = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const day = (at: Date): string => at.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** O código SQLSTATE do erro do banco (Prisma 7 com driver adapter), pela mensagem e pelos metadados. */
function sqlState(error: unknown): string | null {
  let text = String(error);
  try {
    text += JSON.stringify((error as { meta?: unknown }).meta ?? {});
  } catch {
    // meta sem JSON: fica só a mensagem
  }
  const code = /\b(55P03|57014|40P01|40001|25P04)\b/.exec(text)?.[1];
  if (code) return code;
  if (/could not obtain lock|lock not available/i.test(text)) return '55P03';
  if (/canceling statement due to statement timeout/i.test(text)) return '57014';
  if (/deadlock detected/i.test(text)) return '40P01';
  if (/could not serialize access/i.test(text)) return '40001';
  return null;
}

/** As tabelas da rede, pelo catálogo do banco (como a exportação): uma tabela nova entra sozinha. */
async function tenantTables(tx: TenantTransactionClient): Promise<string[]> {
  const rows = await tx.$queryRaw<{ relname: string }[]>`
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
    ORDER BY c.relname`;
  return rows.map((r) => r.relname).filter((name) => !KEPT_TABLES.has(name));
}

async function countRows(
  tx: TenantTransactionClient,
  tables: readonly string[],
  tenantId: string,
): Promise<{ table: string; rows: number }[]> {
  if (tables.length === 0) return [];
  const sql = tables
    .map((t) => `SELECT '${t}' AS t, count(*)::bigint AS n FROM ${quote(t)} WHERE tenant_id = $1::uuid`)
    .join(' UNION ALL ');
  const rows = await tx.$queryRawUnsafe<{ t: string; n: bigint }[]>(sql, tenantId);
  return rows.map((r) => ({ table: r.t, rows: Number(r.n) })).filter((r) => r.rows > 0);
}

interface TenantState {
  readonly status: string;
  readonly suspendedAt: Date | null;
  readonly purgedAt: Date | null;
  readonly closedAt: Date | null;
  readonly closingExportId: string | null;
}

type TenantRow = {
  status: string;
  suspended_at: Date | null;
  purged_at: Date | null;
  closed_at: Date | null;
  closing_export_id: string | null;
};

async function tenantState(tx: TenantTransactionClient, tenantId: string, lock: boolean): Promise<TenantState> {
  // NO KEY UPDATE: não barra as chaves estrangeiras que apontam para a rede (só a mudança da própria linha). NOWAIT:
  // se outra operação está mexendo na rede, o erro vem na hora.
  const rows = lock
    ? await tx.$queryRaw<TenantRow[]>`
        SELECT status, suspended_at, purged_at, closed_at, closing_export_id FROM tenants
        WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE NOWAIT`
    : await tx.$queryRaw<TenantRow[]>`
        SELECT status, suspended_at, purged_at, closed_at, closing_export_id FROM tenants
        WHERE id = ${tenantId}::uuid`;
  const row = rows[0]!;
  return {
    status: row.status,
    suspendedAt: row.suspended_at,
    purgedAt: row.purged_at,
    closedAt: row.closed_at,
    closingExportId: row.closing_export_id,
  };
}

interface ExportsState {
  readonly inProgress: boolean;
  readonly delivered: (ExportReference & { fingerprint: ExportFingerprint | null }) | null;
}

/** As exportações da rede: alguma pedida ou pronta, e a última com o recebimento confirmado. */
async function exportsState(tx: TenantTransactionClient, tenantId: string): Promise<ExportsState> {
  // Filtro explícito pela rede: o papel dono tem políticas próprias (consulta do login) que alcançam todas.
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
  const found = exports.find((e) => e.status === 'delivered' && e.delivered_at && e.ready_at);
  return {
    inProgress: exports.some((e) => e.status === 'requested' || e.status === 'ready'),
    delivered: found
      ? {
          id: found.id,
          fileName: found.file_name,
          readyAt: found.ready_at!,
          deliveredAt: found.delivered_at!,
          fingerprint: found.fingerprint,
        }
      : null,
  };
}

const BLOCKER_TEXT: Record<Exclude<PurgeBlockerCode, 'too_early' | 'activity_after_close'>, string> = {
  tenant_active: 'A rede está ativa: o encerramento (tenant-close) suspende e lacra a rede.',
  not_closed:
    'O encerramento não está lacrado: rode tenant-close (ele confere a exportação entregue contra o banco e lacra).',
  no_delivered_export:
    'Nenhuma exportação completa com o recebimento confirmado: o administrador da rede pede no sistema, a ' +
    'plataforma gera (tenant-export) e ele confirma o recebimento depois de baixar.',
  export_in_progress:
    'Há uma exportação pedida ou pronta para baixar: a rede pediu de novo. Espere a entrega ou o vencimento.',
  export_without_fingerprint:
    'A exportação entregue não tem a impressão digital do retrato (foi gerada antes do ADR-0034): sem ela, não há ' +
    'como conferir que nada mudou depois do arquivo. A rede precisa de uma exportação nova.',
  closing_export_mismatch:
    'A exportação lacrada não é a última entregue: o lacre precisa ser refeito (reativar e encerrar de novo).',
};
const blocker = (code: keyof typeof BLOCKER_TEXT): PurgeBlocker => ({ code, message: BLOCKER_TEXT[code] });

const alreadyPurged = (slug: string, at: Date): PlatformRefusedError =>
  new PlatformRefusedError(`A rede "${slug}" já teve os dados eliminados em ${day(at)}. Nada foi feito.`);

const refusal = (slug: string, what: string, blockers: readonly PurgeBlocker[], tail: string): PlatformRefusedError =>
  new PlatformRefusedError(
    `A rede "${slug}" não pode ${what}:\n- ${blockers.map((b) => b.message).join('\n- ')}\n${tail}`,
  );

async function namedTenant(owner: PrismaClient, slug: string) {
  const tenant = await tenantBySlug(owner, slug);
  if (tenant.purged_at) throw alreadyPurged(slug, tenant.purged_at);
  return { id: tenant.id, slug, name: tenant.name };
}

function closeBlockers(exports: ExportsState): PurgeBlocker[] {
  const out: PurgeBlocker[] = [];
  if (exports.inProgress) out.push(blocker('export_in_progress'));
  if (!exports.delivered) out.push(blocker('no_delivered_export'));
  else if (exports.delivered.fingerprint?.version !== FINGERPRINT_VERSION)
    out.push(blocker('export_without_fingerprint'));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Lacre do encerramento
// ---------------------------------------------------------------------------------------------------------------------

export type CloseResult =
  | { readonly kind: 'closed'; readonly closedAt: Date; readonly exportId: string; readonly eligibleAt: Date }
  /** A rede foi suspensa agora (ou há pouco): o lacre fica para depois da espera. */
  | { readonly kind: 'wait'; readonly suspendedNow: boolean; readonly retryAt: Date }
  /** A rede mudou depois do retrato do arquivo: precisa de uma exportação nova. A rede continua suspensa. */
  | { readonly kind: 'changed'; readonly exportId: string; readonly diff: FingerprintDiff };

/** `platform tenant-close`: suspende a rede (se preciso), espera e lacra o encerramento. Ver o comentário do módulo. */
export async function closeTenant(
  owner: PrismaClient,
  input: { slug: string; operator: string },
  now: Date = new Date(),
): Promise<CloseResult> {
  const operator = requireOperator(input.operator);
  const tenant = await namedTenant(owner, input.slug);
  const pre = await runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => ({
    state: await tenantState(tx, tenant.id, false),
    exports: await exportsState(tx, tenant.id),
  }));
  if (pre.state.closedAt) {
    throw new PlatformRefusedError(
      `A rede "${input.slug}" já está encerrada desde ${day(pre.state.closedAt)}. Nada foi feito.`,
    );
  }
  const blockers = closeBlockers(pre.exports);
  if (blockers.length > 0) throw refusal(input.slug, 'ser encerrada', blockers, 'Nada foi gravado.');

  if (pre.state.status === 'active') {
    await suspendTenant(
      owner,
      { slug: input.slug, reason: 'Encerramento da rede (exportação completa entregue)', operator },
      now,
    );
    return {
      kind: 'wait',
      suspendedNow: true,
      retryAt: new Date(now.getTime() + CLOSE_MIN_SUSPENDED_MINUTES * 60_000),
    };
  }
  const readyAt = new Date(pre.state.suspendedAt!.getTime() + CLOSE_MIN_SUSPENDED_MINUTES * 60_000);
  if (now < readyAt) return { kind: 'wait', suspendedNow: false, retryAt: readyAt };

  try {
    return await runInTenantTransaction(
      owner,
      { tenantId: tenant.id },
      async (tx): Promise<CloseResult> => {
        await tx.$executeRawUnsafe(`SET LOCAL idle_in_transaction_session_timeout = '5min'`);
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${CLOSE_TIMEOUT_MS - 60_000}`);
        const state = await tenantState(tx, tenant.id, true);
        if (state.purgedAt) throw alreadyPurged(input.slug, state.purgedAt);
        if (state.closedAt) throw new PlatformRefusedError(`A rede "${input.slug}" já está encerrada. Nada foi feito.`);
        const exports = await exportsState(tx, tenant.id);
        const again = [...(state.status === 'active' ? [blocker('tenant_active')] : []), ...closeBlockers(exports)];
        if (again.length > 0) throw refusal(input.slug, 'ser encerrada', again, 'Nada foi gravado.');
        const reference = exports.delivered!;
        const diff = await compareFingerprint(tx, tenant.id, reference.fingerprint!);
        if (diff.tables.length > 0 || diff.actions.length > 0) return { kind: 'changed', exportId: reference.id, diff };

        const eligibleAt = new Date(reference.deliveredAt.getTime() + PURGE_DAYS_AFTER_DELIVERY * DAY_MS);
        await tx.$executeRaw`
          UPDATE tenants SET closed_at = ${now}, closing_export_id = ${reference.id}::uuid, updated_at = ${now}
          WHERE id = ${tenant.id}::uuid`;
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
              tables: Object.keys(reference.fingerprint!.tables).length,
            },
          },
        });
        return { kind: 'closed', closedAt: now, exportId: reference.id, eligibleAt };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: CLOSE_TIMEOUT_MS, maxWait: 10_000 },
    );
  } catch (error) {
    if (error instanceof PlatformRefusedError) throw error;
    const code = sqlState(error);
    if (code === '55P03' || code === '40001' || code === '40P01') {
      throw new PlatformRefusedError(
        `Outra operação estava mexendo na rede "${input.slug}" ao mesmo tempo. Rode tenant-close de novo. Nada foi ` +
          'gravado.',
      );
    }
    if (code === '57014' || code === '25P04') {
      throw new PlatformRefusedError(
        'A conferência passou do tempo e foi desfeita. Nada foi gravado. Rode de novo fora do horário de atendimento.',
      );
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Eliminação
// ---------------------------------------------------------------------------------------------------------------------

/** Confere as condições da eliminação, dentro de uma transação da rede (papel de migração). Não grava nada. */
async function evaluatePurge(
  tx: TenantTransactionClient,
  tenant: { id: string; slug: string; name: string },
  now: Date,
  options: { count: boolean },
): Promise<PurgeCheck> {
  const state = await tenantState(tx, tenant.id, false);
  // Outra execução pode ter eliminado a rede entre a primeira leitura e as travas.
  if (state.purgedAt) throw alreadyPurged(tenant.slug, state.purgedAt);
  const exports = await exportsState(tx, tenant.id);
  const blockers: PurgeBlocker[] = [];
  if (state.status === 'active') blockers.push(blocker('tenant_active'));
  if (!state.closedAt) blockers.push(blocker('not_closed'));
  if (exports.inProgress) blockers.push(blocker('export_in_progress'));
  const reference = exports.delivered;
  let eligibleAt: Date | null = null;
  if (!reference) {
    blockers.push(blocker('no_delivered_export'));
  } else {
    if (state.closedAt && reference.id !== state.closingExportId) blockers.push(blocker('closing_export_mismatch'));
    eligibleAt = new Date(reference.deliveredAt.getTime() + PURGE_DAYS_AFTER_DELIVERY * DAY_MS);
    if (now < eligibleAt) {
      blockers.push({
        code: 'too_early',
        message:
          `O prazo de ${PURGE_DAYS_AFTER_DELIVERY} dias depois da confirmação do recebimento (decisão M15-6) ` +
          `termina em ${day(eligibleAt)}.`,
      });
    }
  }
  let activityAfterClose: { action: string; count: number }[] = [];
  if (state.closedAt) {
    // Com o lacre, a rede não entra: uma ação de pessoa da rede depois dele é sinal de que algo furou.
    const rows = await tx.$queryRaw<{ action: string; n: bigint }[]>`
      SELECT action, count(*)::bigint AS n FROM audit_events
      WHERE tenant_id = ${tenant.id}::uuid AND occurred_at >= ${state.closedAt} AND actor_user_id IS NOT NULL
      GROUP BY action ORDER BY action`;
    activityAfterClose = rows.map((r) => ({ action: r.action, count: Number(r.n) }));
    if (activityAfterClose.length > 0) {
      blockers.push({
        code: 'activity_after_close',
        message:
          'Há ações de pessoas da rede depois do lacre, e elas não estão no arquivo. Reative a rede e refaça a ' +
          'exportação e o encerramento.',
      });
    }
  }
  const tables = options.count ? await countRows(tx, await tenantTables(tx), tenant.id) : [];
  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    suspendedAt: state.suspendedAt,
    closedAt: state.closedAt,
    export: reference
      ? {
          id: reference.id,
          fileName: reference.fileName,
          readyAt: reference.readyAt,
          deliveredAt: reference.deliveredAt,
        }
      : null,
    eligibleAt,
    activityAfterClose,
    tables,
    rows: tables.reduce((sum, t) => sum + t.rows, 0),
    blockers,
  };
}

/** `platform tenant-purge` sem `--confirm`: confere e mostra o que seria eliminado, sem apagar nada. */
export async function checkTenantPurge(
  owner: PrismaClient,
  input: { slug: string; operator: string },
  now: Date = new Date(),
): Promise<PurgeCheck> {
  const operator = requireOperator(input.operator);
  const tenant = await namedTenant(owner, input.slug);
  const check = await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) =>
    evaluatePurge(tx, tenant, now, { count: true }),
  );
  await recordPlatformEvent(owner, operator, 'tenant.purge_checked', tenant.id, {
    slug: input.slug,
    eligible: check.blockers.length === 0,
    blockers: check.blockers.map((b) => b.code),
    exportId: check.export?.id ?? null,
    tables: check.tables.length,
    rows: check.rows,
  });
  return check;
}

export interface PurgeResult {
  readonly tenantId: string;
  readonly exportId: string;
  readonly tables: number;
  readonly rows: number;
  readonly temporaryIndexes: number;
  readonly purgedAt: Date;
}

/** Só para os testes. */
export interface PurgeHooks {
  /** Roda depois da conferência sem travas, antes de travar. */
  readonly afterPreCheck?: () => Promise<void>;
  /** Roda depois da exclusão, antes de religar os gatilhos (uma falha ali desfaz tudo). */
  readonly afterDelete?: (tx: TenantTransactionClient) => Promise<void>;
  readonly lock?: { readonly attempts: number; readonly pauseMs: number };
  /** Força o índice temporário em toda chave estrangeira sem índice (o teste não tem volume para passar do limite). */
  readonly forceTemporaryIndexes?: boolean;
}

/**
 * Elimina os dados da rede (ADR-0034). Primeiro confere sem travar nada (a recusa não para o sistema). Depois, numa
 * única transação:
 * 1. trava a linha da rede e todas as tabelas da rede SEM ESPERAR (NOWAIT): se alguma está em uso, desiste na hora e
 *    tenta de novo numa transação nova, algumas vezes; o sistema nunca fica parado à espera;
 * 2. confere de novo todas as condições, já com as travas, e recusa se uma tabela de fora da rede apontar para uma
 *    tabela da rede (a exclusão a apagaria ou alteraria sem estar no arquivo);
 * 3. desliga, só nesta transação, o RLS forçado e os gatilhos de "só inclusão" das tabelas da rede (o papel de
 *    migração é o dono delas) e cria índices temporários para as chaves estrangeiras sem índice em que a conferência
 *    linha a linha seria cara;
 * 4. apaga todas as linhas da rede num só comando (as chaves estrangeiras continuam valendo e são conferidas no fim
 *    dele) e confere que não sobrou nada;
 * 5. apaga os índices temporários, religa exatamente os mesmos gatilhos e o RLS forçado, marca a rede como eliminada e
 *    grava a auditoria da plataforma, só com números.
 * Qualquer falha desfaz tudo, inclusive os gatilhos, o RLS e os índices: o PostgreSQL desfaz o DDL junto. Cada passo
 * pesado tem prazo (o que falta dos 60 minutos), e a conexão perdida no meio desfaz tudo e solta as travas.
 */
export async function purgeTenant(
  owner: PrismaClient,
  input: { slug: string; operator: string; confirm: string },
  now: Date = new Date(),
  hooks: PurgeHooks = {},
): Promise<PurgeResult> {
  const operator = requireOperator(input.operator);
  const tenant = await namedTenant(owner, input.slug);
  if (input.confirm.trim() !== input.slug) {
    throw new PlatformRefusedError(
      `Para eliminar, repita o identificador da rede em --confirm (${input.slug}). Nada foi apagado.`,
    );
  }
  const pre = await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) =>
    evaluatePurge(tx, tenant, now, { count: false }),
  );
  if (pre.blockers.length > 0) throw refusal(input.slug, 'ser eliminada', pre.blockers, 'Nada foi apagado.');
  await hooks.afterPreCheck?.();

  const lock = hooks.lock ?? DEFAULT_LOCK;
  for (let attempt = 1; ; attempt++) {
    const phase = { locked: false };
    try {
      return await purgeLocked(owner, tenant, operator, now, hooks, phase);
    } catch (error) {
      if (error instanceof PlatformRefusedError) throw error;
      const code = sqlState(error);
      if (!phase.locked && (code === '55P03' || code === '40P01')) {
        if (attempt < lock.attempts) {
          await sleep(lock.pauseMs);
          continue;
        }
        throw new PlatformRefusedError(
          `O sistema está em uso: as tabelas não ficaram livres em ${lock.attempts} tentativas. Rode fora do horário ` +
            'de atendimento. Nada foi apagado.',
        );
      }
      if (code === '57014' || code === '25P04') {
        throw new PlatformRefusedError(
          'A eliminação passou do tempo e foi desfeita. Nada foi apagado. Ensaie numa cópia do banco para medir o tempo.',
        );
      }
      throw error;
    }
  }
}

async function purgeLocked(
  owner: PrismaClient,
  tenant: { id: string; slug: string; name: string },
  operator: string,
  now: Date,
  hooks: PurgeHooks,
  phase: { locked: boolean },
): Promise<PurgeResult> {
  const deadline = Date.now() + PURGE_TIMEOUT_MS - 60_000;
  return runInTenantTransaction(
    owner,
    { tenantId: tenant.id },
    async (tx) => {
      /** Prazo do próximo passo: o que falta dos 60 minutos (um comando nunca passa do fim da transação). */
      const bound = () =>
        tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${Math.max(1_000, Math.floor(deadline - Date.now()))}`);
      await tx.$executeRawUnsafe(`SET LOCAL idle_in_transaction_session_timeout = '5min'`);
      await tx.$executeRawUnsafe(`SET LOCAL client_connection_check_interval = '5s'`);
      await bound();
      const tables = await tenantTables(tx);
      // A linha da rede e as tabelas, sem esperar: se alguém está usando, o erro vem na hora e a tentativa se repete.
      await tenantState(tx, tenant.id, true);
      await tx.$executeRawUnsafe(`LOCK TABLE ${tables.map(quote).join(', ')} IN ACCESS EXCLUSIVE MODE NOWAIT`);
      phase.locked = true;

      await bound();
      const check = await evaluatePurge(tx, tenant, now, { count: true });
      if (check.blockers.length > 0) throw refusal(tenant.slug, 'ser eliminada', check.blockers, 'Nada foi apagado.');
      const reference = check.export!;

      // Uma tabela de fora da rede (inclusive de outro schema) apontando para uma tabela da rede: a exclusão a apagaria
      // ou alteraria (CASCADE, SET NULL) sem ela estar no arquivo, ou barraria o comando (RESTRICT).
      const outside = await tx.$queryRaw<{ name: string }[]>`
        SELECT DISTINCT con.conrelid::regclass::text AS name
        FROM pg_constraint con
        JOIN pg_class ref ON ref.oid = con.confrelid AND ref.relnamespace = 'public'::regnamespace
        JOIN pg_class rel ON rel.oid = con.conrelid
        WHERE con.contype = 'f' AND ref.relname = ANY(${tables}::text[])
          AND NOT (rel.relnamespace = 'public'::regnamespace AND rel.relname = ANY(${tables}::text[]))`;
      if (outside.length > 0) {
        throw new PlatformRefusedError(
          `Tabelas de fora da rede apontam para tabelas da rede (${outside.map((o) => o.name).join(', ')}): a ` +
            'eliminação as alteraria sem elas estarem no arquivo. Classifique-as antes (ADR-0034). Nada foi apagado.',
        );
      }

      const triggers = await tx.$queryRaw<{ relname: string; tgname: string }[]>`
        SELECT c.relname, t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY(${tables}::text[])
          AND NOT t.tgisinternal AND t.tgenabled = 'O'
        ORDER BY c.relname, t.tgname`;
      const forced = (
        await tx.$queryRaw<{ relname: string }[]>`
          SELECT relname FROM pg_class
          WHERE relnamespace = 'public'::regnamespace AND relname = ANY(${tables}::text[]) AND relforcerowsecurity
          ORDER BY relname`
      ).map((r) => r.relname);
      // Chaves estrangeiras entre tabelas da rede sem um índice válido (btree, sem condição) que comece pelas colunas
      // delas, com o tamanho da tabela de baixo (todas as redes) para decidir se o índice temporário compensa.
      const unindexed = await tx.$queryRaw<{ relname: string; refname: string; columns: string[]; tuples: number }[]>`
        SELECT rel.relname, ref.relname AS refname,
               (SELECT array_agg(a.attname::text ORDER BY k.o)
                FROM unnest(con.conkey) WITH ORDINALITY k(n, o)
                JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n) AS columns,
               greatest(rel.reltuples, 0)::float8 AS tuples
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_class ref ON ref.oid = con.confrelid
        WHERE con.contype = 'f' AND rel.relnamespace = 'public'::regnamespace
          AND rel.relname = ANY(${tables}::text[]) AND ref.relname = ANY(${tables}::text[])
          AND NOT EXISTS (
            SELECT 1 FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_am am ON am.oid = ic.relam
            WHERE i.indrelid = con.conrelid AND i.indpred IS NULL AND i.indisvalid AND am.amname = 'btree'
              AND (SELECT array_agg(u.k ORDER BY u.k) FROM unnest(i.indkey::int2[]) WITH ORDINALITY u(k, o)
                   WHERE u.o <= cardinality(con.conkey))
                = (SELECT array_agg(c ORDER BY c) FROM unnest(con.conkey) c))
        ORDER BY rel.relname, con.conname`;
      const tenantRows = new Map(check.tables.map((t) => [t.table, t.rows]));

      for (const t of forced) await tx.$executeRawUnsafe(`ALTER TABLE ${quote(t)} NO FORCE ROW LEVEL SECURITY`);
      for (const { relname, tgname } of triggers) {
        await tx.$executeRawUnsafe(`ALTER TABLE ${quote(relname)} DISABLE TRIGGER ${quoteAny(tgname)}`);
      }
      const temporary: string[] = [];
      const seen = new Set<string>();
      await bound();
      for (const { relname, refname, columns, tuples } of unindexed) {
        const key = `${relname}(${columns.join(',')})`;
        if (seen.has(key)) continue;
        const parents = tenantRows.get(refname) ?? 0;
        const worth = parents > 0 && parents * Math.max(tuples, 1) >= TEMP_INDEX_THRESHOLD;
        if (!worth && !hooks.forceTemporaryIndexes) continue;
        seen.add(key);
        const name = `sl_purge_tmp_${temporary.length}`;
        await tx.$executeRawUnsafe(
          `CREATE INDEX ${quote(name)} ON ${quote(relname)} (${columns.map(quote).join(', ')})`,
        );
        temporary.push(name);
      }

      // Um só comando: as referências cruzadas (e as de uma tabela para ela mesma) são conferidas no fim dele,
      // quando as linhas dos dois lados já saíram.
      await bound();
      const ctes = tables.map((t, i) => `d${i} AS (DELETE FROM ${quote(t)} WHERE tenant_id = $1::uuid RETURNING 1)`);
      const picks = tables.map((_, i) => `(SELECT count(*) FROM d${i})::bigint AS c${i}`);
      const [deleted] = await tx.$queryRawUnsafe<Record<string, bigint>[]>(
        `WITH ${ctes.join(', ')} SELECT ${picks.join(', ')}`,
        tenant.id,
      );
      const perTable = tables.map((_, i) => Number(deleted?.[`c${i}`] ?? 0));
      const rows = perTable.reduce((sum, n) => sum + n, 0);

      await bound();
      const left = await countRows(tx, tables, tenant.id);
      if (left.length > 0) {
        throw new Error(`sobraram linhas da rede em: ${left.map((l) => l.table).join(', ')}`);
      }
      await hooks.afterDelete?.(tx);

      for (const name of temporary) await tx.$executeRawUnsafe(`DROP INDEX ${quote(name)}`);
      for (const { relname, tgname } of triggers) {
        await tx.$executeRawUnsafe(`ALTER TABLE ${quote(relname)} ENABLE TRIGGER ${quoteAny(tgname)}`);
      }
      for (const t of forced) await tx.$executeRawUnsafe(`ALTER TABLE ${quote(t)} FORCE ROW LEVEL SECURITY`);
      const pairs = triggers.map((x) => `${x.relname}.${x.tgname}`);
      const [restored] = await tx.$queryRaw<{ disabled: bigint; unforced: bigint; leftover: bigint }[]>`
        SELECT
          (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
           WHERE c.relnamespace = 'public'::regnamespace AND (c.relname || '.' || t.tgname) = ANY(${pairs}::text[])
             AND t.tgenabled <> 'O')::bigint AS disabled,
          (SELECT count(*) FROM pg_class
           WHERE relnamespace = 'public'::regnamespace AND relname = ANY(${forced}::text[])
             AND NOT relforcerowsecurity)::bigint AS unforced,
          (SELECT count(*) FROM pg_class
           WHERE relnamespace = 'public'::regnamespace AND relname = ANY(${temporary}::text[]))::bigint AS leftover`;
      if (
        Number(restored?.disabled ?? 1) !== 0 ||
        Number(restored?.unforced ?? 1) !== 0 ||
        Number(restored?.leftover ?? 1) !== 0
      ) {
        throw new Error('os gatilhos, o RLS forçado ou os índices temporários não voltaram ao estado de antes');
      }

      await tx.$executeRaw`UPDATE tenants SET purged_at = ${now}, updated_at = ${now} WHERE id = ${tenant.id}::uuid`;
      const tablesWithRows = perTable.filter((n) => n > 0).length;
      await tx.platformEvent.create({
        data: {
          operator,
          action: 'tenant.purged',
          tenantId: tenant.id,
          details: {
            slug: tenant.slug,
            exportId: reference.id,
            exportReadyAt: reference.readyAt.toISOString(),
            deliveredAt: reference.deliveredAt.toISOString(),
            tables: tablesWithRows,
            rows,
            temporaryIndexes: temporary.length,
          },
        },
      });
      return {
        tenantId: tenant.id,
        exportId: reference.id,
        tables: tablesWithRows,
        rows,
        temporaryIndexes: temporary.length,
        purgedAt: now,
      };
    },
    { timeout: PURGE_TIMEOUT_MS, maxWait: 10_000 },
  );
}
