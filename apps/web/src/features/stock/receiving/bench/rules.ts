// As regras da tela nova do recebimento (ADR-0070), sem React: a situação de cada item, os filtros e a busca, a origem do
// que está preenchido, a caixa lida contra a nota, o custo do que entra e o pedido sugerido.
import * as C from "@sl/contracts";
import { costLabels, costsSchema } from "../../receipt-review";
import {
  dosesOf,
  factorOf,
  itemFromNote,
  productByGtin,
  type BoxReading,
  type ItemValue,
  type LotValue,
  type SourceItem,
} from "../form";
import { acceptedOf, isoExpiry, refusedOf, type Context, type Line, type PendencyCode } from "../model";

// ---------------------------------------------------------------- situação, filtros e busca

const IDENTIFY: readonly PendencyCode[] = ["product", "conflict", "review", "consumable"];
const DIVERGENT: readonly PendencyCode[] = ["box", "conflict", "review", "doses", "expired", "order", "cost"];
const has = (line: Line, codes: readonly PendencyCode[]) => line.pendencies.some((p) => codes.includes(p.code));

/** Em que ponto o item está. "Identificado" diz qual é a vacina; "conferido", que uma pessoa concluiu o item. */
export type Situation = "identify" | "pending" | "identified" | "conferred";
export const situationOf = (line: Line): Situation =>
  line.conferred
    ? "conferred"
    : has(line, IDENTIFY)
      ? "identify"
      : line.pendencies.length > 0
        ? "pending"
        : "identified";

export const FILTERS = {
  all: "Todos",
  identify: "Para identificar",
  divergent: "Divergências",
  held: "Retidos",
  conferred: "Conferidos",
} as const;
export type FilterKey = keyof typeof FILTERS;
interface Row {
  line: Line;
  item?: ItemValue;
}
export function inFilter(filter: FilterKey, { line, item }: Row): boolean {
  switch (filter) {
    case "all":
      return true;
    case "identify":
      return has(line, IDENTIFY);
    case "divergent":
      return has(line, DIVERGENT) || line.differs !== null || !!item?.refused;
    case "held":
      return !!item?.lots.some((l) => l.held);
    case "conferred":
      return line.conferred;
  }
}

/** Procura por produto, fabricante, GTIN, código do fornecedor ou lote. Aceita também o código lido na caixa. */
export function matchesSearch(
  text: string,
  line: Line,
  item: { gtin?: string | null; supplierCode?: string | null } | undefined,
  product: C.VaccineProduct | undefined,
): boolean {
  const wanted = C.normalizeCatalogName(text);
  if (!wanted) return true;
  const reading = C.parseGs1(text);
  const gtins = [item?.gtin, product?.gtin].map((g) => C.gtin14(g ?? null)).filter((g) => g !== null);
  if (reading.gtin) return gtins.includes(reading.gtin);
  const lots = line.lots.map((l) => l.lotNumber);
  const texts = [line.title, line.presentation, product?.vaccineName, item?.supplierCode, item?.gtin, ...lots];
  return texts.some((t) => t && C.normalizeCatalogName(t).includes(wanted));
}

// ---------------------------------------------------------------- palavras e números

const UNIT_WORDS: Record<C.CommercialUnit, readonly [string, string]> = {
  pack: ["embalagem", "embalagens"],
  vial: ["frasco", "frascos"],
  dose: ["dose", "doses"],
};
const amount = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 4 });
export const unitText = (n: number, unit: C.CommercialUnit) =>
  `${amount.format(n)} ${UNIT_WORDS[unit][n === 1 ? 0 : 1]}`;
export const dosesText = (n: number) => unitText(n, "dose");
/** "1 dose por frasco, 10 frascos por embalagem": o que vem na caixa, pelo cadastro. */
export const packText = (p: Pick<C.VaccineProduct, "dosesPerVial" | "vialsPerPack">) =>
  `${dosesText(p.dosesPerVial)} por frasco ou seringa, ${amount.format(p.vialsPerPack)} por embalagem`;

// ---------------------------------------------------------------- de onde veio cada valor

/** Da nota; ajustado por alguém na conferência; em branco, com o que a nota diz; ou digitado (a nota não traz). */
export type Origin = "note" | "adjusted" | "cleared" | "typed" | "none";
export function originOf(noted: string | null, current: string | null): Origin {
  if (noted === null) return current === null ? "none" : "typed";
  if (current === null) return "cleared";
  return noted === current ? "note" : "adjusted";
}
/** O lote da nota que corresponde a este: pelo número ou, com o número corrigido, pela posição. */
export function notedLot(
  item: ItemValue,
  source: SourceItem | undefined,
  j: number,
): SourceItem["lots"][number] | null {
  if (!source) return null;
  const same = (a: string, b: string) => C.normalizeLotNumber(a) === C.normalizeLotNumber(b);
  const byNumber = source.lots.find((l) => same(l.lotNumber, item.lots[j]?.lotNumber ?? ""));
  if (byNumber) return byNumber;
  const there = source.lots[j];
  return there && !item.lots.some((l) => same(l.lotNumber, there.lotNumber)) ? there : null;
}
/** O item como a nota o descreve, para "Usar o da nota" num campo só. */
export const notedItem = (source: SourceItem | undefined, products: C.VaccineProduct[]) =>
  source ? itemFromNote(source, products, true) : null;

/** "08/2027" vira o último dia do mês: a tela mostra a data que vale. A data completa não precisa de explicação. */
export const resolvedExpiry = (text: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text) ? null : isoExpiry(text));

// ---------------------------------------------------------------- a caixa lida contra a nota

export interface BoxDifferences {
  /** O código da caixa não é o da nota, ou é de outra apresentação. */
  gtin: boolean;
  lot: boolean;
  expiry: boolean;
}
/**
 * O que a caixa diz de diferente. O GTIN difere quando a nota traz outro ou quando ele é de outra apresentação; o que um
 * dos lados não informa não é diferença.
 */
export function boxDifferences(
  reading: Pick<BoxReading, "gtin" | "lotNumber" | "expiresOn">,
  item: Pick<ItemValue, "productId" | "lots">,
  source: SourceItem | undefined,
  products: C.VaccineProduct[],
): BoxDifferences {
  const product = products.find((p) => p.id === item.productId);
  const known = reading.gtin ? products.filter((p) => C.gtin14(p.gtin) === reading.gtin) : [];
  const [noted, registered] = [C.gtin14(source?.gtin ?? null), C.gtin14(product?.gtin ?? null)];
  // A caixa é a da apresentação escolhida: o que a nota escreveu já foi resolvido por alguém.
  const chosen = !!product && known.some((p) => p.id === product.id);
  const gtin =
    !!reading.gtin &&
    !chosen &&
    ((noted !== null && noted !== reading.gtin) ||
      (registered !== null && registered !== reading.gtin) ||
      (!!product && known.length > 0));
  const number = reading.lotNumber ? C.normalizeLotNumber(reading.lotNumber) : null;
  const named = item.lots.filter((l) => l.lotNumber.trim());
  const lot = number ? named.find((l) => C.normalizeLotNumber(l.lotNumber) === number) : undefined;
  const written = lot ? isoExpiry(lot.expiresOn) : null;
  return {
    gtin,
    lot: !!number && named.length > 0 && !lot,
    expiry: !!reading.expiresOn && written !== null && written !== reading.expiresOn,
  };
}
export const boxDiffers = (d: BoxDifferences) => d.gtin || d.lot || d.expiry;

/** Os lotes depois de "Vale o que está na caixa": a validade corrigida ou o lote a mais, sem mexer nos outros. */
export function lotsFromBox(lots: readonly LotValue[], reading: BoxReading): LotValue[] {
  if (!reading.lotNumber) return [...lots];
  const number = C.normalizeLotNumber(reading.lotNumber);
  const expiresOn = reading.expiresOn ?? "";
  const at = lots.findIndex((l) => C.normalizeLotNumber(l.lotNumber) === number);
  if (at >= 0) return lots.map((l, j) => (j === at && expiresOn ? { ...l, expiresOn } : l));
  const added: LotValue = {
    lotNumber: number,
    expiresOn,
    manufacturedOn: "",
    doses: null,
    held: false,
    holdReason: "",
  };
  const blank = lots.findIndex((l) => !l.lotNumber.trim());
  return blank >= 0 ? lots.map((l, j) => (j === blank ? { ...added, doses: l.doses } : l)) : [...lots, added];
}

// ---------------------------------------------------------------- busca no catálogo inteiro

/** As palavras digitadas, todas presentes: nome comercial, vacina, fabricante, GTIN ou registro. Aceita o código lido. */
export function searchCatalog<T extends C.VaccineProduct>(text: string, products: readonly T[]): T[] {
  const sorted = [...products].sort(
    (a, b) => a.tradeName.localeCompare(b.tradeName, "pt-BR") || a.manufacturer.localeCompare(b.manufacturer, "pt-BR"),
  );
  const { gtin } = C.parseGs1(text);
  if (gtin) return sorted.filter((p) => C.gtin14(p.gtin) === gtin);
  const words = C.normalizeCatalogName(text).split(" ").filter(Boolean);
  return sorted.filter((p) => {
    const all = C.normalizeCatalogName(
      [p.tradeName, p.vaccineName, p.manufacturer, p.gtin ?? "", p.anvisaRegistration].join(" "),
    );
    return words.every((w) => all.includes(w));
  });
}

/** Cadastros parecidos com o que se está digitando, para não repetir: o mesmo código, registro ou nome na mesma vacina. */
export function possibleDuplicates(
  typed: { vaccineId?: string; tradeName?: string; gtin?: string | null; anvisaRegistration?: string },
  products: readonly C.VaccineProduct[],
): { product: C.VaccineProduct; why: string }[] {
  const gtin = C.gtin14(typed.gtin ?? null);
  const anvisa = (typed.anvisaRegistration ?? "").replace(/\D/g, "");
  const name = C.normalizeCatalogName(typed.tradeName ?? "");
  return products.flatMap((product) => {
    const other = C.normalizeCatalogName(product.tradeName);
    const why =
      gtin && C.gtin14(product.gtin) === gtin
        ? "mesmo GTIN"
        : anvisa.length === 13 && product.anvisaRegistration === anvisa
          ? "mesmo registro ANVISA"
          : name.length >= 3 &&
              product.vaccineId === typed.vaccineId &&
              (other === name || other.startsWith(`${name} `))
            ? "mesmo nome nesta vacina"
            : null;
    return why ? [{ product, why }] : [];
  });
}

/** Como a apresentação do item foi reconhecida. O que veio da tela anterior não tem a marca: vale o GTIN da nota. */
export function identifiedByOf(
  item: ItemValue,
  source: SourceItem | undefined,
  products: C.VaccineProduct[],
): C.ReceiptIdentifiedBy | null {
  if (!item.productId) return null;
  if (item.identifiedBy) return item.identifiedBy;
  if (item._match?.productId === item.productId) return item._match.matchedBy;
  return productByGtin(source?.gtin ?? null, products)?.id === item.productId ? "gtin" : "person";
}

// ---------------------------------------------------------------- custo do que entra

export interface CostView {
  /** O valor da linha inteira da nota. */
  line: bigint | null;
  /** O que cabe às doses aceitas. Zero na bonificação. */
  accepted: bigint | null;
  perDose: bigint | null;
  perPack: bigint | null;
  parts: { label: string; cents: bigint; minus: boolean }[];
  total: number | null;
  entering: number | null;
  /** Por que não há custo por dose. */
  why: string | null;
}
/** O mesmo cálculo da API (ADR-0070 §2.6): os valores da nota, uma vez só, na proporção das doses aceitas. */
export function costOf(item: ItemValue, product: C.VaccineProduct | undefined, ctx: Pick<Context, "byItem">): CostView {
  const parsed = costsSchema.safeParse(item.costs);
  const total = dosesOf(item, product);
  const refused = refusedOf(item, ctx);
  const entering = acceptedOf(item, product, ctx);
  const line = parsed.success ? C.acquisitionCostCents(parsed.data) : null;
  const parts = parsed.success
    ? (Object.keys(costLabels) as (keyof typeof costLabels)[]).map((key) => ({
        label: costLabels[key],
        cents: C.moneyToCents(parsed.data[key]),
        minus: key === "discount",
      }))
    : [];
  const view: CostView = { line, accepted: null, perDose: null, perPack: null, parts, total, entering, why: null };
  if (!parsed.success) return { ...view, why: "Confira os valores do item." };
  if (line === null || line < 0n) return { ...view, why: "O desconto passa do valor do item." };
  if (total === null || entering === null || refused === null)
    return { ...view, why: "O custo por dose aparece quando a quantidade em doses estiver definida." };
  if (entering === 0)
    return { ...view, accepted: 0n, why: "Tudo foi recusado: nenhuma dose entra, e não há custo por dose." };
  if (entering < 0) return { ...view, why: "As doses recusadas passam das doses da nota." };
  const accepted = item.isBonus ? 0n : C.acquisitionCostCents(C.acceptedCostParts(parsed.data, entering, total));
  const perDose = C.costPerDoseTicks(accepted, entering);
  const pack = product ? BigInt(C.dosesPerCommercialUnit("pack", product)) : null;
  return { ...view, accepted, perDose, perPack: pack === null ? null : perDose * pack };
}

// ---------------------------------------------------------------- pedido de compra

/**
 * Os pedidos do fornecedor, nesta unidade, que ainda esperam esta apresentação, com um sugerido: o mais antigo em que as
 * doses cabem. Só sugere: quem vincula é a pessoa.
 */
export function ordersFor(
  item: Pick<ItemValue, "productId" | "isBonus">,
  doses: number | null,
  orders: readonly C.StockReceiptOrderItemOption[],
) {
  if (!item.productId || item.isBonus) return { options: [], suggested: null };
  const options = orders
    .filter((o) => o.productId === item.productId && o.pendingDoses > 0)
    .sort((a, b) => a.orderNumber - b.orderNumber);
  return { options, suggested: options.find((o) => doses === null || o.pendingDoses >= doses) ?? options[0] ?? null };
}

// ---------------------------------------------------------------- conta de doses

/** "20 embalagens × 1 dose por embalagem = 20 doses", ou o que falta para a conta fechar. */
export function conversionText(
  item: ItemValue,
  product: C.VaccineProduct | undefined,
): { text: string; total: number | null } {
  const [factor, total] = [factorOf(item, product), dosesOf(item, product)];
  if (factor && total !== null && item.commercialUnit)
    return {
      total,
      text:
        item.commercialUnit === "dose"
          ? `${dosesText(total)} na nota`
          : `${unitText(item.quantity!, item.commercialUnit)} × ${dosesText(factor)} por ${UNIT_WORDS[item.commercialUnit][0]} = ${dosesText(total)}`,
    };
  const missing = [
    !product && "identificar a vacina",
    !item.commercialUnit && "dizer se é embalagem, frasco ou dose",
    product && item.commercialUnit && "conferir a quantidade",
  ].filter(Boolean);
  return { total: null, text: `Doses a calcular: falta ${missing.join(" e ")}.` };
}
