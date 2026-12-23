// As regras da conferência, sem React: o que falta em cada item, o andamento, os avisos iguais juntos e o que impede a
// entrada, sempre com o campo que resolve. A API confere tudo de novo ao confirmar.
import * as C from "@sl/contracts";
import { costsSchema } from "../receipt-review";
import type { ConsumableLine } from "../receipt-consumables";
import { brazilianMoneySchema, formatMoney } from "@/features/purchases/money";
import {
  dosesOf,
  factorOf,
  type ItemValue,
  type LotValue,
  type ReceiptValues,
  type SourceItem,
  type SupplyValue,
} from "./form";

export const PENDENCIES = {
  box: "A caixa lida difere da nota",
  product: "Sem apresentação",
  conflict: "Código em duas apresentações",
  review: "Vínculo a confirmar",
  unit: "Sem unidade definida",
  quantity: "Quantidade a conferir",
  lot: "Lote a conferir",
  expiry: "Validade a conferir",
  expired: "Lote vencido",
  doses: "Lotes diferentes do item",
  short: "Validade curta a confirmar",
  hold: "Retenção sem motivo",
  order: "Acima do pedido",
  cost: "Valor a conferir",
  consumable: "Sem insumo definido",
  factor: "Embalagem do insumo a conferir",
  refusal: "Recusa a completar",
} as const;
export type PendencyCode = keyof typeof PENDENCIES;
export interface Pendency {
  code: PendencyCode;
  /** O que falta, em uma frase, para quem abriu o item. */
  message: string;
  /** O campo que resolve, no formulário (`items.2.commercialUnit`). */
  field: string;
}
export interface LineRef {
  kind: "items" | "consumables";
  index: number;
}
export interface Line extends LineRef {
  key: string;
  /** O número do item na nota ou, na linha digitada, o próximo. */
  number: number;
  title: string;
  /** Quantidade e unidade como estão na nota ("2 CX"); na linha digitada, as do formulário. */
  quantity: string;
  /** A quantidade informada, quando não é a da nota: avisa e não impede (pode ter faltado na caixa). */
  differs: string | null;
  lots: { lotNumber: string; expiresOn: string | null }[];
  nextExpiry: string | null;
  doses: number | null;
  presentation: string | null;
  pendencies: Pendency[];
  /**
   * A conferência do item terminou. Na tela anterior, é não ter pendência; na nova (`byItem`), uma pessoa precisa ter
   * concluído o item, e nada nele pode ter mudado depois (ADR-0070 §2.2).
   */
  conferred: boolean;
}
export interface Context {
  source: C.NfeDraft | null;
  products: C.VaccineProduct[];
  consumables: C.Consumable[];
  orders: C.StockReceiptOrderItemOption[];
  /** Hoje, no fuso da unidade (AAAA-MM-DD). */
  today: string;
  /** A tela nova: recusa por item, caixa lida, vínculo a confirmar e a marca de conferido (ADR-0070). */
  byItem?: boolean;
}

/** Os limites dos textos livres da entrada, os mesmos da API. */
export const MAX_HOLD_REASON = 300;
export const MAX_REASON = 500;

const day = (iso: string) => iso.split("-").reverse().join("/");
const doseText = (n: number) => `${new Intl.NumberFormat("pt-BR").format(n)} ${n === 1 ? "dose" : "doses"}`;
export const isoExpiry = (text: string | null) => {
  if (!text) return null;
  const iso = C.expiryFromMonthYear(text) ?? text;
  return C.IsoDateSchema.safeParse(iso).success ? iso : null;
};
const daysUntil = (today: string, date: string) =>
  Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
export const isShort = (lot: Pick<LotValue, "expiresOn">, today: string) => {
  const iso = isoExpiry(lot.expiresOn);
  return iso !== null && iso >= today && daysUntil(today, iso) < C.STOCK_SHORT_EXPIRY_DAYS;
};
export const sourceOf = (note: C.NfeDraft | null, number: number | undefined) =>
  note?.items.find((i) => i.itemNumber === number);
/** "10.0000" → "10"; "2.5000" → "2,5". Sem arredondar. */
export const noteNumber = (text: string) =>
  text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "").replace(".", ",") : text;

function costCents(costs: ItemValue["costs"]): bigint | null {
  const parts = costsSchema.safeParse(costs);
  return parts.success ? C.acquisitionCostCents(parts.data) : null;
}

/** A quantidade da linha é outra que a da nota? Na nota sem número inteiro não há o que comparar. */
const quantityDiffers = (source: SourceItem | undefined, quantity: number | null) => {
  const noted = source ? noteNumber(source.quantity) : "";
  return /^\d+$/.test(noted) && quantity !== null && quantity !== Number(noted)
    ? new Intl.NumberFormat("pt-BR").format(quantity)
    : null;
};

/** Os lotes da nota somam uma quantidade diferente da do item? Vale mesmo sem a conversão em doses definida. */
export function noteLotsDiffer(source: SourceItem | undefined): { lots: string; item: string } | null {
  if (!source || source.lots.length === 0) return null;
  const units = (text: string) => {
    const m = /^(\d{1,12})(?:\.(\d{1,4}))?$/.exec(text);
    return m ? BigInt(m[1]! + (m[2] ?? "").padEnd(4, "0")) : null;
  };
  const item = units(source.quantity);
  const lots = source.lots.map((l) => units(l.quantity));
  if (item === null || lots.some((l) => l === null)) return null;
  const sum = lots.reduce<bigint>((n, l) => n + l!, 0n);
  if (sum === item) return null;
  const text = `${String(sum / 10_000n)}.${String(sum % 10_000n).padStart(4, "0")}`;
  return { lots: noteNumber(text), item: noteNumber(source.quantity) };
}

/** Doses recusadas na porta; nulo enquanto a pessoa não disser quantas. A tela anterior não conhece a recusa por item. */
export const refusedOf = (item: ItemValue, ctx: Pick<Context, "byItem">) =>
  ctx.byItem && item.refused ? (item.refusedDoses ?? null) : 0;
/** O que entra do item: o total menos o recusado. Nulo sem a conversão definida. */
export function acceptedOf(item: ItemValue, product: C.VaccineProduct | undefined, ctx: Pick<Context, "byItem">) {
  const total = dosesOf(item, product);
  return total === null ? null : total - (refusedOf(item, ctx) ?? 0);
}
/** O item inteiro voltou na porta: não há lote, custo nem pedido a conferir. */
export const allRefused = (item: ItemValue, product: C.VaccineProduct | undefined, ctx: Pick<Context, "byItem">) =>
  !!refusedOf(item, ctx) && acceptedOf(item, product, ctx) === 0;

/** Uma marca curta do conteúdo, só para notar mudança: não é segurança. */
function fingerprint(value: unknown): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (const char of JSON.stringify(value)) {
    const code = char.codePointAt(0)!;
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
const blank = (v: string | null | undefined) => v?.trim() || null;
/** Na ordem do nome: o banco devolve os campos em outra ordem. */
const amounts = (costs: object) => Object.entries(costs).sort(([a], [b]) => (a < b ? -1 : 1));
/** Tudo o que a pessoa conferiu no item, com o fator do catálogo: mudou qualquer um, a conferência é refeita. */
export const itemSignature = (item: ItemValue, product: C.VaccineProduct | undefined) =>
  fingerprint([
    item.productId,
    product?.dosesPerVial,
    product?.vialsPerPack,
    item.commercialUnit,
    item.quantity,
    item.isBonus,
    item.orderItemId || null,
    amounts(item.costs),
    item.confirmShortExpiry,
    item.lots.map((l) => [
      l.lotNumber,
      isoExpiry(l.expiresOn) ?? l.expiresOn,
      blank(l.manufacturedOn),
      l.doses,
      l.held ? blank(l.holdReason) : false,
    ]),
    item.refused ? [item.refusedDoses, item.refusalReason, blank(item.refusalNote)] : null,
  ]);
export const supplySignature = (line: SupplyValue) =>
  fingerprint([
    line.consumableId,
    line.quantity,
    line.unitsPerPackage,
    line.isBonus,
    amounts(line.costs),
    line.refused ? [line.refusedQuantity, line.refusalReason, blank(line.refusalNote)] : null,
    blank(line.lotNumber),
    blank(line.expiresOn),
  ]);

/** Por que o item ainda não tem apresentação, e o que fazer (tela nova). */
function unidentified(item: ItemValue): { code: PendencyCode; message: string } {
  const match = item._match;
  if (match?.conflict)
    return { code: "conflict", message: "Os códigos da nota apontam vacinas diferentes. Escolha a que chegou." };
  if (match?.productId && match.review?.length && !item.identifiedBy)
    return { code: "review", message: `Confirme o vínculo. ${match.review[0]!.message}` };
  return { code: "product", message: "Falta identificar a embalagem no catálogo." };
}

export function itemPendencies(item: ItemValue, index: number, ctx: Context, items: ItemValue[] = [item]): Pendency[] {
  const at = `items.${String(index)}`;
  const out: Pendency[] = [];
  const add = (code: PendencyCode, field: string, message: string) =>
    out.push({ code, field: `${at}.${field}`, message });
  const product = ctx.products.find((p) => p.id === item.productId);
  const source = sourceOf(ctx.source, item._sourceNumber);
  if (ctx.byItem && item.boxReading?.decision === "pending")
    add("box", "boxReading", "A caixa lida difere da nota. Diga qual das duas vale.");
  if (!product && ctx.byItem) {
    const { code, message } = item.productId
      ? { code: "product" as const, message: "A apresentação escolhida não está mais ativa no catálogo." }
      : unidentified(item);
    add(code, "productId", message);
  } else if (!product) {
    if (item._match?.conflict)
      add(
        "conflict",
        "productId",
        "O código do fornecedor e o GTIN apontam apresentações diferentes. Escolha a certa.",
      );
    else add("product", "productId", "Escolha a apresentação que chegou.");
  }
  if (!item.commercialUnit)
    add(
      "unit",
      "commercialUnit",
      source?.commercialUnitText
        ? `A nota usa "${source.commercialUnitText}". Diga se é embalagem, frasco ou dose.`
        : "Diga se a quantidade está em embalagens, frascos ou doses.",
    );
  if (item.quantity === null || !Number.isSafeInteger(item.quantity) || item.quantity < 1)
    add("quantity", "quantity", "Informe a quantidade em número inteiro.");
  const total = dosesOf(item, product);
  if (!ctx.byItem && item.refused)
    // A recusa por item veio da outra tela: aqui ela não vale, e não pode sumir calada.
    add("refusal", "refused", "Há doses recusadas marcadas neste item. Retire a marca e use “Recusado na porta”.");
  if (ctx.byItem && item.refused) {
    const refused = item.refusedDoses ?? null;
    if (refused === null || !Number.isSafeInteger(refused) || refused < 1 || (total !== null && refused > total))
      add(
        "refusal",
        "refusedDoses",
        total === null
          ? "Informe quantas doses foram recusadas."
          : `Informe as doses recusadas, de 1 a ${String(total)}.`,
      );
    if (!item.refusalReason) add("refusal", "refusalReason", "Escolha o motivo da recusa.");
    const note = item.refusalNote?.trim().length ?? 0;
    if ((note > 0 && note < 3) || note > MAX_REASON)
      add("refusal", "refusalNote", `Descreva a recusa com 3 a ${String(MAX_REASON)} letras, ou deixe em branco.`);
  }
  const checkCost = () => {
    const cents = costCents(item.costs);
    if (cents === null || cents < 0n)
      add(
        "cost",
        cents === null ? "costs.product" : "costs.discount",
        cents === null ? "Confira os valores do item." : "O desconto passa do valor do item.",
      );
    return out;
  };
  // O item que voltou inteiro não tem lote nem pedido a conferir; o valor ainda fecha com a nota.
  if (allRefused(item, product, ctx)) return checkCost();
  // ---- lotes
  if (!item.lots.length) add("lot", "lots", "Inclua ao menos um lote.");
  if (item.lots.length > C.MAX_RECEIPT_LOTS)
    add("lot", "lots.0.lotNumber", `Um item aceita até ${String(C.MAX_RECEIPT_LOTS)} lotes. Junte ou retire algum.`);
  const seen = new Set<string>();
  item.lots.forEach((lot, j) => {
    const place = `lots.${String(j)}`;
    const name = lot.lotNumber ? `Lote ${lot.lotNumber}` : `Lote ${String(j + 1)}`;
    const number = C.LotNumberSchema.safeParse(lot.lotNumber);
    if (!number.success) add("lot", `${place}.lotNumber`, `Informe o número do lote ${String(j + 1)}.`);
    else if (seen.has(number.data)) add("lot", `${place}.lotNumber`, `${name} aparece duas vezes neste item.`);
    else seen.add(number.data);
    const expiry = isoExpiry(lot.expiresOn);
    if (!expiry) add("expiry", `${place}.expiresOn`, `${name}: informe a validade (dia/mês/ano ou mês/ano).`);
    else if (expiry < ctx.today)
      add(
        "expired",
        `${place}.expiresOn`,
        `${name} venceu em ${day(expiry)} e não entra no estoque. Confira a data ou recuse o item.`,
      );
    if (lot.manufacturedOn && expiry && lot.manufacturedOn > expiry)
      add("expiry", `${place}.manufacturedOn`, `${name}: a fabricação é depois da validade.`);
    const reason = lot.holdReason?.trim().length ?? 0;
    if (lot.held && (reason < 3 || reason > MAX_HOLD_REASON))
      add(
        "hold",
        `${place}.holdReason`,
        reason < 3
          ? `${name}: informe o motivo da retenção.`
          : `${name}: resuma o motivo da retenção em até ${String(MAX_HOLD_REASON)} letras.`,
      );
  });
  // ---- doses: a soma dos lotes contra o total do item
  const expected = acceptedOf(item, product, ctx);
  if (expected !== null) {
    const empty = item.lots.findIndex((l) => l.doses === null || !Number.isSafeInteger(l.doses) || l.doses < 1);
    const sum = item.lots.reduce((n, l) => n + (l.doses ?? 0), 0);
    if (empty >= 0 || sum !== expected)
      add(
        "doses",
        `lots.${String(Math.max(empty, 0))}.doses`,
        total !== expected
          ? `Os lotes somam ${doseText(sum)}, e foram aceitas ${doseText(expected)}.`
          : `Os lotes somam ${doseText(sum)} e o item tem ${doseText(expected)}.`,
      );
  } else {
    const differ = noteLotsDiffer(source);
    if (differ)
      add(
        "doses",
        "quantity",
        `Na nota, os lotes somam ${differ.lots} e o item tem ${differ.item} ${source!.commercialUnitText}.`,
      );
  }
  if (!item.confirmShortExpiry && item.lots.some((lot) => isShort(lot, ctx.today)))
    add(
      "short",
      "confirmShortExpiry",
      `Há lote que vence em menos de ${String(C.STOCK_SHORT_EXPIRY_DAYS)} dias. Confirme o recebimento.`,
    );
  // ---- pedido e valores
  const order = ctx.orders.find((o) => o.itemId === item.orderItemId);
  if (order && expected !== null) {
    const linked = items
      .filter((i) => i.orderItemId === order.itemId)
      .reduce(
        (n, i) =>
          n +
          (acceptedOf(
            i,
            ctx.products.find((p) => p.id === i.productId),
            ctx,
          ) ?? 0),
        0,
      );
    if (linked > order.pendingDoses)
      add(
        "order",
        "orderItemId",
        `O pedido ${String(order.orderNumber)} só espera mais ${doseText(order.pendingDoses)}.`,
      );
  }
  return checkCost();
}

export function consumablePendencies(line: ConsumableLine, index: number, ctx: Context): Pendency[] {
  const at = `consumables.${String(index)}`;
  const out: Pendency[] = [];
  const add = (code: PendencyCode, field: string, message: string) =>
    out.push({ code, field: `${at}.${field}`, message });
  if (!ctx.consumables.some((c) => c.id === line.consumableId))
    add("consumable", "consumableId", "Escolha o insumo que chegou.");
  const whole = (n: number | null) => n !== null && Number.isSafeInteger(n) && n >= 1;
  if (!whole(line.quantity)) add("quantity", "quantity", "Informe a quantidade em número inteiro.");
  if (!whole(line.unitsPerPackage)) add("factor", "unitsPerPackage", "Informe quantas unidades vêm em cada embalagem.");
  const total = whole(line.quantity) && whole(line.unitsPerPackage) ? line.quantity * line.unitsPerPackage : null;
  if (line.refused) {
    if (!whole(line.refusedQuantity) || (total !== null && line.refusedQuantity! > total))
      add("refusal", "refusedQuantity", "Informe a quantidade recusada, até a quantidade da nota.");
    if (!line.refusalReason) add("refusal", "refusalReason", "Escolha o motivo da recusa.");
  }
  if (line.expiresOn && !isoExpiry(line.expiresOn))
    add("expiry", "expiresOn", "Confira a validade (dia/mês/ano ou mês/ano).");
  const cents = costCents(line.costs as ItemValue["costs"]);
  if (cents === null || cents < 0n)
    add("cost", cents === null ? "costs.product" : "costs.discount", "Confira os valores do insumo.");
  return out;
}

/** Uma linha por item da nota, na ordem da nota: vacinas e insumos juntos, e os digitados no fim. */
export function linesOf(values: ReceiptValues, ctx: Context): Line[] {
  const last = Math.max(0, ...(ctx.source?.items.map((i) => i.itemNumber) ?? []));
  let extra = last;
  const vaccines = values.items.map((item, index): Line => {
    const source = sourceOf(ctx.source, item._sourceNumber);
    const product = ctx.products.find((p) => p.id === item.productId);
    const expiries = item.lots
      .map((l) => isoExpiry(l.expiresOn))
      .filter((v): v is string => v !== null)
      .sort();
    const pendencies = itemPendencies(item, index, ctx, values.items);
    return {
      kind: "items",
      index,
      key: `items:${String(item._sourceNumber ?? `novo-${String(index)}`)}`,
      number: item._sourceNumber ?? ++extra,
      title: source?.description || product?.tradeName || "Vacina sem apresentação",
      quantity: source
        ? `${noteNumber(source.quantity) || "?"} ${source.commercialUnitText || "sem unidade"}`
        : item.quantity === null
          ? "Sem quantidade"
          : `${String(item.quantity)} ${item.commercialUnit ? C.COMMERCIAL_UNIT_LABELS[item.commercialUnit].toLowerCase() : "sem unidade"}`,
      differs: quantityDiffers(source, item.quantity),
      lots: item.lots.map((l) => ({ lotNumber: l.lotNumber, expiresOn: isoExpiry(l.expiresOn) })),
      nextExpiry: expiries[0] ?? null,
      doses: dosesOf(item, product),
      presentation: product ? `${product.tradeName} · ${product.manufacturer}` : null,
      pendencies,
      conferred: !pendencies.length && (!ctx.byItem || item.conferredSignature === itemSignature(item, product)),
    };
  });
  const supplies = values.consumables.map((line, index): Line => {
    const source = sourceOf(ctx.source, line._sourceNumber);
    const consumable = ctx.consumables.find((c) => c.id === line.consumableId);
    const pendencies = consumablePendencies(line, index, ctx);
    return {
      kind: "consumables",
      index,
      key: `consumables:${String(line._sourceNumber ?? `novo-${String(index)}`)}`,
      number: line._sourceNumber ?? ++extra,
      title: source?.description || consumable?.name || "Insumo sem cadastro",
      quantity: source
        ? `${noteNumber(source.quantity) || "?"} ${source.commercialUnitText || "sem unidade"}`
        : `${String(line.quantity ?? "?")} embalagem(ns)`,
      differs: quantityDiffers(source, line.quantity),
      lots: line.lotNumber ? [{ lotNumber: line.lotNumber, expiresOn: isoExpiry(line.expiresOn) }] : [],
      nextExpiry: isoExpiry(line.expiresOn),
      doses: null,
      presentation: consumable ? consumable.name : null,
      pendencies,
      conferred: !pendencies.length && (!ctx.byItem || line.conferredSignature === supplySignature(line)),
    };
  });
  return [...vaccines, ...supplies].sort((a, b) => a.number - b.number);
}

export const progressOf = (lines: Line[]) => ({
  total: lines.length,
  ready: lines.filter((l) => l.conferred).length,
  pending: lines.filter((l) => !l.conferred).length,
});

/** Os avisos iguais de itens diferentes, juntos, com os itens de cada um. A ordem é a de resolver. */
export function groupPendencies(lines: Line[]): { code: PendencyCode; label: string; lines: Line[] }[] {
  return (Object.keys(PENDENCIES) as PendencyCode[])
    .map((code) => ({
      code,
      label: PENDENCIES[code],
      lines: lines.filter((l) => l.pendencies.some((p) => p.code === code)),
    }))
    .filter((g) => g.lines.length > 0);
}
/** O próximo item por conferir depois deste, voltando ao começo no fim da lista. */
export function nextPending(lines: Line[], after?: LineRef | null): Line | undefined {
  const start = after ? lines.findIndex((l) => l.kind === after.kind && l.index === after.index) : -1;
  return [...lines.slice(start + 1), ...lines.slice(0, start + 1)].find((l) => !l.conferred);
}

// ---------------------------------------------------------------- impedimentos da entrada

export const STEPS = ["nota", "itens", "revisao"] as const;
export type Step = (typeof STEPS)[number];
export interface Target {
  step: Step;
  line?: LineRef;
  field: string;
}
/** Onde corrigir um campo: a etapa e, quando é de um item, o item. Vale para a tela e para os erros da API. */
export function targetOf(field: string): Target {
  const m = /^(items|consumables)\.(\d+)/.exec(field);
  if (m) return { step: "itens", line: { kind: m[1] as LineRef["kind"], index: Number(m[2]) }, field };
  if (field === "items" || field.startsWith("refusals")) return { step: "itens", field };
  if (/^(invoice|supplierId|branchReason|installments)/.test(field)) return { step: "nota", field };
  return { step: "revisao", field };
}

export type SupplierState =
  | { status: "waiting" | "loading" | "own" | "missing" | "inactive"; error?: undefined }
  | { status: "error"; error: unknown }
  | { status: "ready"; id: string; name: string };
export interface DocumentContext {
  supplier: SupplierState;
  /** A compra entra numa Filial: pede o motivo (ADR-0054). */
  branchPurchase: boolean;
  unitCnpj: string;
}
export interface Impediment {
  key: string;
  message: string;
  target: Target;
}

/** O que falta nos dados da nota. */
export function noteImpediments(values: ReceiptValues, doc: DocumentContext): Impediment[] {
  const out: Impediment[] = [];
  const add = (field: string, message: string) => out.push({ key: field, message, target: targetOf(field) });
  const { invoice } = values;
  const issuerCnpj = C.normalizeCnpj(invoice.issuerCnpj);
  if (!C.isValidNfeAccessKey(C.normalizeNfeAccessKey(invoice.accessKey)))
    add("invoice.accessKey", "Confira a chave de acesso: são 44 caracteres.");
  else {
    const wrong = C.nfeKeyMismatch(C.normalizeNfeAccessKey(invoice.accessKey), {
      issuerCnpj,
      number: invoice.number ?? 0,
      series: invoice.series ?? -1,
    });
    if (wrong)
      add(
        `invoice.${wrong}`,
        `${{ issuerCnpj: "O CNPJ do emitente", number: "O número", series: "A série" }[wrong]} não confere com a chave de acesso.`,
      );
  }
  if (!C.IsoDateSchema.safeParse(invoice.issuedOn).success) add("invoice.issuedOn", "Informe a data de emissão.");
  if (!C.isValidCnpj(issuerCnpj)) add("invoice.issuerCnpj", "Informe o CNPJ do emitente.");
  if (C.normalizeCnpj(invoice.recipientCnpj) !== doc.unitCnpj)
    add("invoice.recipientCnpj", "A nota é de outro CNPJ. Confira o destinatário e a unidade.");
  const supplier: Partial<Record<SupplierState["status"], string>> = {
    loading: "Aguarde a consulta do fornecedor.",
    error: "Não foi possível consultar o fornecedor. Tente de novo.",
    own: "Esta nota é da própria rede. Receba as doses em Transferências.",
    missing: "Fornecedor sem cadastro. Cadastre para continuar.",
    inactive: "Fornecedor desativado. Reative o cadastro para receber.",
  };
  const message = supplier[doc.supplier.status];
  if (message) add("supplierId", message);
  const branch = values.branchReason.trim().length;
  if (doc.branchPurchase && (branch < 3 || branch > MAX_REASON))
    add(
      "branchReason",
      branch < 3
        ? "Explique por que a compra entra pela Filial."
        : `Resuma o motivo da compra na Filial em até ${String(MAX_REASON)} letras.`,
    );
  return out;
}

export interface Totals {
  /** Doses que entram, com a conversão definida e sem as recusadas; as dos itens pendentes não entram na conta. */
  doses: number;
  /** Itens de vacina ainda sem a conversão. */
  unknown: number;
  held: number;
  /** Doses que entram bloqueadas porque a temperatura de chegada saiu da faixa. */
  outOfRange: number;
  refusals: number;
  /** Doses recusadas por item (tela nova); as recusas soltas têm outra unidade e só entram na contagem. */
  refused: number;
  items: string | null;
  invoice: string | null;
  mismatch: boolean;
}
export function totalsOf(values: ReceiptValues, ctx: Context): Totals {
  const rows = values.items.map((item) => {
    const product = ctx.products.find((p) => p.id === item.productId);
    const t = values.arrivalTemperatureC;
    const back = allRefused(item, product, ctx);
    return {
      doses: acceptedOf(item, product, ctx),
      refused: refusedOf(item, ctx) ?? 0,
      held: factorOf(item, product) && !back ? item.lots.reduce((n, l) => n + (l.held ? (l.doses ?? 0) : 0), 0) : 0,
      out: !!product && t !== null && (t < product.storageMinC || t > product.storageMaxC),
    };
  });
  const cents = [...values.items, ...values.consumables].map((l) => costCents(l.costs as ItemValue["costs"]));
  const sum = cents.every((c) => c !== null && c >= 0n) ? cents.reduce<bigint>((n, c) => n + c!, 0n) : null;
  const invoice = brazilianMoneySchema().safeParse(values.invoice.total);
  const diff = sum !== null && invoice.success ? sum - C.moneyToCents(invoice.data) : null;
  const tolerance = C.INVOICE_TOTAL_TOLERANCE_CENTS;
  return {
    doses: rows.reduce((n, r) => n + (r.doses ?? 0), 0),
    unknown: rows.filter((r) => r.doses === null).length,
    held: rows.reduce((n, r) => n + (r.out ? 0 : r.held), 0),
    outOfRange: rows.reduce((n, r) => n + (r.out ? (r.doses ?? 0) : 0), 0),
    refusals:
      values.refusals.length +
      values.consumables.filter((c) => c.refused).length +
      rows.filter((r) => r.refused > 0).length,
    refused: rows.reduce((n, r) => n + r.refused, 0),
    items: sum === null ? null : C.centsToMoney(sum),
    invoice: invoice.success ? invoice.data : null,
    mismatch: diff !== null && (diff > tolerance || (!values.refusals.length && diff < -tolerance)),
  };
}
/** Sem pedido, ou com bonificação: a entrada pede a justificativa (decisões 10 e 16). */
export function reasonNeeded(values: ReceiptValues, ctx?: Context): "order" | "bonus" | null {
  // O item que voltou inteiro não entra: não precisa de pedido nem de justificativa.
  const entering = values.items.filter(
    (i) =>
      !ctx ||
      !allRefused(
        i,
        ctx.products.find((p) => p.id === i.productId),
        ctx,
      ),
  );
  if (entering.some((i) => !i.isBonus && !i.orderItemId)) return "order";
  return [...entering, ...values.consumables].some((i) => i.isBonus) ? "bonus" : null;
}

/** Tudo o que impede a entrada, na ordem das etapas; cada um leva ao campo que resolve. */
export function impedimentsOf(values: ReceiptValues, lines: Line[], ctx: Context, doc: DocumentContext): Impediment[] {
  const out = noteImpediments(values, doc);
  const add = (field: string, message: string) => out.push({ key: field, message, target: targetOf(field) });
  if (!lines.length) add("items", "Inclua ao menos um item.");
  for (const [n, what] of [
    [values.items.length, "vacinas"],
    [values.consumables.length, "insumos"],
  ] as const)
    if (n > C.MAX_RECEIPT_LINES)
      out.push({
        key: `items.${what}`,
        message: `Uma entrada aceita até ${String(C.MAX_RECEIPT_LINES)} ${what}, e a nota tem ${String(n)}.`,
        target: targetOf("items"),
      });
  for (const line of lines)
    if (line.pendencies.length) {
      const [first, ...rest] = line.pendencies;
      out.push({
        key: line.key,
        message: `Item ${String(line.number)}: ${first!.message}${rest.length ? ` (e mais ${String(rest.length)})` : ""}`,
        target: targetOf(first!.field),
      });
    } else if (!line.conferred)
      out.push({
        key: line.key,
        message: `Item ${String(line.number)}: identificado, falta conferir com a caixa.`,
        target: { step: "itens", line: { kind: line.kind, index: line.index }, field: "" },
      });
  values.refusals.forEach((r, i) => {
    const missing = !r.productId
      ? "productId"
      : !r.commercialUnit
        ? "commercialUnit"
        : !r.quantity
          ? "quantity"
          : !r.reason
            ? "reason"
            : null;
    if (missing) add(`refusals.${String(i)}.${missing}`, `Complete a recusa ${String(i + 1)}.`);
  });
  const totals = totalsOf(values, ctx);
  if (totals.mismatch)
    add("invoice.total", `Os itens somam ${formatMoney(totals.items!)} e a nota, ${formatMoney(totals.invoice!)}.`);
  if (values.items.length && !C.TemperatureSchema.safeParse(values.arrivalTemperatureC).success)
    add("arrivalTemperatureC", "Informe a temperatura de chegada.");
  const reason = reasonNeeded(values, ctx);
  const written = values.withoutOrderReason.trim().length;
  if (reason && written < 3)
    add(
      "withoutOrderReason",
      reason === "order" ? "Justifique o recebimento sem pedido." : "Justifique a bonificação ou doação.",
    );
  else if (reason && written > MAX_REASON)
    add("withoutOrderReason", `Resuma a justificativa em até ${String(MAX_REASON)} letras.`);
  return out;
}
