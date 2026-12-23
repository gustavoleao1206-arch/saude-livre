// As regras da tela nova do recebimento (ADR-0070), com os números dos testes de aceite do proprietário. Dados fictícios.
import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { entryOf, formPath } from "@/features/stock/receiving/entry";
import {
  blankItem,
  blankLot,
  blankReceipt,
  itemFromNote,
  redistribute,
  valuesFromNote,
  type ItemValue,
} from "@/features/stock/receiving/form";
import { itemPendencies, itemSignature, linesOf, totalsOf, type Context } from "@/features/stock/receiving/model";
import {
  boxDifferences,
  boxDiffers,
  conversionText,
  costOf,
  inFilter,
  lotsFromBox,
  matchesSearch,
  notedLot,
  ordersFor,
  originOf,
  possibleDuplicates,
  resolvedExpiry,
  searchCatalog,
  situationOf,
} from "@/features/stock/receiving/bench/rules";
import { readNfeXml } from "@/lib/nfe/read-nfe-xml";
import { getSuppliesStore, resetSuppliesStore } from "@/mocks/supplies/store";
import { NOTE_UNIT, noteXml, type NoteItem } from "../support/receipt-note";
import { addProduct, ALFA_GTIN, alfa, beta } from "../support/receiving-massa";
import { admin, unitId } from "./fixtures";

beforeEach(resetSuppliesStore);
const products = () => getSuppliesStore(admin()).products.filter((p) => p.status === "active");
const read = (items: readonly NoteItem[]) => readNfeXml(noteXml({ number: 7400, items }));
const context = (source: C.NfeDraft | null = null): Context => ({
  source,
  products: products(),
  consumables: [],
  orders: [],
  today: "2026-12-21",
  byItem: true,
});
const item = (change: Partial<ItemValue>): ItemValue => ({ ...structuredClone(blankItem), ...change });
/** Os valores como a tela guarda, com vírgula ("510,00"). */
const costs = (change: Partial<ItemValue["costs"]>): ItemValue["costs"] => ({ ...blankItem.costs, ...change });
const reais = (ticks: bigint | null) => (ticks === null ? null : C.ticksToUnitPrice(ticks));

describe("05 · conversão em doses", () => {
  it("20 e 21 caixas só somam 41 doses quando o cadastro diz 1 dose por caixa", () => {
    const one = addProduct(admin(), 5001, { tradeName: "Um por caixa" });
    const ten = addProduct(admin(), 5002, { tradeName: "Dez por caixa", vialsPerPack: 10 });
    const doses = (p: C.VaccineProduct, quantity: number) =>
      conversionText(item({ productId: p.id, commercialUnit: "pack", quantity }), p).total;
    expect(doses(one, 20)! + doses(one, 21)!).toBe(41);
    expect(doses(ten, 20)! + doses(ten, 21)!).toBe(410);
  });
  it("2 caixas com 5 frascos de 10 doses são 100 doses, e um documento já em doses não multiplica de novo", () => {
    const p = addProduct(admin(), 5001, {
      tradeName: "Multidose",
      dosesPerVial: 10,
      vialsPerPack: 5,
      openVialHours: 6,
    });
    expect(conversionText(item({ productId: p.id, commercialUnit: "pack", quantity: 2 }), p)).toEqual({
      total: 100,
      text: "2 embalagens × 50 doses por embalagem = 100 doses",
    });
    expect(conversionText(item({ productId: p.id, commercialUnit: "vial", quantity: 10 }), p).total).toBe(100);
    expect(conversionText(item({ productId: p.id, commercialUnit: "dose", quantity: 100 }), p)).toEqual({
      total: 100,
      text: "100 doses na nota",
    });
  });
  it("sem o fator, fica pendente: o volume, o nome e a sigla CX não viram doses", () => {
    const note = read([beta]);
    const [line] = note.items;
    const it_ = itemFromNote(line!, products(), true);
    expect(conversionText(it_, undefined)).toEqual({
      total: null,
      text: "Doses a calcular: falta identificar a vacina.",
    });
    expect(it_.lots[0]!.doses).toBeNull();
    expect(conversionText(item({ quantity: 3 }), undefined).text).toBe(
      "Doses a calcular: falta identificar a vacina e dizer se é embalagem, frasco ou dose.",
    );
  });
  it("corrigir o número do único lote não perde as doses quando a vacina é identificada", () => {
    const p = addProduct(admin(), 5001, { tradeName: "Marcabeta" });
    const [line] = read([beta]).items;
    const before = itemFromNote(line!, products(), true);
    before.lots[0]!.lotNumber = "CORRIGIDO";
    const after = { ...before, productId: p.id };
    expect(redistribute(before, after, line, products())[0]).toMatchObject({ lotNumber: "CORRIGIDO", doses: 21 });
  });
});

describe("06 · lotes, retenção e recusa", () => {
  const twenty = () => {
    const p = addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    const lot = (lotNumber: string, doses: number, held = false) => ({
      ...structuredClone(blankLot),
      lotNumber,
      expiresOn: "2031-03-31",
      doses,
      held,
      holdReason: held ? "Embalagem amassada" : "",
    });
    return {
      p,
      it: item({
        productId: p.id,
        identifiedBy: "gtin",
        commercialUnit: "pack",
        quantity: 20,
        costs: costs({ product: "1.000,00" }),
        refused: true,
        refusedDoses: 2,
        refusalReason: "damaged",
        lots: [lot("LA1", 12), lot("LA2", 6, true)],
      }),
    };
  };
  it("12 disponíveis, 6 retidas e 2 recusadas fecham as 20 da nota", () => {
    const { it } = twenty();
    const values = { ...blankReceipt(unitId, NOTE_UNIT), items: [it] };
    expect(itemPendencies(it, 0, context())).toEqual([]);
    expect(totalsOf(values, context())).toMatchObject({ doses: 18, held: 6, refused: 2 });
    const [sent] = entryOf(values, context()).items;
    expect(sent).toMatchObject({ quantity: 20, refusal: { doses: 2, reason: "damaged", note: null } });
    expect(sent!.lots).toHaveLength(2);
  });
  it("a soma que não fecha é pendência no campo, e a recusa total sai sem lote, pedido nem saldo", () => {
    const { it } = twenty();
    expect(itemPendencies({ ...it, refusedDoses: 1 }, 0, context()).map((p) => p.code)).toEqual(["doses"]);
    const all = { ...it, refusedDoses: 20, orderItemId: "x" };
    const values = { ...blankReceipt(unitId, NOTE_UNIT), items: [all] };
    expect(itemPendencies(all, 0, context())).toEqual([]);
    expect(totalsOf(values, context())).toMatchObject({ doses: 0, held: 0, refused: 20 });
    expect(entryOf(values, context()).items[0]).toMatchObject({ lots: [], orderItemId: null, refusal: { doses: 20 } });
  });
  it("mudou algo do item conferido, a conferência não vale mais", () => {
    const { p, it } = twenty();
    const signed = itemSignature(it, p);
    expect(itemSignature(structuredClone(it), p)).toBe(signed);
    expect(itemSignature({ ...it, quantity: 19 }, p)).not.toBe(signed);
    expect(itemSignature({ ...it, refusedDoses: 3 }, p)).not.toBe(signed);
    // O fator mudou no catálogo: também pede nova conferência.
    expect(itemSignature(it, { ...p, vialsPerPack: 2 })).not.toBe(signed);
  });
  it("o erro da API sobre a recusa cai no campo da tela", () => {
    expect(formPath("items.2.refusal.doses")).toBe("items.2.refusedDoses");
    expect(formPath("items.2.refusal.reason")).toBe("items.2.refusalReason");
    expect(formPath("items.2.lots.0.doses")).toBe("items.2.lots.0.doses");
  });
});

describe("07 · custo", () => {
  const priced = (change: Partial<ItemValue>) => {
    const p = addProduct(admin(), 5001, { tradeName: "Cinquenta", vialsPerPack: 5 });
    return costOf(item({ productId: p.id, commercialUnit: "pack", quantity: 10, ...change }), p, { byItem: true });
  };
  it("R$ 510,00 por 50 doses aceitas são R$ 10,20 por dose e R$ 51,00 por embalagem", () => {
    const cost = priced({ costs: costs({ product: "510,00" }) });
    expect([reais(cost.perDose), reais(cost.perPack), cost.why]).toEqual(["10.2000", "51.0000", null]);
  });
  it("frete e desconto entram uma vez; a recusa leva a parte dela, sem perder centavo", () => {
    const parts = costs({ product: "500,00", freight: "20,00", discount: "10,00" });
    expect(reais(priced({ costs: parts }).perDose)).toBe("10.2000");
    const cost = priced({ costs: costs({ product: "100,01" }), refused: true, refusedDoses: 25 });
    // Metade de R$ 100,01 não dá em centavos inteiros: fica R$ 50,01 no que entrou ou no que voltou, nunca nos dois.
    expect([cost.line, cost.entering]).toEqual([10001n, 25]);
    expect([5000n, 5001n]).toContain(cost.accepted);
  });
  it("bonificação entra com custo zero, e sem dose aceita diz por que não há custo", () => {
    expect(reais(priced({ costs: costs({ product: "510,00" }), isBonus: true }).perDose)).toBe("0.0000");
    const none = priced({ costs: costs({ product: "510,00" }), refused: true, refusedDoses: 50 });
    expect([none.perDose, none.why]).toEqual([null, "Tudo foi recusado: nenhuma dose entra, e não há custo por dose."]);
    expect(priced({ quantity: null }).why).toMatch(/quando a quantidade em doses estiver definida/);
    expect(priced({ costs: costs({ product: "10,00", discount: "11,00" }) }).why).toMatch(/desconto passa/);
  });
  it("sugere o pedido mais antigo em que as doses cabem, só da mesma apresentação", () => {
    const order = (n: number, productId: string, pendingDoses: number) =>
      ({ itemId: `i${String(n)}`, orderNumber: n, productId, pendingDoses }) as C.StockReceiptOrderItemOption;
    const orders = [order(12, "a", 50), order(9, "a", 10), order(8, "b", 90), order(7, "a", 0)];
    const found = ordersFor({ productId: "a", isBonus: false }, 20, orders);
    expect(found.options.map((o) => o.orderNumber)).toEqual([9, 12]);
    expect(found.suggested?.orderNumber).toBe(12);
    expect(ordersFor({ productId: "a", isBonus: true }, 20, orders)).toEqual({ options: [], suggested: null });
  });
});

describe("04 · a caixa lida", () => {
  const box = (change: object) => ({ gtin: null, lotNumber: null, expiresOn: null, ...change });
  it("só difere o que os dois lados informam", () => {
    const p = addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    const [line] = read([alfa]).items;
    const it_ = { ...itemFromNote(line!, products(), true), productId: p.id };
    const differs = (change: object) => boxDifferences(box(change), it_, line, products());
    expect(boxDiffers(differs({ gtin: `0${ALFA_GTIN}`, lotNumber: "la1", expiresOn: "2031-03-31" }))).toBe(false);
    expect(differs({ gtin: "07890000000017" }).gtin).toBe(true);
    expect(differs({ lotNumber: "OUTRO" })).toEqual({ gtin: false, lot: true, expiry: false });
    expect(differs({ lotNumber: "LA1", expiresOn: "2031-01-31" })).toEqual({ gtin: false, lot: false, expiry: true });
  });
  it("vale o da caixa: corrige a validade do lote igual ou inclui outro, sem mexer nas doses", () => {
    const lots = [{ ...structuredClone(blankLot), lotNumber: "LA1", expiresOn: "2031-03-31", doses: 20 }];
    const reading = { gtin: null, lotNumber: "LA1", expiresOn: "2031-01-31", decision: "pending" as const };
    expect(lotsFromBox(lots, reading)).toMatchObject([{ lotNumber: "LA1", expiresOn: "2031-01-31", doses: 20 }]);
    expect(lotsFromBox(lots, { ...reading, lotNumber: "LA2" })).toMatchObject([
      { lotNumber: "LA1", doses: 20 },
      { lotNumber: "LA2", expiresOn: "2031-01-31", doses: null },
    ]);
  });
});

describe("lista, busca e origem", () => {
  it("cada filtro mostra o que diz, e a busca acha por lote, código do fornecedor e GTIN", () => {
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    const note = read([alfa, beta]);
    const ctx = context(note);
    const values = valuesFromNote(blankReceipt(unitId, NOTE_UNIT), note, products(), true);
    const lines = linesOf(values, ctx);
    const rows = lines.map((line) => ({ line, item: values.items[line.index] }));
    expect(lines.map(situationOf)).toEqual(["identified", "identify"]);
    const shown = (f: Parameters<typeof inFilter>[0]) => rows.filter((r) => inFilter(f, r)).map((r) => r.line.number);
    expect([shown("all"), shown("identify"), shown("conferred"), shown("held")]).toEqual([[1, 2], [2], [], []]);
    values.items[0]!.lots[0]!.held = true;
    expect(shown("held")).toEqual([1]);
    const found = (text: string) =>
      rows.filter((r) => matchesSearch(text, r.line, r.item, undefined)).map((r) => r.line.number);
    expect([found("lb1"), found("900001"), found(ALFA_GTIN), found("marcabeta"), found("nada")]).toEqual([
      [2],
      [1],
      [1],
      [2],
      [],
    ]);
  });
  it("a origem separa o que é da nota, o que foi ajustado e o que foi limpo de propósito", () => {
    expect([originOf("20", "20"), originOf("20", "19"), originOf("20", null), originOf(null, "3")]).toEqual([
      "note",
      "adjusted",
      "cleared",
      "typed",
    ]);
    const [line] = read([alfa]).items;
    const it_ = itemFromNote(line!, products(), true);
    it_.lots[0]!.lotNumber = "OUTRO";
    expect(notedLot(it_, line, 0)?.lotNumber).toBe("LA1");
    expect([resolvedExpiry("02/2028"), resolvedExpiry("2028-02-10"), resolvedExpiry("99")]).toEqual([
      "2028-02-29",
      null,
      null,
    ]);
  });
  it("a busca no catálogo pede todas as palavras, e o cadastro mostra os parecidos com o motivo", () => {
    const adult = addProduct(admin(), 5001, { tradeName: "Marcabeta Adulto", gtin: ALFA_GTIN });
    addProduct(admin(), 5002, { tradeName: "Marcabeta Pediátrica" });
    expect(searchCatalog("marcabeta", products())).toHaveLength(2);
    expect(searchCatalog("marcabeta pediatrica", products()).map((p) => p.tradeName)).toEqual(["Marcabeta Pediátrica"]);
    expect(searchCatalog(ALFA_GTIN, products()).map((p) => p.id)).toEqual([adult.id]);
    expect(
      possibleDuplicates({ vaccineId: adult.vaccineId, tradeName: "Marcabeta", gtin: ALFA_GTIN }, products()).map(
        (d) => d.why,
      ),
    ).toEqual(["mesmo GTIN", "mesmo nome nesta vacina"]);
    expect(possibleDuplicates({ vaccineId: "outra", tradeName: "Marcabeta" }, products())).toEqual([]);
  });
});
