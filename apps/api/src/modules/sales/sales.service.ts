import { Inject, Injectable } from '@nestjs/common';
import {
  centsToMoney,
  type DiscountRequest,
  type DoseEntitlement,
  type DoseEntitlementListQuerySchema,
  type DoseEntitlementPage,
  type DoseEntitlementStatus,
  effectiveDiscountPercent,
  type EntitlementBeneficiaryRequestSchema,
  localDateTimeOf,
  moneyToCents,
  type Sale,
  type SaleCancelRequestSchema,
  type SaleAgreementList,
  type SaleAgreementRequest,
  type SaleContext,
  type SaleContextRequest,
  type SaleCreateRequestSchema,
  type SaleCustomerKind,
  saleDraftIssues,
  type SaleExchangeRequestSchema,
  type SaleItemIntent,
  type SaleItemKind,
  type PackageSwapOptions,
  type VaccineCardGroup,
  type SaleItemRequest,
  type SaleListQuerySchema,
  type SalePage,
  type SaleRequest,
  type SaleRequestApproveRequestSchema,
  type SaleRequestListQuerySchema,
  type SaleRequestPage,
  type SaleRequestRejectRequestSchema,
  type SaleStatus,
  type SalePaymentStatus,
  type SaleUpdateRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { displayNameOf } from '../patients/patient-rules.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { attachSoldEntitlements, detachEntitlements } from '../appointments/reservations.js';
import { applyCancellation, cancellationOf } from './sale-cancellation.js';
import { checkImmediateStock, saleDay, saleStock } from './sale-availability.js';
import { checkExistingRights, validateAppointmentSources } from './sale-appointments.js';
import {
  assertNoExtraDiscount,
  type ContractPricing,
  contractPricing,
  type PriceSource,
  unitAgreements,
} from './sale-contract-prices.js';
import { salesDeskEnabled } from './sales-desk-settings.js';
import { discountLimitAt, priceSale, withinLimit } from './sale-pricing.js';
import { reduceInvoice, issueInvoice } from './sale-invoice.js';
import {
  customerName,
  loadSale,
  personNames,
  requestViews,
  SALE_INCLUDE,
  type SaleRow,
  saleView,
} from './sale-views.js';
import { type DraftContract, SalePartiesService } from './sale-parties.service.js';
import { currentPrices, priceKey } from './sales-config.service.js';
import {
  type PackageRef,
  packageDoses,
  dosesUsableAt,
  packageEntitlementRows,
  packagesStillCurrent,
  resolvePackages,
} from './sale-packages.js';

export type SaleCreateInput = z.output<typeof SaleCreateRequestSchema>;
export type SaleUpdateInput = z.output<typeof SaleUpdateRequestSchema>;
export type SaleCancelInput = z.output<typeof SaleCancelRequestSchema>;
export type SaleExchangeInput = z.output<typeof SaleExchangeRequestSchema>;
export type SaleListQueryParsed = z.output<typeof SaleListQuerySchema>;
export type SaleRequestListQueryParsed = z.output<typeof SaleRequestListQuerySchema>;
export type SaleRequestApproveInput = z.output<typeof SaleRequestApproveRequestSchema>;
export type SaleRequestRejectInput = z.output<typeof SaleRequestRejectRequestSchema>;
export type DoseEntitlementListQueryParsed = z.output<typeof DoseEntitlementListQuerySchema>;
export type EntitlementBeneficiaryInput = z.output<typeof EntitlementBeneficiaryRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);

/** A pessoa e as marcadas como duplicadas dela (2.1.22, S19): os registros guardam a pessoa original. */
export async function personAliases(tx: TenantTransactionClient, personId: string): Promise<string[]> {
  const duplicates = await tx.patient.findMany({ where: { duplicateOfId: personId }, select: { id: true } });
  return [personId, ...duplicates.map((d) => d.id)];
}

async function personFilter(tx: TenantTransactionClient, personId: string): Promise<Prisma.SaleWhereInput> {
  const ids = await personAliases(tx, personId);
  return { OR: [{ payerPersonId: { in: ids } }, { items: { some: { beneficiaryPersonId: { in: ids } } } }] };
}

/**
 * Período em dias da unidade (`from` e `to` inclusivos) como intervalo de instantes: meia-noite no fuso
 * da unidade, e não em UTC.
 */
export async function unitDayRange(
  tx: TenantTransactionClient,
  auth: RequestAuth,
  unitId: string,
  from: string | undefined,
  to: string | undefined,
): Promise<{ gte?: Date; lt?: Date }> {
  const tz = auth.units.find((u) => u.id === unitId)?.timezone ?? 'America/Sao_Paulo';
  const [row] = await tx.$queryRaw<{ start: Date | null; stop: Date | null }[]>`
    SELECT CASE WHEN ${from ?? null}::date IS NULL THEN NULL ELSE (${from ?? null}::date::timestamp AT TIME ZONE ${tz}) END AS start,
           CASE WHEN ${to ?? null}::date IS NULL THEN NULL ELSE ((${to ?? null}::date + 1)::timestamp AT TIME ZONE ${tz}) END AS stop`;
  return { ...(row?.start ? { gte: row.start } : {}), ...(row?.stop ? { lt: row.stop } : {}) };
}

/** Recalcula os totais vigentes da venda a partir dos itens (cancelamento e troca, 2.4.8). */
export async function recomputeSaleTotals(tx: TenantTransactionClient, saleId: string, by: string): Promise<void> {
  const items = await tx.saleItem.findMany({ where: { saleId } });
  let gross = 0n;
  let total = 0n;
  for (const i of items) {
    gross += moneyToCents(m2(i.listPrice)) * BigInt(i.quantity - i.cancelledQuantity);
    total += moneyToCents(m2(i.total));
  }
  await tx.sale.update({
    where: { id: saleId },
    data: {
      grossTotal: centsToMoney(gross),
      discountTotal: centsToMoney(gross - total),
      total: centsToMoney(total),
      updatedBy: by,
      version: { increment: 1 },
    },
  });
}

/**
 * Vendas (Etapa 4a, 2.4.2 a 2.4.5): rascunho com o preço da tabela, desconto com rateio e alçada,
 * confirmação (número, CNPJ, direitos de dose), descarte, cancelamento sem pagamento e o pedido de
 * desconto acima da alçada (aprovar, rejeitar, retirar). Pagamentos e devoluções: `SalePaymentsService`.
 */
@Injectable()
export class SalesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'SALES_DESK_UNITS'>,
    private readonly parties: SalePartiesService,
  ) {}

  private canRead(auth: RequestAuth) {
    return (unitId: string) => hasAt(auth.grants, unitId, 'sales.read');
  }

  private assertUnit(auth: RequestAuth, unitId: string, code: string): void {
    if (!unitsWith(auth.grants, auth.units, code).includes(unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você vende');
    }
  }

  /** Evita gravar na unidade de uma aba anterior. O recebimento entre unidades tem regra própria no caixa. */
  private assertDeskUnit(auth: RequestAuth, unitId: string): void {
    if (salesDeskEnabled(this.env.SALES_DESK_UNITS, unitId) && auth.requestUnitId !== unitId) {
      throw new ProblemException('access.forbidden');
    }
  }

  /** Venda à empresa: além de vender, ler as empresas na unidade (2.3). */
  private assertCompanyAccess(auth: RequestAuth, customerKind: string, unitId: string): void {
    if (customerKind === 'company' && !hasAt(auth.grants, unitId, 'companies.read')) {
      throw new ProblemException('access.forbidden');
    }
  }

  /**
   * O contrato que dá o preço (ADR-0067): o da venda à empresa (2.4.9) ou o convênio da venda à pessoa. Com `lock`,
   * trava o contrato para leitura até o fim da transação (a confirmação; o encerramento e o cancelamento do contrato
   * esperam, S12).
   */
  private pricingOf(
    tx: TenantTransactionClient,
    sale: { customerKind: string; unitId: string; contractId?: string | null; agreementContractId?: string | null },
    lock: boolean,
  ): Promise<ContractPricing | null> {
    const { unitId } = sale;
    if (sale.customerKind === 'company')
      return contractPricing(tx, { contractId: sale.contractId!, unitId, payer: 'company', path: 'contractId', lock });
    const contractId = sale.agreementContractId;
    return contractId
      ? contractPricing(tx, { contractId, unitId, payer: 'beneficiary', path: 'agreement.contractId', lock })
      : Promise.resolve(null);
  }

  /** Quem vende confirma que a pessoa tem direito ao convênio: fica gravado quem foi e quando. */
  private agreementColumns(auth: RequestAuth, agreement: SaleAgreementRequest | null) {
    return {
      agreementContractId: agreement?.contractId ?? null,
      agreementConfirmedAt: agreement ? this.clock.now() : null,
      agreementConfirmedBy: agreement ? auth.user.id : null,
    };
  }

  /** Os convênios que valem hoje na unidade, com os preços (quem vende). */
  async agreements(auth: RequestAuth, unitId: string): Promise<SaleAgreementList> {
    this.assertUnit(auth, unitId, 'sales.write');
    return this.db.run(async (tx) => ({
      items: await unitAgreements(tx, unitId, await currentPrices(tx, unitId, this.clock.now())),
    }));
  }

  /** Regras do rascunho pelo tipo de cliente (contrato `saleDraftIssues`): pagador e beneficiários. */
  private assertDraftRules(
    customerKind: SaleCustomerKind,
    draft: { payerPersonId: string | null; items: readonly SaleItemRequest[] },
  ): void {
    const issues = saleDraftIssues(customerKind, {
      payerPersonId: draft.payerPersonId,
      items: draft.items.map((i) => ({ itemKind: i.itemKind, beneficiaryPersonId: i.beneficiaryPersonId ?? null })),
    });
    if (issues.length) {
      throw new ProblemException('validation_failed', {
        errors: issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
  }

  async get(auth: RequestAuth, id: string): Promise<Sale> {
    return this.db.run(async (tx) => saleView(tx, await loadSale(tx, id, this.canRead(auth))));
  }

  async list(auth: RequestAuth, query: SaleListQueryParsed): Promise<SalePage> {
    this.assertUnit(auth, query.unitId, 'sales.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('sales', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const where: Prisma.SaleWhereInput = {
        unitId: query.unitId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
        ...(query.operatorId ? { createdBy: query.operatorId } : {}),
        ...(query.personId ? await personFilter(tx, query.personId) : {}),
        ...(query.companyId ? { companyId: query.companyId } : {}),
        ...(query.from || query.to
          ? { createdAt: await unitDayRange(tx, auth, query.unitId, query.from, query.to) }
          : {}),
        ...(query.unpaidOver24h === 'true'
          ? {
              status: 'confirmed',
              billing: 'counter',
              paidTotal: 0,
              confirmedAt: { lt: new Date(this.clock.now().getTime() - 86_400_000) },
            }
          : {}),
        ...(after ? { id: { lt: after.id } } : {}),
      };
      const rows = await tx.sale.findMany({
        where,
        include: SALE_INCLUDE,
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('sales', owner, { name: last.id, id: last.id }),
      );
      const names = await personNames(tx, page.items);
      return {
        items: page.items.map((s) => {
          const paidNet =
            moneyToCents(m2(s.paidTotal)) - moneyToCents(m2(s.refundedTotal)) - moneyToCents(m2(s.refundPendingTotal));
          const open = moneyToCents(m2(s.total)) - paidNet;
          return {
            id: s.id,
            unitId: s.unitId,
            number: s.number,
            status: s.status as SaleStatus,
            paymentStatus: s.paymentStatus as SalePaymentStatus,
            customerKind: s.customerKind as SaleCustomerKind,
            payerName: s.payerPersonId ? (names.person.get(s.payerPersonId) ?? null) : null,
            companyName: s.companyId ? customerName(s, names) : null,
            itemsLabel: s.items
              .filter((i) => i.quantity > i.cancelledQuantity)
              .map((i) => {
                const name = names.item.get((i.vaccineId ?? i.serviceId)!) ?? '';
                const left = i.quantity - i.cancelledQuantity;
                return left > 1 ? `${name} × ${String(left)}` : name;
              })
              .join(', '),
            total: m2(s.total),
            openBalance: centsToMoney(open > 0n ? open : 0n),
            createdAt: s.createdAt.toISOString(),
            createdByName: names.user.get(s.createdBy) ?? '',
            confirmedAt: s.confirmedAt?.toISOString() ?? null,
          };
        }),
        nextCursor: page.nextCursor,
      };
    });
  }

  /** Catálogo sem custo. Os dados de uma pessoa só são lidos quando ela foi selecionada. */
  async context(auth: RequestAuth, input: SaleContextRequest): Promise<SaleContext> {
    const { unitId, personId } = input;
    this.assertUnit(auth, unitId, 'sales.write');
    if (auth.requestUnitId !== unitId) throw new ProblemException('access.forbidden');
    if (!salesDeskEnabled(this.env.SALES_DESK_UNITS, unitId)) throw new ProblemException('resource.not_found');
    if (personId && (!this.canRead(auth)(unitId) || !hasAt(auth.grants, unitId, 'patients.read'))) {
      throw new ProblemException('access.forbidden');
    }
    const calendar = hasAt(auth.grants, unitId, 'appointments.read');
    const day = saleDay(unitId, auth.units.find((u) => u.id === unitId)!.timezone, this.clock.now());
    return this.db.run(
      async (tx) => {
        if (personId) {
          const person = await tx.patient.findFirst({
            where: { id: personId, status: 'active' },
            select: { id: true },
          });
          if (!person) throw fieldError('personId', 'Selecione uma pessoa ativa');
        }
        const vaccines = await saleStock(tx, day, calendar && personId ? personId : null);
        if (!personId) return { unitId, vaccines, entitlements: [], appointments: [], drafts: [], truncated: false };
        const aliases = await personAliases(tx, personId);
        const elsewhere = await dosesUsableAt(tx, unitId, aliases);
        const rights = await tx.doseEntitlement.findMany({
          where: {
            beneficiaryPersonId: { in: aliases },
            status: { in: ['pending', 'scheduled', 'reserved'] },
            sale: { status: 'confirmed' },
            AND: [
              { OR: [{ soldUnitId: unitId }, { id: { in: elsewhere } }] },
              { OR: [{ usableUntil: null }, { usableUntil: { gte: new Date(day.today) } }] },
            ],
          },
          include: { sale: { select: { number: true, paymentStatus: true } } },
          orderBy: { id: 'desc' },
          take: 101,
        });
        const appointments = calendar
          ? await tx.appointment.findMany({
              where: {
                unitId,
                patientId: personId,
                status: { in: ['scheduled', 'confirmed', 'arrived', 'in_service'] },
                startsAt: { gte: day.from },
              },
              select: {
                id: true,
                startsAt: true,
                status: true,
                items: {
                  where: { status: 'open', entitlementId: null },
                  select: { id: true, vaccineId: true },
                  orderBy: { position: 'asc' },
                },
              },
              orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
              take: 31,
            })
          : [];
        const drafts = await tx.sale.findMany({
          where: {
            unitId,
            status: 'draft',
            ...(!hasAt(auth.grants, unitId, 'companies.read') ? { customerKind: 'person' } : {}),
            OR: [{ payerPersonId: { in: aliases } }, { items: { some: { beneficiaryPersonId: { in: aliases } } } }],
          },
          select: { id: true, updatedAt: true },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take: 11,
        });
        // Mesma proteção da sala para um vínculo legado em que o direito ainda conste como pendente.
        const applied = rights.length
          ? await tx.vaccineApplication.findMany({
              where: { entitlementId: { in: rights.map((right) => right.id) }, reversedAt: null },
              select: { entitlementId: true },
            })
          : [];
        const used = new Set(applied.map((dose) => dose.entitlementId));
        const availableRights = rights.filter((row) => !used.has(row.id)).slice(0, 100);
        const doses = await this.toEntitlements(tx, availableRights);
        return {
          unitId,
          vaccines,
          entitlements: doses.flatMap((dose, index) => {
            if (dose.package?.expired) return [];
            const local = dose.soldUnitId === unitId;
            const pack = dose.package;
            return [
              {
                id: dose.id,
                saleItemId: dose.saleItemId,
                vaccineId: dose.vaccineId,
                vaccineName: dose.vaccineName,
                status: dose.status,
                saleId: local ? dose.saleId : null,
                saleNumber: local ? dose.saleNumber : null,
                paid: local
                  ? ['paid', 'partially_refunded'].includes(availableRights[index]!.sale.paymentStatus)
                  : null,
                ...(pack
                  ? {
                      package: {
                        packageId: pack.packageId,
                        packageName: pack.packageName,
                        dueAt: pack.dueAt,
                        expired: pack.expired,
                      },
                    }
                  : {}),
              },
            ];
          }),
          appointments: appointments.slice(0, 30).map((a) => ({
            id: a.id,
            startsAt: a.startsAt.toISOString(),
            status: a.status as SaleContext['appointments'][number]['status'],
            itemIds: a.items.map((item) => item.id),
            vaccineIds: a.items.map((item) => item.vaccineId),
          })),
          drafts: drafts.slice(0, 10).map((row) => ({ id: row.id, updatedAt: row.updatedAt.toISOString() })),
          truncated: rights.length > 100 || appointments.length > 30 || drafts.length > 10,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private async validateDraftSources(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    items: readonly SaleItemRequest[],
    previous: SaleRow['items'] = [],
  ) {
    const sources = items.flatMap((i) => (i.sourceAppointmentItemId ? [i.sourceAppointmentItemId] : []));
    if (!sources.length) return;
    const unit = auth.units.find((u) => u.id === unitId);
    // A tela anterior ainda pode preservar os vínculos do rascunho se a unidade voltar ao fluxo clássico.
    const adding = sources.some((id) => !previous.some((item) => item.sourceAppointmentItemId === id));
    if (
      !unit ||
      (adding && !salesDeskEnabled(this.env.SALES_DESK_UNITS, unitId)) ||
      !hasAt(auth.grants, unitId, 'appointments.read')
    ) {
      throw new ProblemException('access.forbidden');
    }
    await validateAppointmentSources(tx, saleDay(unitId, unit.timezone, this.clock.now()), items, false);
  }

  // ---------------------------------------------------------------- rascunho

  private async assertPeople(
    tx: TenantTransactionClient,
    payerId: string | null,
    items: readonly SaleItemRequest[],
    strictPayer: boolean,
  ): Promise<void> {
    const ids = [
      ...(payerId ? [payerId] : []),
      ...items.map((i) => i.beneficiaryPersonId).filter((x): x is string => !!x),
    ];
    const people = await tx.patient.findMany({
      where: { id: { in: ids } },
      select: { id: true, status: true, isPatient: true, cpfIndex: true, phone1: true },
    });
    const byId = new Map(people.map((p) => [p.id, p]));
    if (payerId) {
      const payer = byId.get(payerId);
      if (!payer || payer.status !== 'active') throw fieldError('payerPersonId', 'Selecione um pagador ativo');
      if (strictPayer && (!payer.cpfIndex || !payer.phone1)) throw new ProblemException('sale.payer_incomplete');
    }
    items.forEach((item, i) => {
      if (!item.beneficiaryPersonId) return;
      const p = byId.get(item.beneficiaryPersonId);
      if (!p || p.status !== 'active' || !p.isPatient) {
        throw new ProblemException('sale.beneficiary_required', {
          errors: [
            {
              path: `items.${String(i)}.beneficiaryPersonId`,
              message: 'Quem vai receber a vacina precisa ser um paciente ativo',
            },
          ],
        });
      }
    });
  }

  /**
   * Itens com o preço vigente (o cliente nunca manda preço) e os totais com o rateio. Na venda à empresa, o preço é o
   * do contrato: item fora dele → `contract.item_not_covered`. No convênio da pessoa, o item da tabela sai pelo preço
   * dela e o resto segue a tabela da clínica.
   */
  private async priceItems(
    tx: TenantTransactionClient,
    unitId: string,
    items: readonly SaleItemRequest[],
    saleDiscount: DiscountRequest | null,
    contract: ContractPricing | null = null,
  ) {
    assertNoExtraDiscount(contract, items, saleDiscount);
    const prices = await currentPrices(tx, unitId, this.clock.now());
    const [vaccines, services] = await Promise.all([
      tx.vaccine.findMany({
        where: { id: { in: items.filter((i) => i.itemKind === 'vaccine').map((i) => i.itemId) } },
      }),
      tx.saleService.findMany({
        where: { id: { in: items.filter((i) => i.itemKind === 'service').map((i) => i.itemId) } },
      }),
    ]);
    // M09 (ADR-0016): pacote ativo, termo publicado e preço avulso de cada vacina; a venda à empresa não tem pacote.
    const packageRefs = await resolvePackages(tx, items, prices);
    const agreed = items.map((item) => contract?.price(item) ?? null);
    // O valor do cliente serve somente para detectar mudanças. O rateio usa o preço do servidor.
    if (items.some((item) => item.packageQuote)) {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { timezone: true } });
      const today = localDateTimeOf(this.clock.now(), unit.timezone).date;
      for (const [index, item] of items.entries()) {
        const quote = item.packageQuote;
        // Pelo convênio, o preço é o do contrato: a proposta do catálogo não se aplica.
        if (!quote || agreed[index] !== null) continue;
        const price = prices.get(priceKey('package', item.itemId));
        const ref = packageRefs[index];
        if (
          quote.unitId !== unitId ||
          quote.versionId !== ref?.versionId ||
          quote.termId !== ref.termId ||
          quote.price !== price?.price ||
          price.validFrom.toISOString() !== quote.validFrom ||
          (quote.expires && quote.expires < today)
        )
          throw new ProblemException('sale.price_changed', {
            detail: 'A proposta mudou ou venceu. Confira a oferta no catálogo antes de vender.',
          });
      }
    }
    const active = new Set([...vaccines, ...services].filter((x) => x.status === 'active').map((x) => x.id));
    const listPrices = items.map((item, i) => {
      if (item.itemKind !== 'package' && !active.has(item.itemId))
        throw fieldError(`items.${String(i)}.itemId`, 'Selecione uma vacina ou um serviço ativo');
      const own = agreed[i];
      if (own) return moneyToCents(own);
      if (contract?.payer === 'company') {
        throw new ProblemException('contract.item_not_covered', {
          errors: [{ path: `items.${String(i)}.itemId`, message: 'Este item não está no contrato da empresa' }],
        });
      }
      const price = prices.get(priceKey(item.itemKind, item.itemId));
      if (!price) {
        throw new ProblemException('sale.price_not_found', {
          errors: [{ path: `items.${String(i)}.itemId`, message: 'Sem preço vigente nesta unidade' }],
        });
      }
      return moneyToCents(price.price);
    });
    const totals = priceSale(
      items.map((item, i) => ({
        listPriceCents: listPrices[i]!,
        quantity: item.quantity,
        discount: item.discount ?? null,
      })),
      saleDiscount,
    );
    const sources = items.map((item, i): PriceSource | null =>
      contract && agreed[i] !== null
        ? {
            contractId: contract.contractId,
            tableSequence: contract.tableSequence,
            regularPrice: prices.get(priceKey(item.itemKind, item.itemId))?.price ?? null,
          }
        : null,
    );
    return { listPrices, totals, packageRefs, sources };
  }

  private async writeItems(
    tx: TenantTransactionClient,
    tenantId: string,
    saleId: string,
    items: readonly SaleItemRequest[],
    listPrices: readonly bigint[],
    totals: ReturnType<typeof priceSale>,
    firstPosition = 1,
    packageRefs: readonly (PackageRef | null)[] = [],
    contracts: readonly DraftContract[] = [],
    sources: readonly (PriceSource | null)[] = [],
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const [i, item] of items.entries()) {
      const line = totals.lines[i]!;
      const source = sources[i] ?? null;
      const quote = source ? undefined : item.packageQuote;
      const row = await tx.saleItem.create({
        data: {
          tenantId,
          saleId,
          position: firstPosition + i,
          itemKind: item.itemKind,
          vaccineId: item.itemKind === 'vaccine' ? item.itemId : null,
          serviceId: item.itemKind === 'service' ? item.itemId : null,
          packageId: item.itemKind === 'package' ? item.itemId : null,
          packageVersionId: packageRefs[i]?.versionId ?? null,
          packageTermId: packageRefs[i]?.termId ?? null,
          packageOfferFrom: quote ? new Date(quote.validFrom) : null,
          packageOfferUntil: quote?.expires ? new Date(quote.expires) : null,
          beneficiaryPersonId: item.beneficiaryPersonId,
          sourceAppointmentItemId: item.sourceAppointmentItemId ?? null,
          quantity: item.quantity,
          intent: item.intent,
          listPrice: centsToMoney(listPrices[i]!),
          priceContractId: source?.contractId ?? null,
          priceTableSequence: source?.tableSequence ?? null,
          regularPrice: source?.regularPrice ?? null,
          itemDiscountKind: item.discount?.kind ?? null,
          itemDiscountValue: item.discount?.value ?? null,
          discountAmount: centsToMoney(line.discount),
          total: centsToMoney(line.total),
        },
        select: { id: true },
      });
      ids.push(row.id);
      const contract = contracts[i]?.contract;
      if (contract) {
        await tx.packageContract.create({
          data: {
            tenantId,
            saleItemId: row.id,
            contractorPersonId: contract.contractorPersonId,
            legalRepresentativePersonId: contract.legalRepresentativePersonId,
            debtAssumedByPersonId: contract.debtAssumedByPersonId,
            review: contract.review as Prisma.InputJsonValue,
            version: contract.version,
            decidedAt: contract.decidedAt,
            decidedBy: contract.decidedBy,
          },
        });
      }
    }
    return ids;
  }

  /** ADR-0065: as escolhas de cada pacote do rascunho (as enviadas, ou as já gravadas quando a tela não as envia). */
  private contractsFor(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    input: { items: readonly SaleItemRequest[] },
    previous: SaleRow['items'] = [],
  ) {
    return this.parties.forDraft(tx, {
      items: input.items,
      previous,
      tenantId: auth.session.tenantId,
      userId: auth.user.id,
      timezone: auth.units.find((u) => u.id === unitId)?.timezone ?? 'America/Sao_Paulo',
    });
  }

  async create(auth: RequestAuth, client: ClientInfo, input: SaleCreateInput): Promise<Sale> {
    this.assertUnit(auth, input.unitId, 'sales.write');
    this.assertDeskUnit(auth, input.unitId);
    this.assertCompanyAccess(auth, input.customerKind, input.unitId);
    return this.db.run(async (tx) => {
      const agreement = input.agreement ?? null;
      const contract = await this.pricingOf(tx, { ...input, agreementContractId: agreement?.contractId }, false);
      const invoiced = contract?.payer === 'company' ? contract : null;
      await this.assertPeople(tx, input.payerPersonId, input.items, false);
      await this.validateDraftSources(tx, auth, input.unitId, input.items);
      const { listPrices, totals, packageRefs, sources } = await this.priceItems(
        tx,
        input.unitId,
        input.items,
        input.saleDiscount,
        contract,
      );
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: input.unitId }, select: { legalEntityId: true } });
      const sale = await tx.sale.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId: input.unitId,
          legalEntityId: unit.legalEntityId,
          customerKind: input.customerKind,
          billing: invoiced ? 'invoice' : 'counter',
          payerPersonId: input.payerPersonId,
          companyId: invoiced?.companyId ?? null,
          contractId: invoiced?.contractId ?? null,
          ...this.agreementColumns(auth, agreement),
          grossTotal: centsToMoney(totals.gross),
          discountTotal: centsToMoney(totals.discount),
          total: centsToMoney(totals.total),
          saleDiscountKind: input.saleDiscount?.kind ?? null,
          saleDiscountValue: input.saleDiscount?.value ?? null,
          authorIds: [auth.user.id],
          notes: input.notes,
          createdBy: auth.user.id,
          updatedBy: auth.user.id,
        },
      });
      const contracts = await this.contractsFor(tx, auth, input.unitId, input);
      const itemIds = await this.writeItems(
        tx,
        auth.session.tenantId,
        sale.id,
        input.items,
        listPrices,
        totals,
        1,
        packageRefs,
        contracts,
        sources,
      );
      await this.parties.auditDraft(
        tx,
        { ...actorOf(auth, client), unitId: input.unitId, unitName: null },
        sale.id,
        itemIds,
        contracts,
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: input.unitId,
          unitName: null,
          action: 'sale.created',
          entityType: 'sale',
          entityId: sale.id,
          changes: {
            unitId: input.unitId,
            customerKind: input.customerKind,
            contractId: contract?.contractId ?? null,
            itemCount: input.items.length,
            total: centsToMoney(totals.total),
          },
        },
        tx,
      );
      return saleView(tx, await loadSale(tx, sale.id, () => true));
    });
  }

  /** A venda travada para gravar: `sales.write` na unidade dela, balcão da unidade e acesso à empresa. */
  async writable(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<SaleRow> {
    const sale = await loadSale(tx, id, this.canRead(auth), true);
    if (!hasAt(auth.grants, sale.unitId, 'sales.write')) throw new ProblemException('access.forbidden');
    this.assertDeskUnit(auth, sale.unitId);
    this.assertCompanyAccess(auth, sale.customerKind, sale.unitId);
    return sale;
  }

  async update(auth: RequestAuth, client: ClientInfo, id: string, input: SaleUpdateInput): Promise<Sale> {
    return this.db.run(async (tx) => {
      const sale = await this.writable(tx, auth, id);
      if (sale.status !== 'draft') throw new ProblemException('sale.invalid_transition');
      assertVersion(sale, input.version);
      this.assertDraftRules(sale.customerKind as SaleCustomerKind, input);
      if (input.agreement && sale.customerKind !== 'person')
        throw fieldError('agreement', 'O convênio é só da venda à pessoa');
      // Sem o campo, o rascunho continua com o convênio que tem; nulo tira.
      const agreementContractId =
        input.agreement === undefined ? sale.agreementContractId : input.agreement?.contractId;
      const contract = await this.pricingOf(tx, { ...sale, agreementContractId }, false);
      // O direito ao convênio foi conferido para quem estava na venda: gente nova pede outra confirmação.
      const known = new Set([sale.payerPersonId, ...sale.items.map((i) => i.beneficiaryPersonId)]);
      const newcomer = [input.payerPersonId, ...input.items.map((i) => i.beneficiaryPersonId)].some(
        (person) => person && !known.has(person),
      );
      if (agreementContractId && input.agreement === undefined && newcomer)
        throw fieldError('agreement', 'A pessoa mudou. Confirme de novo quem tem direito ao convênio');
      // Quem só mexe no resto da venda não passa a constar como quem conferiu.
      const sameAgreement = input.agreement?.contractId === sale.agreementContractId && !newcomer;
      await this.assertPeople(tx, input.payerPersonId, input.items, false);
      await this.validateDraftSources(tx, auth, sale.unitId, input.items, sale.items);
      // Uma nova proposta pode renovar uma já vencida apenas até hoje e com os preços, versão e termo vigentes.
      const hasDeadline = sale.items.some((i) => i.packageOfferUntil);
      const today = hasDeadline
        ? localDateTimeOf(this.clock.now(), auth.units.find((u) => u.id === sale.unitId)!.timezone).date
        : null;
      let renewed = 0;
      for (const prior of sale.items) {
        if (!prior.packageOfferFrom) continue;
        for (const next of input.items) {
          if (
            next.itemKind !== 'package' ||
            next.itemId !== prior.packageId ||
            next.beneficiaryPersonId !== prior.beneficiaryPersonId
          )
            continue;
          const previous = prior.packageOfferUntil?.toISOString().slice(0, 10) ?? null;
          if (previous && today && previous < today && next.packageQuote?.expires === today) {
            renewed++;
            continue;
          }
          if (!next.packageQuote || next.packageQuote.expires !== previous)
            throw new ProblemException('sale.price_changed', {
              detail: 'A proposta mudou. Confira as condições em Revisar proposta antes de salvar.',
            });
        }
      }
      const { listPrices, totals, packageRefs, sources } = await this.priceItems(
        tx,
        sale.unitId,
        input.items,
        input.saleDiscount,
        contract,
      );
      const contracts = await this.contractsFor(tx, auth, sale.unitId, input, sale.items);
      await tx.saleItem.deleteMany({ where: { saleId: sale.id } });
      const itemIds = await this.writeItems(
        tx,
        auth.session.tenantId,
        sale.id,
        input.items,
        listPrices,
        totals,
        1,
        packageRefs,
        contracts,
        sources,
      );
      await this.parties.auditDraft(
        tx,
        { ...actorOf(auth, client), unitId: sale.unitId, unitName: null },
        sale.id,
        itemIds,
        contracts,
      );
      await tx.sale.update({
        where: { id: sale.id },
        data: {
          payerPersonId: input.payerPersonId,
          ...(input.agreement === undefined || sameAgreement ? {} : this.agreementColumns(auth, input.agreement)),
          grossTotal: centsToMoney(totals.gross),
          discountTotal: centsToMoney(totals.discount),
          total: centsToMoney(totals.total),
          saleDiscountKind: input.saleDiscount?.kind ?? null,
          saleDiscountValue: input.saleDiscount?.value ?? null,
          notes: input.notes,
          authorIds: sale.authorIds.includes(auth.user.id) ? sale.authorIds : [...sale.authorIds, auth.user.id],
          updatedBy: auth.user.id,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'sale.updated',
          entityType: 'sale',
          entityId: sale.id,
          changes: {
            before: {
              itemCount: sale.items.length,
              total: m2(sale.total),
              ...(renewed
                ? {
                    offerUntil: sale.items.flatMap((i) =>
                      i.packageOfferUntil ? [i.packageOfferUntil.toISOString().slice(0, 10)] : [],
                    ),
                  }
                : {}),
            },
            after: {
              itemCount: input.items.length,
              total: centsToMoney(totals.total),
              ...(renewed ? { renewed, offerUntil: today } : {}),
            },
          },
        },
        tx,
      );
      return saleView(tx, await loadSale(tx, sale.id, () => true));
    });
  }

  /** Confirma (número, CNPJ, direitos de dose). Chamada também pela aprovação do desconto. */
  private async confirmNow(
    tx: TenantTransactionClient,
    sale: SaleRow,
    by: string,
    extraAuthor: boolean,
  ): Promise<number> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:sale-number:${sale.tenantId}:${sale.unitId}`}))`;
    const [last] = await tx.$queryRaw<{ n: number | null }[]>`
      SELECT max(number) AS n FROM sales WHERE unit_id = ${sale.unitId}::uuid`;
    const number = (last?.n ?? 0) + 1;
    const unit = await tx.unit.findUniqueOrThrow({
      where: { id: sale.unitId },
      select: { legalEntityId: true, timezone: true },
    });
    const desk =
      salesDeskEnabled(this.env.SALES_DESK_UNITS, sale.unitId) ||
      sale.items.some((item) => item.sourceAppointmentItemId || item.packageOfferFrom);
    const day = saleDay(sale.unitId, unit.timezone, this.clock.now());
    // Uma origem já gravada continua protegida mesmo se a unidade desativar o balcão depois.
    await validateAppointmentSources(
      tx,
      day,
      sale.items.map((item) => ({
        sourceAppointmentItemId: item.sourceAppointmentItemId ?? undefined,
        itemId: item.vaccineId ?? '',
        beneficiaryPersonId: item.beneficiaryPersonId,
        intent: item.intent as SaleItemIntent | null,
      })),
      true,
    );
    await tx.sale.update({
      where: { id: sale.id },
      data: {
        status: 'confirmed',
        number,
        legalEntityId: unit.legalEntityId,
        confirmedAt: day.now,
        confirmedBy: by,
        authorIds: extraAuthor && !sale.authorIds.includes(by) ? [...sale.authorIds, by] : sale.authorIds,
        updatedBy: by,
        version: { increment: 1 },
      },
    });
    const rows: Prisma.DoseEntitlementCreateManyInput[] = [];
    const packagePrices = sale.items.some((i) => i.itemKind === 'package')
      ? await currentPrices(tx, sale.unitId, day.now)
      : null;
    // A espera pela numeração pode atravessar a meia-noite ou a troca da tabela.
    // Se algo mudou, a transação inteira volta, inclusive o número e o estado da venda.
    if (sale.items.some((i) => i.packageOfferFrom) && !(await packagesStillCurrent(tx, sale.items)))
      throw new ProblemException('sale.price_changed', { detail: 'Confira a composição e o termo da proposta.' });
    for (const item of sale.items) {
      if (item.itemKind === 'package') {
        if (item.packageOfferFrom) {
          const price = packagePrices?.get(priceKey('package', item.packageId!));
          if (
            price?.price !== m2(item.listPrice) ||
            price.validFrom.getTime() !== item.packageOfferFrom.getTime() ||
            (item.packageOfferUntil && item.packageOfferUntil.toISOString().slice(0, 10) < day.today)
          )
            throw new ProblemException('sale.price_changed', {
              detail: 'A proposta mudou ou venceu antes da confirmação.',
            });
        }
        rows.push(...(await packageEntitlementRows(tx, sale, item, packagePrices!, day.today)));
        continue;
      }
      if (item.itemKind !== 'vaccine') continue;
      for (let dose = 1; dose <= item.quantity; dose += 1) {
        rows.push({
          tenantId: sale.tenantId,
          saleId: sale.id,
          saleItemId: item.id,
          vaccineId: item.vaccineId!,
          beneficiaryPersonId: item.beneficiaryPersonId,
          // Venda à empresa sem o nome do funcionário: a dose é da empresa (decisão 9).
          companyId: item.beneficiaryPersonId ? null : sale.companyId,
          doseIndex: dose,
          intent: item.intent!,
          soldUnitId: sale.unitId,
        });
      }
    }
    if (rows.length) {
      if (desk) await checkExistingRights(tx, day, sale, rows);
      await tx.doseEntitlement.createMany({ data: rows });
      // M07a (ADR-0018): a venda na chegada entra nas doses "a vender" do agendamento da pessoa, hoje, na unidade.
      const created = await tx.doseEntitlement.findMany({
        where: { saleId: sale.id, status: 'pending' },
        select: { id: true, saleItemId: true, vaccineId: true, beneficiaryPersonId: true, intent: true },
        orderBy: [{ saleItemId: 'asc' }, { doseIndex: 'asc' }],
      });
      const sources = new Map(sale.items.map((item) => [item.id, item.sourceAppointmentItemId]));
      // As reservas importadas pertencem à sua dose. Só depois procura encaixes para os outros itens.
      const linked = created.map((row) => ({ ...row, sourceAppointmentItemId: sources.get(row.saleItemId) ?? null }));
      const priority = (item: (typeof linked)[number]) =>
        item.sourceAppointmentItemId ? 0 : desk && item.intent === 'immediate' ? 1 : 2;
      linked.sort((a, b) => priority(a) - priority(b));
      await attachSoldEntitlements(tx, desk ? day : { unitId: sale.unitId }, linked);
      if (desk) await checkImmediateStock(tx, day, sale.items);
    }
    if (sale.customerKind === 'company') {
      await issueInvoice(
        tx,
        {
          id: sale.id,
          tenantId: sale.tenantId,
          unitId: sale.unitId,
          companyId: sale.companyId!,
          contractId: sale.contractId!,
          total: m2(sale.total),
        },
        unit.legalEntityId,
        number,
        by,
      );
    }
    return rows.length;
  }

  /**
   * O rascunho ainda vale: pagador completo, beneficiários ativos e o preço de tabela de cada item igual
   * ao vigente (senão `sale.price_changed`). Vale na confirmação e, de novo, na aprovação do desconto
   * (revisão da 4a, N1): a tabela pode mudar enquanto o pedido espera.
   */
  private async assertStillCurrent(tx: TenantTransactionClient, sale: SaleRow): Promise<void> {
    const items = sale.items.map((i) => ({
      itemKind: i.itemKind as SaleItemKind,
      itemId: (i.vaccineId ?? i.serviceId ?? i.packageId)!,
      beneficiaryPersonId: i.beneficiaryPersonId,
      quantity: i.quantity,
      intent: (i.intent as SaleItemIntent | null) ?? null,
      discount: null,
    }));
    await this.assertPeople(tx, sale.payerPersonId, items, sale.customerKind === 'person');
    if (salesDeskEnabled(this.env.SALES_DESK_UNITS, sale.unitId)) {
      const vaccines = sale.items.flatMap((item) => (item.vaccineId ? [item.vaccineId] : []));
      const services = sale.items.flatMap((item) => (item.serviceId ? [item.serviceId] : []));
      const vaccine = vaccines.length
        ? await tx.vaccine.findFirst({
            where: { id: { in: vaccines }, status: { not: 'active' } },
            select: { id: true },
          })
        : null;
      const service = services.length
        ? await tx.saleService.findFirst({
            where: { id: { in: services }, status: { not: 'active' } },
            select: { id: true },
          })
        : null;
      if (vaccine || service)
        throw new ProblemException('sale.price_changed', {
          detail: 'Uma vacina ou serviço foi desativado. Confira os itens.',
        });
    }
    if (sale.items.some((i) => i.packageOfferUntil)) {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: sale.unitId }, select: { timezone: true } });
      const today = localDateTimeOf(this.clock.now(), unit.timezone).date;
      if (sale.items.some((i) => i.packageOfferUntil && i.packageOfferUntil.toISOString().slice(0, 10) < today))
        throw new ProblemException('sale.price_changed', {
          detail: 'A proposta venceu. Confira a oferta no catálogo antes de confirmar.',
        });
    }
    // O contrato (da empresa ou do convênio) ainda vale, travado até o fim da transação, e o preço é o mesmo.
    const contract = await this.pricingOf(tx, sale, true);
    const prices = await currentPrices(tx, sale.unitId, this.clock.now());
    const changed = sale.items.filter((i) => {
      const item = { itemKind: i.itemKind as SaleItemKind, itemId: (i.vaccineId ?? i.serviceId ?? i.packageId)! };
      const agreed = contract?.price(item) ?? null;
      if (agreed !== null || contract?.payer === 'company') return agreed !== m2(i.listPrice);
      const current = prices.get(priceKey(item.itemKind, item.itemId));
      return (
        !!i.priceContractId ||
        !current ||
        current.price !== m2(i.listPrice) ||
        (!!i.packageOfferFrom && i.packageOfferFrom.getTime() !== current.validFrom.getTime())
      );
    });
    if (changed.length) {
      throw new ProblemException('sale.price_changed', {
        detail: `${String(changed.length)} item(ns) com preço diferente do rascunho.`,
      });
    }
    // M09: o pacote mudou de composição ou de termo (ou foi desativado) desde o rascunho: grave o rascunho de novo.
    if (!(await packagesStillCurrent(tx, sale.items))) {
      throw new ProblemException('sale.price_changed', {
        detail: 'O pacote mudou de composição ou de termo desde o rascunho (ou foi desativado).',
      });
    }
  }

  /**
   * Confirma o rascunho. Desconto acima da alçada ou cortesia (total zero) → pedido de desconto e
   * "aguardando aprovação". Tabela mudou desde o rascunho → `sale.price_changed`.
   */
  async confirm(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<Sale> {
    return this.db.run(async (tx) => {
      const sale = await this.writable(tx, auth, id);
      if (sale.status !== 'draft') throw new ProblemException('sale.invalid_transition');
      assertVersion(sale, version);
      await this.assertStillCurrent(tx, sale);
      const gross = moneyToCents(m2(sale.grossTotal));
      const total = moneyToCents(m2(sale.total));
      const percent = effectiveDiscountPercent(gross - total, gross);
      const courtesy = gross > 0n && total === 0n;
      const limit = await discountLimitAt(tx, auth, sale.unitId);
      if (courtesy || !withinLimit(gross - total, gross, limit)) {
        const request = await tx.saleRequest.create({
          data: {
            tenantId: sale.tenantId,
            saleId: sale.id,
            unitId: sale.unitId,
            kind: 'discount',
            saleVersion: sale.version + 1,
            requestedPercent: percent,
            courtesy,
            requestedBy: auth.user.id,
          },
        });
        await tx.sale.update({
          where: { id: sale.id },
          data: {
            status: 'awaiting_approval',
            authorIds: sale.authorIds.includes(auth.user.id) ? sale.authorIds : [...sale.authorIds, auth.user.id],
            updatedBy: auth.user.id,
            version: { increment: 1 },
          },
        });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: sale.unitId,
            unitName: null,
            action: 'sale.request_created',
            entityType: 'sale_request',
            entityId: request.id,
            changes: { kind: 'discount', discountPercent: percent, courtesy },
          },
          tx,
        );
      } else {
        const entitlements = await this.confirmNow(tx, sale, auth.user.id, true);
        const confirmed = await tx.sale.findUniqueOrThrow({ where: { id: sale.id }, select: { number: true } });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: sale.unitId,
            unitName: null,
            action: 'sale.confirmed',
            entityType: 'sale',
            entityId: sale.id,
            changes: { number: confirmed.number, total: m2(sale.total), discountPercent: percent, entitlements },
          },
          tx,
        );
      }
      return saleView(tx, await loadSale(tx, sale.id, () => true));
    });
  }

  async discard(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<Sale> {
    return this.db.run(async (tx) => {
      const sale = await this.writable(tx, auth, id);
      if (sale.status !== 'draft') throw new ProblemException('sale.invalid_transition');
      assertVersion(sale, version);
      await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: 'discarded',
          discardedAt: this.clock.now(),
          discardedBy: auth.user.id,
          updatedBy: auth.user.id,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'sale.discarded',
          entityType: 'sale',
          entityId: sale.id,
        },
        tx,
      );
      return saleView(tx, await loadSale(tx, sale.id, () => true));
    });
  }

  /** Cancela venda confirmada SEM dinheiro envolvido (nada pago, doses pendentes): sem aprovação (N9). */
  async cancel(auth: RequestAuth, client: ClientInfo, id: string, input: SaleCancelInput): Promise<Sale> {
    return this.db.run(async (tx) => {
      const sale = await this.writable(tx, auth, id);
      if (sale.status !== 'confirmed') throw new ProblemException('sale.invalid_transition');
      assertVersion(sale, input.version);
      if (sale.payments.some((p) => !p.correctedAt) || sale.requests.some((r) => r.status === 'pending')) {
        throw new ProblemException('sale.invalid_transition', {
          detail: 'A venda tem pagamento ou pedido pendente: use o pedido de cancelamento com devolução.',
        });
      }
      // A dose agendada ou reservada sai do agendamento junto (M07a, regra 8); a aplicada não se cancela.
      const notOpen = await tx.doseEntitlement.count({
        where: { saleId: sale.id, status: { notIn: ['pending', 'scheduled', 'reserved'] } },
      });
      if (notOpen > 0) {
        throw new ProblemException('sale.entitlement_not_cancellable');
      }
      // Venda à empresa: com alguma parcela da fatura baixada, o cancelamento é pelo pedido (2.4.9).
      const settled = await tx.financeTitle.count({
        where: { saleId: sale.id, origin: 'sale_invoice', status: { not: 'cancelled' }, settledAmount: { gt: 0 } },
      });
      if (settled > 0) {
        throw new ProblemException('sale.invalid_transition', {
          detail: 'A fatura já tem baixa: use o pedido de cancelamento.',
        });
      }
      await this.cancelAll(tx, sale, auth.user.id, input.reason);
      await this.parties.cancelSentTerms(
        tx,
        { ...actorOf(auth, client), unitId: sale.unitId, unitName: null },
        sale.id,
      );
      if (sale.customerKind === 'company') {
        await reduceInvoice(tx, sale.id, 0n, auth.user.id, `Venda cancelada: ${input.reason}`, this.clock.now());
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'sale.cancelled',
          entityType: 'sale',
          entityId: sale.id,
          changes: { number: sale.number, reason: input.reason },
        },
        tx,
      );
      return saleView(tx, await loadSale(tx, sale.id, () => true));
    });
  }

  /** Cancela todas as doses e itens e fecha a venda (usado também pela aprovação do cancelamento total). */
  async cancelAll(tx: TenantTransactionClient, sale: SaleRow, by: string, reason: string): Promise<void> {
    const now = this.clock.now();
    // M07a (regra 8): as doses agendadas ou reservadas saem do agendamento (reserva liberada) antes de cancelar.
    const scheduled = await tx.doseEntitlement.findMany({
      where: { saleId: sale.id, status: { in: ['scheduled', 'reserved'] } },
      select: { id: true },
    });
    await detachEntitlements(
      tx,
      scheduled.map((e) => e.id),
      by,
      now,
    );
    await tx.doseEntitlement.updateMany({
      where: { saleId: sale.id, status: 'pending' },
      data: { status: 'cancelled', cancelledAt: now, cancelledBy: by },
    });
    for (const item of sale.items) {
      if (item.cancelledQuantity === item.quantity) continue;
      await tx.saleItem.update({ where: { id: item.id }, data: { cancelledQuantity: item.quantity, total: 0 } });
    }
    await recomputeSaleTotals(tx, sale.id, by);
    await tx.sale.update({
      where: { id: sale.id },
      data: { status: 'cancelled', cancelledAt: now, cancelledBy: by, cancelReason: reason, version: { increment: 1 } },
    });
  }

  /**
   * Troca sem devolução (2.4.8, N10): cancela doses pendentes de itens e inclui itens novos, na mesma
   * transação e sem aprovação, quando o novo total cobre o que já foi pago e o desconto dos itens novos
   * cabe na alçada. Se sobrar valor a devolver, é pedido de cancelamento (`sale.exchange_requires_refund`).
   */
  async exchange(auth: RequestAuth, client: ClientInfo, id: string, input: SaleExchangeInput): Promise<Sale> {
    return this.db.run(async (tx) => {
      const sale = await this.writable(tx, auth, id);
      if (sale.status !== 'confirmed' || sale.customerKind !== 'person')
        throw new ProblemException('sale.invalid_transition');
      assertVersion(sale, input.version);
      if (sale.requests.some((r) => r.status === 'pending')) throw new ProblemException('sale.request_pending');
      // M09: o pacote não entra na troca sem devolução: as doses dele saem pelo pedido de cancelamento (P4), e uma
      // venda nova vende o pacote.
      input.cancel.forEach((c, i) => {
        if (sale.items.find((x) => x.id === c.itemId)?.itemKind === 'package') {
          throw fieldError(`cancel.${String(i)}.itemId`, 'As doses do pacote saem pelo pedido de cancelamento');
        }
      });
      const { lines, total: cancelled } = await cancellationOf(tx, sale, input.cancel, 'cancel');
      input.add.forEach((item, i) => {
        if (item.itemKind === 'package') {
          throw fieldError(`add.${String(i)}.itemKind`, 'O pacote não entra na troca; faça uma venda nova');
        }
      });
      await this.assertPeople(tx, sale.payerPersonId, input.add, false);
      // A venda pelo convênio troca pelo preço dele, se ele ainda vale; senão, pela tabela da clínica.
      const contract = await this.pricingOf(tx, sale, true).catch((error: unknown) => {
        if (error instanceof ProblemException) return null;
        throw error;
      });
      const { listPrices, totals, sources } = await this.priceItems(tx, sale.unitId, input.add, null, contract);
      const courtesy = totals.gross > 0n && totals.total === 0n;
      const limit = await discountLimitAt(tx, auth, sale.unitId);
      if (courtesy || !withinLimit(totals.discount, totals.gross, limit)) {
        throw new ProblemException('sale.over_discount_limit');
      }
      const newTotal = moneyToCents(m2(sale.total)) - cancelled + totals.total;
      const paidNet =
        moneyToCents(m2(sale.paidTotal)) -
        moneyToCents(m2(sale.refundedTotal)) -
        moneyToCents(m2(sale.refundPendingTotal));
      if (newTotal < paidNet) throw new ProblemException('sale.exchange_requires_refund');

      const immediate =
        salesDeskEnabled(this.env.SALES_DESK_UNITS, sale.unitId) &&
        input.add.some((item) => item.intent === 'immediate');
      if (immediate) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:sale-number:${sale.tenantId}:${sale.unitId}`}))`;
      }
      const now = this.clock.now();
      // O total só é regravado no fim, já com a troca inteira (o novo total cobre o pago).
      const first = Math.max(0, ...sale.items.map((i) => i.position)) + 1;
      await this.writeItems(tx, sale.tenantId, sale.id, input.add, listPrices, totals, first, [], [], sources);
      const added = await tx.saleItem.findMany({
        where: { saleId: sale.id, position: { gte: first } },
        orderBy: { position: 'asc' },
      });
      const rows: Prisma.DoseEntitlementCreateManyInput[] = [];
      for (const item of added) {
        if (item.itemKind !== 'vaccine') continue;
        for (let dose = 1; dose <= item.quantity; dose += 1) {
          rows.push({
            tenantId: sale.tenantId,
            saleId: sale.id,
            saleItemId: item.id,
            vaccineId: item.vaccineId!,
            beneficiaryPersonId: item.beneficiaryPersonId,
            doseIndex: dose,
            intent: item.intent!,
            soldUnitId: sale.unitId,
          });
        }
      }
      if (rows.length) await tx.doseEntitlement.createMany({ data: rows });
      await applyCancellation(tx, lines, auth.user.id, now);
      await this.parties.cancelSentTerms(
        tx,
        { ...actorOf(auth, client), unitId: sale.unitId, unitName: null },
        sale.id,
      );
      if (immediate) {
        const timezone = auth.units.find((unit) => unit.id === sale.unitId)!.timezone;
        await checkImmediateStock(tx, saleDay(sale.unitId, timezone, now), added, 'add');
      }
      await recomputeSaleTotals(tx, sale.id, auth.user.id);
      if (!sale.authorIds.includes(auth.user.id)) {
        await tx.sale.update({
          where: { id: sale.id },
          data: { authorIds: [...sale.authorIds, auth.user.id], updatedBy: auth.user.id, version: { increment: 1 } },
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'sale.exchanged',
          entityType: 'sale',
          entityId: sale.id,
          changes: {
            number: sale.number,
            cancelledItems: lines.length,
            addedItems: added.length,
            total: centsToMoney(newTotal),
            reason: input.reason,
          },
        },
        tx,
      );
      return saleView(tx, await loadSale(tx, sale.id, () => true));
    });
  }

  // ---------------------------------------------------------------- pedidos (fila)

  async requests(auth: RequestAuth, query: SaleRequestListQueryParsed): Promise<SaleRequestPage> {
    this.assertUnit(auth, query.unitId, 'sales.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('sale_requests', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const mine = query.awaitingMyApproval === 'true';
      const rows = await tx.saleRequest.findMany({
        where: {
          unitId: query.unitId,
          ...(query.status ? { status: query.status } : {}),
          ...(query.kind ? { kind: query.kind } : {}),
          ...(mine
            ? {
                status: 'pending',
                requestedBy: { not: auth.user.id },
                sale: { NOT: { authorIds: { has: auth.user.id } } },
              }
            : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      if (mine && !hasAt(auth.grants, query.unitId, 'sales.approve')) return { items: [], nextCursor: null };
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('sale_requests', owner, { name: last.id, id: last.id }),
      );
      const sales = await tx.sale.findMany({
        where: { id: { in: page.items.map((r) => r.saleId) } },
        include: SALE_INCLUDE,
      });
      return { items: await requestViews(tx, sales, page.items), nextCursor: page.nextCursor };
    });
  }

  async getRequest(auth: RequestAuth, id: string): Promise<SaleRequest> {
    return this.db.run(async (tx) => {
      const request = await tx.saleRequest.findUnique({ where: { id } });
      if (!request) throw new ProblemException('resource.not_found');
      const sale = await loadSale(tx, request.saleId, this.canRead(auth));
      return (await requestViews(tx, [sale], [sale.requests.find((r) => r.id === id)!]))[0]!;
    });
  }

  /**
   * Trava a venda e o pedido (ordem global: venda → pedido) e confere: pendente, de outra pessoa que não
   * é autora da venda, na versão vista. Devolve a venda e o pedido.
   */
  async lockDecision(tx: TenantTransactionClient, auth: RequestAuth, id: string) {
    const head = await tx.saleRequest.findUnique({ where: { id }, select: { saleId: true } });
    if (!head) throw new ProblemException('resource.not_found');
    const sale = await loadSale(tx, head.saleId, this.canRead(auth), true);
    await tx.$queryRaw`SELECT id FROM sale_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const request = sale.requests.find((r) => r.id === id)!;
    if (request.status !== 'pending') throw new ProblemException('sale.invalid_transition');
    return { sale, request };
  }

  assertDecider(auth: RequestAuth, sale: SaleRow, request: { requestedBy: string }): void {
    if (!hasAt(auth.grants, sale.unitId, 'sales.approve')) throw new ProblemException('access.forbidden');
    if (request.requestedBy === auth.user.id || sale.authorIds.includes(auth.user.id)) {
      throw new ProblemException('sale.self_approval');
    }
  }

  /** Aprova o pedido de DESCONTO (os de correção e cancelamento: `SalePaymentsService`). */
  async approveDiscount(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: SaleRequestApproveInput,
  ) {
    const { sale, request } = await this.lockDecision(tx, auth, id);
    this.assertDecider(auth, sale, request);
    if (sale.version !== input.saleVersion || sale.status !== 'awaiting_approval') {
      throw new ProblemException('resource.version_conflict');
    }
    await this.assertStillCurrent(tx, sale);
    const limit = await discountLimitAt(tx, auth, sale.unitId);
    const gross = moneyToCents(m2(sale.grossTotal));
    if (!withinLimit(gross - moneyToCents(m2(sale.total)), gross, limit)) {
      throw new ProblemException('sale.over_discount_limit');
    }
    await tx.saleRequest.update({
      where: { id },
      data: { status: 'approved', decidedAt: this.clock.now(), decidedBy: auth.user.id, decisionNote: input.note },
    });
    const entitlements = await this.confirmNow(tx, sale, auth.user.id, false);
    const confirmed = await tx.sale.findUniqueOrThrow({ where: { id: sale.id }, select: { number: true } });
    for (const action of ['sale.request_approved', 'sale.confirmed'] as const) {
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action,
          entityType: action === 'sale.confirmed' ? 'sale' : 'sale_request',
          entityId: action === 'sale.confirmed' ? sale.id : id,
          changes:
            action === 'sale.confirmed'
              ? {
                  number: confirmed.number,
                  total: m2(sale.total),
                  discountPercent: m2(request.requestedPercent!),
                  entitlements,
                }
              : { kind: 'discount', number: confirmed.number, discountPercent: m2(request.requestedPercent!) },
        },
        tx,
      );
    }
  }

  /** Rejeita (outra pessoa, motivo) ou retira (o autor) um pedido de desconto: a venda volta a rascunho. */
  async closeDiscount(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    decision: { kind: 'reject'; reason: string } | { kind: 'withdraw' },
  ): Promise<void> {
    const { sale, request } = await this.lockDecision(tx, auth, id);
    if (decision.kind === 'reject') this.assertDecider(auth, sale, request);
    else if (request.requestedBy !== auth.user.id) throw new ProblemException('access.forbidden');
    await tx.saleRequest.update({
      where: { id },
      data: {
        status: decision.kind === 'reject' ? 'rejected' : 'withdrawn',
        decidedAt: this.clock.now(),
        decidedBy: auth.user.id,
        decisionNote: decision.kind === 'reject' ? decision.reason : null,
        // A chave PIX do pedido não fica depois da decisão (LGPD, revisão da 4a, S8).
        paymentKeyCiphertext: null,
      },
    });
    if (request.kind === 'discount') {
      await tx.sale.update({
        where: { id: sale.id },
        data: { status: 'draft', updatedBy: auth.user.id, version: { increment: 1 } },
      });
    }
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: sale.unitId,
        unitName: null,
        action: decision.kind === 'reject' ? 'sale.request_rejected' : 'sale.request_withdrawn',
        entityType: 'sale_request',
        entityId: id,
        changes: {
          kind: request.kind,
          number: sale.number,
          ...(decision.kind === 'reject' ? { reason: decision.reason } : {}),
        },
      },
      tx,
    );
  }

  // ---------------------------------------------------------------- direitos de dose

  async entitlements(auth: RequestAuth, query: DoseEntitlementListQueryParsed): Promise<DoseEntitlementPage> {
    // Quem vende ou quem aplica (a fila da sala de vacina, M08): sem preço nem pagador no retorno.
    if (!unitsWith(auth.grants, auth.units, 'applications.write').includes(query.unitId)) {
      this.assertUnit(auth, query.unitId, 'sales.read');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('dose_entitlements', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const aliases = query.personId ? await personAliases(tx, query.personId) : null;
      // (0.37.0) Só a dose pedida, se ela vale nesta unidade (a fila abre a dose do link da agenda sem a pessoa).
      if (query.entitlementId && !(await this.entitlementUsableAt(tx, query.entitlementId, query.unitId))) {
        return { items: [], nextCursor: null };
      }
      // Com a pessoa: também as doses vendidas em outra unidade que valem nesta (M09 Q1 e M10-2; mesmo saldo).
      const elsewhere = aliases && !query.saleId ? await dosesUsableAt(tx, query.unitId, aliases) : [];
      const rows = await tx.doseEntitlement.findMany({
        where: {
          ...(query.entitlementId
            ? { id: query.entitlementId }
            : elsewhere.length
              ? { OR: [{ soldUnitId: query.unitId }, { id: { in: elsewhere } }] }
              : { soldUnitId: query.unitId }),
          ...(query.saleId ? { saleId: query.saleId } : {}),
          ...(aliases ? { beneficiaryPersonId: { in: aliases } } : {}),
          ...(query.status ? { status: query.status } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        include: { sale: { select: { number: true } } },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('dose_entitlements', owner, { name: last.id, id: last.id }),
      );
      return { items: await this.toEntitlements(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  /**
   * (0.37.0) A dose vale na unidade: vendida nela ou, vendida em outra, entre as que valem nesta para a pessoa da dose
   * (`dosesUsableAt`, M09 Q1 e M10-2). Dose inexistente (ou de outra rede, pela RLS): não vale.
   */
  private async entitlementUsableAt(tx: TenantTransactionClient, id: string, unitId: string): Promise<boolean> {
    const dose = await tx.doseEntitlement.findUnique({
      where: { id },
      select: { soldUnitId: true, beneficiaryPersonId: true },
    });
    if (!dose) return false;
    if (dose.soldUnitId === unitId) return true;
    if (!dose.beneficiaryPersonId) return false;
    return (await dosesUsableAt(tx, unitId, [dose.beneficiaryPersonId])).includes(id);
  }

  private async toEntitlements(
    tx: TenantTransactionClient,
    rows: Prisma.DoseEntitlementGetPayload<{ include: { sale: { select: { number: true } } } }>[],
  ): Promise<DoseEntitlement[]> {
    const [vaccines, people] = await Promise.all([
      tx.vaccine.findMany({ where: { id: { in: rows.map((r) => r.vaccineId) } }, select: { id: true, name: true } }),
      tx.patient.findMany({
        where: { id: { in: rows.map((r) => r.beneficiaryPersonId).filter((x): x is string => !!x) } },
        select: { id: true, fullName: true, socialName: true },
      }),
    ]);
    const vaccine = new Map(vaccines.map((v) => [v.id, v.name]));
    const person = new Map(people.map((p) => [p.id, displayNameOf(p)]));
    const packageOf = await packageDoses(tx, rows, this.clock.now());
    return rows.map((r) => ({
      id: r.id,
      saleId: r.saleId,
      saleNumber: r.sale.number ?? 0,
      saleItemId: r.saleItemId,
      soldUnitId: r.soldUnitId,
      vaccineId: r.vaccineId,
      vaccineName: vaccine.get(r.vaccineId) ?? '',
      beneficiary: r.beneficiaryPersonId
        ? { personId: r.beneficiaryPersonId, name: person.get(r.beneficiaryPersonId) ?? '' }
        : null,
      doseIndex: r.doseIndex,
      intent: r.intent as SaleItemIntent,
      status: r.status as DoseEntitlementStatus,
      applicationUnitId: r.applicationUnitId,
      createdAt: r.createdAt.toISOString(),
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      ...(packageOf.has(r.id) ? { package: packageOf.get(r.id)! } : {}),
    }));
  }

  /**
   * M09 (P6): as vacinas ativas da mesma linha do cartão da dose do pacote, menos a atual, para o diálogo de troca.
   * Dose de outra unidade (sem `sales.write` nela) ou inexistente: `resource.not_found`.
   */
  async packageSwapOptions(auth: RequestAuth, id: string): Promise<PackageSwapOptions> {
    return this.db.run(async (tx) => {
      const dose = await tx.doseEntitlement.findUnique({
        where: { id },
        select: { soldUnitId: true, vaccineId: true, packageItemPosition: true },
      });
      if (!dose || !hasAt(auth.grants, dose.soldUnitId, 'sales.write'))
        throw new ProblemException('resource.not_found');
      if (dose.packageItemPosition === null) throw fieldError('id', 'Esta dose não é de pacote');
      const current = await tx.vaccine.findUniqueOrThrow({
        where: { id: dose.vaccineId },
        select: { cardGroup: true },
      });
      const options = current.cardGroup
        ? await tx.vaccine.findMany({
            where: { status: 'active', cardGroup: current.cardGroup, id: { not: dose.vaccineId } },
            select: { id: true, name: true },
            orderBy: { name: 'asc' },
          })
        : [];
      return {
        entitlementId: id,
        cardGroup: (current.cardGroup as VaccineCardGroup | null) ?? null,
        items: options.map((v) => ({ vaccineId: v.id, vaccineName: v.name })),
      };
    });
  }

  /** Troca o beneficiário de uma dose pendente da venda a pessoa (paciente ativo; auditado). */
  async changeBeneficiary(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: EntitlementBeneficiaryInput,
  ): Promise<DoseEntitlement> {
    return this.db.run(async (tx) => {
      const head = await tx.doseEntitlement.findUnique({ where: { id }, select: { saleId: true } });
      if (!head) throw new ProblemException('resource.not_found');
      const sale = await this.writable(tx, auth, head.saleId);
      await tx.$queryRaw`SELECT id FROM dose_entitlements WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.doseEntitlement.findUniqueOrThrow({ where: { id } });
      if (row.status !== 'pending' || !row.beneficiaryPersonId)
        throw new ProblemException('sale.entitlement_not_cancellable');
      const person = await tx.patient.findUnique({
        where: { id: input.beneficiaryPersonId },
        select: { status: true, isPatient: true },
      });
      if (!person || person.status !== 'active' || !person.isPatient)
        throw new ProblemException('sale.beneficiary_required');
      const updated = await tx.doseEntitlement.update({
        where: { id },
        data: { beneficiaryPersonId: input.beneficiaryPersonId },
        include: { sale: { select: { number: true } } },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'dose_entitlement.beneficiary_changed',
          entityType: 'dose_entitlement',
          entityId: id,
          changes: {
            saleId: sale.id,
            fromPersonId: row.beneficiaryPersonId,
            toPersonId: input.beneficiaryPersonId,
            reason: input.reason,
          },
        },
        tx,
      );
      return (await this.toEntitlements(tx, [updated]))[0]!;
    });
  }

  async getEntitlement(auth: RequestAuth, id: string): Promise<DoseEntitlement> {
    return this.db.run(async (tx) => {
      const row = await tx.doseEntitlement.findUnique({
        where: { id },
        include: { sale: { select: { number: true } } },
      });
      if (!row || !hasAt(auth.grants, row.soldUnitId, 'sales.read')) throw new ProblemException('resource.not_found');
      return (await this.toEntitlements(tx, [row]))[0]!;
    });
  }
}
