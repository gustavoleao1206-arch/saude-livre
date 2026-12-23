import type {
  BankConfirmation,
  CardBrand,
  CardMode,
  PaymentMethod,
  RefundMethod,
  RefundStatus,
  Sale,
  PackageSaleWarning,
  SaleItemIntent,
  SaleItemKind,
  SalePayment,
  SalePaymentStatus,
  SaleRefund,
  SaleRequest,
  SaleRequestKind,
  SaleRequestStatus,
  SaleStatus,
  SaleBilling,
  SaleCompany,
  SaleInvoiceInstallment,
} from '@sl/contracts';
import { centsToMoney, moneyToCents } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { displayNameOf } from '../patients/patient-rules.js';
import { invoiceOf } from './sale-invoice.js';
import { packagePartiesView } from './sale-parties.service.js';

export const SALE_INCLUDE = {
  items: { orderBy: { position: 'asc' } },
  payments: { orderBy: { receivedAt: 'asc' } },
  refunds: { orderBy: { createdAt: 'asc' } },
  requests: { orderBy: { requestedAt: 'asc' } },
} as const satisfies Prisma.SaleInclude;
export type SaleRow = Prisma.SaleGetPayload<{ include: typeof SALE_INCLUDE }>;

type PaymentRow = SaleRow['payments'][number];
type RefundRow = SaleRow['refunds'][number];
type RequestRow = SaleRow['requests'][number];

export interface RequestItemJson {
  readonly itemId: string;
  readonly quantity: number;
  readonly amount: string;
  /** M09: as doses escolhidas do pacote (ausente nos outros itens). */
  readonly entitlementIds?: readonly string[];
}
export interface RefundPlanJson {
  readonly paymentId: string;
  readonly method: RefundMethod;
  readonly amount: string;
}

const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);

/** Nomes que a visão precisa (pessoas, usuários, itens, maquininhas), numa leitura só. */
async function namesFor(tx: TenantTransactionClient, sales: readonly SaleRow[]) {
  const personIds = new Set<string>();
  const userIds = new Set<string>();
  const vaccineIds = new Set<string>();
  const serviceIds = new Set<string>();
  const packageIds = new Set<string>();
  const packageVersionIds = new Set<string>();
  const packageTermIds = new Set<string>();
  const acquirerIds = new Set<string>();
  const companyIds = new Set<string>();
  const contractIds = new Set<string>();
  for (const s of sales) {
    if (s.payerPersonId) personIds.add(s.payerPersonId);
    if (s.companyId) companyIds.add(s.companyId);
    if (s.contractId) contractIds.add(s.contractId);
    if (s.agreementContractId) contractIds.add(s.agreementContractId);
    for (const u of [s.createdBy, s.confirmedBy, s.cancelledBy, s.agreementConfirmedBy]) if (u) userIds.add(u);
    for (const i of s.items) {
      if (i.beneficiaryPersonId) personIds.add(i.beneficiaryPersonId);
      if (i.vaccineId) vaccineIds.add(i.vaccineId);
      if (i.serviceId) serviceIds.add(i.serviceId);
      if (i.packageId) packageIds.add(i.packageId);
      if (i.packageVersionId) packageVersionIds.add(i.packageVersionId);
      if (i.packageTermId) packageTermIds.add(i.packageTermId);
      if (i.priceContractId) contractIds.add(i.priceContractId);
    }
    for (const p of s.payments) {
      userIds.add(p.receivedBy);
      if (p.correctedBy) userIds.add(p.correctedBy);
      if (p.acquirerId) acquirerIds.add(p.acquirerId);
    }
    for (const r of s.refunds) for (const u of [r.createdBy, r.executedBy, r.reroutedBy]) if (u) userIds.add(u);
    for (const r of s.requests) {
      for (const u of [r.requestedBy, r.decidedBy]) if (u) userIds.add(u);
      // M09: a troca de vacina do pacote mostra as duas vacinas.
      for (const v of [r.swapFromVaccineId, r.swapVaccineId]) if (v) vaccineIds.add(v);
    }
  }
  // M09: o nome do pacote, o número da versão da composição e a versão do termo gravados no item.
  const [packages, packageVersions, packageTerms] = await Promise.all([
    packageIds.size
      ? tx.vaccinePackage.findMany({ where: { id: { in: [...packageIds] } }, select: { id: true, name: true } })
      : [],
    packageVersionIds.size
      ? tx.vaccinePackageVersion.findMany({
          where: { id: { in: [...packageVersionIds] } },
          select: { id: true, number: true },
        })
      : [],
    packageTermIds.size
      ? tx.packageTerm.findMany({ where: { id: { in: [...packageTermIds] } }, select: { id: true, version: true } })
      : [],
  ]);
  const contracts = contractIds.size
    ? await tx.companyContract.findMany({
        where: { id: { in: [...contractIds] } },
        select: { id: true, number: true, companyId: true },
      })
    : [];
  // O convênio mostra a empresa dele; a venda continua sendo da pessoa.
  for (const k of contracts) companyIds.add(k.companyId);
  const [people, users, vaccines, services, acquirers, units, companies] = await Promise.all([
    tx.patient.findMany({
      where: { id: { in: [...personIds] } },
      select: { id: true, fullName: true, socialName: true },
    }),
    tx.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true } }),
    tx.vaccine.findMany({ where: { id: { in: [...vaccineIds] } }, select: { id: true, name: true } }),
    tx.saleService.findMany({ where: { id: { in: [...serviceIds] } }, select: { id: true, name: true } }),
    tx.cardAcquirer.findMany({ where: { id: { in: [...acquirerIds] } }, select: { id: true, name: true } }),
    tx.unit.findMany({ select: { id: true, name: true } }),
    companyIds.size
      ? tx.clientCompany.findMany({
          where: { id: { in: [...companyIds] } },
          select: { id: true, cnpj: true, corporateName: true, tradeName: true },
        })
      : [],
  ]);
  return {
    person: new Map(people.map((p) => [p.id, displayNameOf(p)])),
    user: new Map(users.map((u) => [u.id, u.name])),
    item: new Map([...vaccines, ...services, ...packages].map((x) => [x.id, x.name])),
    packageVersion: new Map(packageVersions.map((v) => [v.id, v.number])),
    packageTerm: new Map(packageTerms.map((t) => [t.id, t.version])),
    acquirer: new Map(acquirers.map((a) => [a.id, a.name])),
    unit: new Map(units.map((u) => [u.id, u.name])),
    company: new Map(companies.map((c) => [c.id, c])),
    contractNumber: new Map(contracts.map((k) => [k.id, k.number])),
    contractCompany: new Map(contracts.map((k) => [k.id, k.companyId])),
  };
}

/** O contrato que deu o preço, com o nome da empresa dele. */
function contractRef(contractId: string, names: Names) {
  const company = names.company.get(names.contractCompany.get(contractId) ?? '');
  return {
    contractId,
    contractNumber: names.contractNumber.get(contractId) ?? 1,
    companyName: company?.tradeName ?? company?.corporateName ?? '',
  };
}

/** Nome de quem compra: o pagador (venda a pessoa) ou a empresa (nome fantasia ou razão social). */
export function customerName(sale: SaleRow, names: Names): string {
  if (sale.companyId) {
    const c = names.company.get(sale.companyId);
    // (0.6.1) Razão social, como na lista mínima das empresas (o nome fantasia fica no detalhe da venda).
    return c ? c.corporateName : '';
  }
  return sale.payerPersonId ? (names.person.get(sale.payerPersonId) ?? '') : '';
}

/** Empresa e contrato da venda à empresa (4b). */
function saleCompany(sale: SaleRow, names: Names): SaleCompany | null {
  if (!sale.companyId || !sale.contractId) return null;
  const c = names.company.get(sale.companyId);
  return {
    companyId: sale.companyId,
    cnpj: c?.cnpj ?? '',
    corporateName: c?.corporateName ?? '',
    tradeName: c?.tradeName ?? null,
    contractId: sale.contractId,
    contractNumber: names.contractNumber.get(sale.contractId) ?? 1,
  };
}
type Names = Awaited<ReturnType<typeof namesFor>>;

const stamp = (names: Names, at: Date | null, userId: string | null) =>
  at && userId ? { at: at.toISOString(), userId, name: names.user.get(userId) ?? '' } : null;

/** Confirmação bancária do pagamento (2.4.6): dinheiro não tem; os outros, pelos títulos baixados. */
async function confirmations(
  tx: TenantTransactionClient,
  payments: readonly PaymentRow[],
): Promise<Map<string, BankConfirmation>> {
  const ids = payments.filter((p) => p.method !== 'cash').map((p) => p.id);
  const titles = ids.length
    ? await tx.financeTitle.findMany({
        where: { paymentId: { in: ids }, status: { not: 'cancelled' } },
        select: { paymentId: true, status: true },
      })
    : [];
  const out = new Map<string, BankConfirmation>();
  for (const p of payments) {
    if (p.method === 'cash') {
      out.set(p.id, 'not_applicable');
      continue;
    }
    const own = titles.filter((t) => t.paymentId === p.id);
    out.set(p.id, own.length > 0 && own.every((t) => t.status === 'settled') ? 'confirmed' : 'pending');
  }
  return out;
}

function toPayment(
  p: PaymentRow,
  names: Names,
  bank: Map<string, BankConfirmation>,
  correctionReason?: string,
): SalePayment {
  return {
    id: p.id,
    method: p.method as PaymentMethod,
    amount: m2(p.amount),
    tendered: p.tendered ? m2(p.tendered) : null,
    change: p.changeAmount ? m2(p.changeAmount) : null,
    acquirerName: p.acquirerId ? (names.acquirer.get(p.acquirerId) ?? null) : null,
    cardBrand: (p.cardBrand as CardBrand | null) ?? null,
    cardMode: (p.cardMode as CardMode | null) ?? null,
    installments: p.installments,
    nsu: p.nsu,
    pixE2eId: p.pixE2eId,
    bankReference: p.bankReference,
    receiptNumber: p.receiptNumber,
    unitId: p.unitId,
    sessionId: p.sessionId,
    received: stamp(names, p.receivedAt, p.receivedBy)!,
    bankConfirmation: bank.get(p.id) ?? 'pending',
    corrected:
      p.correctedAt && p.correctedBy
        ? { ...stamp(names, p.correctedAt, p.correctedBy)!, reason: correctionReason ?? p.correctionReason ?? '' }
        : null,
  };
}

function toRefund(r: RefundRow, sale: SaleRow, names: Names, payments: Map<string, PaymentRow>): SaleRefund {
  return {
    id: r.id,
    saleId: r.saleId,
    saleNumber: sale.number ?? 0,
    unitId: r.unitId,
    paymentId: r.paymentId,
    paymentMethod: (payments.get(r.paymentId)?.method ?? 'cash') as PaymentMethod,
    method: r.method as RefundMethod,
    amount: m2(r.amount),
    status: r.status as RefundStatus,
    pixKeyMasked: r.paymentKeyHint ? `•••• ${r.paymentKeyHint}` : null,
    reversalNsu: r.reversalNsu,
    receiptNumber: r.receiptNumber,
    created: stamp(names, r.createdAt, r.createdBy)!,
    executed: stamp(names, r.executedAt, r.executedBy),
    rerouted:
      r.reroutedAt && r.reroutedBy
        ? { ...stamp(names, r.reroutedAt, r.reroutedBy)!, reason: r.rerouteReason ?? '' }
        : null,
  };
}

function toRequest(
  r: RequestRow,
  sale: SaleRow,
  names: Names,
  payments: Map<string, PaymentRow>,
  bank: Map<string, BankConfirmation>,
  invoice: SaleInvoiceInstallment[],
): SaleRequest {
  const items = (r.items as unknown as RequestItemJson[]).map((i) => {
    const item = sale.items.find((x) => x.id === i.itemId);
    const itemId = item?.vaccineId ?? item?.serviceId ?? item?.packageId ?? '';
    return {
      itemId: i.itemId,
      itemName: names.item.get(itemId) ?? '',
      beneficiaryName: item?.beneficiaryPersonId ? (names.person.get(item.beneficiaryPersonId) ?? null) : null,
      quantity: i.quantity,
      amount: i.amount,
    };
  });
  const plan = (r.refundPlan as unknown as RefundPlanJson[]).map((p) => ({
    paymentId: p.paymentId,
    paymentMethod: (payments.get(p.paymentId)?.method ?? 'cash') as PaymentMethod,
    method: p.method,
    amount: p.amount,
    // 0.6.4: quem recebeu o pagamento não decide a devolução dele (decisão 22).
    receivedById: payments.get(p.paymentId)?.receivedBy ?? null,
  }));
  const payment = r.paymentId ? payments.get(r.paymentId) : undefined;
  return {
    id: r.id,
    saleId: sale.id,
    saleNumber: sale.number,
    unitId: r.unitId,
    kind: r.kind as SaleRequestKind,
    status: r.status as SaleRequestStatus,
    saleVersion: r.saleVersion,
    customerKind: sale.customerKind as 'person' | 'company',
    payerName: customerName(sale, names),
    grossTotal: m2(sale.grossTotal),
    discountTotal: m2(sale.discountTotal),
    total: m2(sale.total),
    discountPercent: r.requestedPercent ? m2(r.requestedPercent) : null,
    courtesy: r.courtesy,
    payment: payment ? toPayment(payment, names, bank) : null,
    items,
    newTotal: r.newTotal ? m2(r.newTotal) : null,
    refundPlan: plan,
    refundTotal: m2(r.refundTotal),
    hasPixKey: r.paymentKeyCiphertext !== null,
    invoice,
    reason: r.reason,
    requested: stamp(names, r.requestedAt, r.requestedBy)!,
    decided: stamp(names, r.decidedAt, r.decidedBy),
    decisionNote: r.decisionNote,
    ...(r.swapEntitlementId && r.swapFromVaccineId && r.swapVaccineId
      ? {
          swap: {
            entitlementId: r.swapEntitlementId,
            fromVaccineId: r.swapFromVaccineId,
            fromVaccineName: names.item.get(r.swapFromVaccineId) ?? '',
            toVaccineId: r.swapVaccineId,
            toVaccineName: names.item.get(r.swapVaccineId) ?? '',
          },
        }
      : {}),
  };
}

/** Visão completa da venda (2.4.16: nada de CPF; pessoas só por nome de exibição). */
export async function saleView(tx: TenantTransactionClient, sale: SaleRow): Promise<Sale> {
  const names = await namesFor(tx, [sale]);
  const warnings = await packageWarnings(tx, sale);
  const contracts = await packagePartiesView(
    tx,
    sale.items.filter((i) => i.itemKind === 'package').map((i) => i.id),
  );
  const bank = await confirmations(tx, sale.payments);
  const payments = new Map(sale.payments.map((p) => [p.id, p]));
  const counts = await tx.doseEntitlement.groupBy({
    by: ['status'],
    where: { saleId: sale.id },
    _count: { _all: true },
  });
  const count = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
  const paidNet =
    moneyToCents(m2(sale.paidTotal)) - moneyToCents(m2(sale.refundedTotal)) - moneyToCents(m2(sale.refundPendingTotal));
  const open = moneyToCents(m2(sale.total)) - paidNet;
  const invoice = sale.customerKind === 'company' ? await invoiceOf(tx, sale.id) : [];
  return {
    id: sale.id,
    unitId: sale.unitId,
    unitName: names.unit.get(sale.unitId) ?? '',
    legalEntityId: sale.legalEntityId,
    number: sale.number,
    customerKind: sale.customerKind as 'person' | 'company',
    payer: sale.payerPersonId
      ? { personId: sale.payerPersonId, name: names.person.get(sale.payerPersonId) ?? '' }
      : null,
    company: saleCompany(sale, names),
    ...(sale.agreementContractId
      ? {
          agreement: {
            ...contractRef(sale.agreementContractId, names),
            confirmed: stamp(names, sale.agreementConfirmedAt, sale.agreementConfirmedBy)!,
          },
        }
      : {}),
    billing: sale.billing as SaleBilling,
    invoice,
    status: sale.status as SaleStatus,
    paymentStatus: sale.paymentStatus as SalePaymentStatus,
    grossTotal: m2(sale.grossTotal),
    discountTotal: m2(sale.discountTotal),
    total: m2(sale.total),
    paidTotal: m2(sale.paidTotal),
    refundedTotal: m2(sale.refundedTotal),
    refundPendingTotal: m2(sale.refundPendingTotal),
    openBalance: centsToMoney(open > 0n ? open : 0n),
    saleDiscount:
      sale.saleDiscountKind && sale.saleDiscountValue
        ? { kind: sale.saleDiscountKind as 'percent' | 'amount', value: m2(sale.saleDiscountValue) }
        : null,
    items: sale.items.map((i) => {
      const itemId = (i.vaccineId ?? i.serviceId ?? i.packageId)!;
      return {
        id: i.id,
        itemKind: i.itemKind as SaleItemKind,
        itemId,
        itemName: names.item.get(itemId) ?? '',
        ...(i.sourceAppointmentItemId ? { sourceAppointmentItemId: i.sourceAppointmentItemId } : {}),
        ...(i.packageOfferFrom && i.packageVersionId && i.packageTermId
          ? {
              packageQuote: {
                unitId: sale.unitId,
                versionId: i.packageVersionId,
                termId: i.packageTermId,
                price: m2(i.listPrice),
                validFrom: i.packageOfferFrom.toISOString(),
                expires: i.packageOfferUntil?.toISOString().slice(0, 10) ?? null,
              },
            }
          : {}),
        beneficiary: i.beneficiaryPersonId
          ? { personId: i.beneficiaryPersonId, name: names.person.get(i.beneficiaryPersonId) ?? '' }
          : null,
        quantity: i.quantity,
        cancelledQuantity: i.cancelledQuantity,
        intent: (i.intent as SaleItemIntent | null) ?? null,
        listPrice: m2(i.listPrice),
        ...(i.priceContractId
          ? {
              priceSource: {
                ...contractRef(i.priceContractId, names),
                tableSequence: i.priceTableSequence ?? 0,
                regularPrice: i.regularPrice ? m2(i.regularPrice) : null,
              },
            }
          : {}),
        discount:
          i.itemDiscountKind && i.itemDiscountValue
            ? { kind: i.itemDiscountKind as 'percent' | 'amount', value: m2(i.itemDiscountValue) }
            : null,
        discountAmount: m2(i.discountAmount),
        total: m2(i.total),
        ...(i.packageVersionId && i.packageTermId
          ? {
              package: {
                versionId: i.packageVersionId,
                versionNumber: names.packageVersion.get(i.packageVersionId) ?? 1,
                termVersion: names.packageTerm.get(i.packageTermId) ?? 1,
                warnings: warnings.get(i.id) ?? [],
                // ADR-0065: quem contrata, representa e assume a dívida, e a situação do termo.
                ...contracts.get(i.id),
              },
            }
          : {}),
      };
    }),
    payments: sale.payments.map((p) => toPayment(p, names, bank)),
    refunds: sale.refunds.map((r) => toRefund(r, sale, names, payments)),
    requests: sale.requests.map((r) => toRequest(r, sale, names, payments, bank, invoice)),
    entitlements: {
      pending: count('pending'),
      cancelled: count('cancelled'),
      other: counts.reduce((a, c) => a + c._count._all, 0) - count('pending') - count('cancelled'),
    },
    notes: sale.notes,
    created: stamp(names, sale.createdAt, sale.createdBy)!,
    confirmed: stamp(names, sale.confirmedAt, sale.confirmedBy),
    cancelled:
      sale.cancelledAt && sale.cancelledBy
        ? { ...stamp(names, sale.cancelledAt, sale.cancelledBy)!, reason: sale.cancelReason ?? '' }
        : null,
    version: sale.version,
  };
}

/** Pedidos com a venda de cada um (fila de aprovações). */
export async function requestViews(
  tx: TenantTransactionClient,
  sales: readonly SaleRow[],
  requests: readonly RequestRow[],
) {
  const names = await namesFor(tx, sales);
  const out: SaleRequest[] = [];
  for (const r of requests) {
    const sale = sales.find((s) => s.id === r.saleId)!;
    const bank = await confirmations(tx, sale.payments);
    const invoice = sale.customerKind === 'company' ? await invoiceOf(tx, sale.id) : [];
    out.push(toRequest(r, sale, names, new Map(sale.payments.map((p) => [p.id, p])), bank, invoice));
  }
  return out;
}

export async function refundViews(
  tx: TenantTransactionClient,
  sales: readonly SaleRow[],
  refunds: readonly RefundRow[],
) {
  const names = await namesFor(tx, sales);
  return refunds.map((r) => {
    const sale = sales.find((s) => s.id === r.saleId)!;
    return toRefund(r, sale, names, new Map(sale.payments.map((p) => [p.id, p])));
  });
}

/** Venda visível para quem tem a permissão na unidade dela; senão, como inexistente. */
export async function loadSale(
  tx: TenantTransactionClient,
  id: string,
  canSee: (unitId: string) => boolean,
  lock = false,
): Promise<SaleRow> {
  if (lock) await tx.$queryRaw`SELECT id FROM sales WHERE id = ${id}::uuid FOR UPDATE`;
  const sale = await tx.sale.findUnique({ where: { id }, include: SALE_INCLUDE });
  if (!sale || !canSee(sale.unitId)) throw new ProblemException('resource.not_found');
  return sale;
}

export const personNames = (tx: TenantTransactionClient, sales: readonly SaleRow[]) => namesFor(tx, sales);

/**
 * Avisos do pacote no rascunho (M09 3.2), sem bloquear: idade fora da faixa indicada e vacina da mesma linha do cartão
 * já tomada (aplicação não estornada ou dose de outro local não anulada). Depois da confirmação, nenhum.
 */
async function packageWarnings(tx: TenantTransactionClient, sale: SaleRow): Promise<Map<string, PackageSaleWarning[]>> {
  const out = new Map<string, PackageSaleWarning[]>();
  const items = sale.items.filter((i) => i.itemKind === 'package' && i.beneficiaryPersonId && i.packageVersionId);
  if (items.length === 0 || !['draft', 'awaiting_approval'].includes(sale.status)) return out;
  const people = [...new Set(items.map((i) => i.beneficiaryPersonId!))];
  const [packages, composition, patients, applications, external] = await Promise.all([
    tx.vaccinePackage.findMany({
      where: { id: { in: items.map((i) => i.packageId!) } },
      select: { id: true, ageFromMonths: true, ageToMonths: true },
    }),
    tx.vaccinePackageItem.findMany({
      where: { versionId: { in: items.map((i) => i.packageVersionId!) } },
      select: { versionId: true, vaccineId: true },
    }),
    tx.patient.findMany({ where: { id: { in: people } }, select: { id: true, birthDate: true } }),
    tx.vaccineApplication.findMany({
      where: { patientPersonId: { in: people }, reversedAt: null },
      select: { patientPersonId: true, vaccineId: true },
    }),
    tx.externalDose.findMany({
      where: { patientPersonId: { in: people }, voidedAt: null },
      select: { patientPersonId: true, cardGroup: true },
    }),
  ]);
  const vaccines = await tx.vaccine.findMany({
    where: { id: { in: [...composition.map((c) => c.vaccineId), ...applications.map((a) => a.vaccineId)] } },
    select: { id: true, cardGroup: true },
  });
  const group = new Map(vaccines.map((v) => [v.id, v.cardGroup]));
  const pkg = new Map(packages.map((p) => [p.id, p]));
  const birth = new Map(patients.map((p) => [p.id, p.birthDate]));
  // A idade é a da data do rascunho (a última gravação).
  const now = sale.updatedAt;
  for (const item of items) {
    const list: PackageSaleWarning[] = [];
    const p = pkg.get(item.packageId!);
    const born = birth.get(item.beneficiaryPersonId!);
    if (p && born && (p.ageFromMonths !== null || p.ageToMonths !== null)) {
      const months =
        (now.getUTCFullYear() - born.getUTCFullYear()) * 12 +
        (now.getUTCMonth() - born.getUTCMonth()) -
        (now.getUTCDate() < born.getUTCDate() ? 1 : 0);
      if (
        (p.ageFromMonths !== null && months < p.ageFromMonths) ||
        (p.ageToMonths !== null && months > p.ageToMonths)
      ) {
        list.push('age_out_of_range');
      }
    }
    const lines = new Set(
      composition
        .filter((c) => c.versionId === item.packageVersionId)
        .map((c) => group.get(c.vaccineId))
        .filter((g): g is string => !!g),
    );
    const taken =
      applications.some(
        (a) => a.patientPersonId === item.beneficiaryPersonId && lines.has(group.get(a.vaccineId) ?? ''),
      ) || external.some((e) => e.patientPersonId === item.beneficiaryPersonId && lines.has(e.cardGroup ?? ''));
    if (taken) list.push('vaccine_already_taken');
    out.set(item.id, list);
  }
  return out;
}
