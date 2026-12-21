import { Injectable } from '@nestjs/common';
import {
  APPOINTMENT_ACTIVE_STATUSES,
  gtin14,
  normalizeLotNumber,
  parseGs1,
  priceVariancePercent,
  RECEIVABLE_PURCHASE_ORDER_STATUSES,
  splitDoses,
  STOCK_OUTFLOW_CLASSES,
  STOCK_OUTFLOW_KINDS,
  STOCK_OUTFLOW_MAX_DAYS,
  STOCK_RESERVATION_ALERTS,
  STOCK_RESERVATION_ROWS_LIMIT,
  STOCK_SUPPLIER_CODE_LIST_LIMIT,
  StockLossReasonSchema,
  unitPriceToTicks,
  type CommercialUnit,
  type StockBlockOrigin,
  type StockMatchMethod,
  type StockOutflow,
  type StockOutflowPage,
  type StockOutflowsQueryParsed,
  type StockReceiptMatch,
  type StockReceiptMatchRequestParsed,
  type StockReservationAlert,
  type StockReservationList,
  type StockReservationRow,
  type StockReservationsQueryParsed,
  type StockScanRequestParsed,
  type StockScanResult,
  type StockScanWarningCode,
  type StockSupplierCodeList,
  type StockSupplierCodeListQueryParsed,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { displayNameOf } from '../patients/patient-rules.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { ReceiptsService } from './receipts.service.js';
import { expiredDosesByLot } from './lot-eligibility.js';
import { requireUnit, startOfDayIn } from './stock-reads.service.js';
import { dateOf, daysBetween, LOT_SELECT, type LotRow, stampOf, todayIn, toLotRef, userNames } from './stock-views.js';

const DAY_MS = 86_400_000;
/** Período padrão das saídas (dias antes de hoje). */
const OUTFLOW_DEFAULT_DAYS = 30;

const SCAN_MESSAGES: Record<StockScanWarningCode, string> = {
  gtin_unknown: 'O GTIN lido não está em nenhuma apresentação do cadastro. Confira o produto ou cadastre o GTIN.',
  lot_not_found: 'Nenhum lote com esse número.',
  lot_not_in_unit: 'O lote existe, mas não tem dose nesta unidade.',
  lot_expired: 'O lote está vencido: não pode ser aplicado, reservado nem transferido.',
  lot_blocked: 'O lote tem doses bloqueadas nesta unidade; veja o motivo no bloqueio.',
  expiry_mismatch: 'A validade do código é diferente da cadastrada no lote; confira antes de usar.',
};

const PRODUCT_SELECT = {
  id: true,
  tradeName: true,
  manufacturer: true,
  gtin: true,
  anvisaRegistration: true,
  status: true,
  vaccine: { select: { id: true, name: true } },
} as const satisfies Prisma.VaccineProductSelect;
type ProductRow = Prisma.VaccineProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

const matchProduct = (p: ProductRow) => ({
  id: p.id,
  tradeName: p.tradeName,
  manufacturer: p.manufacturer,
  vaccineName: p.vaccine.name,
});

/** As grafias de um GTIN-14 que o cadastro pode guardar (8, 12, 13 ou 14 dígitos). */
function gtinSpellings(gtin: string): string[] {
  return [14, 13, 12, 8].filter((n) => /^0*$/.test(gtin.slice(0, 14 - n))).map((n) => gtin.slice(14 - n));
}

/** Texto comparável: sem acento, minúsculo, só letras e números separados por espaço. */
function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);
}

/** Data (AAAA-MM-DD) com `days` dias somados. */
const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * ADR-0045, etapa 2: automação operacional do estoque. Só leitura e vínculos: a leitura do código (GS1) confere com o
 * cadastro e os lotes da unidade; o casamento dos itens da nota sugere a apresentação; a central de reservas e a de
 * saídas leem o razão. Nenhuma rota daqui lança no saldo.
 */
@Injectable()
export class StockAutomationService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly receipts: ReceiptsService,
  ) {}

  /** Unidades da consulta: a informada (com `stock.read`) ou todas em que a pessoa lê o estoque. */
  private readableUnits(auth: RequestAuth, unitId: string | undefined): AccessibleUnit[] {
    if (unitId) return [requireUnit(auth, unitId, 'stock.read')];
    const units = auth.units
      .filter((u) => hasAt(auth.grants, u.id, 'stock.read'))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    if (units.length === 0) throw new ProblemException('access.forbidden');
    return units;
  }

  // ------------------------------------------------------------------ leitura do código

  async scan(auth: RequestAuth, body: StockScanRequestParsed): Promise<StockScanResult> {
    const unit = requireUnit(auth, body.unitId, 'stock.read');
    const now = this.clock.now();
    const today = todayIn(unit.timezone, now);
    const reading = parseGs1(body.code, now);
    // Sem GS1 nem GTIN, o texto é o lote digitado à mão (ou a etiqueta interna).
    const typed = reading.format === 'unknown' ? body.code.trim() : '';
    // O mesmo número normalizado do recebimento (sem espaços, maiúsculo).
    const read = reading.lot ?? typed;
    const lotNumber = read ? normalizeLotNumber(read) : null;

    return this.db.run(async (tx) => {
      const warnings: StockScanResult['warnings'] = [];
      const warn = (code: StockScanWarningCode) => {
        if (!warnings.some((w) => w.code === code)) warnings.push({ code, message: SCAN_MESSAGES[code] });
      };

      let products: ProductRow[] = [];
      if (reading.gtin) {
        const found = await tx.vaccineProduct.findMany({
          where: { gtin: { in: gtinSpellings(reading.gtin) } },
          select: PRODUCT_SELECT,
          orderBy: [{ tradeName: 'asc' }, { id: 'asc' }],
        });
        products = found.filter((p) => gtin14(p.gtin) === reading.gtin);
        if (products.length === 0) warn('gtin_unknown');
      }
      const productIds = products.map((p) => p.id);

      let lots: LotRow[] = [];
      if (lotNumber) {
        lots = await tx.stockLot.findMany({
          where: {
            lotNumber: { equals: lotNumber, mode: 'insensitive' },
            // GTIN fora do cadastro: o lote é procurado em todas as apresentações (com o aviso do GTIN).
            ...(productIds.length > 0 ? { productId: { in: productIds } } : {}),
          },
          select: LOT_SELECT,
          orderBy: [{ expiresOn: 'asc' }, { id: 'asc' }],
          take: 20,
        });
        if (lots.length === 0) warn('lot_not_found');
      } else if (productIds.length > 0) {
        const inUnit = await tx.stockBalance.findMany({
          where: { unitId: unit.id, onHand: { gt: 0 }, lot: { productId: { in: productIds } } },
          select: { lot: { select: LOT_SELECT } },
          orderBy: [{ lot: { expiresOn: 'asc' } }, { lotId: 'asc' }],
          take: 50,
        });
        lots = inUnit.map((b) => b.lot);
      }

      const lotIds = lots.map((l) => l.id);
      const [balances, blocks] = lotIds.length
        ? await Promise.all([
            tx.stockBalance.findMany({
              where: { unitId: unit.id, lotId: { in: lotIds } },
              select: { lotId: true, onHand: true, reserved: true, blocked: true },
            }),
            tx.stockBlock.findMany({
              where: { unitId: unit.id, lotId: { in: lotIds }, endedAt: null, dosesRemaining: { gt: 0 } },
              select: { lotId: true, origin: true },
              orderBy: { id: 'asc' },
            }),
          ])
        : [[], []];
      const balanceOf = new Map(balances.map((b) => [b.lotId, b]));

      const expiredOf = await expiredDosesByLot(tx, [unit.id], this.clock.now());
      const out: StockScanResult['lots'] = lots.map((lot) => {
        const b = balanceOf.get(lot.id) ?? { onHand: 0, reserved: 0, blocked: 0 };
        const expiresOn = dateOf(lot.expiresOn);
        const daysToExpiry = daysBetween(today, expiresOn);
        const expired = daysToExpiry < 0;
        const split = splitDoses({
          onHand: b.onHand,
          reserved: b.reserved,
          blocked: b.blocked,
          expired,
          expiredVialDoses: expiredOf(unit.id, lot.id),
        });
        const origins = [...new Set(blocks.filter((x) => x.lotId === lot.id).map((x) => x.origin as StockBlockOrigin))];
        const expiryMismatch = reading.expiresOn !== null && reading.expiresOn !== expiresOn;
        // Os avisos de lote valem para o lote lido; a lista pelo GTIN só mostra a situação de cada um.
        if (lotNumber) {
          if (b.onHand === 0) warn('lot_not_in_unit');
          if (expired) warn('lot_expired');
          if (b.blocked > 0) warn('lot_blocked');
          if (expiryMismatch) warn('expiry_mismatch');
        }
        return {
          lot: toLotRef(lot),
          onHand: b.onHand,
          available: split.available,
          reserved: b.reserved,
          blocked: b.blocked,
          expired,
          daysToExpiry,
          blockOrigins: origins,
          expiryMismatch,
        };
      });

      return {
        reading,
        products: products.map((p) => ({
          id: p.id,
          tradeName: p.tradeName,
          manufacturer: p.manufacturer,
          vaccineId: p.vaccine.id,
          vaccineName: p.vaccine.name,
          gtin: p.gtin,
          active: p.status === 'active',
        })),
        lots: out,
        warnings,
      };
    });
  }

  // ------------------------------------------------------------------ casamento dos itens da nota

  async match(auth: RequestAuth, body: StockReceiptMatchRequestParsed): Promise<StockReceiptMatch> {
    requireUnit(auth, body.unitId, 'stock.receive', 'receber vacinas');
    return this.db.run(async (tx) => {
      // (ADR-0061) Sem o fornecedor cadastrado, a nota ainda é identificada pelo GTIN, pelo registro e pelo nome.
      const supplier = body.supplierId
        ? await tx.supplier.findFirst({ where: { id: body.supplierId }, select: { id: true } })
        : null;
      if (body.supplierId && !supplier) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'supplierId', message: 'Selecione um fornecedor cadastrado' }],
        });
      }
      // O perfil de recebimento precisa do aviso, inclusive quando não pode consultar o preço.
      // Uma leitura de pedidos e uma de saldos para toda a nota. Nenhum valor sai na resposta.
      const checks: Pick<StockReceiptMatch, 'aboveOrder'> = {};
      if (supplier && body.orderChecks?.length) {
        const rows = await tx.purchaseOrderItem.findMany({
          where: {
            id: { in: body.orderChecks.map((i) => i.orderItemId) },
            order: {
              unitId: body.unitId,
              supplierId: supplier.id,
              status: { in: [...RECEIVABLE_PURCHASE_ORDER_STATUSES] },
              supplier: { status: 'active' },
            },
          },
          select: { id: true, doses: true, productId: true, dosesPerPack: true, packPrice: true },
        });
        const received = await this.receipts.receivedByOrderItem(
          tx,
          rows.map((i) => i.id),
        );
        const byId = new Map(rows.map((i) => [i.id, i]));
        checks.aboveOrder = body.orderChecks.map((i) => {
          const oi = byId.get(i.orderItemId);
          if (!oi || oi.productId !== i.productId || (received.get(oi.id) ?? 0) >= oi.doses) return null;
          const percent = priceVariancePercent(
            unitPriceToTicks(i.unitCostPerDose) * BigInt(oi.dosesPerPack),
            unitPriceToTicks(oi.packPrice.toFixed(4)),
          );
          return percent === null ? null : percent > 5;
        });
        if (body.items.length === 0 && !body.invoiceKey) return { items: [], ...checks };
      }
      const products = await tx.vaccineProduct.findMany({
        where: { status: 'active' },
        select: PRODUCT_SELECT,
        orderBy: [{ tradeName: 'asc' }, { id: 'asc' }],
      });
      const productOf = new Map(products.map((p) => [p.id, p]));
      const wanted = [...new Set(body.items.map((i) => i.supplierCode).filter((c): c is string => !!c))];
      const links =
        supplier && wanted.length
          ? await tx.stockSupplierCode.findMany({
              where: { supplierId: supplier.id, code: { in: wanted } },
              select: { code: true, productId: true, commercialUnit: true, lastUsedAt: true },
            })
          : [];
      const linkOf = new Map(links.map((l) => [l.code, l]));
      const consumableOf = await this.consumableMatcher(tx, supplier?.id ?? null, body.items);
      const named = products.map((p) => ({ product: p, words: new Set(words(`${p.tradeName} ${p.vaccine.name}`)) }));

      const items = body.items.map((item): StockReceiptMatch['items'][number] => {
        const link = item.supplierCode ? linkOf.get(item.supplierCode) : undefined;
        const byCode = link && productOf.has(link.productId) ? link.productId : null;
        const gtin = gtin14(item.gtin);
        const byGtin = gtin ? products.filter((p) => gtin14(p.gtin) === gtin) : [];
        const anvisa = (item.anvisaCode ?? '').replace(/\D/g, '');
        const byAnvisa = anvisa ? products.filter((p) => p.anvisaRegistration === anvisa) : [];

        // Cada método que aponta uma só apresentação vota; dois votos diferentes não escolhem.
        const votes: [StockMatchMethod, string][] = [];
        if (byCode) votes.push(['supplier_code', byCode]);
        if (byGtin.length === 1) votes.push(['gtin', byGtin[0]!.id]);
        if (byAnvisa.length === 1) votes.push(['anvisa', byAnvisa[0]!.id]);
        const distinct = [...new Set(votes.map(([, id]) => id))];
        // (ADR-0054 §11) O insumo conhecido pelo código (o vínculo usado por último vale) ou, sem nenhuma vacina, pelo GTIN.
        const consumable = consumableOf(item, byCode ? link!.lastUsedAt : null, distinct.length > 0);
        if (consumable) {
          return {
            productId: null,
            // Só o código do fornecedor lembra quantas vêm em cada embalagem.
            matchedBy: consumable.unitsPerPackage === null ? 'gtin' : 'supplier_code',
            commercialUnit: null,
            conflict: false,
            suggestions: [],
            consumable,
          };
        }
        if (distinct.length === 1) {
          const [method] = votes[0]!;
          return {
            productId: distinct[0]!,
            matchedBy: method,
            commercialUnit: method === 'supplier_code' ? (link!.commercialUnit as CommercialUnit) : null,
            conflict: false,
            suggestions: [],
            consumable: null,
          };
        }
        if (distinct.length > 1) {
          return {
            productId: null,
            matchedBy: null,
            commercialUnit: null,
            conflict: true,
            suggestions: distinct.map((id) => matchProduct(productOf.get(id)!)),
            consumable: null,
          };
        }
        // GTIN ou registro repetido em mais de uma apresentação: as candidatas viram sugestão.
        const ambiguous = [...byGtin, ...byAnvisa];
        if (ambiguous.length > 0) {
          return {
            productId: null,
            matchedBy: null,
            commercialUnit: null,
            conflict: false,
            suggestions: [...new Map(ambiguous.map((p) => [p.id, matchProduct(p)])).values()],
            consumable: null,
          };
        }
        // O nome só sugere: as apresentações com pelo menos metade das palavras na descrição, as mais parecidas antes.
        const description = new Set(words(item.description));
        const scored = named
          .map(({ product, words: w }) => {
            const shared = [...w].filter((x) => description.has(x)).length;
            return { product, score: w.size > 0 ? shared / w.size : 0 };
          })
          .filter((s) => s.score >= 0.5)
          .sort((a, b) => b.score - a.score || a.product.tradeName.localeCompare(b.product.tradeName, 'pt-BR'))
          .slice(0, 5);
        return {
          productId: null,
          matchedBy: null,
          commercialUnit: null,
          conflict: false,
          suggestions: scored.map((s) => matchProduct(s.product)),
          consumable: null,
        };
      });
      // A prévia não substitui a unicidade da chave nem a conferência na transação. Nada é gravado.
      const existing =
        body.invoiceKey && hasAt(auth.grants, body.unitId, 'stock.read')
          ? await tx.stockReceipt.findFirst({
              where: {
                invoiceKey: body.invoiceKey,
                unitId: body.unitId,
                ...(supplier ? { supplierId: supplier.id } : {}),
                reversedAt: null,
              },
              select: { id: true },
            })
          : null;
      return { items, ...checks, ...(existing ? { existingReceiptId: existing.id } : {}) };
    });
  }

  /** (ADR-0054 §11) O insumo de cada item da nota: pelo código memorizado do fornecedor ou pelo GTIN do cadastro. */
  private async consumableMatcher(
    tx: TenantTransactionClient,
    supplierId: string | null,
    items: StockReceiptMatchRequestParsed['items'],
  ) {
    const codes = [...new Set(items.map((i) => i.supplierCode).filter((c): c is string => !!c))];
    const links =
      supplierId && codes.length
        ? await tx.consumableSupplierCode.findMany({
            where: { supplierId, code: { in: codes }, consumable: { status: 'active' } },
            select: { code: true, consumableId: true, unitsPerPackage: true, confirmedAt: true },
          })
        : [];
    const linkOf = new Map(links.map((l) => [l.code, l]));
    const withGtin = items.some((i) => gtin14(i.gtin))
      ? await tx.consumable.findMany({
          where: { status: 'active', gtin: { not: null } },
          select: { id: true, gtin: true },
        })
      : [];
    const idOfGtin = new Map(withGtin.map((c) => [gtin14(c.gtin), c.id]));
    return (
      item: { supplierCode: string | null; gtin: string | null },
      vaccineLinkUsedAt: Date | null,
      isVaccine: boolean,
    ): { id: string; unitsPerPackage: number | null } | null => {
      const link = item.supplierCode ? linkOf.get(item.supplierCode) : undefined;
      if (link && (!isVaccine || (vaccineLinkUsedAt !== null && link.confirmedAt > vaccineLinkUsedAt)))
        return { id: link.consumableId, unitsPerPackage: link.unitsPerPackage };
      const gtin = gtin14(item.gtin);
      const id = gtin && !isVaccine ? idOfGtin.get(gtin) : undefined;
      return id ? { id, unitsPerPackage: null } : null;
    };
  }

  // ------------------------------------------------------------------ códigos do produto no fornecedor

  async supplierCodes(auth: RequestAuth, query: StockSupplierCodeListQueryParsed): Promise<StockSupplierCodeList> {
    return this.db.run(async (tx) => {
      const rows = await tx.stockSupplierCode.findMany({
        where: {
          ...(query.supplierId ? { supplierId: query.supplierId } : {}),
          ...(query.productId ? { productId: query.productId } : {}),
        },
        select: {
          id: true,
          code: true,
          commercialUnit: true,
          confirmedBy: true,
          confirmedAt: true,
          lastReceiptId: true,
          lastUsedAt: true,
          supplier: { select: { id: true, corporateName: true, tradeName: true } },
          product: { select: PRODUCT_SELECT },
        },
        orderBy: [{ supplier: { corporateName: 'asc' } }, { code: 'asc' }, { id: 'asc' }],
        take: STOCK_SUPPLIER_CODE_LIST_LIMIT,
      });
      const names = await userNames(
        tx,
        rows.map((r) => r.confirmedBy),
      );
      return {
        items: rows.map((r) => ({
          id: r.id,
          supplier: { id: r.supplier.id, name: r.supplier.tradeName ?? r.supplier.corporateName },
          code: r.code,
          product: matchProduct(r.product),
          commercialUnit: r.commercialUnit as CommercialUnit,
          confirmed: stampOf(names, r.confirmedAt, r.confirmedBy)!,
          lastReceiptId: r.lastReceiptId,
          lastUsedAt: r.lastUsedAt.toISOString(),
        })),
      };
    });
  }

  /** Desfaz o vínculo (o próximo recebimento com o código pede a apresentação de novo). */
  async removeSupplierCode(auth: RequestAuth, client: ClientInfo, id: string): Promise<void> {
    await this.db.run(async (tx) => {
      const link = await tx.stockSupplierCode.findFirst({
        where: { id },
        select: { id: true, supplierId: true, code: true, productId: true, commercialUnit: true },
      });
      if (!link) throw new ProblemException('resource.not_found');
      await tx.stockSupplierCode.delete({ where: { id: link.id } });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.supplier_code_removed',
          entityType: 'stock_supplier_code',
          entityId: link.id,
          entityLabel: link.code,
          changes: {
            supplierId: link.supplierId,
            code: link.code,
            productId: link.productId,
            commercialUnit: link.commercialUnit,
          },
        },
        tx,
      );
    });
  }

  // ------------------------------------------------------------------ central de reservas

  async reservations(auth: RequestAuth, query: StockReservationsQueryParsed): Promise<StockReservationList> {
    const units = this.readableUnits(auth, query.unitId);
    const unitIds = units.map((u) => u.id);
    const unitOf = new Map(units.map((u) => [u.id, u]));
    const now = this.clock.now();
    const week = new Date(now.getTime() + 7 * DAY_MS);
    const active = new Set<string>(APPOINTMENT_ACTIVE_STATUSES);

    return this.db.run(async (tx) => {
      // Todas as reservas ativas das unidades (a conferência com o saldo precisa de todas, sem o filtro de vacina).
      const all = await tx.appointmentReservation.findMany({
        where: { endedAt: null, unitId: { in: unitIds } },
        select: {
          id: true,
          unitId: true,
          lotId: true,
          createdAt: true,
          item: {
            select: {
              vaccineId: true,
              entitlementId: true,
              appointment: { select: { id: true, startsAt: true, status: true, patientId: true } },
            },
          },
        },
        orderBy: [{ item: { appointment: { startsAt: 'asc' } } }, { id: 'asc' }],
      });
      const countOf = new Map<string, number>();
      for (const r of all) countOf.set(`${r.unitId}:${r.lotId}`, (countOf.get(`${r.unitId}:${r.lotId}`) ?? 0) + 1);

      const reservedLotIds = [...new Set(all.map((r) => r.lotId))];
      const balances = await tx.stockBalance.findMany({
        where: {
          unitId: { in: unitIds },
          OR: [{ reserved: { gt: 0 } }, { lotId: { in: reservedLotIds } }],
        },
        select: { unitId: true, lotId: true, onHand: true, reserved: true, blocked: true },
      });
      const balanceOf = new Map(balances.map((b) => [`${b.unitId}:${b.lotId}`, b]));
      const lots = await tx.stockLot.findMany({
        where: { id: { in: [...new Set([...reservedLotIds, ...balances.map((b) => b.lotId)])] } },
        select: LOT_SELECT,
      });
      const lotOf = new Map(lots.map((l) => [l.id, l]));
      const vaccineOfLot = (lotId: string) => lotOf.get(lotId)?.product.vaccine.id;

      const mine = query.vaccineId ? all.filter((r) => r.item.vaccineId === query.vaccineId) : all;
      const todayOf = new Map(units.map((u) => [u.id, todayIn(u.timezone, now)]));
      const rows = mine.map((r) => {
        const unit = unitOf.get(r.unitId)!;
        const a = r.item.appointment;
        const lot = lotOf.get(r.lotId)!;
        const day = todayIn(unit.timezone, a.startsAt);
        const alerts: StockReservationAlert[] = [];
        if (!active.has(a.status)) alerts.push('appointment_inactive');
        else if (day < todayOf.get(r.unitId)!) alerts.push('past_appointment');
        if (dateOf(lot.expiresOn) < day) alerts.push('expires_before_appointment');
        if ((balanceOf.get(`${r.unitId}:${r.lotId}`)?.blocked ?? 0) > 0) alerts.push('lot_blocked');
        return { r, unit, lot, alerts };
      });

      const byAlert = Object.fromEntries(STOCK_RESERVATION_ALERTS.map((a) => [a, 0])) as Record<
        StockReservationAlert,
        number
      >;
      for (const row of rows) for (const a of row.alerts) byAlert[a] += 1;

      // Por vacina: reservadas, disponíveis (lotes válidos nas unidades) e reservadas para os próximos 7 dias.
      const vaccines = new Map<string, { name: string; reserved: number; next7Days: number; available: number }>();
      for (const { r, lot } of rows) {
        const v = vaccines.get(r.item.vaccineId) ?? {
          name: lot.product.vaccine.name,
          reserved: 0,
          next7Days: 0,
          available: 0,
        };
        v.reserved += 1;
        if (r.item.appointment.startsAt >= now && r.item.appointment.startsAt < week) v.next7Days += 1;
        vaccines.set(r.item.vaccineId, v);
      }
      if (vaccines.size > 0) {
        const stock = await tx.stockBalance.findMany({
          where: {
            unitId: { in: unitIds },
            onHand: { gt: 0 },
            lot: { product: { vaccineId: { in: [...vaccines.keys()] } } },
          },
          select: {
            unitId: true,
            onHand: true,
            reserved: true,
            blocked: true,
            lotId: true,
            lot: { select: { expiresOn: true, product: { select: { vaccineId: true } } } },
          },
        });
        const expiredOf = await expiredDosesByLot(tx, unitIds, now);
        for (const b of stock) {
          const expired = dateOf(b.lot.expiresOn) < todayOf.get(b.unitId)!;
          const v = vaccines.get(b.lot.product.vaccineId);
          if (v)
            v.available += splitDoses({
              onHand: b.onHand,
              reserved: b.reserved,
              blocked: b.blocked,
              expired,
              expiredVialDoses: expiredOf(b.unitId, b.lotId),
            }).available;
        }
      }

      // Reservado sem dono: o reservado do saldo diferente das reservas ativas da agenda.
      const keys = new Set([...balances.map((b) => `${b.unitId}:${b.lotId}`), ...countOf.keys()]);
      const mismatches: StockReservationList['mismatches'] = [];
      for (const key of keys) {
        const [unitId, lotId] = key.split(':') as [string, string];
        const balanceReserved = balanceOf.get(key)?.reserved ?? 0;
        const activeReservations = countOf.get(key) ?? 0;
        if (balanceReserved === activeReservations) continue;
        const lot = lotOf.get(lotId);
        if (!lot || (query.vaccineId && vaccineOfLot(lotId) !== query.vaccineId)) continue;
        mismatches.push({
          unitId,
          unitName: unitOf.get(unitId)?.name ?? '',
          lot: toLotRef(lot),
          balanceReserved,
          activeReservations,
        });
      }
      mismatches.sort(
        (a, b) => a.unitName.localeCompare(b.unitName, 'pt-BR') || a.lot.expiresOn.localeCompare(b.lot.expiresOn),
      );

      const filtered = query.alert ? rows.filter((x) => x.alerts.includes(query.alert!)) : rows;
      const page = filtered.slice(0, STOCK_RESERVATION_ROWS_LIMIT);
      const readers = page.filter((x) => hasAt(auth.grants, x.r.unitId, 'patients.read'));
      const patients = readers.length
        ? await tx.patient.findMany({
            where: { id: { in: [...new Set(readers.map((x) => x.r.item.appointment.patientId))] } },
            select: { id: true, fullName: true, socialName: true },
          })
        : [];
      const patientName = new Map(patients.map((p) => [p.id, displayNameOf(p)]));

      const out: StockReservationRow[] = page.map(({ r, unit, lot, alerts }) => ({
        reservationId: r.id,
        unitId: r.unitId,
        unitName: unit.name,
        appointmentId: r.item.appointment.id,
        startsAt: r.item.appointment.startsAt.toISOString(),
        appointmentStatus: r.item.appointment.status,
        patientName: hasAt(auth.grants, r.unitId, 'patients.read')
          ? (patientName.get(r.item.appointment.patientId) ?? null)
          : null,
        fromPackage: r.item.entitlementId !== null,
        lot: toLotRef(lot),
        reservedAt: r.createdAt.toISOString(),
        ageDays: Math.max(0, Math.floor((now.getTime() - r.createdAt.getTime()) / DAY_MS)),
        alerts,
      }));

      return {
        generatedAt: now.toISOString(),
        units: units.map((u) => ({ id: u.id, name: u.name })),
        summary: {
          reservations: rows.length,
          withAlerts: rows.filter((x) => x.alerts.length > 0).length,
          byAlert,
        },
        byVaccine: [...vaccines.entries()]
          .map(([vaccineId, v]) => ({
            vaccineId,
            vaccineName: v.name,
            reserved: v.reserved,
            available: v.available,
            next7Days: v.next7Days,
          }))
          .sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, 'pt-BR')),
        mismatches,
        rows: out,
        truncated: filtered.length > page.length,
      };
    });
  }

  // ------------------------------------------------------------------ saídas

  async outflows(auth: RequestAuth, query: StockOutflowsQueryParsed): Promise<StockOutflowPage> {
    const units = this.readableUnits(auth, query.unitId);
    const unitIds = units.map((u) => u.id);
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const financial = units.every((u) => hasAt(auth.grants, u.id, 'stock.costs.read'));
    const now = this.clock.now();
    const tz = units[0]!.timezone;
    const to = query.to ?? todayIn(tz, now);
    const from = query.from ?? addDays(to, -OUTFLOW_DEFAULT_DAYS);
    if (from > to) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'from', message: 'A data inicial deve ser igual ou anterior à final' }],
      });
    }
    if (daysBetween(from, to) + 1 > STOCK_OUTFLOW_MAX_DAYS) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'from', message: `O período máximo é de ${String(STOCK_OUTFLOW_MAX_DAYS)} dias` }],
      });
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_movements', owner, query.cursor) : null;
    const classOf = new Map(STOCK_OUTFLOW_CLASSES.map((c) => [STOCK_OUTFLOW_KINDS[c] as string, c]));

    const base: Prisma.StockMovementWhereInput = {
      unitId: { in: unitIds },
      onHandDelta: { lt: 0 },
      recordedAt: { gte: startOfDayIn(tz, from), lt: startOfDayIn(tz, addDays(to, 1)) },
      ...(query.vaccineId ? { lot: { product: { vaccineId: query.vaccineId } } } : {}),
    };
    const allKinds = STOCK_OUTFLOW_CLASSES.map((c) => STOCK_OUTFLOW_KINDS[c]);

    return this.db.run(async (tx) => {
      const rows = await tx.stockMovement.findMany({
        where: {
          ...base,
          kind: { in: query.class ? [STOCK_OUTFLOW_KINDS[query.class]] : allKinds },
          ...(after ? { id: { lt: after.id } } : {}),
        },
        select: {
          id: true,
          unitId: true,
          kind: true,
          onHandDelta: true,
          reason: true,
          receiptId: true,
          inventoryId: true,
          requestId: true,
          recordedBy: true,
          recordedAt: true,
          unitCost: true,
          totalCost: true,
          uncostedDoses: true,
          lot: { select: LOT_SELECT },
        },
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_movements', owner, { name: '', id: last.id }),
      );

      // Totais do período inteiro por tipo, com o filtro de vacina e sem o de tipo. O custo é o gravado em cada saída
      // (ADR-0053); a saída anterior à etapa não tem nenhum, e as doses dela contam como "sem custo".
      const outflows = { ...base, kind: { in: allKinds } };
      const groups = await tx.stockMovement.groupBy({
        by: ['kind'],
        where: outflows,
        _sum: { onHandDelta: true, totalCost: true, uncostedDoses: true },
        _count: { _all: true },
      });
      const unrecorded = await tx.stockMovement.groupBy({
        by: ['kind'],
        where: { ...outflows, uncostedDoses: null },
        _sum: { onHandDelta: true },
      });
      const unrecordedOf = new Map(unrecorded.map((g) => [g.kind, -(g._sum.onHandDelta ?? 0)]));
      const reversals = await tx.stockMovement.aggregate({
        where: { ...base, onHandDelta: { gt: 0 }, kind: 'application_reversal' },
        _sum: { onHandDelta: true },
        _count: { _all: true },
      });

      const sources = await this.sources(tx, page.items);
      const names = await userNames(
        tx,
        page.items.map((r) => r.recordedBy),
      );
      const items: StockOutflow[] = page.items.map((r) => {
        const cls = classOf.get(r.kind)!;
        const doses = -r.onHandDelta;
        const recorded = financial && r.unitCost !== null && r.totalCost !== null;
        const loss = cls === 'loss' ? StockLossReasonSchema.safeParse(r.reason) : null;
        return {
          movementId: r.id,
          unitId: r.unitId,
          unitName: unitName.get(r.unitId) ?? '',
          recordedAt: r.recordedAt.toISOString(),
          class: cls,
          lossReason: loss?.success ? loss.data : null,
          lot: toLotRef(r.lot),
          doses,
          recordedBy: r.recordedBy ? { id: r.recordedBy, name: names.get(r.recordedBy) ?? 'Usuário' } : null,
          source: sources.get(r.id) ?? null,
          unitCost: recorded ? r.unitCost!.toFixed(4) : null,
          cost: recorded ? r.totalCost!.toFixed(2) : null,
          dosesWithoutCost: financial ? (r.uncostedDoses ?? doses) : 0,
        };
      });

      const totals = new Map(groups.map((g) => [classOf.get(g.kind), g]));

      return {
        items,
        nextCursor: page.nextCursor,
        from,
        to,
        financial,
        totals: STOCK_OUTFLOW_CLASSES.filter((c) => totals.has(c)).map((c) => {
          const g = totals.get(c)!;
          return {
            class: c,
            movements: g._count._all,
            doses: -(g._sum.onHandDelta ?? 0),
            cost: financial ? (g._sum.totalCost?.toFixed(2) ?? '0.00') : null,
            dosesWithoutCost: financial ? (g._sum.uncostedDoses ?? 0) + (unrecordedOf.get(g.kind) ?? 0) : 0,
          };
        }),
        applicationReversals: { movements: reversals._count._all, doses: reversals._sum.onHandDelta ?? 0 },
      };
    });
  }

  /** O documento de origem de cada saída da página. */
  private async sources(
    tx: TenantTransactionClient,
    rows: readonly {
      id: string;
      kind: string;
      receiptId: string | null;
      inventoryId: string | null;
      requestId: string | null;
    }[],
  ): Promise<Map<string, NonNullable<StockOutflow['source']>>> {
    const out = new Map<string, NonNullable<StockOutflow['source']>>();
    const consumes = rows.filter((r) => r.kind === 'consume').map((r) => r.id);
    const transfers = rows.filter((r) => r.kind === 'transfer_out').map((r) => r.id);
    if (consumes.length > 0) {
      const apps = await tx.vaccineApplication.findMany({
        where: { stockMovementId: { in: consumes } },
        select: { id: true, stockMovementId: true },
      });
      for (const a of apps) out.set(a.stockMovementId, { type: 'application', id: a.id });
    }
    if (transfers.length > 0) {
      const links = await tx.stockTransferMovement.findMany({
        where: { movementId: { in: transfers } },
        select: { movementId: true, line: { select: { transferId: true } } },
      });
      for (const l of links) out.set(l.movementId, { type: 'transfer', id: l.line.transferId });
    }
    for (const r of rows) {
      if (out.has(r.id)) continue;
      if (r.kind === 'adjust_out' && r.inventoryId) out.set(r.id, { type: 'inventory', id: r.inventoryId });
      else if (r.kind === 'reversal' && r.receiptId) out.set(r.id, { type: 'receipt', id: r.receiptId });
      else if (r.requestId) out.set(r.id, { type: 'request', id: r.requestId });
    }
    return out;
  }
}
