import * as C from "@sl/contracts";
import type { ConsumableLine } from "../receipt-consumables";
import { productByGtin, redistribute, supplyFromNote, type ItemValue, type ReceiptValues } from "./form";
import type { LineRef } from "./model";

/** O pedido de busca das apresentações da nota. Sem fornecedor cadastrado, a busca usa o GTIN, a Anvisa e o nome. */
export const matchRequest = (unitId: string, supplierKey: string, note: C.NfeDraft): C.StockReceiptMatchRequest => ({
  unitId,
  supplierId: supplierKey || null,
  ...(C.isValidNfeAccessKey(note.accessKey) ? { invoiceKey: note.accessKey } : {}),
  items: note.items.map((i) => ({
    supplierCode: i.supplierCode ?? null,
    // O código que não fecha o dígito vai como veio: a resposta diz que ele é inválido.
    gtin: i.gtin ?? i.invalidGtin?.slice(0, 20) ?? null,
    anvisaCode: i.anvisaCode,
    description: i.description,
    commercialUnitText: i.commercialUnitText.slice(0, 20) || null,
    taxableGtin: i.taxable?.gtin ?? null,
  })),
});

/**
 * O que a busca encontrou, aplicado só onde a pessoa ainda não escolheu. Sugestão pelo nome nunca escolhe sozinha: fica
 * como sugestão no item. A unidade da última entrada também: "UN" e "SER" não viram embalagem sem alguém dizer. Com o mesmo
 * fornecedor de antes (`matchedWith`), a conferência é uma retomada e nada muda.
 */
export function applyMatch(
  values: ReceiptValues,
  note: C.NfeDraft,
  result: C.StockReceiptMatch,
  supplierKey: string,
  products: C.VaccineProduct[],
  /** A tela nova (ADR-0070): o vínculo com algo que não combina espera a pessoa, e a escolha dela nunca é refeita. */
  byItem = false,
): ReceiptValues {
  const resumed = values.matchedWith === supplierKey;
  const matchOf = new Map(note.items.map((source, i) => [source.itemNumber, { source, match: result.items[i] }]));
  const moved: ConsumableLine[] = [];
  const items = values.items.flatMap((item): ItemValue[] => {
    const found = item._sourceNumber === undefined ? undefined : matchOf.get(item._sourceNumber);
    if (!found?.match) return [item];
    const { source, match } = found;
    const next: ItemValue = { ...item, _match: match };
    const chosen =
      (byItem && !!item.identifiedBy && ["person", "box", "registered"].includes(item.identifiedBy)) ||
      (!!item.productId &&
        item.productId !== item._match?.productId &&
        item.productId !== productByGtin(source.gtin, products)?.id);
    // Na retomada, só a lacuna que ninguém preencheu: a apresentação pode ter sido cadastrada depois.
    const gap = byItem && !item.productId && !item.identifiedBy;
    if (chosen || (resumed && !gap)) return [next];
    if (match.consumable && !resumed) {
      moved.push({
        ...supplyFromNote(source, item.invoiceItemNumber !== null),
        consumableId: match.consumable.id,
        ...(match.consumable.unitsPerPackage ? { unitsPerPackage: match.consumable.unitsPerPackage } : {}),
        _match: match,
      });
      return [];
    }
    if (byItem) {
      const sure = !match.conflict && !match.review?.length ? match.productId : null;
      if (!sure && !item.productId) return [next];
      next.productId = sure ?? "";
      next.identifiedBy = sure ? match.matchedBy : null;
      next.lots = redistribute(item, next, source, products);
      return [next];
    }
    next.productId = match.conflict ? "" : (match.productId ?? "");
    if (next.productId && match.commercialUnit) {
      // A nota e a última entrada deste fornecedor dizem unidades diferentes: a pessoa define.
      const stated = C.commercialUnitFromText(source.commercialUnitText);
      if (stated && stated !== match.commercialUnit) next.commercialUnit = "";
    }
    next.lots = redistribute(item, next, source, products);
    return [next];
  });
  const consumables = values.consumables.map((line) => {
    const match = line._sourceNumber === undefined ? undefined : matchOf.get(line._sourceNumber)?.match;
    if (!match) return line;
    const learned = !resumed && !line.consumableId ? match.consumable : null;
    return {
      ...line,
      _match: match,
      ...(learned
        ? {
            consumableId: learned.id,
            ...(learned.unitsPerPackage ? { unitsPerPackage: learned.unitsPerPackage } : {}),
          }
        : {}),
    };
  });
  return { ...values, items, consumables: [...consumables, ...moved], matchedWith: supplierKey };
}

/** Onde foi parar uma linha depois que a busca mudou itens de lista: pelo número na nota ou, na digitada, pela ordem. */
export function relocate(before: ReceiptValues, after: ReceiptValues, ref: LineRef): LineRef | null {
  const number = before[ref.kind][ref.index]?._sourceNumber;
  if (number !== undefined)
    for (const kind of ["items", "consumables"] as const) {
      const index = after[kind].findIndex((l) => l._sourceNumber === number);
      if (index >= 0) return { kind, index };
    }
  const typed = (values: ReceiptValues) =>
    values[ref.kind].flatMap((l, i) => (l._sourceNumber === undefined ? [i] : []));
  const index = typed(after)[typed(before).indexOf(ref.index)];
  return index === undefined ? null : { kind: ref.kind, index };
}
