import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  type CardAcquirer,
  type CardAcquirerCreateRequestSchema,
  type CardAcquirerList,
  type CardAcquirerUpdateRequestSchema,
  type CardFeeRule,
  type CardFeeRuleCreateRequestSchema,
  type CardMode,
  DEFAULT_CASH_EXPENSE_LIMIT,
  DEFAULT_CASH_INCOME_LIMIT,
  DEFAULT_CASH_TOLERANCE,
  type FinanceAccount,
  type FinanceAccountCreateRequestSchema,
  type FinanceAccountKind,
  type FinanceAccountList,
  type FinanceAccountListQuery,
  type FinanceAccountUpdateRequestSchema,
  type FinanceCategory,
  type FinanceCategoryCreateRequestSchema,
  type FinanceCategoryDirection,
  type FinanceCategoryList,
  type FinanceCategoryListQuery,
  type FinanceCategoryUpdateRequestSchema,
  type FinanceOpening,
  type FinanceOpeningCreateRequestSchema,
  type FinanceOpeningListQuerySchema,
  type FinanceOpeningPage,
  type FinanceOpeningStatus,
  type FinanceUnitSettings,
  type FinanceUnitSettingsUpdateRequestSchema,
  moneyToCents,
  normalizeCatalogName,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { databaseCodeOf, isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitsWith } from '../purchases/purchase-rules.js';
import { postFinance } from './finance-ledger.js';

export type FinanceAccountCreateInput = z.output<typeof FinanceAccountCreateRequestSchema>;
export type FinanceAccountUpdateInput = z.output<typeof FinanceAccountUpdateRequestSchema>;
export type FinanceOpeningCreateInput = z.output<typeof FinanceOpeningCreateRequestSchema>;
export type FinanceOpeningListQueryParsed = z.output<typeof FinanceOpeningListQuerySchema>;
export type FinanceUnitSettingsUpdateInput = z.output<typeof FinanceUnitSettingsUpdateRequestSchema>;
export type CardAcquirerCreateInput = z.output<typeof CardAcquirerCreateRequestSchema>;
export type CardAcquirerUpdateInput = z.output<typeof CardAcquirerUpdateRequestSchema>;
export type CardFeeRuleCreateInput = z.output<typeof CardFeeRuleCreateRequestSchema>;
export type FinanceCategoryCreateInput = z.output<typeof FinanceCategoryCreateRequestSchema>;
export type FinanceCategoryUpdateInput = z.output<typeof FinanceCategoryUpdateRequestSchema>;

/** Tetos da configuração do caixa sem o Administrador da rede (decisão 25). */
const TOLERANCE_CAP_CENTS = 1_000n;
const EXPENSE_LIMIT_CAP_CENTS = 100_000n;
const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

const ACCOUNT_SELECT = {
  id: true,
  kind: true,
  name: true,
  legalEntityId: true,
  unitId: true,
  bankCode: true,
  branch: true,
  accountNumber: true,
  status: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  balance: { select: { balance: true } },
} as const satisfies Prisma.FinanceAccountSelect;
type AccountRow = Prisma.FinanceAccountGetPayload<{ select: typeof ACCOUNT_SELECT }>;

/**
 * Quem vê o quê no financeiro (2.4.12, S11): `finance.read` de rede vê todas as contas e saldos; de
 * unidade, vê as contas das próprias unidades e o saldo do caixa e do cofre delas — o saldo total de
 * uma conta bancária (que pode servir a várias unidades do CNPJ) só a rede vê.
 */
interface FinanceScope {
  readonly network: boolean;
  readonly unitIds: ReadonlySet<string>;
}

const scopeOf = (auth: RequestAuth, code = 'finance.read'): FinanceScope => ({
  network: networkPermissions(auth.grants).includes(code as never),
  unitIds: new Set(unitsWith(auth.grants, auth.units, code)),
});

/** Filtro por unidade: só uma unidade da sessão com a permissão (para a rede, uma unidade da própria rede). */
const unitAllowed = (auth: RequestAuth, scope: FinanceScope, unitId: string): boolean =>
  scope.network ? auth.units.some((u) => u.id === unitId) : scope.unitIds.has(unitId);

const canSeeAccount = (scope: FinanceScope, row: { unitId: string | null; kind: string }): boolean =>
  scope.network || (row.unitId !== null && row.kind !== 'transit' && scope.unitIds.has(row.unitId));

const canSeeBalance = (scope: FinanceScope, row: { unitId: string | null; kind: string }): boolean =>
  scope.network || (row.kind !== 'bank' && row.unitId !== null && scope.unitIds.has(row.unitId));

/**
 * Configuração do financeiro (Etapa 4a, C-12): contas, saldo inicial, configurações da unidade,
 * adquirentes e taxas, categorias. Os saldos só mudam pela `finance_post` (ADR-0011).
 */
@Injectable()
export class FinanceConfigService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- contas

  private async names(tx: TenantTransactionClient) {
    const [entities, units] = await Promise.all([
      tx.legalEntity.findMany({ select: { id: true, corporateName: true } }),
      tx.unit.findMany({ select: { id: true, name: true } }),
    ]);
    return {
      entity: new Map(entities.map((e) => [e.id, e.corporateName])),
      unit: new Map(units.map((u) => [u.id, u.name])),
    };
  }

  /**
   * Caixas cujo saldo é o esperado de uma contagem cega:
   * - os da própria pessoa com sessão não fechada (S1);
   * - os de qualquer pessoa com sessão em uso (aberta ou em recontagem), para o fechamento forçado
   *   ser às cegas (decisão 20).
   */
  private async ownActiveRegisters(tx: TenantTransactionClient, auth: RequestAuth): Promise<Set<string>> {
    const rows = await tx.cashSession.findMany({
      where: {
        OR: [{ operatorId: auth.user.id, status: { not: 'closed' } }, { status: { in: ['open', 'recount'] } }],
      },
      select: { accountId: true },
    });
    return new Set(rows.map((r) => r.accountId));
  }

  private toAccount(
    row: AccountRow,
    scope: FinanceScope,
    names: { entity: Map<string, string>; unit: Map<string, string> },
    hasMovements: boolean,
    blind: ReadonlySet<string> = new Set(),
  ): FinanceAccount {
    return {
      id: row.id,
      kind: row.kind as FinanceAccountKind,
      name: row.name,
      legalEntityId: row.legalEntityId,
      legalEntityName: names.entity.get(row.legalEntityId) ?? '',
      unitId: row.unitId,
      unitName: row.unitId ? (names.unit.get(row.unitId) ?? null) : null,
      bankCode: row.bankCode,
      branch: row.branch,
      accountNumber: row.accountNumber,
      status: row.status as ActiveStatus,
      balance: canSeeBalance(scope, row) && !blind.has(row.id) ? (row.balance?.balance.toFixed(2) ?? '0.00') : null,
      hasMovements,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async movedAccounts(tx: TenantTransactionClient, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await tx.financeMovement.findMany({
      where: { accountId: { in: [...ids] } },
      select: { accountId: true },
      distinct: ['accountId'],
    });
    return new Set(rows.map((r) => r.accountId));
  }

  async listAccounts(auth: RequestAuth, query: FinanceAccountListQuery): Promise<FinanceAccountList> {
    const scope = scopeOf(auth);
    if (query.unitId && !unitAllowed(auth, scope, query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você consulta o financeiro');
    }
    return this.db.run(async (tx) => {
      const rows = await tx.financeAccount.findMany({
        where: {
          ...(query.unitId ? { unitId: query.unitId } : {}),
          ...(query.legalEntityId ? { legalEntityId: query.legalEntityId } : {}),
          ...(query.kind ? { kind: query.kind } : {}),
          ...(query.status ? { status: query.status } : {}),
        },
        select: ACCOUNT_SELECT,
        orderBy: [{ kind: 'asc' }, { nameKey: 'asc' }, { id: 'asc' }],
      });
      const visible = rows.filter((r) => canSeeAccount(scope, r));
      const [names, moved, blind] = await Promise.all([
        this.names(tx),
        this.movedAccounts(
          tx,
          visible.map((r) => r.id),
        ),
        this.ownActiveRegisters(tx, auth),
      ]);
      return { items: visible.map((r) => this.toAccount(r, scope, names, moved.has(r.id), blind)) };
    });
  }

  async getAccount(auth: RequestAuth, id: string): Promise<FinanceAccount> {
    const scope = scopeOf(auth);
    return this.db.run(async (tx) => {
      const row = await tx.financeAccount.findUnique({ where: { id }, select: ACCOUNT_SELECT });
      if (!row || !canSeeAccount(scope, row)) throw new ProblemException('resource.not_found');
      const [names, moved, blind] = await Promise.all([
        this.names(tx),
        this.movedAccounts(tx, [row.id]),
        this.ownActiveRegisters(tx, auth),
      ]);
      return this.toAccount(row, scope, names, moved.has(row.id), blind);
    });
  }

  async createAccount(
    auth: RequestAuth,
    client: ClientInfo,
    input: FinanceAccountCreateInput,
  ): Promise<FinanceAccount> {
    return this.db.run(async (tx) => {
      let legalEntityId: string;
      let unitId: string | null = input.unitId;
      if (input.kind === 'bank') {
        const entity = await tx.legalEntity.findUnique({
          where: { id: input.legalEntityId! },
          select: { status: true },
        });
        if (!entity || entity.status !== 'active') throw fieldError('legalEntityId', 'Selecione um CNPJ ativo');
        legalEntityId = input.legalEntityId!;
      } else {
        const unit = await tx.unit.findUnique({
          where: { id: input.unitId! },
          select: { legalEntityId: true, status: true },
        });
        if (!unit || unit.status !== 'active') throw fieldError('unitId', 'Selecione uma unidade ativa');
        legalEntityId = unit.legalEntityId;
      }
      if (input.kind === 'bank' && unitId) {
        const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { legalEntityId: true } });
        if (!unit || unit.legalEntityId !== legalEntityId) {
          throw fieldError('unitId', 'A unidade padrão precisa ser do mesmo CNPJ da conta');
        }
      }
      if (input.kind !== 'bank' && !unitId) unitId = null;
      let row: AccountRow;
      try {
        row = await tx.financeAccount.create({
          data: {
            tenantId: auth.session.tenantId,
            legalEntityId,
            unitId,
            kind: input.kind,
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            bankCode: input.bankCode,
            branch: input.branch,
            accountNumber: input.accountNumber,
            createdBy: auth.user.id,
            updatedBy: auth.user.id,
          },
          select: ACCOUNT_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error, 'finance_accounts_one_safe')) {
          throw fieldError('unitId', 'Esta unidade já tem um cofre ativo');
        }
        if (isUniqueViolation(error)) throw new ProblemException('finance.name_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'finance.account_created',
          entityType: 'finance_account',
          entityId: row.id,
          entityLabel: row.name,
          changes: { kind: row.kind, name: row.name, legalEntityId, unitId },
        },
        tx,
      );
      return this.toAccount(row, scopeOf(auth), await this.names(tx), false);
    });
  }

  async updateAccount(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceAccountUpdateInput,
  ): Promise<FinanceAccount> {
    return this.db.run(async (tx) => {
      // Trava antes de conferir a versão (revisão da 4a, D8): duas edições da mesma versão não passam juntas.
      await tx.$queryRaw`SELECT id FROM finance_accounts WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.financeAccount.findUnique({ where: { id }, select: ACCOUNT_SELECT });
      if (!current || current.kind === 'transit') throw new ProblemException('resource.not_found');
      assertVersion(current, input.version);
      const isBank = current.kind === 'bank';
      for (const field of ['bankCode', 'branch', 'accountNumber'] as const) {
        if (isBank && !input[field]) throw fieldError(field, 'Campo obrigatório para conta bancária');
        if (!isBank && input[field]) throw fieldError(field, 'Só conta bancária tem dados do banco');
      }
      const after = {
        name: input.name,
        bankCode: input.bankCode,
        branch: input.branch,
        accountNumber: input.accountNumber,
      };
      let row: AccountRow;
      try {
        row = await tx.financeAccount.update({
          where: { id },
          data: {
            ...after,
            nameKey: normalizeCatalogName(input.name),
            version: { increment: 1 },
            updatedBy: auth.user.id,
          },
          select: ACCOUNT_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('finance.name_duplicate');
        throw error;
      }
      const changes = diffFields(
        {
          name: current.name,
          bankCode: current.bankCode,
          branch: current.branch,
          accountNumber: current.accountNumber,
        },
        after,
      );
      if (changes) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'finance.account_updated',
            entityType: 'finance_account',
            entityId: row.id,
            entityLabel: row.name,
            changes,
          },
          tx,
        );
      }
      const moved = await this.movedAccounts(tx, [row.id]);
      return this.toAccount(row, scopeOf(auth), await this.names(tx), moved.has(row.id));
    });
  }

  async setAccountStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<FinanceAccount> {
    return this.db.run(async (tx) => {
      // Trava antes de conferir a versão (revisão da 4a, D8): duas edições da mesma versão não passam juntas.
      await tx.$queryRaw`SELECT id FROM finance_accounts WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.financeAccount.findUnique({ where: { id }, select: ACCOUNT_SELECT });
      if (!current || current.kind === 'transit') throw new ProblemException('resource.not_found');
      assertVersion(current, version);
      if (status === 'inactive') {
        // Sessão de caixa ainda não fechada, saldo ou transferência a receber (a sangria em trânsito para
        // o cofre ficaria sem saída, revisão da 4a, N12): a conta não sai de uso.
        const busy = await tx.cashSession.count({ where: { accountId: id, status: { not: 'closed' } } });
        const pending = await tx.financeTransfer.count({
          where: {
            status: { in: ['pending_receipt', 'in_transit'] },
            OR: [{ fromAccountId: id }, { toAccountId: id }],
          },
        });
        if (busy > 0 || pending > 0 || (current.balance && !current.balance.balance.isZero())) {
          throw new ProblemException('finance.account_has_balance');
        }
      }
      let row: AccountRow;
      try {
        row = await tx.financeAccount.update({
          where: { id },
          data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
          select: ACCOUNT_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error, 'finance_accounts_one_safe')) {
          throw fieldError('unitId', 'Esta unidade já tem um cofre ativo');
        }
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'inactive' ? 'finance.account_deactivated' : 'finance.account_reactivated',
          entityType: 'finance_account',
          entityId: row.id,
          entityLabel: row.name,
        },
        tx,
      );
      const moved = await this.movedAccounts(tx, [row.id]);
      return this.toAccount(row, scopeOf(auth), await this.names(tx), moved.has(row.id));
    });
  }

  // ---------------------------------------------------------------- saldo inicial (2.4.12)

  private openingSelect = {
    id: true,
    accountId: true,
    amount: true,
    note: true,
    status: true,
    requestedAt: true,
    requestedBy: true,
    decidedAt: true,
    decidedBy: true,
    decisionReason: true,
  } as const satisfies Prisma.FinanceOpeningSelect;

  private async toOpenings(
    tx: TenantTransactionClient,
    rows: Prisma.FinanceOpeningGetPayload<{ select: FinanceConfigService['openingSelect'] }>[],
  ): Promise<FinanceOpening[]> {
    const accountIds = [...new Set(rows.map((r) => r.accountId))];
    const userIds = [...new Set(rows.flatMap((r) => [r.requestedBy, r.decidedBy].filter((u): u is string => !!u)))];
    const [accounts, users, units] = await Promise.all([
      tx.financeAccount.findMany({
        where: { id: { in: accountIds } },
        select: { id: true, name: true, kind: true, unitId: true },
      }),
      tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
      tx.unit.findMany({ select: { id: true, name: true } }),
    ]);
    const account = new Map(accounts.map((a) => [a.id, a]));
    const user = new Map(users.map((u) => [u.id, u.name]));
    const unit = new Map(units.map((u) => [u.id, u.name]));
    return rows.map((r) => {
      const a = account.get(r.accountId)!;
      const decided =
        r.decidedAt && r.decidedBy
          ? { at: r.decidedAt.toISOString(), userId: r.decidedBy, name: user.get(r.decidedBy) ?? '' }
          : null;
      return {
        id: r.id,
        account: {
          id: a.id,
          name: a.name,
          kind: a.kind as FinanceAccountKind,
          unitName: a.unitId ? (unit.get(a.unitId) ?? null) : null,
        },
        amount: r.amount.toFixed(2),
        note: r.note,
        status: r.status as FinanceOpeningStatus,
        requested: { at: r.requestedAt.toISOString(), userId: r.requestedBy, name: user.get(r.requestedBy) ?? '' },
        decided: r.status === 'rejected' ? null : decided,
        rejected: r.status === 'rejected' && decided ? { ...decided, reason: r.decisionReason ?? '' } : null,
      };
    });
  }

  async listOpenings(auth: RequestAuth, query: FinanceOpeningListQueryParsed): Promise<FinanceOpeningPage> {
    const scope = scopeOf(auth);
    if (query.unitId && !unitAllowed(auth, scope, query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você consulta o financeiro');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('finance_openings', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const accounts = await tx.financeAccount.findMany({ select: { id: true, unitId: true, kind: true } });
      const visible = accounts
        .filter((a) => canSeeAccount(scope, a) && (!query.unitId || a.unitId === query.unitId))
        .map((a) => a.id);
      const rows = await tx.financeOpening.findMany({
        where: {
          accountId: { in: visible },
          ...(query.status ? { status: query.status } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        select: this.openingSelect,
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('finance_openings', owner, { name: last.id, id: last.id }),
      );
      return { items: await this.toOpenings(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  async getOpening(auth: RequestAuth, id: string): Promise<FinanceOpening> {
    const scope = scopeOf(auth);
    return this.db.run(async (tx) => {
      const row = await tx.financeOpening.findUnique({ where: { id }, select: this.openingSelect });
      if (!row) throw new ProblemException('resource.not_found');
      const account = await tx.financeAccount.findUnique({
        where: { id: row.accountId },
        select: { unitId: true, kind: true },
      });
      if (!account || !canSeeAccount(scope, account)) throw new ProblemException('resource.not_found');
      return (await this.toOpenings(tx, [row]))[0]!;
    });
  }

  async requestOpening(
    auth: RequestAuth,
    client: ClientInfo,
    input: FinanceOpeningCreateInput,
  ): Promise<FinanceOpening> {
    const scope = scopeOf(auth, 'finance.write');
    return this.db.run(async (tx) => {
      const account = await tx.financeAccount.findUnique({
        where: { id: input.accountId },
        select: { id: true, name: true, kind: true, unitId: true, status: true },
      });
      if (!account || !canSeeAccount(scope, account))
        throw fieldError('accountId', 'Selecione uma conta da sua alçada');
      if (account.kind === 'transit') throw fieldError('accountId', 'A conta de trânsito não tem saldo inicial');
      if (account.status !== 'active') throw new ProblemException('finance.account_inactive');
      await tx.$queryRaw`SELECT id FROM finance_accounts WHERE id = ${account.id}::uuid FOR UPDATE`;
      const [moved, pending] = await Promise.all([
        tx.financeMovement.count({ where: { accountId: account.id } }),
        tx.financeOpening.count({ where: { accountId: account.id, status: 'pending' } }),
      ]);
      if (moved > 0) throw new ProblemException('finance.opening_closed');
      if (pending > 0) {
        throw new ProblemException('finance.opening_closed', {
          detail: 'Já há um pedido de saldo inicial pendente para esta conta.',
        });
      }
      const row = await tx.financeOpening.create({
        data: {
          tenantId: auth.session.tenantId,
          accountId: account.id,
          amount: input.amount,
          note: input.note,
          requestedBy: auth.user.id,
        },
        select: this.openingSelect,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          ...(account.unitId ? { unitId: account.unitId, unitName: null } : {}),
          action: 'finance.opening_requested',
          entityType: 'finance_opening',
          entityId: row.id,
          entityLabel: account.name,
          changes: { accountId: account.id, amount: row.amount.toFixed(2) },
        },
        tx,
      );
      return (await this.toOpenings(tx, [row]))[0]!;
    });
  }

  /** Aprovar lança o saldo pela `finance_post`, que confere de novo, sob a trava, que a conta não tem movimento. */
  async decideOpening(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    decision: { approve: true } | { approve: false; reason: string },
  ): Promise<FinanceOpening> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM finance_openings WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.financeOpening.findUnique({ where: { id }, select: this.openingSelect });
      if (!current) throw new ProblemException('resource.not_found');
      if (current.status !== 'pending') throw new ProblemException('finance.invalid_transition');
      if (current.requestedBy === auth.user.id) throw new ProblemException('finance.self_approval');
      const row = await tx.financeOpening.update({
        where: { id },
        data: {
          status: decision.approve ? 'approved' : 'rejected',
          decidedAt: this.clock.now(),
          decidedBy: auth.user.id,
          decisionReason: decision.approve ? null : decision.reason,
        },
        select: this.openingSelect,
      });
      if (decision.approve) await postFinance(tx, 'opening', id, auth.user.id);
      const account = await tx.financeAccount.findUniqueOrThrow({
        where: { id: row.accountId },
        select: { name: true, unitId: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          ...(account.unitId ? { unitId: account.unitId, unitName: null } : {}),
          action: decision.approve ? 'finance.opening_approved' : 'finance.opening_rejected',
          entityType: 'finance_opening',
          entityId: row.id,
          entityLabel: account.name,
          changes: {
            accountId: row.accountId,
            amount: row.amount.toFixed(2),
            ...(decision.approve ? {} : { reason: decision.reason }),
          },
        },
        tx,
      );
      return (await this.toOpenings(tx, [row]))[0]!;
    });
  }

  // ---------------------------------------------------------------- configurações da unidade

  private async unitSettings(tx: TenantTransactionClient, unitId: string): Promise<FinanceUnitSettings> {
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { id: true, name: true } });
    if (!unit) throw new ProblemException('resource.not_found');
    const row = await tx.financeUnitSettings.findFirst({ where: { unitId } });
    const account = row?.receivingAccountId
      ? await tx.financeAccount.findUnique({ where: { id: row.receivingAccountId }, select: { id: true, name: true } })
      : null;
    return {
      unitId: unit.id,
      unitName: unit.name,
      receivingAccount: account,
      cashTolerance: row ? row.cashTolerance.toFixed(2) : DEFAULT_CASH_TOLERANCE,
      cashExpenseLimit: row ? row.cashExpenseLimit.toFixed(2) : DEFAULT_CASH_EXPENSE_LIMIT,
      cashIncomeLimit: row ? row.cashIncomeLimit.toFixed(2) : DEFAULT_CASH_INCOME_LIMIT,
      version: row?.version ?? 1,
    };
  }

  async getUnitSettings(auth: RequestAuth, unitId: string): Promise<FinanceUnitSettings> {
    const scope = scopeOf(auth);
    if (!unitAllowed(auth, scope, unitId)) throw new ProblemException('resource.not_found');
    return this.db.run((tx) => this.unitSettings(tx, unitId));
  }

  async updateUnitSettings(
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    input: FinanceUnitSettingsUpdateInput,
  ): Promise<FinanceUnitSettings> {
    return this.db.run(async (tx) => {
      const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { legalEntityId: true, name: true } });
      if (!unit) throw new ProblemException('resource.not_found');
      // Tetos da configuração (decisão 25): tolerância até R$ 10,00 e limite da despesa até R$ 1.000,00;
      // acima disso, só o Administrador da rede.
      if (!networkPermissions(auth.grants).includes('admin.settings.manage')) {
        if (moneyToCents(input.cashTolerance) > TOLERANCE_CAP_CENTS) {
          throw fieldError('cashTolerance', 'Acima de R$ 10,00, só o Administrador da rede altera a tolerância');
        }
        if (moneyToCents(input.cashExpenseLimit) > EXPENSE_LIMIT_CAP_CENTS) {
          throw fieldError('cashExpenseLimit', 'Acima de R$ 1.000,00, só o Administrador da rede altera o limite');
        }
        // 0.16.0: o limite da receita extra segue o mesmo teto do limite da despesa.
        if (input.cashIncomeLimit !== undefined && moneyToCents(input.cashIncomeLimit) > EXPENSE_LIMIT_CAP_CENTS) {
          throw fieldError('cashIncomeLimit', 'Acima de R$ 1.000,00, só o Administrador da rede altera o limite');
        }
      }
      if (input.receivingAccountId) {
        const account = await tx.financeAccount.findUnique({
          where: { id: input.receivingAccountId },
          select: { kind: true, status: true, legalEntityId: true },
        });
        if (
          !account ||
          account.kind !== 'bank' ||
          account.status !== 'active' ||
          account.legalEntityId !== unit.legalEntityId
        ) {
          throw fieldError('receivingAccountId', 'Selecione uma conta bancária ativa do CNPJ da unidade');
        }
      }
      await tx.$queryRaw`SELECT id FROM units WHERE id = ${unitId}::uuid FOR UPDATE`;
      const before = await this.unitSettings(tx, unitId);
      assertVersion(before, input.version);
      const data = {
        receivingAccountId: input.receivingAccountId,
        cashTolerance: input.cashTolerance,
        cashExpenseLimit: input.cashExpenseLimit,
        cashIncomeLimit: input.cashIncomeLimit ?? before.cashIncomeLimit,
        updatedBy: auth.user.id,
      };
      const exists = await tx.financeUnitSettings.count({ where: { unitId } });
      if (exists === 0) {
        // A versão 1 é a dos padrões (nunca alterada): a primeira gravação já nasce na 2.
        await tx.financeUnitSettings.create({ data: { tenantId: auth.session.tenantId, unitId, ...data, version: 2 } });
      } else {
        await tx.financeUnitSettings.updateMany({ where: { unitId }, data: { ...data, version: { increment: 1 } } });
      }
      const after = await this.unitSettings(tx, unitId);
      const changes = diffFields(
        {
          receivingAccountId: before.receivingAccount?.id ?? null,
          cashTolerance: before.cashTolerance,
          cashExpenseLimit: before.cashExpenseLimit,
          cashIncomeLimit: before.cashIncomeLimit,
        },
        {
          receivingAccountId: after.receivingAccount?.id ?? null,
          cashTolerance: after.cashTolerance,
          cashExpenseLimit: after.cashExpenseLimit,
          cashIncomeLimit: after.cashIncomeLimit,
        },
      );
      if (changes) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId,
            unitName: unit.name,
            action: 'finance.unit_settings_updated',
            entityType: 'unit',
            entityId: unitId,
            entityLabel: unit.name,
            changes,
          },
          tx,
        );
      }
      return after;
    });
  }

  // ---------------------------------------------------------------- adquirentes e taxas (2.4.10)

  private async toAcquirers(tx: TenantTransactionClient, ids?: readonly string[]): Promise<CardAcquirer[]> {
    const rows = await tx.cardAcquirer.findMany({
      where: ids ? { id: { in: [...ids] } } : {},
      include: { feeRules: { orderBy: [{ mode: 'asc' }, { installmentsFrom: 'asc' }, { validFrom: 'desc' }] } },
      orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
    });
    const accountIds = [...new Set(rows.map((r) => r.settlementAccountId))];
    const userIds = [...new Set(rows.flatMap((r) => r.feeRules.map((f) => f.createdBy)))];
    const [accounts, users, entities] = await Promise.all([
      tx.financeAccount.findMany({
        where: { id: { in: accountIds } },
        select: { id: true, name: true, legalEntityId: true },
      }),
      tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
      tx.legalEntity.findMany({ select: { id: true, corporateName: true } }),
    ]);
    const account = new Map(accounts.map((a) => [a.id, a]));
    const user = new Map(users.map((u) => [u.id, u.name]));
    const entity = new Map(entities.map((e) => [e.id, e.corporateName]));
    const now = this.clock.now();
    return rows.map((r) => {
      // Vigentes (a mais recente de cada modo e faixa com início ≤ agora) e as futuras.
      const seen = new Set<string>();
      const rules: CardFeeRule[] = [];
      for (const f of r.feeRules) {
        const key = `${f.mode}:${String(f.installmentsFrom)}`;
        const future = f.validFrom > now;
        if (!future && seen.has(key)) continue;
        if (!future) seen.add(key);
        rules.push({
          id: f.id,
          mode: f.mode as CardMode,
          installmentsFrom: f.installmentsFrom,
          installmentsTo: f.installmentsTo,
          feePercent: f.feePercent.toFixed(2),
          firstSettlementDays: f.firstSettlementDays,
          intervalDays: f.intervalDays,
          validFrom: f.validFrom.toISOString(),
          created: { at: f.createdAt.toISOString(), userId: f.createdBy, name: user.get(f.createdBy) ?? '' },
        });
      }
      const a = account.get(r.settlementAccountId)!;
      return {
        id: r.id,
        name: r.name,
        settlementAccount: { id: a.id, name: a.name, legalEntityName: entity.get(a.legalEntityId) ?? '' },
        status: r.status as ActiveStatus,
        feeRules: rules,
        version: r.version,
      };
    });
  }

  async listAcquirers(): Promise<CardAcquirerList> {
    return this.db.run(async (tx) => ({ items: await this.toAcquirers(tx) }));
  }

  async getAcquirer(id: string): Promise<CardAcquirer> {
    const [row] = await this.db.run((tx) => this.toAcquirers(tx, [id]));
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  private async assertSettlementAccount(tx: TenantTransactionClient, id: string): Promise<void> {
    const account = await tx.financeAccount.findUnique({ where: { id }, select: { kind: true, status: true } });
    if (!account || account.kind !== 'bank' || account.status !== 'active') {
      throw fieldError('settlementAccountId', 'Selecione uma conta bancária ativa');
    }
  }

  async createAcquirer(auth: RequestAuth, client: ClientInfo, input: CardAcquirerCreateInput): Promise<CardAcquirer> {
    return this.db.run(async (tx) => {
      await this.assertSettlementAccount(tx, input.settlementAccountId);
      let id: string;
      try {
        ({ id } = await tx.cardAcquirer.create({
          data: {
            tenantId: auth.session.tenantId,
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            settlementAccountId: input.settlementAccountId,
            createdBy: auth.user.id,
            updatedBy: auth.user.id,
          },
          select: { id: true },
        }));
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('finance.name_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'finance.acquirer_created',
          entityType: 'card_acquirer',
          entityId: id,
          entityLabel: input.name,
          changes: { name: input.name, settlementAccountId: input.settlementAccountId },
        },
        tx,
      );
      return (await this.toAcquirers(tx, [id]))[0]!;
    });
  }

  async updateAcquirer(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CardAcquirerUpdateInput,
  ): Promise<CardAcquirer> {
    return this.db.run(async (tx) => {
      // Trava antes de conferir a versão (revisão da 4a, D8): duas edições da mesma versão não passam juntas.
      await tx.$queryRaw`SELECT id FROM card_acquirers WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.cardAcquirer.findUnique({ where: { id } });
      if (!current) throw new ProblemException('resource.not_found');
      assertVersion(current, input.version);
      await this.assertSettlementAccount(tx, input.settlementAccountId);
      try {
        await tx.cardAcquirer.update({
          where: { id },
          data: {
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            settlementAccountId: input.settlementAccountId,
            version: { increment: 1 },
            updatedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('finance.name_duplicate');
        throw error;
      }
      const changes = diffFields(
        { name: current.name, settlementAccountId: current.settlementAccountId },
        { name: input.name, settlementAccountId: input.settlementAccountId },
      );
      if (changes) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'finance.acquirer_updated',
            entityType: 'card_acquirer',
            entityId: id,
            entityLabel: input.name,
            changes,
          },
          tx,
        );
      }
      return (await this.toAcquirers(tx, [id]))[0]!;
    });
  }

  async setAcquirerStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<CardAcquirer> {
    return this.db.run(async (tx) => {
      // Trava antes de conferir a versão (revisão da 4a, D8): duas edições da mesma versão não passam juntas.
      await tx.$queryRaw`SELECT id FROM card_acquirers WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.cardAcquirer.findUnique({ where: { id } });
      if (!current) throw new ProblemException('resource.not_found');
      assertVersion(current, version);
      await tx.cardAcquirer.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'inactive' ? 'finance.acquirer_deactivated' : 'finance.acquirer_reactivated',
          entityType: 'card_acquirer',
          entityId: id,
          entityLabel: current.name,
        },
        tx,
      );
      return (await this.toAcquirers(tx, [id]))[0]!;
    });
  }

  /** Regra nova por inclusão (a anterior fica no histórico); vigência a partir de agora ou depois. */
  async createFeeRule(
    auth: RequestAuth,
    client: ClientInfo,
    acquirerId: string,
    input: CardFeeRuleCreateInput,
  ): Promise<CardAcquirer> {
    const now = this.clock.now();
    const validFrom = input.validFrom ? new Date(input.validFrom) : now;
    if (validFrom.getTime() < now.getTime() - 60_000) {
      throw fieldError('validFrom', 'A vigência começa agora ou depois (nunca retroativa)');
    }
    return this.db.run(async (tx) => {
      const acquirer = await tx.cardAcquirer.findUnique({
        where: { id: acquirerId },
        select: { id: true, name: true },
      });
      if (!acquirer) throw new ProblemException('resource.not_found');
      // Faixas da mesma vigência e do mesmo modo não se sobrepõem.
      const sameStart = await tx.cardFeeRule.findMany({
        where: { acquirerId, mode: input.mode, validFrom },
        select: { installmentsFrom: true, installmentsTo: true },
      });
      if (
        sameStart.some((r) => r.installmentsFrom <= input.installmentsTo && input.installmentsFrom <= r.installmentsTo)
      ) {
        throw fieldError('installmentsFrom', 'Já há uma regra deste modo para estas parcelas com a mesma vigência');
      }
      try {
        await tx.cardFeeRule.create({
          data: {
            tenantId: auth.session.tenantId,
            acquirerId,
            mode: input.mode,
            installmentsFrom: input.installmentsFrom,
            installmentsTo: input.installmentsTo,
            feePercent: input.feePercent,
            firstSettlementDays: input.firstSettlementDays,
            intervalDays: input.intervalDays,
            validFrom,
            createdBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw fieldError('installmentsFrom', 'Já há uma regra deste modo para estas parcelas com a mesma vigência');
        }
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'finance.fee_rule_created',
          entityType: 'card_acquirer',
          entityId: acquirerId,
          entityLabel: acquirer.name,
          changes: { acquirerId, ...input, validFrom: validFrom.toISOString() },
        },
        tx,
      );
      return (await this.toAcquirers(tx, [acquirerId]))[0]!;
    });
  }

  // ---------------------------------------------------------------- categorias (2.1.18)

  private async toCategories(
    tx: TenantTransactionClient,
    where: Prisma.FinanceCategoryWhereInput,
  ): Promise<FinanceCategory[]> {
    const rows = await tx.financeCategory.findMany({
      where,
      include: { parent: { select: { name: true } } },
      orderBy: [{ direction: 'asc' }, { nameKey: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      direction: r.direction as FinanceCategoryDirection,
      name: r.name,
      parentId: r.parentId,
      parentName: r.parent?.name ?? null,
      systemKey: r.systemKey,
      status: r.status as ActiveStatus,
      version: r.version,
    }));
  }

  async listCategories(query: FinanceCategoryListQuery): Promise<FinanceCategoryList> {
    return this.db.run(async (tx) => ({
      items: await this.toCategories(tx, {
        ...(query.direction ? { direction: query.direction } : {}),
        ...(query.status ? { status: query.status } : {}),
      }),
    }));
  }

  async getCategory(id: string): Promise<FinanceCategory> {
    const [row] = await this.db.run((tx) => this.toCategories(tx, { id }));
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  async createCategory(
    auth: RequestAuth,
    client: ClientInfo,
    input: FinanceCategoryCreateInput,
  ): Promise<FinanceCategory> {
    return this.db.run(async (tx) => {
      let id: string;
      try {
        ({ id } = await tx.financeCategory.create({
          data: {
            tenantId: auth.session.tenantId,
            direction: input.direction,
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            parentId: input.parentId,
            createdBy: auth.user.id,
            updatedBy: auth.user.id,
          },
          select: { id: true },
        }));
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('finance.name_duplicate');
        if (databaseCodeOf(error) === 'finance_category_parent') {
          throw fieldError('parentId', 'A categoria-mãe é de primeiro nível e do mesmo tipo');
        }
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'finance.category_created',
          entityType: 'finance_category',
          entityId: id,
          entityLabel: input.name,
          changes: { direction: input.direction, name: input.name, parentId: input.parentId },
        },
        tx,
      );
      return (await this.toCategories(tx, { id }))[0]!;
    });
  }

  async updateCategory(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceCategoryUpdateInput,
  ): Promise<FinanceCategory> {
    return this.db.run(async (tx) => {
      // Trava antes de conferir a versão (revisão da 4a, D8): duas edições da mesma versão não passam juntas.
      await tx.$queryRaw`SELECT id FROM finance_categories WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.financeCategory.findUnique({ where: { id } });
      if (!current) throw new ProblemException('resource.not_found');
      if (current.systemKey) throw new ProblemException('finance.category_system');
      assertVersion(current, input.version);
      try {
        await tx.financeCategory.update({
          where: { id },
          data: {
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            version: { increment: 1 },
            updatedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('finance.name_duplicate');
        throw error;
      }
      const changes = diffFields({ name: current.name }, { name: input.name });
      if (changes) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'finance.category_updated',
            entityType: 'finance_category',
            entityId: id,
            entityLabel: input.name,
            changes,
          },
          tx,
        );
      }
      return (await this.toCategories(tx, { id }))[0]!;
    });
  }

  async setCategoryStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<FinanceCategory> {
    return this.db.run(async (tx) => {
      // Trava antes de conferir a versão (revisão da 4a, D8): duas edições da mesma versão não passam juntas.
      await tx.$queryRaw`SELECT id FROM finance_categories WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.financeCategory.findUnique({ where: { id } });
      if (!current) throw new ProblemException('resource.not_found');
      if (current.systemKey) throw new ProblemException('finance.category_system');
      assertVersion(current, version);
      await tx.financeCategory.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'inactive' ? 'finance.category_deactivated' : 'finance.category_reactivated',
          entityType: 'finance_category',
          entityId: id,
          entityLabel: current.name,
        },
        tx,
      );
      return (await this.toCategories(tx, { id }))[0]!;
    });
  }
}
