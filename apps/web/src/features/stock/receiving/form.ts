// O formulário da conferência: os valores, o que vem da nota, o que fica guardado e o que vai para a entrada.
// Sem React: as regras daqui e de `model.ts` têm teste próprio.
import * as C from "@sl/contracts";
import { blankCosts, costLabels, lotDoses } from "../receipt-review";
import { blankConsumable, consumableFromDraft, type ConsumableLine } from "../receipt-consumables";

export type SourceItem = C.NfeDraft["items"][number];
export type Match = C.StockReceiptMatch["items"][number];
type Costs = Record<keyof typeof costLabels, string>;

export interface LotValue {
  lotNumber: string;
  expiresOn: string;
  manufacturedOn: string | null;
  doses: number | null;
  held: boolean;
  holdReason: string | null;
  /** Lote e validade no momento em que o leitor conferiu. */
  checkedSignature?: string;
}
export interface ItemValue {
  _sourceNumber?: number;
  _match?: Match;
  productId: string;
  invoiceItemNumber: number | null;
  supplierCode: string | null;
  gtin: string | null;
  ncm: string | null;
  cfop: string | null;
  orderItemId: string | null;
  commercialUnit: C.CommercialUnit | "";
  quantity: number | null;
  isBonus: boolean;
  costs: Costs;
  confirmShortExpiry: boolean;
  lots: LotValue[];
  // ---- conferência por item (ADR-0070); a tela anterior não usa e devolve como recebeu
  identifiedBy?: C.ReceiptIdentifiedBy | null;
  /** O que estava no item quando a pessoa concluiu a conferência dele (`itemSignature`, em `model.ts`). */
  conferredSignature?: string | null;
  refused?: boolean;
  /** Em doses. A quantidade e os valores do item continuam sendo os da linha inteira da nota. */
  refusedDoses?: number | null;
  refusalReason?: C.StockRefusalReason | "";
  refusalNote?: string | null;
  rememberSupplierCode?: boolean;
  boxReading?: BoxReading | null;
}
/** A leitura da caixa que não confere com a nota, e o que a pessoa decidiu sobre ela. */
export interface BoxReading {
  gtin: string | null;
  lotNumber: string | null;
  expiresOn: string | null;
  decision: "pending" | "ignored" | "box";
}
/** O insumo com a marca de conferido, pelo mesmo motivo do item de vacina. */
export type SupplyValue = ConsumableLine & { conferredSignature?: string | null };
export interface RefusalValue {
  productId: string;
  commercialUnit: C.CommercialUnit | "";
  quantity: number | null;
  reason: C.StockRefusalReason | "";
  note: string | null;
}
export interface ReceiptValues {
  unitId: string;
  supplierId: string;
  /** Com qual fornecedor as apresentações já foram procuradas ("" = sem cadastro; nulo = ainda não). */
  matchedWith: string | null;
  invoice: {
    accessKey: string;
    number: number | null;
    series: number | null;
    issuedOn: string;
    issuerCnpj: string;
    recipientCnpj: string;
    total: string;
  };
  arrivalTemperatureC: number | null;
  storageEquipmentId: string | null;
  withoutOrderReason: string;
  branchReason: string;
  items: ItemValue[];
  consumables: SupplyValue[];
  refusals: RefusalValue[];
  installments: { number: string; dueOn: string; amount: string }[];
  confirmation: boolean;
}

export const blankLot: LotValue = {
  lotNumber: "",
  expiresOn: "",
  manufacturedOn: "",
  doses: null,
  held: false,
  holdReason: "",
};
export const blankItem: ItemValue = {
  productId: "",
  invoiceItemNumber: null,
  supplierCode: null,
  gtin: null,
  ncm: null,
  cfop: null,
  orderItemId: null,
  commercialUnit: "",
  quantity: null,
  isBonus: false,
  costs: blankCosts,
  confirmShortExpiry: false,
  lots: [blankLot],
};
export const blankRefusal: RefusalValue = {
  productId: "",
  commercialUnit: "",
  quantity: null,
  reason: "",
  note: "",
};
export const blankReceipt = (unitId: string, recipientCnpj: string): ReceiptValues => ({
  unitId,
  supplierId: "",
  matchedWith: null,
  invoice: {
    accessKey: "",
    number: null,
    series: 1,
    issuedOn: "",
    issuerCnpj: "",
    recipientCnpj,
    total: "0,00",
  },
  arrivalTemperatureC: null,
  storageEquipmentId: null,
  withoutOrderReason: "",
  branchReason: "",
  items: [],
  consumables: [],
  refusals: [],
  installments: [],
  confirmation: false,
});

/**
 * A máscara de dinheiro: a pessoa digita só os números, e os dois últimos são os centavos ("30000" → "300,00"). Assim o
 * campo já mostra o formato e dispensa a explicação embaixo de cada um.
 */
export function maskMoney(text: string): string {
  const digits = text.replace(/\D/g, "").replace(/^0+/, "").slice(0, 14).padStart(3, "0");
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ".");
  return `${whole},${digits.slice(-2)}`;
}
/** O valor decimal da nota ("1234.5") no formato da tela, sem passar por Number. */
export function moneyFromNote(value: string): string {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  return m ? maskMoney(`${m[1]!}${(m[2] ?? "").padEnd(2, "0")}`) : value.replace(".", ",");
}
const costsOf = (item: SourceItem): Costs =>
  Object.fromEntries(
    (Object.keys(costLabels) as (keyof typeof costLabels)[]).map((key) => [
      key,
      moneyFromNote(key === "product" ? item.productValue : item[key]),
    ]),
  ) as Costs;

/** Doses por unidade comercial; nulo enquanto a apresentação ou a unidade não estiver definida. */
export const factorOf = (item: Pick<ItemValue, "commercialUnit">, product: C.VaccineProduct | undefined) =>
  product && item.commercialUnit ? C.dosesPerCommercialUnit(item.commercialUnit, product) : null;
/** Doses do item inteiro; nulo sem a conversão definida: a tela não mostra um total que ninguém conferiu. */
export function dosesOf(item: Pick<ItemValue, "commercialUnit" | "quantity">, product: C.VaccineProduct | undefined) {
  const factor = factorOf(item, product);
  const { quantity } = item;
  if (!factor || quantity === null || !Number.isSafeInteger(quantity) || quantity <= 0) return null;
  const doses = quantity * factor;
  return Number.isSafeInteger(doses) ? doses : null;
}

/**
 * O item da nota como vacina. A unidade só é preenchida quando o texto da nota diz qual é (caixa, frasco ou dose): "UN",
 * "SER" e outras siglas ficam por definir, e as doses de cada lote só aparecem com a conversão completa.
 */
export function itemFromNote(source: SourceItem, products: C.VaccineProduct[], fromXml: boolean): ItemValue {
  const product = productByGtin(source.gtin, products);
  const item: ItemValue = {
    ...blankItem,
    _sourceNumber: source.itemNumber,
    // Só o XML numera os itens com certeza: a leitura da foto ou do PDF não liga a entrada aos impostos.
    invoiceItemNumber: fromXml ? source.itemNumber : null,
    productId: product?.id ?? "",
    supplierCode: source.supplierCode ?? null,
    gtin: source.gtin,
    ncm: source.ncm ?? null,
    cfop: source.cfop ?? null,
    commercialUnit: C.commercialUnitFromText(source.commercialUnitText) ?? "",
    quantity: quantityOf(source.quantity),
    costs: costsOf(source),
  };
  const factor = factorOf(item, product);
  return {
    ...item,
    lots: source.lots.length
      ? source.lots.map((lot) => ({
          ...blankLot,
          lotNumber: lot.lotNumber,
          expiresOn: lot.expiresOn,
          manufacturedOn: lot.manufacturedOn ?? "",
          doses: lotDoses(lot.quantity, factor),
        }))
      : [{ ...blankLot, doses: dosesOf(item, product) }],
  };
}
/** Uma única apresentação com o GTIN da nota; duas ou mais ficam para a pessoa escolher. */
export function productByGtin(gtin: string | null, products: C.VaccineProduct[]) {
  const wanted = C.gtin14(gtin);
  const found = wanted ? products.filter((p) => C.gtin14(p.gtin) === wanted) : [];
  return found.length === 1 ? found[0] : undefined;
}
const quantityOf = (text: string) => (/^\d+(\.\d+)?$/.test(text) && Number(text) > 0 ? Number(text) : null);

export function supplyFromNote(source: SourceItem, fromXml: boolean): ConsumableLine {
  return { ...consumableFromDraft(source, fromXml), costs: costsOf(source) };
}

/** A nota lida, pronta para conferir. */
export function valuesFromNote(
  base: ReceiptValues,
  note: C.NfeDraft,
  products: C.VaccineProduct[],
  fromXml: boolean,
): ReceiptValues {
  return {
    ...base,
    invoice: {
      accessKey: note.accessKey,
      number: note.number,
      series: note.series,
      issuedOn: note.issuedOn,
      issuerCnpj: note.issuerCnpj,
      recipientCnpj: note.recipientCnpj,
      total: moneyFromNote(note.total),
    },
    items: note.items.map((i) => itemFromNote(i, products, fromXml)),
    consumables: [],
    installments: structuredClone(note.installments ?? []),
  };
}

/**
 * Mudou a apresentação, a unidade ou a quantidade: as doses que ninguém digitou acompanham a conversão nova. O lote com
 * doses digitadas pela pessoa fica como está, e a diferença aparece como pendência.
 */
export function redistribute(
  before: ItemValue,
  after: ItemValue,
  source: SourceItem | undefined,
  products: C.VaccineProduct[],
): LotValue[] {
  const find = (id: string) => products.find((p) => p.id === id);
  const old = automaticDoses(before, source, find(before.productId));
  const next = automaticDoses(after, source, find(after.productId));
  return after.lots.map((lot, i) => (lot.doses === null || lot.doses === old[i] ? { ...lot, doses: next[i]! } : lot));
}
/** As doses que a nota permite calcular para cada lote, na ordem dos lotes do item; nulo quando não permite. */
export function automaticDoses(
  item: ItemValue,
  source: SourceItem | undefined,
  product: C.VaccineProduct | undefined,
): (number | null)[] {
  const factor = factorOf(item, product);
  // Com um lote só, o recusado na porta sai dele; com vários, a pessoa diz de qual saiu.
  if (item.refused && item.refusedDoses && item.lots.length === 1) {
    const total = dosesOf(item, product);
    return [total !== null && total > item.refusedDoses ? total - item.refusedDoses : null];
  }
  if (!source?.lots.length) return item.lots.map(() => (item.lots.length === 1 ? dosesOf(item, product) : null));
  return item.lots.map((lot, i) => {
    const noted = source.lots[i];
    // Um lote só na nota e no item: corrigir o número não muda quanto chegou.
    const single = item.lots.length === 1 && source.lots.length === 1;
    return noted && (single || C.normalizeLotNumber(noted.lotNumber) === C.normalizeLotNumber(lot.lotNumber))
      ? lotDoses(noted.quantity, factor)
      : null;
  });
}

// ---------------------------------------------------------------- guardar e continuar

const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const textOf = (v: unknown) => (typeof v === "string" ? v : "");
const orNull = (v: string | null | undefined) => (v ? v : null);
const fromNote = (
  line: Pick<ItemValue, "_sourceNumber" | "invoiceItemNumber" | "supplierCode" | "gtin" | "ncm" | "cfop">,
) => ({
  sourceNumber: line._sourceNumber ?? null,
  invoiceItemNumber: line.invoiceItemNumber,
  supplierCode: line.supplierCode,
  gtin: line.gtin,
  ncm: line.ncm,
  cfop: line.cfop,
});

/** Os campos que só existem depois de usados: a conferência de antes volta exatamente como foi guardada. */
const BY_ITEM = [
  "identifiedBy",
  "conferredSignature",
  "refused",
  "refusedDoses",
  "refusalReason",
  "refusalNote",
  "rememberSupplierCode",
  "boxReading",
] as const satisfies readonly (keyof ItemValue)[];
const present = (item: ItemValue) =>
  Object.fromEntries(
    BY_ITEM.flatMap((key) =>
      item[key] === undefined ? [] : [[key, key === "refusedDoses" ? amount(item[key]) : item[key]]],
    ),
  ) as Pick<ItemValue, (typeof BY_ITEM)[number]>;

/** O que fica guardado na API. O preenchimento pela metade é aceito: a entrada confere tudo de novo. */
export function draftForm(v: ReceiptValues): C.StockReceiptDraftForm {
  return {
    supplierId: orNull(v.supplierId),
    matchedWith: v.matchedWith,
    invoice: {
      accessKey: textOf(v.invoice.accessKey),
      number: amount(v.invoice.number),
      series: amount(v.invoice.series),
      issuedOn: textOf(v.invoice.issuedOn),
      issuerCnpj: textOf(v.invoice.issuerCnpj),
      recipientCnpj: textOf(v.invoice.recipientCnpj),
      total: textOf(v.invoice.total),
    },
    arrivalTemperatureC: amount(v.arrivalTemperatureC),
    storageEquipmentId: orNull(v.storageEquipmentId),
    withoutOrderReason: textOf(v.withoutOrderReason),
    branchReason: textOf(v.branchReason),
    items: v.items.map((item) => ({
      ...fromNote(item),
      productId: orNull(item.productId),
      orderItemId: orNull(item.orderItemId),
      commercialUnit: item.commercialUnit,
      quantity: amount(item.quantity),
      isBonus: !!item.isBonus,
      costs: { ...item.costs },
      confirmShortExpiry: !!item.confirmShortExpiry,
      lots: item.lots.map((lot) => ({
        lotNumber: textOf(lot.lotNumber),
        expiresOn: textOf(lot.expiresOn),
        manufacturedOn: orNull(lot.manufacturedOn),
        doses: amount(lot.doses),
        held: !!lot.held,
        holdReason: orNull(lot.holdReason),
        checkedSignature: lot.checkedSignature ?? null,
      })),
      ...present(item),
    })),
    consumables: v.consumables.map((line) => ({
      ...fromNote(line as ItemValue & ConsumableLine),
      consumableId: orNull(line.consumableId),
      quantity: amount(line.quantity),
      unitsPerPackage: amount(line.unitsPerPackage),
      isBonus: !!line.isBonus,
      costs: { ...line.costs } as Costs,
      refused: !!line.refused,
      refusedQuantity: amount(line.refusedQuantity),
      refusalReason: line.refusalReason ?? "",
      refusalNote: orNull(line.refusalNote),
      lotNumber: orNull(line.lotNumber),
      expiresOn: orNull(line.expiresOn),
      ...(line.conferredSignature === undefined ? {} : { conferredSignature: line.conferredSignature }),
    })),
    refusals: v.refusals.map((r) => ({
      productId: orNull(r.productId),
      commercialUnit: r.commercialUnit,
      quantity: amount(r.quantity),
      reason: r.reason,
      note: orNull(r.note),
    })),
    installments: structuredClone(v.installments),
  };
}

/** A conferência guardada de volta no formulário. A confirmação nunca volta marcada. */
export function valuesFromDraft(unitId: string, form: C.StockReceiptDraftForm): ReceiptValues {
  const back = <T extends { sourceNumber: number | null }>({ sourceNumber, ...line }: T) => ({
    ...line,
    ...(sourceNumber === null ? {} : { _sourceNumber: sourceNumber }),
  });
  return {
    unitId,
    supplierId: form.supplierId ?? "",
    matchedWith: form.matchedWith,
    invoice: { ...form.invoice },
    arrivalTemperatureC: form.arrivalTemperatureC,
    storageEquipmentId: form.storageEquipmentId,
    withoutOrderReason: form.withoutOrderReason,
    branchReason: form.branchReason,
    items: form.items.map((item) => ({
      ...back(item),
      productId: item.productId ?? "",
      lots: item.lots.map(({ checkedSignature, ...lot }) => ({
        ...lot,
        manufacturedOn: lot.manufacturedOn ?? "",
        holdReason: lot.holdReason ?? "",
        ...(checkedSignature === null ? {} : { checkedSignature }),
      })),
    })),
    consumables: form.consumables.map((line) => ({
      ...blankConsumable,
      ...back(line),
      consumableId: line.consumableId ?? "",
      quantity: line.quantity as number,
      unitsPerPackage: line.unitsPerPackage as number,
      refusalNote: line.refusalNote ?? "",
      lotNumber: line.lotNumber ?? "",
      expiresOn: line.expiresOn ?? "",
    })),
    refusals: form.refusals.map((r) => ({ ...r, productId: r.productId ?? "", note: r.note ?? "" })),
    installments: structuredClone(form.installments),
    confirmation: false,
  };
}
