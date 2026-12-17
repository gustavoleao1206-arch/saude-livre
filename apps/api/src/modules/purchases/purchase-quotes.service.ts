import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  lineTotalCents,
  moneyToCents,
  ticksToUnitPrice,
  unitPriceToTicks,
  type PurchaseQuote,
  type PurchaseQuoteCreateInput,
  type PurchaseQuoteListQueryParsed,
  type PurchaseQuoteOrderInput,
  type PurchaseQuoteOrderResult,
  type PurchaseQuotePage,
  type PurchaseQuoteResponseInput,
  type PurchaseQuoteResponseStatus,
  type PurchaseQuoteStatus,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { lastReceipts } from '../stock/stock-planning.js';
import { stampOf, todayIn, userNames } from '../stock/stock-views.js';
import { hasAt, unitsWith } from './purchase-rules.js';
import { PurchasesService } from './purchases.service.js';

const DAY_MS = 86_400_000;
const dateOf = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);
const dateColumn = (value: string | null): Date | null => (value ? new Date(`${value}T00:00:00Z`) : null);
const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const QUOTE_SELECT = {
  id: true,
  number: true,
  unitId: true,
  legalEntityId: true,
  status: true,
  title: true,
  notes: true,
  respondBy: true,
  createdAt: true,
  createdBy: true,
  orderedAt: true,
  orderedBy: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  version: true,
  updatedAt: true,
  items: {
    select: { id: true, position: true, productId: true, packs: true, dosesPerPack: true, selectedSupplierId: true },
    orderBy: { position: 'asc' },
  },
  suppliers: {
    select: {
      supplierId: true,
      status: true,
      freight: true,
      leadTimeDays: true,
      paymentTerms: true,
      validUntil: true,
      notes: true,
      respondedAt: true,
      respondedBy: true,
      prices: { select: { itemId: true, packPrice: true } },
    },
  },
} satisfies Prisma.PurchaseQuoteSelect;
type QuoteRow = Prisma.PurchaseQuoteGetPayload<{ select: typeof QUOTE_SELECT }>;

/**
 * Cotações de compra (ADR-0045, etapa 3, decisão 5): pedir a vários fornecedores, registrar as propostas recebidas,
 * comparar e gerar os RASCUNHOS dos pedidos (um por fornecedor escolhido). O envio aos fornecedores é feito à mão
 * (planilha e impressão na tela); nada é aprovado, enviado ou recebido sozinho e a cotação não é estoque.
 * Tudo com `purchases.write` na unidade da cotação.
 */
@Injectable()
export class PurchaseQuotesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly purchases: PurchasesService,
  ) {}

  async list(auth: RequestAuth, query: PurchaseQuoteListQueryParsed): Promise<PurchaseQuotePage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('purchase_quotes', owner, query.cursor) : null;
    const writable = unitsWith(auth.grants, auth.units, 'purchases.write');
    return this.db.run(async (tx) => {
      const filters: Prisma.PurchaseQuoteWhereInput[] = [{ unitId: { in: writable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.status) filters.push({ status: query.status });
      if (after) filters.push({ number: { lt: Number(after.name) } });
      const rows = await tx.purchaseQuote.findMany({
        where: { AND: filters },
        select: {
          id: true,
          number: true,
          unitId: true,
          status: true,
          title: true,
          respondBy: true,
          createdAt: true,
          version: true,
          _count: { select: { items: true, suppliers: true } },
          suppliers: { where: { status: { not: 'waiting' } }, select: { supplierId: true } },
        },
        orderBy: [{ number: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('purchase_quotes', owner, { name: String(last.number), id: last.id }),
      );
      return {
        items: page.items.map((r) => ({
          id: r.id,
          number: r.number,
          unitId: r.unitId,
          unitName: auth.units.find((u) => u.id === r.unitId)?.name ?? '',
          status: r.status as PurchaseQuoteStatus,
          title: r.title,
          respondBy: dateOf(r.respondBy),
          itemCount: r._count.items,
          supplierCount: r._count.suppliers,
          respondedCount: r.suppliers.length,
          createdAt: r.createdAt.toISOString(),
          version: r.version,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<PurchaseQuote> {
    return this.db.run(async (tx) => this.view(tx, auth, await this.requireVisible(tx, auth, id)));
  }

  // ---------------------------------------------------------------- escrita

  async create(auth: RequestAuth, client: ClientInfo, input: PurchaseQuoteCreateInput): Promise<PurchaseQuote> {
    const unit = auth.units.find((u) => u.id === input.unitId);
    if (!unit || !hasAt(auth.grants, unit.id, 'purchases.write')) {
      throw fieldError('unitId', 'Selecione uma unidade em que você pode fazer cotações');
    }
    const today = todayIn(unit.timezone, this.clock.now());
    if (input.respondBy && input.respondBy < today) throw fieldError('respondBy', 'O prazo de resposta já passou');
    return this.db.run(async (tx) => {
      const products = await tx.vaccineProduct.findMany({
        where: { id: { in: input.items.map((i) => i.productId) } },
        select: {
          id: true,
          status: true,
          dosesPerVial: true,
          vialsPerPack: true,
          vaccine: { select: { status: true } },
        },
      });
      const productOf = new Map(products.map((p) => [p.id, p]));
      input.items.forEach((item, i) => {
        const p = productOf.get(item.productId);
        if (!p) throw fieldError(`items.${String(i)}.productId`, 'Selecione uma apresentação cadastrada');
        if (p.status !== 'active' || p.vaccine.status !== 'active') {
          throw new ProblemException('catalog.product_inactive', {
            errors: [
              {
                path: `items.${String(i)}.productId`,
                message: 'Esta apresentação (ou a vacina dela) está desativada.',
              },
            ],
          });
        }
      });
      const suppliers = await tx.supplier.findMany({
        where: { id: { in: input.supplierIds } },
        select: { id: true, status: true },
      });
      input.supplierIds.forEach((sid, i) => {
        const s = suppliers.find((x) => x.id === sid);
        if (!s) throw fieldError(`supplierIds.${String(i)}`, 'Selecione um fornecedor cadastrado');
        if (s.status !== 'active') {
          throw new ProblemException('supplier.inactive', {
            errors: [{ path: `supplierIds.${String(i)}`, message: 'Este fornecedor está desativado.' }],
          });
        }
      });
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:purchase-quote-number:${auth.session.tenantId}`}))`;
      const [next] = await tx.$queryRaw<{ n: number }[]>`
        SELECT coalesce(max(number), 0)::int + 1 AS n FROM purchase_quotes`;
      const tenantId = auth.session.tenantId;
      const quote = await tx.purchaseQuote.create({
        data: {
          tenantId,
          number: next?.n ?? 1,
          unitId: unit.id,
          legalEntityId: unit.legalEntityId,
          title: input.title,
          notes: input.notes,
          respondBy: dateColumn(input.respondBy),
          createdBy: auth.user.id,
        },
        select: { id: true, number: true },
      });
      await tx.purchaseQuoteItem.createMany({
        data: input.items.map((item, i) => {
          const p = productOf.get(item.productId)!;
          return {
            tenantId,
            quoteId: quote.id,
            position: i + 1,
            productId: item.productId,
            packs: item.packs,
            dosesPerPack: p.dosesPerVial * p.vialsPerPack,
          };
        }),
      });
      await tx.purchaseQuoteSupplier.createMany({
        data: input.supplierIds.map((supplierId) => ({ tenantId, quoteId: quote.id, supplierId })),
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, unit.id),
          action: 'purchase_quote.created',
          entityType: 'purchase_quote',
          entityId: quote.id,
          entityLabel: `Cotação ${String(quote.number)}`,
          changes: {
            number: quote.number,
            unitId: unit.id,
            items: input.items.map((i) => ({ productId: i.productId, packs: i.packs })),
            supplierIds: input.supplierIds,
            respondBy: input.respondBy,
          },
        },
        tx,
      );
      return this.view(tx, auth, await this.requireVisible(tx, auth, quote.id));
    });
  }

  /** Registra (ou substitui) a proposta de um fornecedor da cotação. */
  async registerResponse(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    supplierId: string,
    input: PurchaseQuoteResponseInput,
  ): Promise<PurchaseQuote> {
    return this.db.run(async (tx) => {
      const quote = await this.lockOpen(tx, auth, id, input.version);
      const offer = quote.suppliers.find((s) => s.supplierId === supplierId);
      if (!offer) throw new ProblemException('resource.not_found');
      const itemIds = new Set(quote.items.map((i) => i.id));
      input.prices.forEach((p, i) => {
        if (!itemIds.has(p.itemId)) throw fieldError(`prices.${String(i)}.itemId`, 'Este item não é desta cotação');
      });
      const tenantId = auth.session.tenantId;
      const now = this.clock.now();
      await tx.purchaseQuotePrice.deleteMany({ where: { quoteId: id, supplierId } });
      if (input.prices.length > 0) {
        await tx.purchaseQuotePrice.createMany({
          data: input.prices.map((p) => ({
            tenantId,
            quoteId: id,
            supplierId,
            itemId: p.itemId,
            packPrice: p.packPrice,
          })),
        });
      }
      await tx.purchaseQuoteSupplier.update({
        where: { tenantId_quoteId_supplierId: { tenantId, quoteId: id, supplierId } },
        data: {
          status: input.status,
          freight: input.status === 'declined' ? '0' : input.freight,
          leadTimeDays: input.status === 'declined' ? null : input.leadTimeDays,
          paymentTerms: input.status === 'declined' ? null : input.paymentTerms,
          validUntil: input.status === 'declined' ? null : dateColumn(input.validUntil),
          notes: input.notes,
          respondedAt: now,
          respondedBy: auth.user.id,
        },
      });
      await this.bump(tx, quote, {});
      await this.audit.record(
        {
          ...this.actorAt(auth, client, quote.unitId),
          action: 'purchase_quote.response_registered',
          entityType: 'purchase_quote',
          entityId: quote.id,
          entityLabel: `Cotação ${String(quote.number)}`,
          changes: {
            number: quote.number,
            supplierId,
            status: input.status,
            prices: input.prices.map((p) => ({ itemId: p.itemId, packPrice: Number(p.packPrice).toFixed(4) })),
            freight: input.status === 'declined' ? '0.00' : Number(input.freight).toFixed(2),
            leadTimeDays: input.status === 'declined' ? null : input.leadTimeDays,
            paymentTerms: input.status === 'declined' ? null : input.paymentTerms,
            validUntil: input.status === 'declined' ? null : input.validUntil,
            before:
              offer.status === 'waiting'
                ? null
                : {
                    status: offer.status,
                    prices: offer.prices.map((p) => ({ itemId: p.itemId, packPrice: p.packPrice.toFixed(4) })),
                    freight: offer.freight.toFixed(2),
                  },
          },
        },
        tx,
      );
      return this.view(tx, auth, await this.requireVisible(tx, auth, id));
    });
  }

  /**
   * Gera um RASCUNHO de pedido de compra por fornecedor escolhido, com o preço da proposta, e fecha a cotação. O pedido
   * segue a alçada de sempre (submeter, aprovar, enviar); itens sem escolha ficam de fora.
   */
  async placeOrders(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: PurchaseQuoteOrderInput,
  ): Promise<PurchaseQuoteOrderResult> {
    return this.db.run(async (tx) => {
      const quote = await this.lockOpen(tx, auth, id, input.version);
      const unit = auth.units.find((u) => u.id === quote.unitId)!;
      const today = todayIn(unit.timezone, this.clock.now());
      const bySupplier = new Map<string, { productId: string; packs: number; packPrice: string }[]>();
      input.selections.forEach((sel, i) => {
        const item = quote.items.find((x) => x.id === sel.itemId);
        if (!item) throw fieldError(`selections.${String(i)}.itemId`, 'Este item não é desta cotação');
        const offer = quote.suppliers.find((s) => s.supplierId === sel.supplierId);
        const price = offer?.status === 'responded' ? offer.prices.find((p) => p.itemId === item.id) : undefined;
        if (!offer || !price) {
          throw fieldError(`selections.${String(i)}.supplierId`, 'Este fornecedor não cotou o item');
        }
        const validUntil = dateOf(offer.validUntil);
        if (validUntil && validUntil < today) {
          throw fieldError(
            `selections.${String(i)}.supplierId`,
            'A proposta deste fornecedor venceu. Registre a proposta atualizada antes de gerar o pedido.',
          );
        }
        bySupplier.set(sel.supplierId, [
          ...(bySupplier.get(sel.supplierId) ?? []),
          { productId: item.productId, packs: item.packs, packPrice: price.packPrice.toFixed(4) },
        ]);
      });
      for (const sel of input.selections) {
        await tx.purchaseQuoteItem.update({ where: { id: sel.itemId }, data: { selectedSupplierId: sel.supplierId } });
      }
      const orders: PurchaseQuoteOrderResult['orders'] = [];
      for (const [supplierId, items] of bySupplier) {
        const offer = quote.suppliers.find((s) => s.supplierId === supplierId)!;
        const notes = [
          `Gerado da cotação ${String(quote.number)}.`,
          moneyToCents(offer.freight.toFixed(2)) > 0n ? `Frete da proposta: R$ ${offer.freight.toFixed(2)}.` : null,
          offer.paymentTerms ? `Pagamento: ${offer.paymentTerms}.` : null,
        ]
          .filter((x): x is string => x !== null)
          .join(' ');
        const order = await this.purchases.createIn(
          tx,
          auth,
          client,
          unit,
          {
            unitId: unit.id,
            supplierId,
            notes,
            expectedOn: offer.leadTimeDays !== null ? addDays(today, offer.leadTimeDays) : null,
            items,
          },
          quote.id,
        );
        orders.push({ id: order.id, number: order.number, supplierId, total: order.total });
      }
      const now = this.clock.now();
      await this.bump(tx, quote, { status: 'ordered', orderedAt: now, orderedBy: auth.user.id });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, quote.unitId),
          action: 'purchase_quote.ordered',
          entityType: 'purchase_quote',
          entityId: quote.id,
          entityLabel: `Cotação ${String(quote.number)}`,
          changes: {
            number: quote.number,
            selections: input.selections,
            orders: orders.map((o) => ({ id: o.id, number: o.number, supplierId: o.supplierId, total: o.total })),
          },
        },
        tx,
      );
      return { quote: await this.view(tx, auth, await this.requireVisible(tx, auth, id)), orders };
    });
  }

  async cancel(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: { version: number; reason: string },
  ): Promise<PurchaseQuote> {
    return this.db.run(async (tx) => {
      const quote = await this.lockOpen(tx, auth, id, input.version);
      await this.bump(tx, quote, {
        status: 'cancelled',
        cancelledAt: this.clock.now(),
        cancelledBy: auth.user.id,
        cancelReason: input.reason,
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, quote.unitId),
          action: 'purchase_quote.cancelled',
          entityType: 'purchase_quote',
          entityId: quote.id,
          entityLabel: `Cotação ${String(quote.number)}`,
          changes: { number: quote.number, reason: input.reason },
        },
        tx,
      );
      return this.view(tx, auth, await this.requireVisible(tx, auth, id));
    });
  }

  // ---------------------------------------------------------------- apoio

  private async requireVisible(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<QuoteRow> {
    const row = await tx.purchaseQuote.findUnique({ where: { id }, select: QUOTE_SELECT });
    if (!row || !hasAt(auth.grants, row.unitId, 'purchases.write')) throw new ProblemException('resource.not_found');
    return row;
  }

  private async lockOpen(tx: TenantTransactionClient, auth: RequestAuth, id: string, version: number) {
    await tx.$queryRaw`SELECT id FROM purchase_quotes WHERE id = ${id}::uuid FOR UPDATE`;
    const quote = await this.requireVisible(tx, auth, id);
    if (quote.status !== 'open') throw new ProblemException('purchase_quote.closed');
    assertVersion(quote, version);
    return quote;
  }

  private async bump(
    tx: TenantTransactionClient,
    quote: QuoteRow,
    data: Omit<Prisma.PurchaseQuoteUpdateInput, 'version' | 'updatedAt'>,
  ): Promise<void> {
    await tx.purchaseQuote.update({
      where: { id: quote.id },
      data: { ...data, version: quote.version + 1, updatedAt: this.clock.now() },
    });
  }

  private actorAt(auth: RequestAuth, client: ClientInfo, unitId: string) {
    return { ...actorOf(auth, client), unitId, unitName: auth.units.find((u) => u.id === unitId)?.name ?? null };
  }

  private async view(tx: TenantTransactionClient, auth: RequestAuth, q: QuoteRow): Promise<PurchaseQuote> {
    const unit = auth.units.find((u) => u.id === q.unitId);
    const today = todayIn(unit?.timezone ?? 'America/Sao_Paulo', this.clock.now());
    const [products, suppliers, orders, names] = await Promise.all([
      tx.vaccineProduct.findMany({
        where: { id: { in: q.items.map((i) => i.productId) } },
        select: { id: true, tradeName: true, manufacturer: true, vaccine: { select: { id: true, name: true } } },
      }),
      tx.supplier.findMany({
        where: { id: { in: q.suppliers.map((s) => s.supplierId) } },
        select: { id: true, cnpj: true, corporateName: true, tradeName: true, contactEmail: true, contactPhone: true },
      }),
      tx.purchaseOrder.findMany({
        where: { quoteId: q.id },
        select: { id: true, number: true, supplierId: true, status: true, total: true },
        orderBy: { number: 'asc' },
      }),
      userNames(tx, [q.createdBy, q.orderedBy, q.cancelledBy, ...q.suppliers.map((s) => s.respondedBy)]),
    ]);
    const productOf = new Map(products.map((p) => [p.id, p]));
    const financial = hasAt(auth.grants, q.unitId, 'stock.costs.read');
    const last: Awaited<ReturnType<typeof lastReceipts>> = financial
      ? await lastReceipts(
          tx,
          products.map((p) => p.vaccine.id),
          auth.units
            .filter((u) => hasAt(auth.grants, u.id, 'stock.read') && hasAt(auth.grants, u.id, 'stock.costs.read'))
            .map((u) => u.id),
        )
      : new Map<string, { supplierId: string; supplierName: string; ticks: bigint }>();
    const itemOf = new Map(q.items.map((i) => [i.id, i]));
    // Proposta válida para comparar: respondeu e a validade não passou.
    const live = q.suppliers.filter(
      (s) => s.status === 'responded' && !(s.validUntil && dateOf(s.validUntil)! < today),
    );
    const lineOf = (itemId: string, packPrice: string) => lineTotalCents(itemOf.get(itemId)!.packs, packPrice);
    const best = new Map<string, { ticks: bigint; supplierIds: string[] }>();
    for (const s of live) {
      for (const p of s.prices) {
        const ticks = unitPriceToTicks(p.packPrice.toFixed(4));
        const cur = best.get(p.itemId);
        if (!cur || ticks < cur.ticks) best.set(p.itemId, { ticks, supplierIds: [s.supplierId] });
        else if (ticks === cur.ticks) cur.supplierIds.push(s.supplierId);
      }
    }
    const totals = new Map<string, { items: bigint; total: bigint }>();
    for (const s of q.suppliers) {
      const items = s.prices.reduce((sum, p) => sum + lineOf(p.itemId, p.packPrice.toFixed(4)), 0n);
      totals.set(s.supplierId, { items, total: items + moneyToCents(s.freight.toFixed(2)) });
    }
    const complete = live
      .filter((s) => q.items.every((i) => s.prices.some((p) => p.itemId === i.id)))
      .sort((a, b) => Number(totals.get(a.supplierId)!.total - totals.get(b.supplierId)!.total));
    // Melhor combinação: o menor preço de cada item; no empate, o fornecedor já usado ou o de menor frete.
    const used = new Set<string>();
    let combination = 0n;
    for (const item of q.items) {
      const b = best.get(item.id);
      if (!b) continue;
      const pick =
        b.supplierIds.find((id) => used.has(id)) ??
        [...b.supplierIds].sort(
          (x, y) =>
            Number(live.find((s) => s.supplierId === x)!.freight) -
            Number(live.find((s) => s.supplierId === y)!.freight),
        )[0]!;
      used.add(pick);
      combination += lineTotalCents(item.packs, ticksToUnitPrice(b.ticks));
    }
    for (const sid of used) combination += moneyToCents(live.find((s) => s.supplierId === sid)!.freight.toFixed(2));
    const unquoted = q.items.filter((i) => !best.has(i.id)).length;
    return {
      id: q.id,
      number: q.number,
      unitId: q.unitId,
      unitName: unit?.name ?? '',
      status: q.status as PurchaseQuoteStatus,
      title: q.title,
      notes: q.notes,
      respondBy: dateOf(q.respondBy),
      items: q.items.map((i) => {
        const p = productOf.get(i.productId)!;
        const b = best.get(i.id);
        const lr = last.get(p.vaccine.id);
        return {
          id: i.id,
          productId: i.productId,
          tradeName: p.tradeName,
          manufacturer: p.manufacturer,
          vaccineId: p.vaccine.id,
          vaccineName: p.vaccine.name,
          packs: i.packs,
          dosesPerPack: i.dosesPerPack,
          doses: i.packs * i.dosesPerPack,
          lastCostPerDose: lr ? ticksToUnitPrice(lr.ticks) : null,
          bestPackPrice: b ? ticksToUnitPrice(b.ticks) : null,
          bestSupplierIds: b ? b.supplierIds : [],
          selectedSupplierId: i.selectedSupplierId,
        };
      }),
      suppliers: q.suppliers
        .map((s) => {
          const sup = suppliers.find((x) => x.id === s.supplierId)!;
          const t = totals.get(s.supplierId)!;
          const validUntil = dateOf(s.validUntil);
          return {
            supplierId: s.supplierId,
            supplierName: sup.tradeName ?? sup.corporateName,
            cnpj: sup.cnpj,
            contactEmail: sup.contactEmail,
            contactPhone: sup.contactPhone,
            status: s.status as PurchaseQuoteResponseStatus,
            prices: q.items
              .map((i) => s.prices.find((p) => p.itemId === i.id))
              .filter((p): p is (typeof s.prices)[number] => p !== undefined)
              .map((p) => {
                const packPrice = p.packPrice.toFixed(4);
                const item = itemOf.get(p.itemId)!;
                const ticks = unitPriceToTicks(packPrice);
                const per = (ticks + BigInt(item.dosesPerPack) / 2n) / BigInt(item.dosesPerPack);
                return {
                  itemId: p.itemId,
                  packPrice,
                  lineTotal: centsToMoney(lineOf(p.itemId, packPrice)),
                  perDose: ticksToUnitPrice(per),
                };
              }),
            freight: s.freight.toFixed(2),
            leadTimeDays: s.leadTimeDays,
            paymentTerms: s.paymentTerms,
            validUntil,
            expired: validUntil !== null && validUntil < today,
            notes: s.notes,
            quotedItems: s.prices.length,
            itemsTotal: centsToMoney(t.items),
            total: centsToMoney(t.total),
            responded: stampOf(names, s.respondedAt, s.respondedBy),
          };
        })
        .sort((a, b) => a.supplierName.localeCompare(b.supplierName, 'pt-BR')),
      comparison: {
        cheapestCompleteSupplierId: complete[0]?.supplierId ?? null,
        cheapestCompleteTotal: complete[0] ? centsToMoney(totals.get(complete[0].supplierId)!.total) : null,
        bestCombinationTotal: best.size > 0 ? centsToMoney(combination) : null,
        unquotedItems: unquoted,
      },
      orders: orders.map((o) => ({
        id: o.id,
        number: o.number,
        supplierId: o.supplierId,
        status: o.status,
        total: o.total.toFixed(2),
      })),
      created: stampOf(names, q.createdAt, q.createdBy)!,
      ordered: stampOf(names, q.orderedAt, q.orderedBy),
      cancelled:
        q.cancelledAt && q.cancelReason
          ? { ...stampOf(names, q.cancelledAt, q.cancelledBy)!, reason: q.cancelReason }
          : null,
      version: q.version,
      updatedAt: q.updatedAt.toISOString(),
    };
  }
}
