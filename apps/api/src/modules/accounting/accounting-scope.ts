import type { AccountingLegalEntity } from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { type Sql, sql } from '../../core/tenancy/sql.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { dateOf, todayIn } from '../stock/stock-views.js';

/** Peças comuns do Contábil (ADR-0056): quem é cada CNPJ, o mês, os meses fechados e de onde sai o diário. */

const FALLBACK_TIME_ZONE = 'America/Maceio';
type Num = { toFixed(d: number): string } | null;
export const money = (value: Num): string => (value === null ? '0.00' : value.toFixed(2));
export const monthOf = (day: Date): string => dateOf(day).slice(0, 7);
export const monthStart = (month: string): string => `${month}-01`;
export const nextMonth = (month: string): string => {
  const [year = 0, mon = 0] = month.split('-').map(Number);
  return mon === 12 ? `${String(year + 1)}-01` : `${String(year)}-${String(mon + 1).padStart(2, '0')}`;
};

/** O mês corrente da rede: o da unidade em que o dia começa por último (o mês só terminou quando terminou em todas). */
export const currentMonth = (units: readonly { readonly timezone: string }[], now: Date): string =>
  (units.length > 0 ? units.map((u) => u.timezone) : [FALLBACK_TIME_ZONE])
    .map((zone) => todayIn(zone, now).slice(0, 7))
    .sort()[0]!;

export interface AccountingPeriod {
  readonly startMonth: string;
  /** O primeiro mês aberto. */
  readonly openMonth: string;
  readonly lastClosedMonth: string | null;
}

/** Uma mudança por vez no que o fechamento grava: fechar, reabrir e trocar o início. O banco usa a mesma chave. */
export const lockAccounting = (tx: TenantTransactionClient, tenantId: string): Promise<number> =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sl:accounting:${tenantId}`}, 0))`;

/** O início e o primeiro mês aberto; a rede sem o plano de contas ganha o padrão na primeira leitura. */
export async function accountingPeriod(tx: TenantTransactionClient, tenantId: string): Promise<AccountingPeriod> {
  // Toda leitura do diário começa aqui, e as visões cruzam a rede inteira: com uma estatística velha do banco, a junção em
  // laço levava minutos, e compilar a consulta (JIT) custava mais que rodá-la (medidos em `dashboard.perf.test.ts`). Vale só
  // nesta transação.
  await tx.$executeRaw`SET LOCAL enable_nestloop = off`;
  await tx.$executeRaw`SET LOCAL jit = off`;
  const read = () =>
    tx.$queryRaw<{ starts_on: Date; open_from: Date }[]>`
      SELECT p.starts_on, p.open_from FROM accounting_periods p WHERE p.tenant_id = ${tenantId}::uuid`;
  let [row] = await read();
  if (!row) {
    await tx.$executeRaw`SELECT accounting_seed(${tenantId}::uuid)`;
    [row] = await read();
  }
  if (!row) throw new Error('accounting_seed não criou a configuração');
  const startMonth = monthOf(row.starts_on);
  const openMonth = monthOf(row.open_from);
  return { startMonth, openMonth, lastClosedMonth: openMonth > startMonth ? previousMonth(openMonth) : null };
}
const previousMonth = (month: string): string => {
  const [year = 0, mon = 0] = month.split('-').map(Number);
  return mon === 1 ? `${String(year - 1)}-12` : `${String(year)}-${String(mon - 1).padStart(2, '0')}`;
};

/** A raiz do CNPJ é a empresa; a ordem 0001, a Matriz. */
export const companyRoot = (cnpj: string): string => cnpj.slice(0, 8);
export const legalEntityView = (row: {
  id: string;
  cnpj: string;
  corporateName: string;
  tradeName: string | null;
}): AccountingLegalEntity => ({
  id: row.id,
  cnpj: row.cnpj,
  name: row.tradeName ?? row.corporateName,
  branch: row.cnpj.slice(8, 12) === '0001' ? 'matriz' : 'filial',
});

export interface AccountingScope {
  /** O CNPJ pedido, ou todos os da empresa. */
  readonly entities: AccountingLegalEntity[];
  readonly ids: string[];
  /** O CNPJ ou a raiz: entra no nome do arquivo e na auditoria. */
  readonly owner: string;
}

export async function accountingScope(
  tx: TenantTransactionClient,
  query: { readonly legalEntityId?: string | undefined; readonly company?: string | undefined },
): Promise<AccountingScope> {
  const rows = await tx.legalEntity.findMany({
    where: query.legalEntityId ? { id: query.legalEntityId } : { cnpj: { startsWith: query.company! } },
    select: { id: true, cnpj: true, corporateName: true, tradeName: true },
    orderBy: { cnpj: 'asc' },
  });
  if (rows.length === 0) throw new ProblemException('resource.not_found');
  return {
    entities: rows.map(legalEntityView),
    ids: rows.map((r) => r.id),
    owner: query.legalEntityId ? rows[0]!.cnpj : query.company!,
  };
}

/** Os lançamentos dos fechamentos valendo, sem calcular o mês aberto. As colunas são as de `accounting_ledger`. */
const CLOSED_LEDGER = sql`
  SELECT l.tenant_id, e.id AS entry_id, e.number, e.kind, e.source_id, e.legal_entity_id, l.unit_id, l.rule, l.account_id,
         l.deductible, l.cost_center_id, l.amount, e.posted_on, e.fact_on, e.description, e.document, true AS closed
    FROM accounting_lines l
    JOIN accounting_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
    JOIN accounting_closings c ON c.tenant_id = e.tenant_id AND c.id = e.closing_id AND c.reopened_at IS NULL`;
/** De onde ler até o mês pedido: só o gravado, quando tudo está fechado; senão, o gravado e o calculado. */
export const ledgerUntil = (month: string, period: AccountingPeriod): Sql =>
  month < period.openMonth ? CLOSED_LEDGER : sql`SELECT * FROM accounting_ledger`;
