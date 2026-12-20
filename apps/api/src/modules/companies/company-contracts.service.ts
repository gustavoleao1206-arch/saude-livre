import { Injectable } from '@nestjs/common';
import {
  type CompanyContract,
  type CompanyContractCreateRequestSchema,
  type CompanyContractListItem,
  type CompanyContractListQueryParsed,
  type CompanyContractModality,
  type CompanyContractPage,
  type CompanyContractPriceInput,
  type CompanyContractStatus,
  type CompanyContractUpdateRequestSchema,
  CONTRACT_WITHHOLDING_TAXES,
  type ContractWithholdingRates,
  type ContractWithholdingUpdateRequestSchema,
  isContractInForce,
  type ProblemCode,
  type ContractItemKind,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from '../catalog/catalog.service.js';
import { unitsWith } from '../purchases/purchase-rules.js';
import { companyLabel } from './client-companies.service.js';
import { contractWithholdings } from './contract-withholdings.js';

export type CompanyContractCreateInput = z.output<typeof CompanyContractCreateRequestSchema>;
export type CompanyContractUpdateInput = z.output<typeof CompanyContractUpdateRequestSchema>;
export type ContractWithholdingUpdateInput = z.output<typeof ContractWithholdingUpdateRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);
const dateOf = (value: Date): string => value.toISOString().slice(0, 10);
const dateColumn = (value: string): Date => new Date(`${value}T00:00:00Z`);

/** Vendas que prendem o contrato (as do gatilho `company_contracts_guard`). */
export const CONTRACT_SALE_STATUSES = ['awaiting_approval', 'confirmed', 'cancelled'] as const;

/** Códigos dos gatilhos do banco → problemas da API (a corrida que passou da conferência do serviço). */
const DATABASE_PROBLEMS: Record<string, ProblemCode> = {
  contract_invalid_transition: 'contract.invalid_transition',
  contract_prices_required: 'contract.prices_required',
  contract_has_sales: 'contract.has_sales',
  company_inactive: 'company.inactive',
};

const CONTRACT_SELECT = {
  id: true,
  number: true,
  companyId: true,
  unitId: true,
  startsOn: true,
  endsOn: true,
  paymentTermDays: true,
  installments: true,
  lateFinePercent: true,
  lateInterestPercent: true,
  modality: true,
  status: true,
  notes: true,
  activatedAt: true,
  activatedBy: true,
  endedAt: true,
  endedBy: true,
  endReason: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  version: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
} as const satisfies Prisma.CompanyContractSelect;
type ContractRow = Prisma.CompanyContractGetPayload<{ select: typeof CONTRACT_SELECT }>;

/** Termos do contrato (o que a edição do rascunho muda e a auditoria registra). */
const TERM_FIELDS = [
  'unitId',
  'startsOn',
  'endsOn',
  'paymentTermDays',
  'installments',
  'lateFinePercent',
  'lateInterestPercent',
  'modality',
  'notes',
] as const;
type TermField = (typeof TERM_FIELDS)[number];
type Terms = Record<TermField, string | number | null>;

const termsOf = (row: ContractRow): Terms => ({
  unitId: row.unitId,
  startsOn: dateOf(row.startsOn),
  endsOn: row.endsOn ? dateOf(row.endsOn) : null,
  paymentTermDays: row.paymentTermDays,
  installments: row.installments,
  lateFinePercent: m2(row.lateFinePercent),
  lateInterestPercent: m2(row.lateInterestPercent),
  modality: row.modality,
  notes: row.notes,
});

/** Percentual de entrada ("2", "2.5") no formato das respostas ("2.00"), para comparar. */
const percent = (v: string): string => Number(v).toFixed(2);

const todayIn = (timezone: string, now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now)
    .slice(0, 10);

interface PriceKey {
  readonly itemKind: ContractItemKind;
  readonly itemId: string;
}
const priceKey = (p: PriceKey): string => `${p.itemKind}:${p.itemId}`;

/**
 * Contratos de empresa (M05 2.4.9, Etapa 4b). Ler com `companies.read` nas unidades do contrato (ou de
 * rede); gerir com `companies.manage` de rede. Situações e regras também no banco
 * (`company_contracts_guard`); o serviço confere antes, para responder com o problema certo.
 */
@Injectable()
export class CompanyContractsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  private readable(auth: RequestAuth): string[] {
    return unitsWith(auth.grants, auth.units, 'companies.read');
  }

  private today(auth: RequestAuth, unitId: string): string {
    const tz = auth.units.find((u) => u.id === unitId)?.timezone ?? 'America/Sao_Paulo';
    return todayIn(tz, this.clock.now());
  }

  // ---------------------------------------------------------------- visão

  private async views(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    rows: readonly ContractRow[],
  ): Promise<CompanyContractListItem[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [companies, units, sales] = await Promise.all([
      tx.clientCompany.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.companyId))] } },
        select: { id: true, cnpj: true, corporateName: true, tradeName: true },
      }),
      tx.unit.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.unitId))] } },
        select: { id: true, name: true },
      }),
      tx.sale.groupBy({
        by: ['contractId'],
        where: { contractId: { in: ids }, status: { in: [...CONTRACT_SALE_STATUSES] } },
        _count: { _all: true },
      }),
    ]);
    const company = new Map(companies.map((c) => [c.id, c]));
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const salesCount = new Map(sales.map((s) => [s.contractId, s._count._all]));
    return rows.map((row) => {
      const terms = termsOf(row);
      const c = company.get(row.companyId);
      const status = row.status as CompanyContractStatus;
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
        startsOn: terms.startsOn as string,
        endsOn: terms.endsOn as string | null,
        inForce: isContractInForce(
          { status, startsOn: terms.startsOn as string, endsOn: terms.endsOn as string | null },
          this.today(auth, row.unitId),
        ),
        paymentTermDays: row.paymentTermDays,
        installments: row.installments,
        lateFinePercent: m2(row.lateFinePercent),
        lateInterestPercent: m2(row.lateInterestPercent),
        modality: row.modality as CompanyContractModality,
        status,
        salesCount: salesCount.get(row.id) ?? 0,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  private async detail(tx: TenantTransactionClient, auth: RequestAuth, row: ContractRow): Promise<CompanyContract> {
    const [item] = await this.views(tx, auth, [row]);
    const prices = await tx.companyContractPrice.findMany({
      where: { contractId: row.id },
      select: { itemKind: true, vaccineId: true, serviceId: true, price: true },
    });
    const withholding = (await contractWithholdings(tx, [row.id])).get(row.id);
    const userIds = [row.createdBy, row.activatedBy, row.endedBy, row.cancelledBy, withholding?.recordedBy].filter(
      (u): u is string => !!u,
    );
    const [users, vaccines, services] = await Promise.all([
      tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
      tx.vaccine.findMany({
        where: { id: { in: prices.flatMap((p) => (p.vaccineId ? [p.vaccineId] : [])) } },
        select: { id: true, name: true },
      }),
      tx.saleService.findMany({
        where: { id: { in: prices.flatMap((p) => (p.serviceId ? [p.serviceId] : [])) } },
        select: { id: true, name: true },
      }),
    ]);
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const itemName = new Map([...vaccines, ...services].map((x) => [x.id, x.name]));
    const stamp = (at: Date | null, by: string | null) =>
      at ? { at: at.toISOString(), userId: by, name: by ? (userName.get(by) ?? '') : '' } : null;
    const reasonStamp = (at: Date | null, by: string | null, reason: string | null) => {
      const s = stamp(at, by);
      return s ? { ...s, reason: reason ?? '' } : null;
    };
    return {
      ...(item as CompanyContractListItem),
      notes: row.notes,
      prices: prices
        .map((p) => {
          const itemId = (p.vaccineId ?? p.serviceId) as string;
          return {
            itemKind: p.itemKind as ContractItemKind,
            itemId,
            itemName: itemName.get(itemId) ?? '',
            price: m2(p.price),
          };
        })
        .sort((a, b) => a.itemKind.localeCompare(b.itemKind) || a.itemName.localeCompare(b.itemName, 'pt-BR')),
      withholding: withholding
        ? {
            sphere: withholding.sphere,
            onSite: withholding.onSite,
            rates: withholding.rates,
            reason: withholding.reason,
            recorded: stamp(withholding.recordedAt, withholding.recordedBy)!,
          }
        : null,
      created: stamp(row.createdAt, row.createdBy) as NonNullable<ReturnType<typeof stamp>>,
      activated: stamp(row.activatedAt, row.activatedBy),
      ended: reasonStamp(row.endedAt, row.endedBy, row.endReason),
      cancelled: reasonStamp(row.cancelledAt, row.cancelledBy, row.cancelReason),
    };
  }

  // ---------------------------------------------------------------- leitura

  async list(auth: RequestAuth, query: CompanyContractListQueryParsed): Promise<CompanyContractPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('company_contracts', owner, query.cursor) : null;
    const readable = this.readable(auth);
    return this.db.run(async (tx) => {
      const filters: Prisma.CompanyContractWhereInput[] = [{ unitId: { in: readable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.companyId) filters.push({ companyId: query.companyId });
      if (query.status) filters.push({ status: query.status });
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
      return { items: await this.views(tx, auth, page.items), nextCursor: page.nextCursor };
    });
  }

  /** Contrato fora das unidades com `companies.read` responde como inexistente (não revela a outra unidade). */
  async get(auth: RequestAuth, id: string): Promise<CompanyContract> {
    const readable = this.readable(auth);
    return this.db.run(async (tx) => {
      const row = await tx.companyContract.findUnique({ where: { id }, select: CONTRACT_SELECT });
      if (!row || !readable.includes(row.unitId)) throw new ProblemException('resource.not_found');
      return this.detail(tx, auth, row);
    });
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
  private async assertUnit(tx: TenantTransactionClient, auth: RequestAuth, unitId: string): Promise<void> {
    if (!auth.units.some((u) => u.id === unitId)) throw fieldError('unitId', 'Selecione uma unidade da rede');
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { status: true } });
    if (unit?.status !== 'active') throw fieldError('unitId', 'Selecione uma unidade ativa');
  }

  /** Itens do contrato: vacinas e serviços ativos do cadastro. */
  private async assertItems(tx: TenantTransactionClient, prices: readonly CompanyContractPriceInput[]): Promise<void> {
    const vaccineIds = prices.filter((p) => p.itemKind === 'vaccine').map((p) => p.itemId);
    const serviceIds = prices.filter((p) => p.itemKind === 'service').map((p) => p.itemId);
    const [vaccines, services] = await Promise.all([
      vaccineIds.length
        ? tx.vaccine.findMany({ where: { id: { in: vaccineIds }, status: 'active' }, select: { id: true } })
        : [],
      serviceIds.length
        ? tx.saleService.findMany({ where: { id: { in: serviceIds }, status: 'active' }, select: { id: true } })
        : [],
    ]);
    const ok = new Set([...vaccines.map((v) => `vaccine:${v.id}`), ...services.map((s) => `service:${s.id}`)]);
    const index = prices.findIndex((p) => !ok.has(priceKey(p)));
    if (index >= 0) throw fieldError(`prices.${index}.itemId`, 'Selecione uma vacina ou um serviço ativo');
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

  private async pricesOf(tx: TenantTransactionClient, contractId: string): Promise<CompanyContractPriceInput[]> {
    const rows = await tx.companyContractPrice.findMany({
      where: { contractId },
      select: { itemKind: true, vaccineId: true, serviceId: true, price: true },
    });
    return rows.map((r) => ({
      itemKind: r.itemKind as ContractItemKind,
      itemId: (r.vaccineId ?? r.serviceId) as string,
      price: m2(r.price),
    }));
  }

  /** Rótulo na auditoria (decisão 32): o número do contrato e o CNPJ mascarado da empresa. */
  private label(row: ContractRow, cnpj: string): string {
    return `Contrato nº ${row.number} · ${companyLabel(cnpj)}`;
  }

  async create(auth: RequestAuth, client: ClientInfo, input: CompanyContractCreateInput): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const company = await tx.clientCompany.findUnique({
        where: { id: input.companyId },
        select: { id: true, status: true, corporateName: true, cnpj: true },
      });
      if (!company) throw fieldError('companyId', 'Selecione uma empresa cadastrada');
      if (company.status !== 'active') throw new ProblemException('company.inactive');
      await this.assertUnit(tx, auth, input.unitId);
      await this.assertItems(tx, input.prices);
      // Número por rede: trava consultiva + maior + 1 (a unicidade no banco é a rede de segurança).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:company-contract-number:${auth.session.tenantId}`}))`;
      const [numbering] = await tx.$queryRaw<{ next: number }[]>`
        SELECT (coalesce(max(number), 0) + 1)::int AS next FROM company_contracts`;
      const next = numbering?.next ?? 1;
      const row = await tx.companyContract.create({
        data: {
          tenantId: auth.session.tenantId,
          number: next,
          companyId: input.companyId,
          unitId: input.unitId,
          startsOn: dateColumn(input.startsOn),
          endsOn: input.endsOn ? dateColumn(input.endsOn) : null,
          paymentTermDays: input.paymentTermDays,
          installments: input.installments,
          lateFinePercent: input.lateFinePercent,
          lateInterestPercent: input.lateInterestPercent,
          modality: input.modality,
          notes: input.notes,
          createdBy: auth.user.id,
          updatedBy: auth.user.id,
        },
        select: CONTRACT_SELECT,
      });
      await this.replacePrices(tx, auth, row.id, input.prices);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          unitName: null,
          action: 'company_contract.created',
          entityType: 'company_contract',
          entityId: row.id,
          entityLabel: this.label(row, company.cnpj),
          changes: { ...termsOf(row), companyId: row.companyId, prices: input.prices },
        },
        tx,
      );
      return this.detail(tx, auth, row);
    });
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
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const terms = termsOf(current);
      for (const key of TERM_FIELDS) {
        const raw = input[key as keyof CompanyContractUpdateInput];
        if (raw === undefined) continue;
        const value =
          key === 'lateFinePercent' || key === 'lateInterestPercent'
            ? percent(raw as string)
            : (raw as string | number | null);
        if (value === terms[key]) continue;
        before[key] = terms[key];
        after[key] = value;
      }
      const startsOn = (after.startsOn ?? terms.startsOn) as string;
      const endsOn = (after.endsOn === undefined ? terms.endsOn : after.endsOn) as string | null;
      if (endsOn !== null && endsOn < startsOn) {
        throw fieldError('endsOn', 'O fim da vigência deve ser igual ou posterior ao início');
      }
      if (after.unitId !== undefined) await this.assertUnit(tx, auth, after.unitId as string);
      let pricesChanged = false;
      if (input.prices !== undefined) {
        const currentPrices = await this.pricesOf(tx, id);
        const norm = (list: readonly CompanyContractPriceInput[]) =>
          list
            .map((p) => `${priceKey(p)}=${Number(p.price).toFixed(2)}`)
            .sort()
            .join('|');
        if (norm(currentPrices) !== norm(input.prices)) {
          await this.assertItems(tx, input.prices);
          pricesChanged = true;
          before.prices = currentPrices;
          after.prices = input.prices;
        }
      }
      if (Object.keys(after).length === 0) throw noChanges();
      const data: Prisma.CompanyContractUpdateInput = {};
      for (const key of TERM_FIELDS) {
        if (!(key in after)) continue;
        const value = after[key];
        if (key === 'startsOn') data.startsOn = dateColumn(value as string);
        else if (key === 'endsOn') data.endsOn = value === null ? null : dateColumn(value as string);
        else (data as Record<string, unknown>)[key] = value;
      }
      if (pricesChanged) await this.replacePrices(tx, auth, id, input.prices ?? []);
      const row = await this.write(tx, id, { ...data, version: { increment: 1 }, updatedBy: auth.user.id });
      await this.record(tx, auth, client, row, 'company_contract.updated', { before, after });
      return this.detail(tx, auth, row);
    });
  }

  /** Rascunho → ativo: ao menos um preço e a empresa ativa (também no gatilho). */
  async activate(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      if (current.status !== 'draft') throw new ProblemException('contract.invalid_transition');
      const prices = await tx.companyContractPrice.count({ where: { contractId: id } });
      if (prices === 0) throw new ProblemException('contract.prices_required');
      const company = await tx.clientCompany.findUnique({ where: { id: current.companyId }, select: { status: true } });
      if (company?.status !== 'active') throw new ProblemException('company.inactive');
      const row = await this.write(tx, id, {
        status: 'active',
        activatedAt: this.clock.now(),
        activatedBy: auth.user.id,
        version: { increment: 1 },
        updatedBy: auth.user.id,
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
      const sales = await tx.sale.count({ where: { contractId: id, status: { in: [...CONTRACT_SALE_STATUSES] } } });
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

  private async write(
    tx: TenantTransactionClient,
    id: string,
    data: Prisma.CompanyContractUpdateInput,
  ): Promise<ContractRow> {
    try {
      return await tx.companyContract.update({ where: { id }, data, select: CONTRACT_SELECT });
    } catch (error) {
      const problem = DATABASE_PROBLEMS[databaseCodeOf(error) ?? ''];
      if (problem) throw new ProblemException(problem);
      throw error;
    }
  }

  private async record(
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
  private async lock(tx: TenantTransactionClient, id: string): Promise<ContractRow> {
    await tx.$queryRaw`SELECT id FROM company_contracts WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.companyContract.findUnique({ where: { id }, select: CONTRACT_SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }
}
