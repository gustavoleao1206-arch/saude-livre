import { Injectable } from '@nestjs/common';
import {
  addDays,
  type CompanyContract,
  type CompanyContractCreateRequestSchema,
  type CompanyContractListItem,
  type CompanyContractListQueryParsed,
  type CompanyContractModality,
  type CompanyContractPage,
  type CompanyContractPriceInput,
  type CompanyContractSearchRequestParsed,
  type CompanyContractStatus,
  type CompanyContractUpdateRequestSchema,
  CONTRACT_EXPIRING_DAYS,
  CONTRACT_WITHHOLDING_TAXES,
  type ContractAmendment,
  type ContractKind,
  type ContractParty,
  type ContractPaymentMethod,
  type ContractPriceKind,
  type ContractPriceOrigin,
  type ContractRenewal,
  type ContractTermEvent,
  contractDeadlines,
  contractPriceFor,
  contractValidity,
  type ContractValidityFilter,
  type ContractWithholdingRates,
  type ContractWithholdingUpdateRequestSchema,
  IMPORT_FIELD_KEYS,
  type ImportFieldKey,
  MAX_CONTRACT_NOTICE_DAYS,
  normalizeCnpj,
  priceTableOn,
  type ProblemCode,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { escapeLike, ilike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from '../catalog/catalog.service.js';
import { unitsWith } from '../purchases/purchase-rules.js';
import { CNPJ_FRAGMENT, companyLabel } from './company-label.js';
import {
  dosesOf,
  dropDraftTable,
  packageCompositions,
  parsedToLine,
  type PriceLine,
  priceItemNames,
  priceTables,
  priceTableView,
  usableTables,
  writePriceTable,
} from './contract-prices.js';
import {
  CONTRACT_SELECT,
  type ContractRow,
  type ContractState,
  contractStates,
  deadlineInput,
  displayDay,
  isDraftAuthor,
  newEditors,
  payerOf,
} from './contract-state.js';
import {
  amendedUnits,
  amendmentChanges,
  type ContractValues,
  contractColumns,
  servedUnits,
  TERM_KEYS,
  termChangeView,
  termColumns,
  termInputValues,
  valuesOn,
} from './contract-values.js';
import { contractWithholdings } from './contract-withholdings.js';
import { groupBy } from './group-by.js';

export type CompanyContractCreateInput = z.output<typeof CompanyContractCreateRequestSchema>;
export type CompanyContractUpdateInput = z.output<typeof CompanyContractUpdateRequestSchema>;
export type ContractWithholdingUpdateInput = z.output<typeof ContractWithholdingUpdateRequestSchema>;

export const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const dateColumn = (value: string): Date => new Date(`${value}T00:00:00Z`);

/** Vendas que prendem o contrato (as do gatilho `company_contracts_guard`). */
export const CONTRACT_SALE_STATUSES = ['awaiting_approval', 'confirmed', 'cancelled'] as const;
/** As vendas do contrato: à empresa ou, no convênio, à pessoa. */
const salesOf = (contractId: string): Prisma.SaleWhereInput => ({
  OR: [{ contractId }, { agreementContractId: contractId }],
  status: { in: [...CONTRACT_SALE_STATUSES] },
});

/** Códigos dos gatilhos do banco → problemas da API (a corrida que passou da conferência do serviço). */
const DATABASE_PROBLEMS: Record<string, ProblemCode> = {
  contract_invalid_transition: 'contract.invalid_transition',
  contract_prices_required: 'contract.prices_required',
  contract_has_sales: 'contract.has_sales',
  company_inactive: 'company.inactive',
  contract_self_approval: 'contract.self_approval',
};

/** Termos de cobrança do pedido (o resto vem em `terms`). */
const REQUEST_KEYS = [
  'startsOn',
  'endsOn',
  'paymentTermDays',
  'installments',
  'lateFinePercent',
  'lateInterestPercent',
  'notes',
] as const satisfies readonly ImportFieldKey[];
/** Texto livre e nome de quem assina: a auditoria registra que mudou, sem o valor. */
const PRIVATE_KEYS = new Set<string>([
  'notes',
  'object',
  'representativeName',
  'representativeRole',
  'discountNotes',
  'terminationNotes',
  'beneficiaries',
  'eligibility',
]);

/** Percentual de entrada ("2", "2.5") no formato das respostas ("2.00"), para comparar. */
const percent = (v: string): string => Number(v).toFixed(2);

export const todayIn = (timezone: string, now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now)
    .slice(0, 10);

interface PriceKey {
  readonly itemKind: string;
  readonly itemId: string;
}
const priceKey = (p: PriceKey): string => `${p.itemKind}:${p.itemId}`;

export interface NewPriceTable {
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly origin: ContractPriceOrigin;
  readonly lines: readonly PriceLine[];
}
/** O contrato a criar, em rascunho: do cadastro manual ou da importação. */
export interface ContractDraft {
  readonly companyId: string;
  readonly unitId: string;
  /** As demais unidades atendidas. */
  readonly unitIds: readonly string[];
  readonly modality: string;
  readonly values: ContractValues;
  readonly parties?: readonly ContractParty[];
  /** A lista simples do cadastro manual (vacina e serviço, para todas as unidades). */
  readonly manualPrices?: readonly CompanyContractPriceInput[];
  readonly table?: NewPriceTable;
}

/**
 * Contratos de empresa (M05 2.4.9, Etapa 4b; ADR-0067). Ler com `companies.read` numa das unidades atendidas (ou de
 * rede); gerir com `companies.manage` de rede. Situações e regras também no banco (`company_contracts_guard`); o serviço
 * confere antes, para responder com o problema certo.
 */
@Injectable()
export class CompanyContractsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  readable(auth: RequestAuth): string[] {
    return unitsWith(auth.grants, auth.units, 'companies.read');
  }

  /** O contrato aparece para quem lê empresas em qualquer unidade atendida. */
  visibleTo(tx: TenantTransactionClient, auth: RequestAuth): Promise<Prisma.CompanyContractWhereInput> {
    return this.servedBy(tx, auth, this.readable(auth));
  }

  /** Contratos que atendem alguma das unidades. */
  async servedBy(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitIds: readonly string[],
  ): Promise<Prisma.CompanyContractWhereInput> {
    const unitId = { in: [...unitIds] };
    const rows = await tx.companyContractUnit.findMany({
      where: { unitId },
      select: { contractId: true, unitId: true },
    });
    const amendments = groupBy(
      (
        await tx.companyContractAmendment.findMany({
          where: { contractId: { in: rows.map((r) => r.contractId) }, status: 'approved' },
          select: { contractId: true, sequence: true, status: true, effectiveOn: true, changes: true },
        })
      ).map((a) => ({
        ...a,
        effectiveOn: a.effectiveOn.toISOString().slice(0, 10),
        changes: amendmentChanges(a.changes),
      })),
      (a) => a.contractId,
    );
    // A unidade que um aditivo tirou deixa de ver o contrato na data dele; a que ele incluiu já vê.
    const served = rows.filter((r) => {
      const list = amendments.get(r.contractId) ?? [];
      const latest = amendedUnits(list);
      if (latest === null || latest.split(',').includes(r.unitId)) return true;
      return valuesOn({}, list, this.today(auth, r.unitId)).unitIds?.split(',').includes(r.unitId) ?? false;
    });
    return { OR: [{ unitId }, { id: { in: served.map((s) => s.contractId) } }] };
  }

  /** O dia na unidade; sem ela, o da primeira unidade que a pessoa lê. */
  today(auth: RequestAuth, unitId?: string): string {
    const unit = auth.units.find((u) => u.id === unitId) ?? auth.units[0];
    return todayIn(unit?.timezone ?? 'America/Sao_Paulo', this.clock.now());
  }

  states(tx: TenantTransactionClient, auth: RequestAuth, rows: readonly ContractRow[]) {
    return contractStates(tx, rows, (unitId) => this.today(auth, unitId));
  }

  /** O filtro de vigência, com o contrato ativo. O dia é um só para a lista inteira. */
  validityWhere(filter: ContractValidityFilter, today: string): Prisma.CompanyContractWhereInput {
    const day = dateColumn(today);
    const started = { status: 'active', startsOn: { lte: day } };
    switch (filter) {
      case 'in_force':
        return { ...started, OR: [{ endsOn: null }, { endsOn: { gte: day } }] };
      case 'expiring':
        return { ...started, endsOn: { gte: day, lte: dateColumn(addDays(today, CONTRACT_EXPIRING_DAYS)) } };
      case 'starts_later':
        return { status: 'active', startsOn: { gt: day } };
      case 'expired':
        return { status: 'active', endsOn: { lt: day } };
    }
  }

  // ---------------------------------------------------------------- visão

  private async views(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    rows: readonly ContractRow[],
    states: ReadonlyMap<string, ContractState>,
  ): Promise<CompanyContractListItem[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const status = { in: [...CONTRACT_SALE_STATUSES] };
    const [companies, units, sales, agreements] = await Promise.all([
      tx.clientCompany.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.companyId))] } },
        select: { id: true, cnpj: true, corporateName: true, tradeName: true },
      }),
      tx.unit.findMany({
        where: { id: { in: [...new Set([...states.values()].flatMap((s) => s.unitIds))] } },
        select: { id: true, name: true },
      }),
      tx.sale.groupBy({ by: ['contractId'], where: { contractId: { in: ids }, status }, _count: { _all: true } }),
      tx.sale.groupBy({
        by: ['agreementContractId'],
        where: { agreementContractId: { in: ids }, status },
        _count: { _all: true },
      }),
    ]);
    const company = new Map(companies.map((c) => [c.id, c]));
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const salesCount = new Map([
      ...sales.map((s) => [s.contractId, s._count._all] as const),
      ...agreements.map((s) => [s.agreementContractId, s._count._all] as const),
    ]);
    return rows.map((row) => {
      const state = states.get(row.id)!;
      const { values } = state;
      const c = company.get(row.companyId);
      const contractStatus = row.status as CompanyContractStatus;
      const period = { status: contractStatus, startsOn: values.startsOn!, endsOn: values.endsOn ?? null };
      const validity = contractValidity(period, this.today(auth, row.unitId));
      return {
        id: row.id,
        number: row.number,
        company: {
          id: row.companyId,
          cnpj: c?.cnpj ?? '',
          corporateName: c?.corporateName ?? '',
          tradeName: c?.tradeName ?? null,
        },
        unitId: row.unitId,
        unitName: unitName.get(row.unitId) ?? '',
        ...period,
        inForce: validity === 'in_force',
        validity,
        units: state.unitIds.map((id) => ({ id, name: unitName.get(id) ?? '' })),
        externalNumber: values.externalNumber ?? null,
        payer: payerOf(state),
        paymentTermDays: Number(values.paymentTermDays),
        installments: Number(values.installments),
        lateFinePercent: values.lateFinePercent!,
        lateInterestPercent: values.lateInterestPercent!,
        modality: row.modality as CompanyContractModality,
        salesCount: salesCount.get(row.id) ?? 0,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  async detail(tx: TenantTransactionClient, auth: RequestAuth, row: ContractRow): Promise<CompanyContract> {
    const states = await this.states(tx, auth, [row]);
    const state = states.get(row.id)!;
    const [item] = await this.views(tx, auth, [row], states);
    const tables = (await priceTables(tx, [row])).get(row.id) ?? [];
    const withholding = (await contractWithholdings(tx, [row.id])).get(row.id);
    const { values, amendments } = state;
    const userIds = [
      row.createdBy,
      row.activatedBy,
      row.endedBy,
      row.cancelledBy,
      withholding?.recordedBy,
      values.responsibleUserId,
      ...tables.flatMap((t) => [t.createdBy, t.approvedBy]),
      ...amendments.flatMap((a) => [
        a.createdBy,
        a.approvedBy,
        a.rejectedBy,
        ...a.changes.terms.filter((t) => t.key === 'responsibleUserId').flatMap((t) => [t.before, t.after]),
      ]),
    ].filter((u): u is string => !!u);
    const [users, units, itemName] = await Promise.all([
      tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
      tx.unit.findMany({ select: { id: true, name: true } }),
      priceItemNames(tx, [...tables.flatMap((t) => t.items), ...amendments.flatMap((a) => a.changes.prices)]),
    ]);
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const names = Object.fromEntries([...userName, ...unitName]);
    const stamp = (at: Date | null, by: string | null) =>
      at ? { at: at.toISOString(), userId: by, name: by ? (userName.get(by) ?? '') : '' } : null;
    const reasonStamp = (at: Date | null, by: string | null, reason: string | null) => {
      const s = stamp(at, by);
      return s ? { ...s, reason: reason ?? '' } : null;
    };
    const today = this.today(auth, row.unitId);
    const current = priceTableOn(usableTables(tables, row.status), displayDay(state, today));
    const manages = networkPermissions(auth.grants).includes('companies.manage');
    const readable = new Set(this.readable(auth));
    const visible = (unitId: string) => manages || readable.has(unitId);
    const responsible = values.responsibleUserId;
    return {
      ...item!,
      notes: values.notes ?? null,
      prices: this.simplePrices(
        (current?.items ?? []).filter((l) => l.unitId === null || visible(l.unitId)),
        row.unitId,
      )
        .map((p) => ({ ...p, itemName: itemName.get(p.itemId) ?? '' }))
        .sort((a, b) => a.itemKind.localeCompare(b.itemKind) || a.itemName.localeCompare(b.itemName, 'pt-BR')),
      terms: {
        externalNumber: values.externalNumber ?? null,
        kind: values.kind as ContractKind,
        object: values.object ?? null,
        signedOn: values.signedOn ?? null,
        indefinite: values.indefinite === 'true',
        representativeName: values.representativeName ?? null,
        representativeRole: values.representativeRole ?? null,
        parties: (state.terms?.parties ?? []) as unknown as ContractParty[],
        payer: payerOf(state),
        receivingUnitId: values.receivingUnitId ?? null,
        receivingUnitName: values.receivingUnitId ? (unitName.get(values.receivingUnitId) ?? '') : null,
        paymentMethod: (values.paymentMethod ?? null) as ContractPaymentMethod | null,
        paymentTermEvent: (values.paymentTermEvent ?? null) as ContractTermEvent | null,
        discountNotes: values.discountNotes ?? null,
        adjustmentIndex: values.adjustmentIndex ?? null,
        adjustmentMonths: values.adjustmentMonths ? Number(values.adjustmentMonths) : null,
        nextAdjustmentOn: values.nextAdjustmentOn ?? null,
        renewal: (values.renewal ?? null) as ContractRenewal | null,
        renewalNoticeDays: values.renewalNoticeDays ? Number(values.renewalNoticeDays) : null,
        renewalNeedsPriceTable: values.renewalNeedsPriceTable === 'true',
        terminationNoticeDays: values.terminationNoticeDays ? Number(values.terminationNoticeDays) : null,
        terminationNotes: values.terminationNotes ?? null,
        beneficiaries: values.beneficiaries ?? null,
        eligibility: values.eligibility ?? null,
        responsible: responsible ? { userId: responsible, name: userName.get(responsible) ?? '' } : null,
      },
      priceTables: tables
        .filter((t) => !t.amendmentId || amendments.some((a) => a.id === t.amendmentId && a.status !== 'rejected'))
        .map((t) => priceTableView(t, t.sequence === current?.sequence, itemName, unitName, userName, visible)),
      amendments: amendments.map((a): ContractAmendment => ({
        id: a.id,
        sequence: a.sequence,
        externalNumber: a.externalNumber,
        signedOn: a.signedOn,
        effectiveOn: a.effectiveOn,
        status: a.status,
        terms: a.changes.terms.map((t) => termChangeView(t, names)),
        prices: a.changes.prices
          .filter((p) => p.unitId === null || visible(p.unitId))
          .map((p) => ({
            change: p.change,
            itemKind: p.itemKind as ContractPriceKind,
            itemId: p.itemId,
            itemName: itemName.get(p.itemId) ?? '',
            unitName: p.unitId ? (unitName.get(p.unitId) ?? '') : null,
            before: p.before,
            after: p.after,
          })),
        keptPrices: a.changes.keptPrices,
        created: stamp(a.createdAt, a.createdBy)!,
        approved: stamp(a.approvedAt, a.approvedBy),
        rejected: reasonStamp(a.rejectedAt, a.rejectedBy, a.rejectReason),
        canApprove: manages && a.status === 'pending' && row.status === 'active' && a.createdBy !== auth.user.id,
      })),
      deadlines: contractDeadlines(deadlineInput(state), today),
      withholding: withholding
        ? {
            sphere: withholding.sphere,
            onSite: withholding.onSite,
            rates: withholding.rates,
            reason: withholding.reason,
            recorded: stamp(withholding.recordedAt, withholding.recordedBy)!,
          }
        : null,
      created: stamp(row.createdAt, row.createdBy)!,
      activationNeedsOther: row.status === 'draft' && isDraftAuthor(row, auth.user.id),
      activated: stamp(row.activatedAt, row.activatedBy),
      ended: reasonStamp(row.endedAt, row.endedBy, row.endReason),
      cancelled: reasonStamp(row.cancelledAt, row.cancelledBy, row.cancelReason),
    };
  }

  /** `prices`, da tela anterior: vacina e serviço avulsos, com o preço da unidade responsável quando há um só dela. */
  private simplePrices(lines: readonly PriceLine[], unitId: string) {
    const seen = new Set<string>();
    return lines.flatMap((line) => {
      if (line.itemKind === 'package' || seen.has(priceKey(line))) return [];
      seen.add(priceKey(line));
      const own = contractPriceFor(lines, line, unitId);
      return own ? [{ itemKind: line.itemKind, itemId: line.itemId, price: own.price }] : [];
    });
  }

  // ---------------------------------------------------------------- leitura

  /** Lista (`GET`) e busca (`POST …/search`): o texto fica fora da URL. */
  async list(
    auth: RequestAuth,
    query: CompanyContractListQueryParsed & Partial<Pick<CompanyContractSearchRequestParsed, 'q' | 'validity'>>,
  ): Promise<CompanyContractPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('company_contracts', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.CompanyContractWhereInput[] = [await this.visibleTo(tx, auth)];
      if (query.unitId) filters.push(await this.servedBy(tx, auth, [query.unitId]));
      if (query.companyId) filters.push({ companyId: query.companyId });
      if (query.status) filters.push({ status: query.status });
      if (query.validity) filters.push(this.validityWhere(query.validity, this.today(auth, query.unitId)));
      if (query.q) filters.push(await this.searchWhere(tx, query.q));
      if (after) filters.push({ number: { lt: Number(after.name) } });
      const rows = await tx.companyContract.findMany({
        where: { AND: filters },
        select: CONTRACT_SELECT,
        orderBy: { number: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('company_contracts', owner, { name: String(last.number), id: last.id }),
      );
      const states = await this.states(tx, auth, page.items);
      return { items: await this.views(tx, auth, page.items, states), nextCursor: page.nextCursor };
    });
  }

  /** Empresa (nome ou CNPJ, com ou sem máscara), número do sistema ("12", "nº 12") ou número escrito no contrato. */
  private async searchWhere(tx: TenantTransactionClient, q: string): Promise<Prisma.CompanyContractWhereInput> {
    const cnpj = normalizeCnpj(q);
    const number = /^(?:n[ºo°.]*\s*)?(\d{1,9})$/i.exec(q.trim())?.[1];
    const [companies, terms] = await Promise.all([
      tx.clientCompany.findMany({
        where: {
          OR: [
            { corporateName: ilike(q) },
            { tradeName: ilike(q) },
            ...(CNPJ_FRAGMENT.test(cnpj) ? [{ cnpj: { contains: escapeLike(cnpj) } }] : []),
          ],
        },
        select: { id: true },
      }),
      tx.companyContractTerms.findMany({ where: { externalNumber: ilike(q) }, select: { contractId: true } }),
    ]);
    return {
      OR: [
        { companyId: { in: companies.map((c) => c.id) } },
        { id: { in: terms.map((t) => t.contractId) } },
        ...(number ? [{ number: Number(number) }] : []),
      ],
    };
  }

  /** Contrato fora das unidades com `companies.read` responde como inexistente (não revela a outra unidade). */
  async get(auth: RequestAuth, id: string): Promise<CompanyContract> {
    return this.db.run(async (tx) => this.detail(tx, auth, await this.readRow(tx, auth, id)));
  }

  async readRow(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<ContractRow> {
    const row = await tx.companyContract.findFirst({
      where: { AND: [{ id }, await this.visibleTo(tx, auth)] },
      select: CONTRACT_SELECT,
    });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  // ---------------------------------------------------------------- retenção na fonte

  /** ADR-0057 §4: cada mudança é uma linha nova; vale em rascunho e em contrato ativo, daqui para a frente. */
  async updateWithholding(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ContractWithholdingUpdateInput,
  ): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, id);
      if (row.status !== 'draft' && row.status !== 'active') {
        throw new ProblemException('contract.invalid_transition', {
          detail: 'Contrato encerrado ou cancelado não muda a retenção.',
        });
      }
      const rates = Object.fromEntries(
        CONTRACT_WITHHOLDING_TAXES.map((tax) => [tax, percent(input.rates[tax])]),
      ) as ContractWithholdingRates;
      const current = (await contractWithholdings(tx, [id])).get(id);
      const picked = { sphere: input.sphere, onSite: input.onSite, rates, reason: input.reason };
      const before = current && {
        sphere: current.sphere,
        onSite: current.onSite,
        rates: current.rates,
        reason: current.reason,
      };
      if (JSON.stringify(before) === JSON.stringify(picked)) throw noChanges();
      await tx.companyContractWithholding.create({
        data: {
          tenantId: auth.session.tenantId,
          contractId: id,
          sphere: input.sphere,
          onSite: input.onSite,
          ...rates,
          reason: input.reason,
          recordedBy: auth.user.id,
        },
      });
      const company = await tx.clientCompany.findUniqueOrThrow({
        where: { id: row.companyId },
        select: { cnpj: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          unitName: null,
          action: 'company_contract.withholding_updated',
          entityType: 'company_contract',
          entityId: row.id,
          entityLabel: this.label(row, company.cnpj),
          changes: { ...(before ? { before } : {}), after: picked },
        },
        tx,
      );
      return this.detail(tx, auth, row);
    });
  }

  // ---------------------------------------------------------------- escrita

  /** Unidade responsável: uma da sessão (rede: todas), ativa. */
  private async assertUnits(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitIds: readonly string[],
    path: string,
  ): Promise<void> {
    const ids = [...new Set(unitIds)];
    if (ids.length === 0) return;
    if (!ids.every((id) => auth.units.some((u) => u.id === id)))
      throw fieldError(path, 'Selecione uma unidade da rede');
    const active = await tx.unit.count({ where: { id: { in: ids }, status: 'active' } });
    if (active !== ids.length) throw fieldError(path, 'Selecione uma unidade ativa');
  }

  /** Itens do contrato: vacinas, serviços e pacotes ativos do cadastro. */
  private async assertItems(tx: TenantTransactionClient, prices: readonly PriceKey[], path: string): Promise<void> {
    const of = (kind: string) => ({
      where: { id: { in: prices.filter((p) => p.itemKind === kind).map((p) => p.itemId) }, status: 'active' },
      select: { id: true } as const,
    });
    const [vaccines, services, packages] = await Promise.all([
      tx.vaccine.findMany(of('vaccine')),
      tx.saleService.findMany(of('service')),
      tx.vaccinePackage.findMany(of('package')),
    ]);
    const ok = new Set([
      ...vaccines.map((v) => `vaccine:${v.id}`),
      ...services.map((s) => `service:${s.id}`),
      ...packages.map((p) => `package:${p.id}`),
    ]);
    const index = prices.findIndex((p) => !ok.has(priceKey(p)));
    if (index >= 0) throw fieldError(`${path}.${index}.itemId`, 'Selecione uma vacina, um serviço ou um pacote ativo');
  }

  /**
   * As linhas da tabela, conferidas: item ativo, unidade atendida e a quantidade do pacote igual à da composição (sem
   * quantidade informada, vale a do pacote).
   */
  async checkedLines(
    tx: TenantTransactionClient,
    lines: readonly PriceLine[],
    unitIds: readonly string[],
    path = 'priceItems',
  ): Promise<PriceLine[]> {
    this.assertLineUnits(lines, unitIds, path);
    await this.assertItems(tx, lines, path);
    const packages = await packageCompositions(
      tx,
      lines.filter((l) => l.itemKind === 'package').map((l) => l.itemId),
    );
    return lines.map((line, i) => {
      if (line.itemKind !== 'package') return line;
      const doses = dosesOf(packages.get(line.itemId));
      if (line.quantity !== 1 && line.quantity !== doses)
        throw fieldError(
          `${path}.${i}.quantity`,
          `O pacote do cadastro tem ${doses} dose(s), e a tabela fala em ${line.quantity}`,
        );
      return { ...line, quantity: doses || line.quantity };
    });
  }

  private assertLineUnits(lines: readonly PriceLine[], unitIds: readonly string[], path: string): void {
    const wrong = lines.findIndex((l) => l.unitId !== null && !unitIds.includes(l.unitId));
    if (wrong >= 0) throw fieldError(`${path}.${wrong}.unitId`, 'O contrato não atende esta unidade');
  }

  /** O que se confere nos termos, venham da tela, da importação ou do aditivo. */
  async assertTerms(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    next: ContractValues,
    changed: (key: ImportFieldKey) => boolean,
  ): Promise<void> {
    if (next.endsOn && next.startsOn && next.endsOn < next.startsOn)
      throw fieldError('endsOn', 'O fim da vigência deve ser igual ou posterior ao início');
    if (next.endsOn && next.indefinite === 'true')
      throw fieldError('endsOn', 'O contrato por prazo indeterminado não tem data de fim');
    for (const key of ['renewalNoticeDays', 'terminationNoticeDays'] as const)
      if (next[key] && Number(next[key]) > MAX_CONTRACT_NOTICE_DAYS)
        throw fieldError(`terms.${key}`, `De 0 a ${MAX_CONTRACT_NOTICE_DAYS} dias`);
    if (next.receivingUnitId && changed('receivingUnitId'))
      await this.assertUnits(tx, auth, [next.receivingUnitId], 'terms.receivingUnitId');
    if (next.responsibleUserId && changed('responsibleUserId'))
      await this.assertResponsible(tx, next.responsibleUserId);
  }

  /** Quem recebe os avisos precisa abrir a ficha: pessoa ativa, com a leitura de empresas. */
  async mayFollow(tx: TenantTransactionClient, userId: string): Promise<boolean> {
    const found = await tx.membership.findFirst({
      where: {
        userId,
        user: { status: 'active' },
        role: { permissions: { some: { permissionCode: 'companies.read' } } },
      },
      select: { id: true },
    });
    return found !== null;
  }

  private async assertResponsible(tx: TenantTransactionClient, userId: string): Promise<void> {
    if (!(await this.mayFollow(tx, userId)))
      throw fieldError('terms.responsibleUserId', 'Selecione uma pessoa ativa que acesse Empresas e contratos');
  }

  private async replacePrices(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    contractId: string,
    prices: readonly CompanyContractPriceInput[],
  ): Promise<void> {
    await tx.companyContractPrice.deleteMany({ where: { contractId } });
    if (prices.length === 0) return;
    await tx.companyContractPrice.createMany({
      data: prices.map((p) => ({
        tenantId: auth.session.tenantId,
        contractId,
        itemKind: p.itemKind,
        vaccineId: p.itemKind === 'vaccine' ? p.itemId : null,
        serviceId: p.itemKind === 'service' ? p.itemId : null,
        price: p.price,
        createdBy: auth.user.id,
      })),
    });
  }

  /** As unidades atendidas além da responsável. `keep`: a que sai continua até a data do aditivo. */
  async writeUnits(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    contractId: string,
    unitIds: readonly string[],
    keep = false,
  ): Promise<void> {
    if (!keep) await tx.companyContractUnit.deleteMany({ where: { contractId, unitId: { notIn: [...unitIds] } } });
    const has = await tx.companyContractUnit.findMany({ where: { contractId }, select: { unitId: true } });
    const missing = unitIds.filter((id) => !has.some((h) => h.unitId === id));
    if (missing.length === 0) return;
    await tx.companyContractUnit.createMany({
      data: missing.map((unitId) => ({
        tenantId: auth.session.tenantId,
        contractId,
        unitId,
        createdBy: auth.user.id,
      })),
    });
  }

  async writeTerms(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    contractId: string,
    values: ContractValues,
    parties?: readonly ContractParty[],
  ): Promise<void> {
    const data = {
      ...termColumns(values),
      ...(parties ? { parties: parties } : {}),
    } as Prisma.CompanyContractTermsUncheckedCreateInput;
    if (Object.keys(data).length === 0) return;
    const { tenantId } = auth.session;
    await tx.companyContractTerms.upsert({
      where: { tenantId_contractId: { tenantId, contractId } },
      create: { ...data, tenantId, contractId, createdBy: auth.user.id, updatedBy: auth.user.id },
      update: { ...data, updatedBy: auth.user.id },
    });
  }

  /** Rótulo na auditoria (decisão 32): o número do contrato e o CNPJ mascarado da empresa. */
  label(row: { number: number }, cnpj: string): string {
    return `Contrato nº ${row.number} · ${companyLabel(cnpj)}`;
  }

  async create(auth: RequestAuth, client: ClientInfo, input: CompanyContractCreateInput): Promise<CompanyContract> {
    const values: ContractValues = {
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      paymentTermDays: String(input.paymentTermDays),
      installments: String(input.installments),
      lateFinePercent: percent(input.lateFinePercent),
      lateInterestPercent: percent(input.lateInterestPercent),
      notes: input.notes,
      ...(input.terms ? termInputValues(input.terms) : {}),
    };
    return this.db.run(async (tx) => {
      const row = await this.createDraft(tx, auth, client, {
        companyId: input.companyId,
        unitId: input.unitId,
        unitIds: input.unitIds ?? [],
        modality: input.modality,
        values,
        ...(input.priceItems
          ? {
              table: {
                validFrom: input.startsOn,
                validTo: null,
                origin: 'manual' as const,
                lines: input.priceItems.map(parsedToLine),
              },
            }
          : { manualPrices: input.prices }),
      });
      return this.detail(tx, auth, row);
    });
  }

  /** Cria o rascunho na transação de quem chama: o cadastro manual ou a importação (empresa e contrato juntos). */
  async createDraft(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    draft: ContractDraft,
  ): Promise<ContractRow> {
    const company = await tx.clientCompany.findUnique({
      where: { id: draft.companyId },
      select: { id: true, status: true, cnpj: true },
    });
    if (!company) throw fieldError('companyId', 'Selecione uma empresa cadastrada');
    if (company.status !== 'active') throw new ProblemException('company.inactive');
    const units = servedUnits(draft.unitId, draft.unitIds);
    await this.assertUnits(tx, auth, [draft.unitId], 'unitId');
    await this.assertUnits(tx, auth, units, 'unitIds');
    await this.assertTerms(tx, auth, draft.values, () => true);
    const manual = draft.manualPrices ?? [];
    await this.assertItems(tx, manual, 'prices');
    const lines = draft.table ? await this.checkedLines(tx, draft.table.lines, units) : [];
    // Número por rede: trava consultiva + maior + 1 (a unicidade no banco é a rede de segurança).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:company-contract-number:${auth.session.tenantId}`}))`;
    const [numbering] = await tx.$queryRaw<{ next: number }[]>`
      SELECT (coalesce(max(number), 0) + 1)::int AS next FROM company_contracts`;
    const row = await tx.companyContract.create({
      data: {
        ...(contractColumns(draft.values) as Pick<
          Prisma.CompanyContractUncheckedCreateInput,
          'startsOn' | 'paymentTermDays'
        >),
        tenantId: auth.session.tenantId,
        number: numbering?.next ?? 1,
        companyId: draft.companyId,
        unitId: draft.unitId,
        modality: draft.modality,
        createdBy: auth.user.id,
        updatedBy: auth.user.id,
      },
      select: CONTRACT_SELECT,
    });
    await this.writeUnits(tx, auth, row.id, units.slice(1));
    await this.writeTerms(tx, auth, row.id, draft.values, draft.parties);
    await this.replacePrices(tx, auth, row.id, manual);
    if (draft.table && lines.length > 0) {
      await writePriceTable(
        tx,
        {
          tenantId: auth.session.tenantId,
          userId: auth.user.id,
          contractId: row.id,
          sequence: 1,
          validFrom: draft.table.validFrom,
          validTo: draft.table.validTo,
          origin: draft.table.origin,
        },
        lines,
      );
    }
    const informed = Object.fromEntries(
      Object.entries(draft.values).filter(([key, value]) => value !== null && !PRIVATE_KEYS.has(key)),
    );
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: row.unitId,
        unitName: null,
        action: 'company_contract.created',
        entityType: 'company_contract',
        entityId: row.id,
        entityLabel: this.label(row, company.cnpj),
        changes: {
          ...informed,
          unitId: row.unitId,
          modality: row.modality,
          companyId: row.companyId,
          ...(units.length > 1 ? { unitIds: units } : {}),
          prices: draft.table ? lines.map(({ itemKind, itemId, price }) => ({ itemKind, itemId, price })) : manual,
        },
      },
      tx,
    );
    return row;
  }

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CompanyContractUpdateInput,
  ): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, input.version);
      if (current.status !== 'draft') throw new ProblemException('contract.invalid_transition');
      const state = (await this.states(tx, auth, [current])).get(id)!;
      const asked: ContractValues = { ...(input.terms ? termInputValues(input.terms) : {}) };
      for (const key of REQUEST_KEYS) {
        const raw = input[key];
        if (raw === undefined) continue;
        asked[key] = raw === null ? null : key.endsWith('Percent') ? percent(String(raw)) : String(raw);
      }
      const unitId = input.unitId ?? current.unitId;
      const units = servedUnits(unitId, input.unitIds ?? state.unitIds.filter((u) => u !== current.unitId));
      asked.unitId = unitId;
      asked.unitIds = units.join(',');
      const changes: ContractValues = {};
      for (const key of IMPORT_FIELD_KEYS)
        if (asked[key] !== undefined && asked[key] !== (state.latest[key] ?? null)) changes[key] = asked[key];
      const next: ContractValues = { ...state.latest, ...changes };
      await this.assertTerms(tx, auth, next, (key) => key in changes);
      if (changes.unitId) await this.assertUnits(tx, auth, [unitId], 'unitId');
      if (changes.unitIds) await this.assertUnits(tx, auth, units, 'unitIds');
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const key of Object.keys(changes) as ImportFieldKey[]) {
        before[key] = state.latest[key] ?? null;
        after[key] = changes[key];
      }
      if (input.modality !== undefined && input.modality !== current.modality) {
        before.modality = current.modality;
        after.modality = input.modality;
      }
      const prices = await this.updateDraftPrices(tx, auth, state, next, units, input);
      if (prices) {
        before.prices = prices.before;
        after.prices = prices.after;
      }
      if (Object.keys(after).length === 0) throw noChanges();
      if (changes.unitIds) await this.writeUnits(tx, auth, id, units.slice(1));
      if (TERM_KEYS.some((key) => key in changes)) await this.writeTerms(tx, auth, id, changes);
      const row = await this.write(tx, id, {
        ...contractColumns(changes),
        unitId,
        ...(input.modality ? { modality: input.modality } : {}),
        editorIds: { push: newEditors(current, auth.user.id) },
        version: { increment: 1 },
        updatedBy: auth.user.id,
      });
      await this.record(tx, auth, client, row, 'company_contract.updated', { before, after });
      return this.detail(tx, auth, row);
    });
  }

  /**
   * Os preços do rascunho. `priceItems` troca a tabela inteira; `prices`, da tela anterior, troca só vacina e serviço de
   * todas as unidades e preserva pacote e preço por unidade. A tabela que valia desde o início acompanha o início novo.
   */
  private async updateDraftPrices(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    state: ContractState,
    next: ContractValues,
    units: readonly string[],
    input: CompanyContractUpdateInput,
  ): Promise<{ before: unknown; after: unknown } | null> {
    const { row } = state;
    const [table] = (await priceTables(tx, [row])).get(row.id) ?? [];
    const lines = table?.items ?? [];
    const versioned = table !== undefined && table.id !== null;
    const startsOn = next.startsOn!;
    const validFrom = versioned && table.validFrom !== state.latest.startsOn ? table.validFrom : startsOn;
    const summary = (list: readonly PriceLine[]) =>
      list.map(({ itemKind, itemId, unitId, price }) => ({ itemKind, itemId, ...(unitId ? { unitId } : {}), price }));
    const norm = (list: readonly PriceLine[]) =>
      list
        .map((l) =>
          JSON.stringify([l.itemKind, l.itemId, l.unitId, l.quantity, l.price, l.listPrice, l.discountPercent]),
        )
        .sort()
        .join('|');
    let wanted = lines;
    if (input.priceItems) {
      // Quem já veio do PDF continua apontando para a página dele.
      const known = new Map(lines.map((l) => [`${priceKey(l)}:${l.unitId ?? ''}`, l]));
      wanted = input.priceItems.map(parsedToLine).map((l) => {
        const old = known.get(`${priceKey(l)}:${l.unitId ?? ''}`);
        return { ...l, documentId: old?.documentId ?? null, documentPage: old?.documentPage ?? null };
      });
    } else if (input.prices) {
      if (!versioned) {
        await this.assertItems(tx, input.prices, 'prices');
        const same = (list: readonly { itemKind: string; itemId: string; price: string }[]) =>
          list
            .map((p) => `${priceKey(p)}=${percent(p.price)}`)
            .sort()
            .join('|');
        if (same(lines) === same(input.prices)) return null;
        await this.replacePrices(tx, auth, row.id, input.prices);
        return { before: summary(lines), after: input.prices };
      }
      const shown = new Map(this.simplePrices(lines, row.unitId).map((p) => [priceKey(p), p.price]));
      const asked = new Map(input.prices.map((p) => [priceKey(p), percent(p.price)]));
      const kept = lines.filter(
        (l) =>
          l.itemKind === 'package' ||
          (l.unitId !== null && l.unitId !== row.unitId) ||
          shown.get(priceKey(l)) === asked.get(priceKey(l)),
      );
      const added = input.prices
        .filter((p) => shown.get(priceKey(p)) !== asked.get(priceKey(p)))
        .map((p) =>
          parsedToLine({
            ...p,
            unitId: null,
            quantity: 1,
            listPrice: null,
            discountPercent: null,
            paymentMethod: null,
            description: null,
          }),
        );
      wanted = [...kept, ...added];
    }
    const pricesChanged = norm(wanted) !== norm(lines);
    if (!pricesChanged && (!versioned || validFrom === table.validFrom)) {
      // A unidade que saiu não pode deixar preço para trás.
      if (versioned) this.assertLineUnits(wanted, units, 'priceItems');
      return null;
    }
    const checked = await this.checkedLines(tx, wanted, units, input.prices ? 'prices' : 'priceItems');
    const validTo = versioned ? table.validTo : null;
    if (validTo !== null && validTo < validFrom)
      throw fieldError('startsOn', 'A tabela de preços termina antes do novo início. Confira a validade dela');
    await dropDraftTable(tx, row.id);
    await tx.companyContractPrice.deleteMany({ where: { contractId: row.id } });
    if (checked.length > 0)
      await writePriceTable(
        tx,
        {
          tenantId: auth.session.tenantId,
          userId: auth.user.id,
          contractId: row.id,
          sequence: versioned ? table.sequence : 1,
          validFrom,
          validTo,
          origin: versioned ? table.origin : 'manual',
        },
        checked,
      );
    return pricesChanged ? { before: summary(lines), after: summary(checked) } : null;
  }

  /**
   * Rascunho → ativo, por quem não lançou nem alterou: ao menos um preço e a empresa ativa (também no gatilho). A tabela
   * de preços é aprovada junto.
   */
  async activate(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      if (current.status !== 'draft') throw new ProblemException('contract.invalid_transition');
      const tables = (await priceTables(tx, [current])).get(id) ?? [];
      if (!tables.some((t) => t.items.length > 0)) throw new ProblemException('contract.prices_required');
      const company = await tx.clientCompany.findUnique({ where: { id: current.companyId }, select: { status: true } });
      if (company?.status !== 'active') throw new ProblemException('company.inactive');
      if (isDraftAuthor(current, auth.user.id))
        throw new ProblemException('contract.self_approval', {
          detail: 'Quem lançou ou alterou o contrato não pode ativar. Peça a outra pessoa que cuida das empresas.',
        });
      const now = this.clock.now();
      const row = await this.write(tx, id, {
        status: 'active',
        activatedAt: now,
        activatedBy: auth.user.id,
        version: { increment: 1 },
        updatedBy: auth.user.id,
      });
      await tx.companyContractPriceTable.updateMany({
        where: { contractId: id, status: 'draft', amendmentId: null },
        data: { status: 'approved', approvedAt: now, approvedBy: auth.user.id },
      });
      await this.record(tx, auth, client, row, 'company_contract.activated', null);
      return this.detail(tx, auth, row);
    });
  }

  /** Ativo → encerrado: as doses já vendidas continuam valendo até o fim da vigência (decisões 8 e 15). */
  async end(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    reason: string,
  ): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      if (current.status !== 'active') throw new ProblemException('contract.invalid_transition');
      const row = await this.write(tx, id, {
        status: 'ended',
        endedAt: this.clock.now(),
        endedBy: auth.user.id,
        endReason: reason,
        version: { increment: 1 },
        updatedBy: auth.user.id,
      });
      await this.record(tx, auth, client, row, 'company_contract.ended', { reason });
      return this.detail(tx, auth, row);
    });
  }

  /** Rascunho ou ativo → cancelado, só sem venda (S12: a contagem vale sob a trava do contrato). */
  async cancel(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    reason: string,
  ): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      if (current.status !== 'draft' && current.status !== 'active') {
        throw new ProblemException('contract.invalid_transition');
      }
      const sales = await tx.sale.count({ where: salesOf(id) });
      if (sales > 0) throw new ProblemException('contract.has_sales');
      const row = await this.write(tx, id, {
        status: 'cancelled',
        cancelledAt: this.clock.now(),
        cancelledBy: auth.user.id,
        cancelReason: reason,
        version: { increment: 1 },
        updatedBy: auth.user.id,
      });
      await this.record(tx, auth, client, row, 'company_contract.cancelled', { reason });
      return this.detail(tx, auth, row);
    });
  }

  // ---------------------------------------------------------------- apoio

  async write(
    tx: TenantTransactionClient,
    id: string,
    data: Prisma.CompanyContractUncheckedUpdateInput,
  ): Promise<ContractRow> {
    try {
      return await tx.companyContract.update({ where: { id }, data, select: CONTRACT_SELECT });
    } catch (error) {
      const problem = DATABASE_PROBLEMS[databaseCodeOf(error) ?? ''];
      if (problem) throw new ProblemException(problem);
      throw error;
    }
  }

  async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: ContractRow,
    action:
      | 'company_contract.updated'
      | 'company_contract.activated'
      | 'company_contract.ended'
      | 'company_contract.cancelled',
    changes: Record<string, unknown> | null,
  ): Promise<void> {
    const company = await tx.clientCompany.findUnique({
      where: { id: row.companyId },
      select: { corporateName: true, cnpj: true },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: row.unitId,
        unitName: null,
        action,
        entityType: 'company_contract',
        entityId: row.id,
        entityLabel: this.label(row, company?.cnpj ?? ''),
        ...(changes ? { changes } : {}),
      },
      tx,
    );
  }

  /** Trava o contrato para escrita (a confirmação da venda, que o trava para leitura, espera). */
  async lock(tx: TenantTransactionClient, id: string): Promise<ContractRow> {
    await tx.$queryRaw`SELECT id FROM company_contracts WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.companyContract.findUnique({ where: { id }, select: CONTRACT_SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }
}
