import { runInTenantTransaction, type TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { PlatformRefusedError, recordPlatformEvent, requireOperator, tenantBySlug } from './platform-ops.js';

/**
 * Passo 3 do encerramento da rede (decisão M15-6 A, ADR-0034): a plataforma elimina os dados da rede 30 dias depois da
 * confirmação do recebimento da exportação completa (ADR-0027). Só pelo comando no servidor, com o papel de migração,
 * e só quando TODAS as condições valem:
 * - a rede está suspensa;
 * - a última exportação entregue teve o recebimento confirmado há 30 dias ou mais, e nenhuma outra está em andamento;
 * - ninguém mudou dado da rede depois da geração desse arquivo (pela auditoria da rede): o que ele não leva não some.
 *
 * Sem `--confirm`, o comando só confere e mostra o que seria eliminado. Com ele, tudo acontece numa transação: se algo
 * falhar, nada muda. A linha da rede em `tenants` fica, com `purged_at`, e a auditoria da plataforma também.
 */

export const PURGE_DAYS_AFTER_DELIVERY = 30;
/**
 * Mudanças registradas até 5 minutos ANTES da geração também contam: uma transação que começou antes do retrato do
 * banco e terminou depois dele fica de fora do arquivo, e a auditoria dela tem a hora do começo.
 */
export const PURGE_SNAPSHOT_MARGIN_MINUTES = 5;
/** Espera máxima pelas travas das tabelas (as transações em curso terminam antes). */
const PURGE_LOCK_TIMEOUT = '15s';
const PURGE_TIMEOUT_MS = 30 * 60 * 1000;
const DAY_MS = 86_400_000;

/** Tabelas com `tenant_id` que não são dados da rede: a auditoria da plataforma fica (é dela, não da rede). */
const KEPT_TABLES: ReadonlySet<string> = new Set(['platform_events']);

/**
 * Ações da auditoria da rede que não mudam dado nenhum: entrar, consultar, baixar e a própria entrega da exportação.
 * Qualquer outra, inclusive uma ação nova, conta como mudança (falha fechada).
 */
const NON_CHANGING_PREFIXES = ['auth.', 'tenant_export.', 'calendar_feed.'] as const;
export const NON_CHANGING_ACTIONS: ReadonlySet<string> = new Set([
  'me.active_unit_changed',
  'patient.searched',
  'patient.viewed',
  'patient.identifiers_revealed',
  'patient.usage_limit_reached',
  'supplier.contact_viewed',
  'sale.viewed_from_other_unit',
  'finance.payment_key_viewed',
  'client_company.contact_viewed',
  'application.history_viewed',
  'application.lot_patients_viewed',
  'application.official_records_listed',
  'appointment.next_doses_viewed',
  'crm.contact_list_viewed',
  'package.statement_viewed',
  'report.exported',
  'fiscal.accounting_exported',
  'fiscal.document_xml_downloaded',
  'fiscal.document_danfse_downloaded',
  'stock.ledger_divergence',
  'finance.ledger_divergence',
]);

export function isChangingAction(action: string): boolean {
  if (NON_CHANGING_PREFIXES.some((prefix) => action.startsWith(prefix))) return false;
  return !NON_CHANGING_ACTIONS.has(action);
}

export type PurgeBlockerCode =
  'tenant_active' | 'no_delivered_export' | 'export_in_progress' | 'too_early' | 'changed_after_export';

export interface PurgeBlocker {
  readonly code: PurgeBlockerCode;
  readonly message: string;
}

export interface PurgeCheck {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly suspendedAt: Date | null;
  /** A exportação de referência: a última com o recebimento confirmado. */
  readonly export: { id: string; fileName: string | null; readyAt: Date; deliveredAt: Date } | null;
  /** A partir de quando a eliminação é permitida (30 dias depois da confirmação). */
  readonly eligibleAt: Date | null;
  /** Ações que mudaram dados depois da geração do arquivo, com a quantidade. */
  readonly changesAfterExport: readonly { action: string; count: number }[];
  /** Linhas da rede em cada tabela (só as que têm alguma). */
  readonly tables: readonly { table: string; rows: number }[];
  readonly rows: number;
  /** Vazio: a eliminação pode seguir. */
  readonly blockers: readonly PurgeBlocker[];
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const quote = (name: string): string => {
  if (!IDENT.test(name)) throw new Error(`nome de tabela inesperado: ${name}`);
  return `"${name}"`;
};
const day = (at: Date): string => at.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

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

/** Confere as condições da eliminação, dentro de uma transação da rede (papel de migração). Não grava nada. */
async function evaluatePurge(
  tx: TenantTransactionClient,
  tenant: { id: string; slug: string; name: string },
  now: Date,
): Promise<PurgeCheck> {
  const blockers: PurgeBlocker[] = [];
  const [state] = await tx.$queryRaw<{ status: string; suspended_at: Date | null }[]>`
    SELECT status, suspended_at FROM tenants WHERE id = ${tenant.id}::uuid`;
  if (state?.status === 'active') {
    blockers.push({
      code: 'tenant_active',
      message: 'A rede está ativa: suspenda-a antes (tenant-suspend), depois da confirmação do recebimento.',
    });
  }

  // Filtro explícito pela rede: o papel dono tem políticas próprias (consulta do login) que alcançam todas.
  const exports = await tx.$queryRaw<
    { id: string; status: string; file_name: string | null; ready_at: Date | null; delivered_at: Date | null }[]
  >`
    SELECT id, status, file_name, ready_at, delivered_at FROM tenant_exports
    WHERE tenant_id = ${tenant.id}::uuid ORDER BY requested_at DESC`;
  if (exports.some((e) => e.status === 'requested' || e.status === 'ready')) {
    blockers.push({
      code: 'export_in_progress',
      message:
        'Há uma exportação pedida ou pronta para baixar: a rede pediu de novo. Espere a entrega ou o vencimento.',
    });
  }
  const delivered = exports.find((e) => e.status === 'delivered' && e.delivered_at && e.ready_at);
  let reference: PurgeCheck['export'] = null;
  let eligibleAt: Date | null = null;
  let changesAfterExport: { action: string; count: number }[] = [];
  if (!delivered) {
    blockers.push({
      code: 'no_delivered_export',
      message:
        'Nenhuma exportação completa com o recebimento confirmado: o administrador da rede pede no sistema, a ' +
        'plataforma gera (tenant-export) e ele confirma o recebimento depois de baixar.',
    });
  } else {
    reference = {
      id: delivered.id,
      fileName: delivered.file_name,
      readyAt: delivered.ready_at!,
      deliveredAt: delivered.delivered_at!,
    };
    eligibleAt = new Date(reference.deliveredAt.getTime() + PURGE_DAYS_AFTER_DELIVERY * DAY_MS);
    if (now < eligibleAt) {
      blockers.push({
        code: 'too_early',
        message:
          `O prazo de ${PURGE_DAYS_AFTER_DELIVERY} dias depois da confirmação do recebimento (decisão M15-6) ` +
          `termina em ${day(eligibleAt)}.`,
      });
    }
    const since = new Date(reference.readyAt.getTime() - PURGE_SNAPSHOT_MARGIN_MINUTES * 60_000);
    const actions = await tx.$queryRaw<{ action: string; n: bigint }[]>`
      SELECT action, count(*)::bigint AS n FROM audit_events
      WHERE tenant_id = ${tenant.id}::uuid AND occurred_at >= ${since}
      GROUP BY action ORDER BY action`;
    changesAfterExport = actions
      .filter((a) => isChangingAction(a.action))
      .map((a) => ({ action: a.action, count: Number(a.n) }));
    if (changesAfterExport.length > 0) {
      blockers.push({
        code: 'changed_after_export',
        message:
          'A rede mudou dados depois da geração do arquivo entregue: eles não estão nele. A rede precisa de uma ' +
          'exportação nova (reativar, o administrador pede, a plataforma gera, ele confirma e a rede é suspensa), ' +
          'e o prazo conta de novo.',
      });
    }
  }

  const tables = await countRows(tx, await tenantTables(tx), tenant.id);
  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    suspendedAt: state?.suspended_at ?? null,
    export: reference,
    eligibleAt,
    changesAfterExport,
    tables,
    rows: tables.reduce((sum, t) => sum + t.rows, 0),
    blockers,
  };
}

const refusal = (slug: string, check: PurgeCheck): PlatformRefusedError =>
  new PlatformRefusedError(
    `A rede "${slug}" não pode ser eliminada:\n- ${check.blockers.map((b) => b.message).join('\n- ')}\n` +
      'Nada foi apagado.',
  );

async function purgeableTenant(owner: PrismaClient, slug: string) {
  const tenant = await tenantBySlug(owner, slug);
  if (tenant.purged_at) {
    throw new PlatformRefusedError(
      `A rede "${slug}" já teve os dados eliminados em ${day(tenant.purged_at)}. Nada foi feito.`,
    );
  }
  return { id: tenant.id, slug, name: tenant.name };
}

/** `platform tenant-purge` sem `--confirm`: confere e mostra o que seria eliminado, sem apagar nada. */
export async function checkTenantPurge(
  owner: PrismaClient,
  input: { slug: string; operator: string },
  now: Date = new Date(),
): Promise<PurgeCheck> {
  const operator = requireOperator(input.operator);
  const tenant = await purgeableTenant(owner, input.slug);
  const check = await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) => evaluatePurge(tx, tenant, now));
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
  readonly purgedAt: Date;
}

/**
 * Elimina os dados da rede (ADR-0034). Numa única transação:
 * 1. trava todas as tabelas da rede (o resto do sistema espera; as transações em curso terminam antes);
 * 2. confere de novo todas as condições, já com as travas;
 * 3. desliga, só nesta transação, o RLS forçado e os gatilhos de "só inclusão" das tabelas da rede (o papel de
 *    migração é o dono delas), apaga todas as linhas da rede num só comando (as chaves estrangeiras continuam valendo
 *    e são conferidas no fim dele) e confere que não sobrou nada;
 * 4. religa exatamente os mesmos gatilhos e o RLS forçado, marca a rede como eliminada e grava a auditoria da
 *    plataforma, só com números.
 * Qualquer falha desfaz tudo, inclusive os gatilhos e o RLS: o PostgreSQL desfaz o ALTER TABLE junto.
 */
export async function purgeTenant(
  owner: PrismaClient,
  input: { slug: string; operator: string; confirm: string },
  now: Date = new Date(),
  /** Só para os testes: roda depois da exclusão, antes de religar os gatilhos (uma falha ali desfaz tudo). */
  hooks: { afterDelete?: (tx: TenantTransactionClient) => Promise<void> } = {},
): Promise<PurgeResult> {
  const operator = requireOperator(input.operator);
  const tenant = await purgeableTenant(owner, input.slug);
  if (input.confirm.trim() !== input.slug) {
    throw new PlatformRefusedError(
      `Para eliminar, repita o identificador da rede em --confirm (${input.slug}). Nada foi apagado.`,
    );
  }

  // A recusa vem antes das travas: conferir não para o sistema. Com as travas, tudo é conferido de novo.
  const pre = await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) => evaluatePurge(tx, tenant, now));
  if (pre.blockers.length > 0) throw refusal(input.slug, pre);

  return runInTenantTransaction(
    owner,
    { tenantId: tenant.id },
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${PURGE_LOCK_TIMEOUT}'`);
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenant.id}::uuid FOR UPDATE`;
      const tables = await tenantTables(tx);
      try {
        await tx.$executeRawUnsafe(`LOCK TABLE ${tables.map(quote).join(', ')} IN ACCESS EXCLUSIVE MODE`);
      } catch (error) {
        if (/lock timeout|canceling statement due to lock/i.test(String(error))) {
          throw new PlatformRefusedError(
            'O sistema está em uso e as tabelas não ficaram livres a tempo. Rode fora do horário de atendimento. ' +
              'Nada foi apagado.',
          );
        }
        throw error;
      }

      const check = await evaluatePurge(tx, tenant, now);
      if (check.blockers.length > 0) throw refusal(input.slug, check);
      const reference = check.export!;

      const triggers = await tx.$queryRaw<{ relname: string; tgname: string }[]>`
        SELECT c.relname, t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY(${tables})
          AND NOT t.tgisinternal AND t.tgenabled = 'O'
        ORDER BY c.relname, t.tgname`;
      const forced = (
        await tx.$queryRaw<{ relname: string }[]>`
          SELECT relname FROM pg_class
          WHERE relnamespace = 'public'::regnamespace AND relname = ANY(${tables}) AND relforcerowsecurity
          ORDER BY relname`
      ).map((r) => r.relname);
      const quoteTrigger = (name: string) => `"${name.replace(/"/g, '""')}"`;

      for (const t of forced) await tx.$executeRawUnsafe(`ALTER TABLE ${quote(t)} NO FORCE ROW LEVEL SECURITY`);
      for (const { relname, tgname } of triggers) {
        await tx.$executeRawUnsafe(`ALTER TABLE ${quote(relname)} DISABLE TRIGGER ${quoteTrigger(tgname)}`);
      }

      // Um só comando: as referências cruzadas (e as de uma tabela para ela mesma) são conferidas no fim dele, quando
      // as linhas dos dois lados já saíram. Uma referência de fora da rede barraria o comando inteiro.
      const ctes = tables.map((t, i) => `d${i} AS (DELETE FROM ${quote(t)} WHERE tenant_id = $1::uuid RETURNING 1)`);
      const picks = tables.map((_, i) => `(SELECT count(*) FROM d${i})::bigint AS c${i}`);
      const [deleted] = await tx.$queryRawUnsafe<Record<string, bigint>[]>(
        `WITH ${ctes.join(', ')} SELECT ${picks.join(', ')}`,
        tenant.id,
      );
      const rows = tables.reduce((sum, _, i) => sum + Number(deleted?.[`c${i}`] ?? 0), 0);

      const left = await countRows(tx, tables, tenant.id);
      if (left.length > 0) {
        throw new Error(`sobraram linhas da rede em: ${left.map((l) => l.table).join(', ')}`);
      }
      await hooks.afterDelete?.(tx);

      for (const { relname, tgname } of triggers) {
        await tx.$executeRawUnsafe(`ALTER TABLE ${quote(relname)} ENABLE TRIGGER ${quoteTrigger(tgname)}`);
      }
      for (const t of forced) await tx.$executeRawUnsafe(`ALTER TABLE ${quote(t)} FORCE ROW LEVEL SECURITY`);
      const pairs = triggers.map((x) => `${x.relname}.${x.tgname}`);
      const [restored] = await tx.$queryRaw<{ disabled: bigint; unforced: bigint }[]>`
        SELECT
          (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
           WHERE c.relnamespace = 'public'::regnamespace AND (c.relname || '.' || t.tgname) = ANY(${pairs})
             AND t.tgenabled <> 'O')::bigint AS disabled,
          (SELECT count(*) FROM pg_class
           WHERE relnamespace = 'public'::regnamespace AND relname = ANY(${forced}) AND NOT relforcerowsecurity)::bigint
            AS unforced`;
      if (Number(restored?.disabled ?? 1) !== 0 || Number(restored?.unforced ?? 1) !== 0) {
        throw new Error('os gatilhos ou o RLS forçado não voltaram ao estado de antes');
      }

      await tx.$executeRaw`UPDATE tenants SET purged_at = ${now}, updated_at = ${now} WHERE id = ${tenant.id}::uuid`;
      await tx.platformEvent.create({
        data: {
          operator,
          action: 'tenant.purged',
          tenantId: tenant.id,
          details: {
            slug: input.slug,
            exportId: reference.id,
            exportReadyAt: reference.readyAt.toISOString(),
            deliveredAt: reference.deliveredAt.toISOString(),
            tables: check.tables.length,
            rows,
          },
        },
      });
      return { tenantId: tenant.id, exportId: reference.id, tables: check.tables.length, rows, purgedAt: now };
    },
    { timeout: PURGE_TIMEOUT_MS, maxWait: 10_000 },
  );
}
