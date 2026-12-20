import { Injectable } from '@nestjs/common';
import {
  ACCOUNTING_CATEGORY_CONTROL_KEYS,
  ACCOUNTING_CLOSED_GROUPS,
  type AccountingAccount,
  type AccountingAccountCreateRequest,
  type AccountingAccountList,
  type AccountingAccountUpdateRequest,
  type AccountingContext,
  type AccountingCostCenter,
  type AccountingCostCenterCreateRequest,
  type AccountingCostCenterList,
  type AccountingCostCenterUpdateRequest,
  type AccountingMappings,
  type AccountingMappingsUpdateRequest,
  type AccountingSection,
  type AccountingSettingsUpdateRequest,
  type FinanceAccountKind,
  type FinanceCategoryDirection,
  type ProblemCode,
  suggestAccountingKey,
} from '@sl/contracts';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { databaseCodeOf, isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from '../catalog/catalog.service.js';
import { dateColumn } from '../stock/stock-views.js';
import { treeOrder } from './accounting-ledger.service.js';
import {
  accountingPeriod,
  companyRoot,
  currentMonth,
  legalEntityView,
  lockAccounting,
  monthStart,
  nextMonth,
} from './accounting-scope.js';

const UNCLASSIFIED = ['expense_unclassified', 'income_unclassified'];
/** O início aceito: do primeiro mês do CRM em produção até um ano à frente. */
const EARLIEST_START = '2026-01';
/** As contas automáticas que a conta do Financeiro pode usar; as outras são do sistema. */
const FINANCE_KEYS = ['cash', 'bank', 'cash_in_transit'];

interface AccountRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly code: string;
  readonly name: string;
  readonly section: string;
  readonly postable: boolean;
  readonly deductible: boolean;
  readonly systemKey: string | null;
  readonly automatic: boolean;
  readonly status: string;
  readonly version: number;
}
const ACCOUNT_SELECT = {
  id: true,
  parentId: true,
  code: true,
  name: true,
  section: true,
  postable: true,
  deductible: true,
  systemKey: true,
  automatic: true,
  status: true,
  version: true,
} as const;
const accountView = (a: AccountRow): AccountingAccount => ({
  id: a.id,
  code: a.code,
  name: a.name,
  section: a.section as AccountingSection,
  parentId: a.parentId,
  postable: a.postable,
  deductible: a.deductible,
  automatic: a.automatic,
  unclassified: a.systemKey !== null && UNCLASSIFIED.includes(a.systemKey),
  acceptsAccounts: !a.postable && a.parentId !== null && !ACCOUNTING_CLOSED_GROUPS.includes(a.systemKey ?? ''),
  status: a.status as AccountingAccount['status'],
  version: a.version,
});
const refOf = (a: Pick<AccountRow, 'id' | 'code' | 'name'>) => ({ id: a.id, code: a.code, name: a.name });
const invalid = (path: string, message: string): ProblemException =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

const REFUSALS: Readonly<Record<string, ProblemCode>> = {
  accounting_version: 'resource.version_conflict',
  accounting_start_locked: 'accounting.month_closed',
  accounting_account_in_use: 'accounting.account_in_use',
  accounting_cost_center_in_use: 'accounting.cost_center_in_use',
};
/** A recusa do banco vira o problema do contrato; o resto sobe como veio. */
async function refusing<T>(run: () => Promise<T>, taken?: ProblemCode): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (taken && isUniqueViolation(error)) throw new ProblemException(taken);
    const code = databaseCodeOf(error);
    const problem = code ? REFUSALS[code] : undefined;
    throw problem ? new ProblemException(problem) : error;
  }
}

/** ADR-0056 §4 — início do Contábil, plano de contas, centros de custo e vínculos. */
@Injectable()
export class AccountingChartService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  // ================================================================ contexto e início

  context(auth: RequestAuth): Promise<AccountingContext> {
    return this.db.run((tx) => this.readContext(tx, auth));
  }

  private async readContext(tx: TenantTransactionClient, auth: RequestAuth): Promise<AccountingContext> {
    const period = await accountingPeriod(tx, auth.session.tenantId);
    const entities = await tx.legalEntity.findMany({
      select: { id: true, cnpj: true, corporateName: true, tradeName: true },
      orderBy: { cnpj: 'asc' },
    });
    const companies = new Map<string, AccountingContext['companies'][number]>();
    for (const row of entities) {
      const root = companyRoot(row.cnpj);
      const company = companies.get(root) ?? { root, name: row.corporateName, legalEntities: [] };
      company.legalEntities.push(legalEntityView(row));
      companies.set(root, company);
    }
    return {
      startMonth: period.startMonth,
      startLocked: period.lastClosedMonth !== null,
      firstOpenMonth: period.openMonth,
      lastClosedMonth: period.lastClosedMonth,
      currentMonth: currentMonth(auth.units, this.clock.now()),
      companies: [...companies.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
      costCenters: await this.centers(tx),
    };
  }

  async updateSettings(
    auth: RequestAuth,
    client: ClientInfo,
    input: AccountingSettingsUpdateRequest,
  ): Promise<AccountingContext> {
    return this.db.run(async (tx) => {
      // Espera o fechamento que estiver correndo: o início não muda com mês fechado.
      await lockAccounting(tx, auth.session.tenantId);
      const period = await accountingPeriod(tx, auth.session.tenantId);
      let latest = currentMonth(auth.units, this.clock.now());
      for (let i = 0; i < 12; i += 1) latest = nextMonth(latest);
      if (input.startMonth < EARLIEST_START || input.startMonth > latest) {
        throw invalid('startMonth', 'Escolha um mês entre janeiro de 2026 e um ano à frente');
      }
      if (input.startMonth === period.startMonth) throw noChanges();
      const row = await tx.accountingSettings.findUniqueOrThrow({ where: { tenantId: auth.session.tenantId } });
      await refusing(() =>
        tx.accountingSettings.update({
          where: { tenantId: auth.session.tenantId, version: row.version },
          data: {
            startsOn: dateColumn(monthStart(input.startMonth)),
            version: row.version + 1,
            updatedAt: this.clock.now(),
            updatedBy: auth.user.id,
          },
        }),
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'accounting.settings_updated',
          entityType: 'accounting_settings',
          entityId: auth.session.tenantId,
          entityLabel: null,
          changes: { before: { startMonth: period.startMonth }, after: { startMonth: input.startMonth } },
        },
        tx,
      );
      return this.readContext(tx, auth);
    });
  }

  // ================================================================ plano de contas

  accounts(auth: RequestAuth): Promise<AccountingAccountList> {
    return this.db.run(async (tx) => {
      await accountingPeriod(tx, auth.session.tenantId);
      const rows = await tx.accountingAccount.findMany({ select: ACCOUNT_SELECT });
      return { items: treeOrder(rows).map(({ account }) => accountView(account)) };
    });
  }

  async createAccount(
    auth: RequestAuth,
    client: ClientInfo,
    input: Required<AccountingAccountCreateRequest>,
  ): Promise<AccountingAccount> {
    return this.db.run(async (tx) => {
      await accountingPeriod(tx, auth.session.tenantId);
      const parent = await tx.accountingAccount.findUnique({ where: { id: input.parentId }, select: ACCOUNT_SELECT });
      if (!parent || parent.postable || parent.parentId === null) {
        throw invalid('parentId', 'Escolha um grupo do segundo nível do plano');
      }
      if (ACCOUNTING_CLOSED_GROUPS.includes(parent.systemKey ?? '')) {
        throw invalid(
          'parentId',
          'Este grupo usa só a conta Imobilizado, que acompanha o cadastro dos bens. Ligue a categoria a ela',
        );
      }
      const row = await refusing(
        () =>
          tx.accountingAccount.create({
            data: {
              tenantId: auth.session.tenantId,
              parentId: parent.id,
              code: input.code,
              name: input.name,
              section: parent.section,
              postable: true,
              deductible: input.deductible,
              createdBy: auth.user.id,
            },
            select: ACCOUNT_SELECT,
          }),
        'accounting.code_taken',
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'accounting.account_created',
          entityType: 'accounting_account',
          entityId: row.id,
          entityLabel: `${row.code} ${row.name}`,
          changes: { code: row.code, name: row.name, section: row.section, deductible: row.deductible },
        },
        tx,
      );
      return accountView(row);
    });
  }

  async updateAccount(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AccountingAccountUpdateRequest,
  ): Promise<AccountingAccount> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS one FROM accounting_accounts WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      const current = await tx.accountingAccount.findUnique({ where: { id }, select: ACCOUNT_SELECT });
      if (!current) throw new ProblemException('resource.not_found');
      assertVersion(current, input.version);
      if (input.status === 'inactive' && (current.automatic || !current.postable)) {
        throw new ProblemException('accounting.account_in_use');
      }
      const { version: _version, ...changes } = input;
      const { code, name, deductible, status } = accountView(current);
      const diff = diffFields({ code, name, deductible, status }, changes);
      if (!diff) throw noChanges();
      const row = await refusing(
        () =>
          tx.accountingAccount.update({
            where: { id },
            data: { ...diff.after, version: current.version + 1, updatedAt: this.clock.now(), updatedBy: auth.user.id },
            select: ACCOUNT_SELECT,
          }),
        'accounting.code_taken',
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'accounting.account_updated',
          entityType: 'accounting_account',
          entityId: id,
          entityLabel: `${row.code} ${row.name}`,
          changes: diff,
        },
        tx,
      );
      return accountView(row);
    });
  }

  // ================================================================ centros de custo

  costCenters(): Promise<AccountingCostCenterList> {
    return this.db.run(async (tx) => ({ items: await this.centers(tx) }));
  }

  /** O centro de cada unidade, que é a própria unidade, e os que a rede criou. */
  private async centers(tx: TenantTransactionClient): Promise<AccountingCostCenter[]> {
    const units = await tx.unit.findMany({ select: { id: true, name: true, status: true }, orderBy: { name: 'asc' } });
    const own = await tx.accountingCostCenter.findMany({ orderBy: { name: 'asc' } });
    return [
      ...units.map((u) => ({
        id: u.id,
        name: u.name,
        unitId: u.id,
        status: u.status === 'inactive' ? ('inactive' as const) : ('active' as const),
        version: 1,
      })),
      ...own.map(centerView),
    ];
  }

  async createCostCenter(
    auth: RequestAuth,
    client: ClientInfo,
    input: AccountingCostCenterCreateRequest,
  ): Promise<AccountingCostCenter> {
    return this.db.run(async (tx) => {
      await this.assertCenterName(tx, input.name);
      const row = await refusing(
        () =>
          tx.accountingCostCenter.create({
            data: { tenantId: auth.session.tenantId, name: input.name, createdBy: auth.user.id },
          }),
        'accounting.name_taken',
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'accounting.cost_center_created',
          entityType: 'accounting_cost_center',
          entityId: row.id,
          entityLabel: row.name,
          changes: { name: row.name },
        },
        tx,
      );
      return centerView(row);
    });
  }

  async updateCostCenter(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AccountingCostCenterUpdateRequest,
  ): Promise<AccountingCostCenter> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS one FROM accounting_cost_centers WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      const current = await tx.accountingCostCenter.findUnique({ where: { id } });
      if (!current) {
        // O centro da unidade muda com a unidade, em Administração.
        const unit = await tx.unit.count({ where: { id } });
        throw new ProblemException(unit > 0 ? 'accounting.cost_center_in_use' : 'resource.not_found');
      }
      assertVersion(current, input.version);
      const { version: _version, ...changes } = input;
      const { name, status } = centerView(current);
      const diff = diffFields({ name, status }, changes);
      if (!diff) throw noChanges();
      if (diff.after.name) await this.assertCenterName(tx, diff.after.name);
      const row = await refusing(
        () =>
          tx.accountingCostCenter.update({
            where: { id },
            data: { ...diff.after, version: current.version + 1, updatedAt: this.clock.now(), updatedBy: auth.user.id },
          }),
        'accounting.name_taken',
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'accounting.cost_center_updated',
          entityType: 'accounting_cost_center',
          entityId: id,
          entityLabel: row.name,
          changes: diff,
        },
        tx,
      );
      return centerView(row);
    });
  }

  private async assertCenterName(tx: TenantTransactionClient, name: string): Promise<void> {
    const unit = await tx.unit.count({ where: { name: { equals: name, mode: 'insensitive' } } });
    if (unit > 0) throw new ProblemException('accounting.name_taken');
  }

  // ================================================================ vínculos

  mappings(auth: RequestAuth): Promise<AccountingMappings> {
    return this.db.run(async (tx) => {
      await accountingPeriod(tx, auth.session.tenantId);
      return this.readMappings(tx);
    });
  }

  private async readMappings(tx: TenantTransactionClient): Promise<AccountingMappings> {
    const accounts = await tx.accountingAccount.findMany({ select: ACCOUNT_SELECT });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const byKey = new Map(accounts.filter((a) => a.systemKey).map((a) => [a.systemKey!, a]));
    const centers = new Map((await tx.accountingCostCenter.findMany()).map((c) => [c.id, { id: c.id, name: c.name }]));
    const own = await tx.accountingMapping.findMany();
    const mapping = new Map(own.map((m) => [m.categoryId ?? m.financeAccountId!, m]));
    const rules = await tx.$queryRaw<{ id: string; account_id: string }[]>`
      SELECT split_part(r.rule, ':', 2) AS id, r.account_id FROM accounting_rules r
       WHERE r.rule LIKE 'category:%' OR r.rule LIKE 'finance:%'`;
    const effective = new Map(rules.map((r) => [r.id, byId.get(r.account_id)!]));
    const categories = await tx.financeCategory.findMany({
      select: { id: true, name: true, direction: true, status: true, parent: { select: { name: true } } },
      orderBy: { name: 'asc' },
    });
    const financeAccounts = await tx.financeAccount.findMany({
      select: { id: true, name: true, kind: true, status: true, legalEntityId: true },
      orderBy: { name: 'asc' },
    });
    const entities = new Map(
      (await tx.legalEntity.findMany({ select: { id: true, corporateName: true, tradeName: true } })).map((e) => [
        e.id,
        e.tradeName ?? e.corporateName,
      ]),
    );
    const chosen = (id: string) => {
      const row = mapping.get(id);
      const account = row ? byId.get(row.accountId) : undefined;
      return {
        account: account ? refOf(account) : null,
        costCenter: row?.costCenterId ? (centers.get(row.costCenterId) ?? null) : null,
      };
    };
    return {
      categories: categories
        .map((c) => {
          const account = effective.get(c.id)!;
          const unclassified = account.systemKey !== null && UNCLASSIFIED.includes(account.systemKey);
          const key =
            unclassified && c.direction === 'expense'
              ? (suggestAccountingKey(c.name) ?? (c.parent ? suggestAccountingKey(c.parent.name) : null))
              : null;
          const suggestion = key ? byKey.get(key) : undefined;
          return {
            id: c.id,
            name: c.name,
            parentName: c.parent?.name ?? null,
            direction: c.direction as FinanceCategoryDirection,
            status: c.status as 'active' | 'inactive',
            ...chosen(c.id),
            effective: refOf(account),
            unclassified,
            suggestion: suggestion?.status === 'active' ? refOf(suggestion) : null,
          };
        })
        .sort((a, b) =>
          `${a.parentName ?? a.name}\u0000${a.parentName ? a.name : ''}`.localeCompare(
            `${b.parentName ?? b.name}\u0000${b.parentName ? b.name : ''}`,
            'pt-BR',
          ),
        ),
      financeAccounts: financeAccounts.map((f) => ({
        id: f.id,
        name: f.name,
        kind: f.kind as FinanceAccountKind,
        legalEntityName: entities.get(f.legalEntityId) ?? '',
        status: f.status as 'active' | 'inactive',
        account: chosen(f.id).account,
        effective: refOf(effective.get(f.id)!),
      })),
    };
  }

  /** Grava só o que veio; conta nula devolve o item ao padrão. Tudo ou nada. */
  async updateMappings(
    auth: RequestAuth,
    client: ClientInfo,
    input: AccountingMappingsUpdateRequest,
  ): Promise<AccountingMappings> {
    return this.db.run(async (tx) => {
      await accountingPeriod(tx, auth.session.tenantId);
      // Um lote por vez: a leitura e a gravação valem juntas.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sl:accounting-mappings:${auth.session.tenantId}`}, 0))`;
      const ids = (target: 'category' | 'finance_account') =>
        input.items.filter((i) => i.target === target).map((i) => i.id);
      const select = { id: true } as const;
      const categories = await tx.financeCategory.findMany({ where: { id: { in: ids('category') } }, select });
      const registers = await tx.financeAccount.findMany({ where: { id: { in: ids('finance_account') } }, select });
      const known = new Set([
        ...categories.map((r) => `category:${r.id}`),
        ...registers.map((r) => `finance_account:${r.id}`),
      ]);
      const accounts = new Map(
        (
          await tx.accountingAccount.findMany({
            where: { id: { in: input.items.flatMap((i) => (i.accountId ? [i.accountId] : [])) } },
            select: ACCOUNT_SELECT,
          })
        ).map((a) => [a.id, a]),
      );
      const centers = new Set(
        (
          await tx.accountingCostCenter.findMany({
            where: {
              id: { in: input.items.flatMap((i) => (i.costCenterId ? [i.costCenterId] : [])) },
              status: 'active',
            },
            select: { id: true },
          })
        ).map((c) => c.id),
      );
      const changes: { target: string; id: string; account: string | null; costCenterId: string | null }[] = [];
      for (const [index, item] of input.items.entries()) {
        const path = `items.${String(index)}`;
        if (!known.has(`${item.target}:${item.id}`))
          throw invalid(`${path}.id`, 'Este item não existe mais. Recarregue a lista');
        const target = item.target === 'category' ? { categoryId: item.id } : { financeAccountId: item.id };
        if (!item.accountId) {
          await tx.accountingMapping.deleteMany({ where: target });
          changes.push({ target: item.target, id: item.id, account: null, costCenterId: null });
          continue;
        }
        const account = accounts.get(item.accountId);
        if (!account || !usable(item.target, account)) {
          throw invalid(
            `${path}.accountId`,
            item.target === 'category'
              ? 'Escolha uma conta ativa que não seja de controle do sistema'
              : 'Escolha caixa, banco ou uma conta sua do ativo ou do passivo',
          );
        }
        const costCenterId = item.target === 'category' ? (item.costCenterId ?? null) : null;
        if (costCenterId && !centers.has(costCenterId)) {
          throw invalid(`${path}.costCenterId`, 'Escolha um centro de custo ativo');
        }
        const data = { accountId: account.id, costCenterId, updatedAt: this.clock.now(), updatedBy: auth.user.id };
        const { count } = await tx.accountingMapping.updateMany({ where: target, data });
        if (count === 0) {
          await tx.accountingMapping.create({ data: { tenantId: auth.session.tenantId, ...target, ...data } });
        }
        changes.push({ target: item.target, id: item.id, account: account.code, costCenterId });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'accounting.mappings_updated',
          entityType: 'accounting_mapping',
          entityId: auth.session.tenantId,
          entityLabel: null,
          changes: { count: changes.length, items: changes },
        },
        tx,
      );
      return this.readMappings(tx);
    });
  }
}

/**
 * A categoria não aponta as contas de controle do ativo e do passivo (estoque, clientes, fornecedores…): o saldo delas é
 * conferido com o módulo de origem. As exceções são a devolução ao fornecedor, porque o reembolso em dinheiro entra por uma
 * receita do Financeiro, e o Imobilizado, porque a compra do bem entra por uma conta a pagar (ADR-0058 §3). A conta do
 * Financeiro só aponta caixa, banco ou uma conta da rede.
 */
const usable = (target: 'category' | 'finance_account', account: AccountRow): boolean => {
  if (!account.postable || account.status !== 'active') return false;
  const control = account.automatic && ['asset', 'liability'].includes(account.section);
  if (target === 'category') {
    const key = account.systemKey ?? '';
    return ACCOUNTING_CATEGORY_CONTROL_KEYS.includes(key) || (!control && !UNCLASSIFIED.includes(key));
  }
  return (
    ['asset', 'liability'].includes(account.section) && (!control || FINANCE_KEYS.includes(account.systemKey ?? ''))
  );
};

const centerView = (row: { id: string; name: string; status: string; version: number }): AccountingCostCenter => ({
  id: row.id,
  name: row.name,
  unitId: null,
  status: row.status as AccountingCostCenter['status'],
  version: row.version,
});
