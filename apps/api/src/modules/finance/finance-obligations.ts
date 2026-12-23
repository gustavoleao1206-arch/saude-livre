import { createHash } from 'node:crypto';
import {
  type BoletoPlanObligation,
  type BoletoPlanTitle,
  boletoTitleOpen,
  centsToMoney,
  type FinanceObligationSummary,
  type FinanceTitleOrigin,
  type FinanceTitleStatus,
  moneyToCents,
  obligationOpen,
  obligationStatus,
  parsePaymentCode,
  withholdingsCents,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { counterpartyOf } from './finance-counterparty.js';
import { needsApproval } from './finance-titles.service.js';
import { withholdingItems } from './withholdings.js';

export type TitleRow = Prisma.FinanceTitleGetPayload<object>;
export type BoletoRow = Prisma.FinanceBoletoGetPayload<object>;

export const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(v.toFixed(2));
export const dateOf = (d: Date): string => d.toISOString().slice(0, 10);
export const dateColumn = (v: string): Date => new Date(`${v}T00:00:00Z`);

/** A compra (ADR-0071): o título original e as parcelas dele, com o boleto que vale em cada uma. */
export interface Obligation {
  /** O do título mais antigo, que não muda quando a conta se divide. */
  readonly id: string;
  /** Todas as parcelas, também as canceladas, na ordem do número. */
  readonly rows: readonly TitleRow[];
  /** O boleto que vale em cada parcela. */
  readonly boletos: ReadonlyMap<string, BoletoRow>;
  readonly plan: BoletoPlanObligation;
  readonly summary: FinanceObligationSummary;
}

export const isLive = (r: { status: string }): boolean => r.status !== 'cancelled';
export const openOf = (r: TitleRow): bigint =>
  isLive(r) ? cents(r.amount) - cents(r.settledAmount) - cents(r.writtenOffAmount) : 0n;

/** Como a conta aparece num aviso: o número da nota e quem recebe. */
export const obligationLabel = (o: Pick<Obligation, 'summary'>): string =>
  `${o.summary.documentNumber ? `Nota ${o.summary.documentNumber}` : 'Conta sem número'} · ${o.summary.counterparty.name}`;

/** Os títulos com o mesmo grupo, ou o título sozinho. */
async function siblings(tx: TenantTransactionClient, titleIds: readonly string[]): Promise<TitleRow[][]> {
  if (titleIds.length === 0) return [];
  const rows = await tx.financeTitle.findMany({ where: { id: { in: [...new Set(titleIds)] } } });
  const groups = [...new Set(rows.flatMap((r) => r.groupId ?? []))];
  const grouped = groups.length ? await tx.financeTitle.findMany({ where: { groupId: { in: groups } } }) : [];
  const byKey = new Map<string, TitleRow[]>();
  for (const row of [...rows.filter((r) => r.groupId === null), ...grouped]) {
    const key = row.groupId ?? row.id;
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  return [...byKey.values()].map((list) =>
    list.sort((a, b) => a.installmentNumber - b.installmentNumber || (a.id < b.id ? -1 : 1)),
  );
}

/** As compras a que os títulos pertencem, inteiras e com o que identifica cada uma. */
export async function loadObligations(
  tx: TenantTransactionClient,
  titleIds: readonly string[],
  today: string,
): Promise<Obligation[]> {
  const groups = await siblings(tx, titleIds);
  const all = groups.flat();
  const ids = <T>(pick: (r: TitleRow) => T | null): T[] => [
    ...new Set(all.map(pick).filter((v): v is NonNullable<typeof v> => v !== null) as T[]),
  ];
  const [boletos, entities, units, suppliers, companies, receipts, goods, services] = await Promise.all([
    tx.financeBoleto.findMany({ where: { titleId: { in: all.map((r) => r.id) }, status: 'active' } }),
    tx.legalEntity.findMany({ where: { id: { in: ids((r) => r.legalEntityId) } }, select: { id: true, cnpj: true } }),
    tx.unit.findMany({ where: { id: { in: ids((r) => r.unitId) } }, select: { id: true, name: true } }),
    tx.supplier.findMany({ where: { id: { in: ids((r) => r.supplierId) } }, select: { id: true, cnpj: true } }),
    tx.clientCompany.findMany({ where: { id: { in: ids((r) => r.companyId) } }, select: { id: true, cnpj: true } }),
    tx.stockReceipt.findMany({
      where: { id: { in: ids((r) => r.stockReceiptId) } },
      select: { id: true, invoiceKey: true, invoiceSeries: true, issuerCnpj: true },
    }),
    tx.nfeDocument.findMany({
      where: { id: { in: ids((r) => r.nfeDocumentId) } },
      select: { id: true, accessKey: true, series: true, issuerCnpj: true },
    }),
    tx.fiscalDistributionDocument.findMany({
      where: { id: { in: ids((r) => r.distributionDocumentId) } },
      select: { id: true, counterpartyKind: true, counterpartyDocument: true },
    }),
  ]);
  const byId = <T extends { id: string }>(list: readonly T[]) => new Map(list.map((x) => [x.id, x]));
  const [entity, unit, supplier, company, receipt, nfe, service] = [
    byId(entities),
    byId(units),
    byId(suppliers),
    byId(companies),
    byId(receipts),
    byId(goods),
    byId(services),
  ];
  const boletoOf = new Map(boletos.map((b) => [b.titleId, b]));

  return groups.map((rows) => {
    const live = rows.filter(isLive);
    // O documento, a emissão e o fornecedor são os mesmos em todas as parcelas: vale a primeira que ainda existe.
    const main = live[0] ?? rows[0]!;
    const id = rows.reduce((oldest, r) => (r.id < oldest ? r.id : oldest), rows[0]!.id);
    const goodsNote = main.nfeDocumentId ? nfe.get(main.nfeDocumentId) : undefined;
    const purchase = main.stockReceiptId ? receipt.get(main.stockReceiptId) : undefined;
    const serviceNote = main.distributionDocumentId ? service.get(main.distributionDocumentId) : undefined;
    const supplierCnpj =
      (main.supplierId ? supplier.get(main.supplierId)?.cnpj : undefined) ??
      purchase?.issuerCnpj ??
      goodsNote?.issuerCnpj ??
      (serviceNote?.counterpartyKind === 'company' ? serviceNote.counterpartyDocument : undefined) ??
      (main.companyId ? company.get(main.companyId)?.cnpj : undefined) ??
      null;
    const series = purchase?.invoiceSeries ?? goodsNote?.series ?? null;
    const titles = rows.map((r): BoletoPlanTitle => {
      const code = r.paymentCode ? parsePaymentCode(r.paymentCode, today) : null;
      return {
        id: r.id,
        number: r.installmentNumber,
        amount: cents(r.amount),
        settled: cents(r.settledAmount),
        writtenOff: cents(r.writtenOffAmount),
        withheld: withholdingsCents(withholdingItems(r.withholdings)),
        dueOn: r.dueOn ? dateOf(r.dueOn) : null,
        status: r.status as FinanceTitleStatus,
        approvalRequired: needsApproval(r),
        version: r.version,
        barcode: code?.ok ? code.barcode : null,
        boleto: boletoOf.has(r.id),
      };
    });
    const plan: BoletoPlanObligation = {
      id,
      unitId: main.unitId,
      entityCnpj: entity.get(main.legalEntityId)?.cnpj ?? null,
      supplierCnpj,
      documentNumber: main.documentNumber,
      series: series === null ? null : String(series),
      nfeKey: purchase?.invoiceKey ?? goodsNote?.accessKey ?? null,
      origin: main.origin as FinanceTitleOrigin,
      recurring: main.recurringId !== null,
      issuedOn: dateOf(main.issuedOn),
      titles,
    };
    const counted = titles.filter((t) => t.status !== 'cancelled');
    const dues = counted.filter((t) => boletoTitleOpen(t) > 0n).flatMap((t) => t.dueOn ?? []);
    dues.sort();
    const summary: FinanceObligationSummary = {
      id,
      unitId: main.unitId,
      unitName: unit.get(main.unitId)?.name ?? '',
      counterparty: counterpartyOf(main),
      counterpartyCnpj: supplierCnpj,
      origin: plan.origin,
      documentNumber: main.documentNumber,
      series: plan.series,
      issuedOn: plan.issuedOn,
      amount: centsToMoney(counted.reduce((sum, t) => sum + t.amount, 0n)),
      openAmount: centsToMoney(obligationOpen(plan)),
      settledAmount: centsToMoney(counted.reduce((sum, t) => sum + t.settled, 0n)),
      status: obligationStatus(titles),
      approvalRequired: live.some(needsApproval),
      parcels: counted.length,
      parcelsWithBoleto: counted.filter((t) => t.boleto || t.barcode !== null).length,
      firstDueOn: dues[0] ?? null,
      lastDueOn: dues.at(-1) ?? null,
    };
    return {
      id,
      rows,
      boletos: new Map(rows.flatMap((r) => (boletoOf.has(r.id) ? [[r.id, boletoOf.get(r.id)!] as const] : []))),
      plan,
      summary,
    };
  });
}

/** Trava as parcelas de uma ou mais compras, sempre na mesma ordem, e devolve como elas estão agora. */
export async function lockObligations(
  tx: TenantTransactionClient,
  titleIds: readonly string[],
  today: string,
): Promise<Obligation[]> {
  // O grupo pode nascer enquanto a trava espera: relê até o conjunto travado ser o conjunto inteiro.
  let ids = [...new Set((await siblings(tx, titleIds)).flat().map((r) => r.id))].sort();
  for (;;) {
    await tx.$queryRaw`SELECT id FROM finance_titles WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
    const now = [...new Set((await siblings(tx, titleIds)).flat().map((r) => r.id))].sort();
    if (now.every((id) => ids.includes(id))) break;
    ids = now;
  }
  return loadObligations(tx, titleIds, today);
}

/** As parcelas que valem, como ficam no histórico: valores e datas, nunca o código de pagamento. */
export interface ParcelPhoto {
  readonly id: string;
  readonly number: number;
  readonly amount: string;
  readonly settled: string;
  readonly open: string;
  readonly dueOn: string | null;
  readonly status: string;
  /** O boleto que valia na parcela. O que a própria mudança trouxe aponta para ela (`operation_id`). */
  readonly boletoId: string | null;
  /** Uma marca do código de pagamento, para saber se ele mudou depois; dela não se volta ao código. */
  readonly code: string | null;
}
export const codeMark = (r: Pick<TitleRow, 'id' | 'paymentCode'>): string | null =>
  r.paymentCode === null ? null : createHash('sha256').update(`${r.id}:${r.paymentCode}`).digest('hex').slice(0, 16);
export const photoOf = (o: Obligation): ParcelPhoto[] =>
  o.rows.filter(isLive).map((r) => ({
    id: r.id,
    number: r.installmentNumber,
    amount: r.amount.toFixed(2),
    settled: r.settledAmount.toFixed(2),
    open: centsToMoney(openOf(r)),
    dueOn: r.dueOn ? dateOf(r.dueOn) : null,
    status: r.status,
    boletoId: o.boletos.get(r.id)?.id ?? null,
    code: codeMark(r),
  }));
export const photoTotals = (photo: readonly ParcelPhoto[]) => ({
  amount: centsToMoney(photo.reduce((sum, p) => sum + moneyToCents(p.amount), 0n)),
  open: centsToMoney(photo.reduce((sum, p) => sum + moneyToCents(p.open), 0n)),
});
