import * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { fail, now, parse, type SuppliesStore } from "./store";
import {
  balance,
  daysUntil,
  ensureLot,
  hasAt,
  newBlock,
  post,
  recallFor,
  stamp,
  stockId,
  unit,
  type StockState,
} from "./stock-state";
import { consumableOnHand, consumableRef, postConsumable } from "./stock-consumables";

/** Dados sintéticos completos no repositório em memória. Só a resposta recebe a máscara de permissões. */
const storedReceipt = C.StockReceiptSchema.extend({
  invoice: C.StockReceiptSchema.shape.invoice.extend({ total: C.MoneyValueSchema }),
  items: C.StockReceiptSchema.shape.items.element
    .extend({ acquisitionCost: C.MoneyValueSchema, unitCostPerDose: C.UnitPriceValueSchema })
    .array(),
  consumables: C.StockReceiptSchema.shape.consumables
    .unwrap()
    .element.extend({ acquisitionCost: C.MoneyValueSchema })
    .array(),
});
export type StoredReceipt = ReturnType<typeof storedReceipt.parse>;

/** ADR-0054: para a unidade de uma Filial com a Matriz da mesma empresa na rede, o nome da unidade da Matriz. */
export function headOfficeUnitOf(s: C.SessionContext, u: C.SessionContext["units"][number]): string | null {
  const root = `${C.cnpjCompanyRoot(u.legalEntityCnpj)}0001`;
  if (u.legalEntityCnpj.startsWith(root)) return null;
  return s.units.find((other) => other.legalEntityCnpj.startsWith(root))?.name ?? null;
}

export function receive(
  db: StockState,
  supplies: SuppliesStore,
  s: C.SessionContext,
  input: C.StockReceiptCreateRequest,
): StoredReceipt {
  const data = parse(C.StockReceiptCreateRequestSchema, input),
    u = unit(s, data.unitId, "stock.receive");
  const supplier = supplies.suppliers.find((v) => v.id === data.supplierId) ?? fail("validation_failed", "supplierId");
  if (supplier.status !== "active") fail("supplier.inactive", "supplierId");
  const existing = db.receipts.find((r) => !r.reversed && r.invoice.accessKey === data.invoice.accessKey);
  if (existing)
    throw new ProblemError(
      problemFromCode("stock.receipt_duplicate", {
        ...(hasAt(s, existing.unitId, "stock.read") ? { existingId: existing.id } : {}),
        errors: [{ path: "invoice.accessKey", message: "Nota já recebida. Abra o recebimento existente." }],
      }),
    );
  if (data.invoice.recipientCnpj !== u.legalEntityCnpj)
    fail("stock.receipt_recipient_mismatch", "invoice.recipientCnpj");
  if (data.invoice.issuerCnpj !== supplier.cnpj) fail("stock.receipt_issuer_mismatch", "invoice.issuerCnpj");
  if (s.units.some((v) => v.legalEntityCnpj === data.invoice.issuerCnpj))
    fail("stock.receipt_own_note", "invoice.issuerCnpj");
  // ADR-0070 §2.7: a entrada é a da conferência que a pessoa viu.
  if (data.draft) {
    const draft = db.receiptDrafts.find((d) => d.id === data.draft!.id && d.unitId === u.id);
    if (draft?.version !== data.draft.version) fail("resource.version_conflict");
  }
  const branchPurchase = headOfficeUnitOf(s, u) !== null;
  if (branchPurchase && data.branchReason === null) fail("stock.receipt_branch_reason_required", "branchReason");
  if (
    data.storageEquipmentId &&
    !db.equipments.some((e) => e.id === data.storageEquipmentId && e.unitId === u.id && e.status === "active")
  )
    fail("validation_failed", "storageEquipmentId");
  const receiptId = stockId(db);
  let outOfRange = false,
    total = 0n;
  const itemRefusals: C.StockReceipt["refusals"] = [];
  const items = data.items.flatMap((item, index): C.StockReceipt["items"] => {
    const path = `items.${index}`;
    const p = supplies.products.find((p) => p.id === item.productId) ?? fail("validation_failed", `${path}.productId`);
    if (p.status !== "active") fail("catalog.product_inactive", `${path}.productId`);
    const dosesPerUnit = C.dosesPerCommercialUnit(item.commercialUnit, p),
      lineDoses = dosesPerUnit * item.quantity,
      refused = item.refusal?.doses ?? 0,
      // ADR-0070 §2.6: a linha é a da nota inteira; os lotes somam só o aceito.
      doses = lineDoses - refused;
    if (refused > lineDoses) fail("stock.conversion_invalid", `${path}.refusal.doses`);
    if (!Number.isSafeInteger(doses) || item.lots.reduce((n, l) => n + l.doses, 0) !== doses)
      fail("stock.conversion_invalid", `${path}.lots.0.doses`);
    const invoiceCents = C.acquisitionCostCents(item.costs);
    if (invoiceCents < 0n) fail("validation_failed", `${path}.costs.discount`);
    // Como na API: a bonificação conta no total da nota, e o custo da dose fica zero.
    total += invoiceCents;
    if (item.refusal) {
      const whole = refused % dosesPerUnit === 0;
      itemRefusals.push({
        productId: p.id,
        productName: p.tradeName,
        commercialUnit: whole ? item.commercialUnit : "dose",
        quantity: whole ? refused / dosesPerUnit : refused,
        reason: item.refusal.reason,
        note: item.refusal.note,
        invoiceItemNumber: item.invoiceItemNumber,
        doses: refused,
      });
    }
    if (doses === 0) return [];
    const cost = item.isBonus ? 0n : C.acquisitionCostCents(C.acceptedCostParts(item.costs, doses, lineDoses));
    const unitCost = C.costPerDoseTicks(cost, doses);
    const whole = doses % dosesPerUnit === 0;
    let orderNumber: number | null = null,
      priceVariancePercent: number | null = null;
    if (item.orderItemId) {
      const order = supplies.orders.find((o) => o.items.some((i) => i.id === item.orderItemId));
      const oi = order?.items.find((i) => i.id === item.orderItemId);
      if (
        !order ||
        !oi ||
        order.supplier.id !== supplier.id ||
        order.unitId !== u.id ||
        !["approved", "sent", "partially_received"].includes(order.status) ||
        oi.productId !== p.id
      )
        fail("validation_failed", `${path}.orderItemId`);
      if (oi.receivedDoses + doses > oi.doses) fail("purchase.over_received", `${path}.quantity`);
      priceVariancePercent = C.priceVariancePercent(
        unitCost,
        C.unitPriceToTicks(oi.packPrice) / BigInt(oi.dosesPerPack),
      );
      oi.receivedDoses += doses;
      order.status = order.items.every((i) => i.receivedDoses === i.doses) ? "received" : "partially_received";
      order.version++;
      order.updatedAt = now();
      orderNumber = order.number;
    }
    // O contrato exige a temperatura quando há vacina na nota.
    const temperature = data.arrivalTemperatureC!;
    const arrival = temperature < p.storageMinC || temperature > p.storageMaxC;
    outOfRange ||= arrival;
    const lots = item.lots.map((line, j) => {
      const left = daysUntil(s, line.expiresOn, u.id);
      if (left < 0) fail("validation_failed", `${path}.lots.${j}.expiresOn`);
      if (left < 30 && !item.confirmShortExpiry) fail("stock.short_expiry_unconfirmed", `${path}.confirmShortExpiry`);
      if (line.manufacturedOn && line.manufacturedOn > line.expiresOn)
        fail("validation_failed", `${path}.lots.${j}.manufacturedOn`);
      const l = ensureLot(db, supplies, { ...line, productId: p.id }, `${path}.lots.${j}.expiresOn`);
      const recall = recallFor(db, l);
      // ADR-0045 etapa 2: o lote retido na conferência entra bloqueado (manual), com o motivo; recolhimento e
      // temperatura de chegada vêm antes.
      const origin = recall ? "recall" : arrival ? "arrival_temperature" : line.holdReason ? "manual" : null;
      const block = origin
        ? newBlock(
            db,
            s,
            u.id,
            l,
            line.doses,
            origin,
            origin === "manual" ? `Retido na conferência: ${line.holdReason}` : C.STOCK_BLOCK_ORIGIN_LABELS[origin],
            { receiptId, recallId: recall?.id },
          )
        : null;
      post(db, s, {
        unitId: u.id,
        lot: l,
        kind: "entry",
        onHandDelta: line.doses,
        blockedDelta: block ? line.doses : 0,
        blockId: block?.id ?? null,
        receiptId,
        reason: "Recebimento de NF-e",
      });
      return { lot: l, doses: line.doses, blockedDoses: block ? line.doses : 0 };
    });
    p.locked = true;
    const received = {
      id: stockId(db),
      productId: p.id,
      productName: p.tradeName,
      vaccineName: p.vaccineName,
      orderItemId: item.orderItemId,
      orderNumber,
      // O aceito que não fecha em embalagens inteiras fica em doses.
      commercialUnit: whole ? item.commercialUnit : ("dose" as const),
      supplierCode: item.supplierCode,
      gtin: C.gtin14(item.gtin),
      ncm: item.ncm,
      cfop: item.cfop,
      quantity: whole ? doses / dosesPerUnit : doses,
      dosesPerUnit: whole ? dosesPerUnit : 1,
      doses,
      isBonus: item.isBonus,
      acquisitionCost: C.centsToMoney(cost),
      unitCostPerDose: C.ticksToUnitPrice(unitCost),
      priceVariancePercent,
      lots,
    };
    return [received];
  });
  const consumables = data.consumables.map((item, index) => {
    const path = `consumables.${index}`;
    const c =
      supplies.consumables.find((v) => v.id === item.consumableId) ?? fail("validation_failed", `${path}.consumableId`);
    if (c.status !== "active") fail("consumable.inactive", `${path}.consumableId`);
    const cents = C.acquisitionCostCents(item.costs);
    if (cents < 0n) fail("validation_failed", `${path}.costs.discount`);
    total += cents;
    const split = C.consumableReceiptSplit(item, cents);
    const cost = item.isBonus ? 0n : split.acceptedCents;
    if (split.accepted > 0)
      postConsumable(db, supplies, s, {
        unitId: u.id,
        consumableId: c.id,
        kind: "entry",
        quantity: split.accepted,
        receipt: { id: receiptId, invoiceNumber: data.invoice.number },
        totalTicks: cost * 100n,
      });
    return {
      id: stockId(db),
      consumable: consumableRef(c),
      supplierCode: item.supplierCode,
      ncm: item.ncm,
      cfop: item.cfop,
      quantity: item.quantity,
      unitsPerPackage: item.unitsPerPackage,
      accepted: split.accepted,
      refused: item.refusedQuantity,
      refusalReason: item.refusedQuantity > 0 ? item.refusalReason : null,
      refusalNote: item.refusedQuantity > 0 ? item.refusalNote : null,
      isBonus: item.isBonus,
      acquisitionCost: C.centsToMoney(cost),
      unitCost: split.accepted > 0 ? C.ticksToUnitPrice(C.costPerDoseTicks(cost, split.accepted)) : null,
      lotNumber: item.lotNumber,
      expiresOn: item.expiresOn,
    };
  });
  const delta = total - C.moneyToCents(data.invoice.total);
  if (delta > 5n || (!data.refusals.length && delta < -5n))
    throw new ProblemError(
      problemFromCode("stock.invoice_total_mismatch", {
        detail: `A soma dos itens é R$ ${C.centsToMoney(total)}.`,
      }),
    );
  const r = storedReceipt.parse({
    id: receiptId,
    unitId: u.id,
    unitName: u.name,
    supplier: { id: supplier.id, cnpj: supplier.cnpj, name: supplier.tradeName ?? supplier.corporateName },
    invoice: { ...data.invoice, total: C.centsToMoney(C.moneyToCents(data.invoice.total)) },
    arrivalTemperatureC: data.arrivalTemperatureC,
    arrivalOutOfRange: outOfRange,
    quarantine: false,
    withoutOrder: data.items.some((i) => i.lots.length > 0 && !i.isBonus && !i.orderItemId),
    withoutOrderReason: data.withoutOrderReason,
    branchReason: branchPurchase ? data.branchReason : null,
    // Quem lê confere se o XML da nota chegou (`receiptView`).
    xmlStored: false,
    items,
    refusals: [
      ...itemRefusals,
      ...data.refusals.map((v, i) => ({
        ...v,
        productName:
          supplies.products.find((p) => p.id === v.productId)?.tradeName ??
          fail("validation_failed", `refusals.${i}.productId`),
      })),
    ],
    consumables,
    received: stamp(s),
    reversed: null,
    pendingRequestId: null,
  });
  db.receipts.push(r);
  // ADR-0045 etapa 4: o equipamento do recebimento é onde o lote fica, até alguém marcar outro.
  if (data.storageEquipmentId) db.receiptEquipment[r.id] = data.storageEquipmentId;
  learnSupplierCodes(
    db,
    s,
    supplier.id,
    r.id,
    data.items.filter((i) => i.lots.length > 0),
  );
  learnConsumableCodes(db, supplier.id, data.consumables);
  return r;
}

/** (ADR-0054 §11) Como nas vacinas: o código repetido na nota para insumos ou embalagens diferentes não ensina nada. */
function learnConsumableCodes(
  db: StockState,
  supplierId: string,
  lines: readonly { supplierCode: string | null; consumableId: string; unitsPerPackage: number }[],
) {
  for (const { supplierCode: code, consumableId, unitsPerPackage } of lines) {
    if (!code) continue;
    const same = lines.filter((l) => l.supplierCode === code);
    if (same.some((l) => l.consumableId !== consumableId || l.unitsPerPackage !== unitsPerPackage)) continue;
    const link = { supplierId, code, consumableId, unitsPerPackage, confirmedAt: now() };
    const existing = db.consumableCodes.find((c) => c.supplierId === supplierId && c.code === code);
    if (existing) Object.assign(existing, link);
    else db.consumableCodes.push(link);
  }
}

/**
 * (ADR-0045 etapa 2) Como a API: cada item com o código do fornecedor vincula o código à apresentação e à unidade
 * comercial escolhidas por quem recebeu; o mesmo código com apresentações diferentes na nota não ensina nada.
 */
function learnSupplierCodes(
  db: StockState,
  s: C.SessionContext,
  supplierId: string,
  receiptId: string,
  items: readonly C.StockReceiptCreateRequestParsed["items"][number][],
) {
  type Note = Pick<StockState["supplierCodes"][number], "invoiceDescription" | "invoiceGtin" | "invoiceUnit">;
  const byCode = new Map<string, { productId: string; commercialUnit: C.CommercialUnit; note: Note } | null>();
  for (const item of items) {
    // ADR-0070 §2.5: a correção só desta entrada não mexe no vínculo guardado.
    if (!item.supplierCode || !item.rememberSupplierCode) continue;
    const seen = byCode.get(item.supplierCode);
    const gtin = C.gtin14(item.gtin);
    const next = {
      productId: item.productId,
      commercialUnit: item.commercialUnit,
      note: {
        ...(item.invoiceDescription ? { invoiceDescription: item.invoiceDescription } : {}),
        ...(gtin ? { invoiceGtin: gtin } : {}),
        ...(item.invoiceUnit ? { invoiceUnit: item.invoiceUnit } : {}),
      },
    };
    if (seen === undefined) byCode.set(item.supplierCode, next);
    else if (seen && (seen.productId !== next.productId || seen.commercialUnit !== next.commercialUnit))
      byCode.set(item.supplierCode, null);
  }
  for (const [code, link] of byCode) {
    if (!link) continue;
    const existing = db.supplierCodes.find((c) => c.supplierId === supplierId && c.code === code);
    const { note, ...target } = link;
    if (existing && existing.productId === target.productId && existing.commercialUnit === target.commercialUnit) {
      Object.assign(existing, { ...note, lastReceiptId: receiptId, lastUsedAt: now() });
      continue;
    }
    const nothing = { invoiceDescription: null, invoiceGtin: null, invoiceUnit: null };
    if (existing)
      Object.assign(existing, {
        ...target,
        ...nothing,
        ...note,
        confirmed: stamp(s),
        lastReceiptId: receiptId,
        lastUsedAt: now(),
      });
    else
      db.supplierCodes.push({
        id: stockId(db),
        supplierId,
        code,
        ...target,
        ...note,
        confirmed: stamp(s),
        lastReceiptId: receiptId,
        lastUsedAt: now(),
      });
  }
}
export function reversible(db: StockState, s: C.SessionContext, r: C.StockReceipt) {
  if (r.reversed) fail("stock.receipt_not_reversible");
  const totals = new Map<string, number>();
  for (const item of r.items)
    for (const line of item.lots) totals.set(line.lot.id, (totals.get(line.lot.id) ?? 0) + line.doses);
  for (const [id, doses] of totals) {
    const l = db.lots.find((l) => l.id === id)!,
      b = balance(db, s, r.unitId, l);
    const owned = db.blocks
      .filter((v) => v.receiptId === r.id && v.lot.id === id)
      .reduce((n, v) => n + v.dosesRemaining, 0);
    if (b.available + owned < doses) fail("stock.receipt_not_reversible");
  }
  for (const { consumable } of r.consumables) {
    const accepted = r.consumables.reduce((n, c) => (c.consumable.id === consumable.id ? n + c.accepted : n), 0);
    if (consumableOnHand(db, r.unitId, consumable.id) < accepted) fail("stock.receipt_not_reversible");
  }
}

/** (ADR-0037, etapa 2) Marcadores no conteúdo do arquivo sintético para a leitura fictícia da DANFE. */
export const MOCK_DANFE_MARKERS = {
  /** A IA desligada: só a chave do PDF, sem os itens. */
  noAi: "MOCK-SEM-IA",
  /** O arquivo não é uma nota. */
  notInvoice: "MOCK-NAO-E-NOTA",
} as const;

/**
 * A leitura fictícia da DANFE: o rascunho de uma nota SINTÉTICA do fornecedor do pedido com saldo a receber na unidade
 * (senão, do primeiro fornecedor ativo), com o produto do pedido, 2 caixas num lote e a chave válida (número novo a
 * cada recebimento lançado). Os marcadores de `MOCK_DANFE_MARKERS` no arquivo simulam a IA desligada e o documento que
 * não é nota.
 */
export function mockReceiptDocumentDraft(
  db: StockState,
  supplies: SuppliesStore,
  s: C.SessionContext,
  unitId: string,
  content: string,
  issuedOn: string,
): C.StockReceiptDocumentDraft {
  const recipientCnpj = s.units.find((u) => u.id === unitId)?.legalEntityCnpj ?? "";
  if (content.includes(MOCK_DANFE_MARKERS.notInvoice)) {
    return C.StockReceiptDocumentDraftSchema.parse({
      reading: {
        source: "ai",
        kind: "other",
        warnings: ["not_an_invoice", "nfe_key_missing", "nfe_items_missing", "nothing_found"],
      },
      nfe: {
        accessKey: "",
        number: 0,
        series: 0,
        issuedOn: "",
        issuerCnpj: "",
        issuerName: "",
        recipientCnpj,
        total: "0.00",
        items: [],
        installments: [],
        warnings: ["Data de emissão não encontrada."],
      },
      productSuggestions: [],
    });
  }
  const order = supplies.orders.find(
    (o) =>
      o.unitId === unitId &&
      C.RECEIVABLE_PURCHASE_ORDER_STATUSES.includes(o.status) &&
      o.items.some((i) => i.receivedDoses < i.doses),
  );
  const supplier =
    supplies.suppliers.find((v) => v.id === order?.supplier.id && v.status === "active") ??
    supplies.suppliers.find((v) => v.status === "active" && /^\d{14}$/.test(v.cnpj))!;
  const product =
    supplies.products.find((p) => p.id === order?.items[0]?.productId && p.status === "active") ??
    supplies.products.find((p) => p.status === "active" && p.gtin) ??
    supplies.products.find((p) => p.status === "active")!;
  const number = 7001 + db.receipts.length;
  const first43 = `27${issuedOn.slice(2, 4)}${issuedOn.slice(5, 7)}${supplier.cnpj}55001${String(number).padStart(9, "0")}112345678`;
  const accessKey = first43 + String(C.nfeAccessKeyCheckDigit(first43));
  const base = new Date(`${issuedOn}T00:00:00Z`);
  const expiresOn = new Date(Date.UTC(base.getUTCFullYear() + 1, base.getUTCMonth() + 2, 0)).toISOString().slice(0, 10);
  const dueOn = new Date(base.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
  const noAi = content.includes(MOCK_DANFE_MARKERS.noAi);
  const items: C.NfeDraftItem[] = noAi
    ? []
    : [
        {
          itemNumber: 1,
          gtin: product.gtin,
          description: `${product.tradeName} - LOTE DANFE${String(number)}`.toUpperCase(),
          anvisaCode: product.anvisaRegistration,
          commercialUnitText: "CX",
          quantity: "2",
          unitPrice: "150",
          productValue: "300.00",
          discount: "0.00",
          freight: "0.00",
          insurance: "0.00",
          other: "0.00",
          ipi: "0.00",
          icmsSt: "0.00",
          lots: [{ lotNumber: `DANFE${String(number)}`, quantity: "2", manufacturedOn: null, expiresOn }],
        },
      ];
  return C.StockReceiptDocumentDraftSchema.parse({
    reading: noAi
      ? { source: "local", kind: "nfe", warnings: ["ai_disabled", "nfe_items_missing"] }
      : { source: "ai", kind: "nfe", warnings: [] },
    nfe: {
      accessKey,
      number,
      series: 1,
      issuedOn: noAi ? "" : issuedOn,
      issuerCnpj: supplier.cnpj,
      issuerName: supplier.corporateName,
      recipientCnpj,
      total: noAi ? "0.00" : "300.00",
      items,
      installments: noAi ? [] : [{ number: "001", dueOn, amount: "300.00" }],
      warnings: noAi ? ["Data de emissão não encontrada."] : [],
    },
    productSuggestions: items.map((i) => ({ itemNumber: i.itemNumber, productId: product.id })),
  });
}
