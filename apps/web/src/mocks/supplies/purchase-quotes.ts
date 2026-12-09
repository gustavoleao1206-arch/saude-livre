// API fictícia das COTAÇÕES DE COMPRA (ADR-0045, etapa 3; 0.53.0), em memória, com as mesmas regras da API real
// (`apps/api/src/modules/purchases/purchase-quotes.service.ts`):
// - `purchases.write` na unidade da cotação; apresentações e fornecedores ativos; sem prazo de resposta no passado;
// - a proposta de cada fornecedor é registrada (ou corrigida) com a versão da cotação; "não cotou" não tem preços;
// - a comparação só usa propostas respondidas e no prazo (a vencida não entra): o menor preço por item, o fornecedor
//   completo mais barato (com o frete) e a melhor combinação (empate: quem já foi escolhido ou o menor frete);
// - "Gerar pedidos" cria os RASCUNHOS pela API fictícia de compras (um por fornecedor, com o preço da proposta, o frete
//   e o pagamento nas observações e a previsão pelo prazo de entrega) e fecha a cotação; fechada, nada muda
//   (`purchase_quote.closed`).
// A loja é a mesma dos pedidos (por tenant): recarregar a página restaura as sementes. Nenhuma cotação na semente.
import * as C from "@sl/contracts";
import type { PurchaseQuotesData } from "@/features/purchases/quotes-data";
import { createPurchasesMock } from "./purchases";
import { authorize, fail, getSuppliesStore, now, paginate, parse, today, type SuppliesStore } from "./store";

interface StoredQuote {
  id: string;
  number: number;
  unitId: string;
  status: C.PurchaseQuoteStatus;
  title: string | null;
  notes: string | null;
  respondBy: string | null;
  items: { id: string; productId: string; packs: number; dosesPerPack: number; selectedSupplierId: string | null }[];
  suppliers: {
    supplierId: string;
    status: C.PurchaseQuoteResponseStatus;
    prices: { itemId: string; packPrice: string }[];
    freight: string;
    leadTimeDays: number | null;
    paymentTerms: string | null;
    validUntil: string | null;
    notes: string | null;
    responded: C.PersonStamp | null;
  }[];
  orderIds: string[];
  created: C.PersonStamp;
  ordered: C.PersonStamp | null;
  cancelled: C.ReasonStamp | null;
  version: number;
  updatedAt: string;
}
const quotesOf = new WeakMap<SuppliesStore, StoredQuote[]>();

export function createPurchaseQuotesMock(session: C.SessionContext): PurchaseQuotesData {
  const store = () => getSuppliesStore(session);
  const quotes = () => {
    const s = store();
    let list = quotesOf.get(s);
    if (!list) quotesOf.set(s, (list = []));
    return list;
  };
  const can = (unitId: string) =>
    session.units.some((u) => u.id === unitId) &&
    (unitId === session.activeUnitId ? session.permissions : session.networkPermissions).includes("purchases.write");
  const stamp = (): C.PersonStamp => ({ userId: session.user.id, name: session.user.name, at: now() });
  const find = (id: string) => {
    if (!C.UuidSchema.safeParse(id).success) fail("resource.not_found");
    const q = quotes().find((x) => x.id === id);
    if (!q || !can(q.unitId)) fail("resource.not_found");
    return q;
  };
  const lockOpen = (id: string, version: number) => {
    const q = find(id);
    if (q.status !== "open") fail("purchase_quote.closed");
    if (q.version !== version) fail("resource.version_conflict");
    return q;
  };
  const bump = (q: StoredQuote) => {
    q.version += 1;
    q.updatedAt = now();
  };
  const lastCostTicks = (vaccineId: string): bigint | null => {
    let best: { at: string; ticks: bigint } | null = null;
    for (const r of (store().stock?.receipts ?? []).filter((r) => !r.reversed))
      for (const item of r.items.filter((i) => !i.isBonus))
        if (item.lots[0]?.lot.product.vaccineId === vaccineId && (!best || best.at < r.received.at))
          best = { at: r.received.at, ticks: C.unitPriceToTicks(item.unitCostPerDose) };
    return best?.ticks ?? null;
  };

  function view(q: StoredQuote): C.PurchaseQuote {
    const unit = session.units.find((u) => u.id === q.unitId)!;
    const day = today(session, q.unitId);
    const financial = (q.unitId === session.activeUnitId ? session.permissions : session.networkPermissions).includes(
      "stock.costs.read",
    );
    const itemOf = new Map(q.items.map((i) => [i.id, i]));
    const live = q.suppliers.filter((s) => s.status === "responded" && !(s.validUntil && s.validUntil < day));
    const lineOf = (itemId: string, packPrice: string) => C.lineTotalCents(itemOf.get(itemId)!.packs, packPrice);
    const best = new Map<string, { ticks: bigint; supplierIds: string[] }>();
    for (const s of live)
      for (const p of s.prices) {
        const ticks = C.unitPriceToTicks(p.packPrice);
        const cur = best.get(p.itemId);
        if (!cur || ticks < cur.ticks) best.set(p.itemId, { ticks, supplierIds: [s.supplierId] });
        else if (ticks === cur.ticks) cur.supplierIds.push(s.supplierId);
      }
    const totals = new Map<string, { items: bigint; total: bigint }>();
    for (const s of q.suppliers) {
      const items = s.prices.reduce((sum, p) => sum + lineOf(p.itemId, p.packPrice), 0n);
      totals.set(s.supplierId, { items, total: items + C.moneyToCents(s.freight) });
    }
    const complete = live
      .filter((s) => q.items.every((i) => s.prices.some((p) => p.itemId === i.id)))
      .sort((a, b) => Number(totals.get(a.supplierId)!.total - totals.get(b.supplierId)!.total));
    const used = new Set<string>();
    let combination = 0n;
    for (const item of q.items) {
      const b = best.get(item.id);
      if (!b) continue;
      const freightOf = (id: string) => Number(live.find((s) => s.supplierId === id)!.freight);
      const pick =
        b.supplierIds.find((id) => used.has(id)) ?? [...b.supplierIds].sort((x, y) => freightOf(x) - freightOf(y))[0]!;
      used.add(pick);
      combination += C.lineTotalCents(item.packs, C.ticksToUnitPrice(b.ticks));
    }
    for (const sid of used) combination += C.moneyToCents(live.find((s) => s.supplierId === sid)!.freight);
    const orders = store()
      .orders.filter((o) => q.orderIds.includes(o.id))
      .sort((a, b) => a.number - b.number);
    return C.PurchaseQuoteSchema.parse({
      id: q.id,
      number: q.number,
      unitId: q.unitId,
      unitName: unit.name,
      status: q.status,
      title: q.title,
      notes: q.notes,
      respondBy: q.respondBy,
      items: q.items.map((i) => {
        const p = store().products.find((x) => x.id === i.productId)!;
        const b = best.get(i.id);
        const last = financial ? lastCostTicks(p.vaccineId) : null;
        return {
          id: i.id,
          productId: i.productId,
          tradeName: p.tradeName,
          manufacturer: p.manufacturer,
          vaccineId: p.vaccineId,
          vaccineName: p.vaccineName,
          packs: i.packs,
          dosesPerPack: i.dosesPerPack,
          doses: i.packs * i.dosesPerPack,
          lastCostPerDose: last === null ? null : C.ticksToUnitPrice(last),
          bestPackPrice: b ? C.ticksToUnitPrice(b.ticks) : null,
          bestSupplierIds: b ? b.supplierIds : [],
          selectedSupplierId: i.selectedSupplierId,
        };
      }),
      suppliers: q.suppliers
        .map((s) => {
          const sup = store().suppliers.find((x) => x.id === s.supplierId)!;
          const t = totals.get(s.supplierId)!;
          return {
            supplierId: s.supplierId,
            supplierName: sup.tradeName ?? sup.corporateName,
            cnpj: sup.cnpj,
            contactEmail: sup.contactEmail,
            contactPhone: sup.contactPhone,
            status: s.status,
            prices: q.items
              .map((i) => s.prices.find((p) => p.itemId === i.id))
              .filter((p): p is { itemId: string; packPrice: string } => p !== undefined)
              .map((p) => {
                const item = itemOf.get(p.itemId)!;
                const ticks = C.unitPriceToTicks(p.packPrice);
                const per = (ticks + BigInt(item.dosesPerPack) / 2n) / BigInt(item.dosesPerPack);
                return {
                  itemId: p.itemId,
                  packPrice: C.ticksToUnitPrice(ticks),
                  lineTotal: C.centsToMoney(lineOf(p.itemId, p.packPrice)),
                  perDose: C.ticksToUnitPrice(per),
                };
              }),
            freight: C.centsToMoney(C.moneyToCents(s.freight)),
            leadTimeDays: s.leadTimeDays,
            paymentTerms: s.paymentTerms,
            validUntil: s.validUntil,
            expired: s.validUntil !== null && s.validUntil < day,
            notes: s.notes,
            quotedItems: s.prices.length,
            itemsTotal: C.centsToMoney(t.items),
            total: C.centsToMoney(t.total),
            responded: s.responded,
          };
        })
        .sort((a, b) => a.supplierName.localeCompare(b.supplierName, "pt-BR")),
      comparison: {
        cheapestCompleteSupplierId: complete[0]?.supplierId ?? null,
        cheapestCompleteTotal: complete[0] ? C.centsToMoney(totals.get(complete[0].supplierId)!.total) : null,
        bestCombinationTotal: best.size > 0 ? C.centsToMoney(combination) : null,
        unquotedItems: q.items.filter((i) => !best.has(i.id)).length,
      },
      orders: orders.map((o) => ({
        id: o.id,
        number: o.number,
        supplierId: o.supplier.id,
        status: o.status,
        total: o.total,
      })),
      created: q.created,
      ordered: q.ordered,
      cancelled: q.cancelled,
      version: q.version,
      updatedAt: q.updatedAt,
    });
  }

  return {
    async list(query) {
      await authorize(session, "purchases.write");
      const q = parse(C.PurchaseQuoteListQuerySchema, query);
      if (q.unitId && !can(q.unitId)) fail("validation_failed", "unitId");
      const rows = quotes()
        .filter((x) => can(x.unitId) && (!q.unitId || x.unitId === q.unitId) && (!q.status || x.status === q.status))
        .sort((a, b) => b.number - a.number)
        .map((x): C.PurchaseQuoteListItem & { id: string } => ({
          id: x.id,
          number: x.number,
          unitId: x.unitId,
          unitName: session.units.find((u) => u.id === x.unitId)!.name,
          status: x.status,
          title: x.title,
          respondBy: x.respondBy,
          itemCount: x.items.length,
          supplierCount: x.suppliers.length,
          respondedCount: x.suppliers.filter((s) => s.status !== "waiting").length,
          createdAt: x.created.at,
          version: x.version,
        }));
      return C.PurchaseQuotePageSchema.parse(paginate(rows, q));
    },
    async get(id) {
      await authorize(session, "purchases.write");
      return view(find(id));
    },
    async create(input) {
      await authorize(session, "purchases.write");
      const data = parse(C.PurchaseQuoteCreateRequestSchema, input);
      if (!can(data.unitId)) fail("validation_failed", "unitId");
      if (data.respondBy && data.respondBy < today(session, data.unitId)) fail("validation_failed", "respondBy");
      const items = data.items.map((item, i) => {
        const p = store().products.find((x) => x.id === item.productId);
        if (!p) fail("validation_failed", `items.${String(i)}.productId`);
        if (p.status !== "active") fail("catalog.product_inactive", `items.${String(i)}.productId`);
        return {
          id: crypto.randomUUID(),
          productId: p.id,
          packs: item.packs,
          dosesPerPack: p.dosesPerVial * p.vialsPerPack,
          selectedSupplierId: null,
        };
      });
      data.supplierIds.forEach((sid, i) => {
        const s = store().suppliers.find((x) => x.id === sid);
        if (!s) fail("validation_failed", `supplierIds.${String(i)}`);
        if (s.status !== "active") fail("supplier.inactive", `supplierIds.${String(i)}`);
      });
      const q: StoredQuote = {
        id: crypto.randomUUID(),
        number: Math.max(0, ...quotes().map((x) => x.number)) + 1,
        unitId: data.unitId,
        status: "open",
        title: data.title,
        notes: data.notes,
        respondBy: data.respondBy,
        items,
        suppliers: data.supplierIds.map((supplierId) => ({
          supplierId,
          status: "waiting",
          prices: [],
          freight: "0.00",
          leadTimeDays: null,
          paymentTerms: null,
          validUntil: null,
          notes: null,
          responded: null,
        })),
        orderIds: [],
        created: stamp(),
        ordered: null,
        cancelled: null,
        version: 1,
        updatedAt: now(),
      };
      quotes().push(q);
      return view(q);
    },
    async registerResponse(id, supplierId, input) {
      await authorize(session, "purchases.write");
      const data = parse(C.PurchaseQuoteResponseRequestSchema, input);
      const q = lockOpen(id, data.version);
      const row = q.suppliers.find((s) => s.supplierId === supplierId);
      if (!row) fail("resource.not_found");
      data.prices.forEach((p, i) => {
        if (!q.items.some((item) => item.id === p.itemId)) fail("validation_failed", `prices.${String(i)}.itemId`);
      });
      const declined = data.status === "declined";
      Object.assign(row, {
        status: data.status,
        prices: declined ? [] : data.prices.map((p) => ({ itemId: p.itemId, packPrice: p.packPrice })),
        freight: declined ? "0.00" : data.freight,
        leadTimeDays: declined ? null : data.leadTimeDays,
        paymentTerms: declined ? null : data.paymentTerms,
        validUntil: declined ? null : data.validUntil,
        notes: data.notes,
        responded: stamp(),
      });
      bump(q);
      return view(q);
    },
    async placeOrders(id, input) {
      await authorize(session, "purchases.write");
      const data = parse(C.PurchaseQuoteOrderRequestSchema, input);
      const q = lockOpen(id, data.version);
      const day = today(session, q.unitId);
      const bySupplier = new Map<string, { productId: string; packs: number; packPrice: string }[]>();
      data.selections.forEach((sel, i) => {
        const item = q.items.find((x) => x.id === sel.itemId);
        if (!item) fail("validation_failed", `selections.${String(i)}.itemId`);
        const offer = q.suppliers.find((s) => s.supplierId === sel.supplierId);
        const price = offer?.status === "responded" ? offer.prices.find((p) => p.itemId === item.id) : undefined;
        if (!offer || !price) fail("validation_failed", `selections.${String(i)}.supplierId`);
        if (offer.validUntil && offer.validUntil < day) fail("validation_failed", `selections.${String(i)}.supplierId`);
        bySupplier.set(sel.supplierId, [
          ...(bySupplier.get(sel.supplierId) ?? []),
          { productId: item.productId, packs: item.packs, packPrice: price.packPrice },
        ]);
      });
      const purchases = createPurchasesMock(session);
      const orders: C.PurchaseQuoteOrderResult["orders"] = [];
      for (const [supplierId, items] of bySupplier) {
        const offer = q.suppliers.find((s) => s.supplierId === supplierId)!;
        const freight = C.centsToMoney(C.moneyToCents(offer.freight));
        const notes = [
          `Gerado da cotação ${String(q.number)}.`,
          C.moneyToCents(offer.freight) > 0n ? `Frete da proposta: R$ ${freight}.` : null,
          offer.paymentTerms ? `Pagamento: ${offer.paymentTerms}.` : null,
        ]
          .filter((x): x is string => x !== null)
          .join(" ");
        const expectedOn =
          offer.leadTimeDays === null
            ? null
            : new Date(Date.parse(`${day}T00:00:00Z`) + offer.leadTimeDays * 86_400_000).toISOString().slice(0, 10);
        const order = await purchases.create({ unitId: q.unitId, supplierId, notes, expectedOn, items });
        q.orderIds.push(order.id);
        orders.push({ id: order.id, number: order.number, supplierId, total: order.total });
      }
      for (const sel of data.selections) q.items.find((x) => x.id === sel.itemId)!.selectedSupplierId = sel.supplierId;
      q.status = "ordered";
      q.ordered = stamp();
      bump(q);
      return C.PurchaseQuoteOrderResultSchema.parse({ quote: view(q), orders });
    },
    async cancel(id, input) {
      await authorize(session, "purchases.write");
      const data = parse(C.PurchaseQuoteCancelRequestSchema, input);
      const q = lockOpen(id, data.version);
      q.status = "cancelled";
      q.cancelled = { ...stamp(), reason: data.reason };
      bump(q);
      return view(q);
    },
  };
}
