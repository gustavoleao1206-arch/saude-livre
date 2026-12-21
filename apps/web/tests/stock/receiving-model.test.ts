import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import {
  blankLot,
  blankReceipt,
  draftForm,
  itemFromNote,
  maskMoney,
  moneyFromNote,
  redistribute,
  valuesFromDraft,
  valuesFromNote,
  type ItemValue,
  type ReceiptValues,
} from "@/features/stock/receiving/form";
import { applyMatch, matchRequest, relocate } from "@/features/stock/receiving/match";
import { blankConsumable } from "@/features/stock/receipt-consumables";
import {
  consumablePendencies,
  groupPendencies,
  impedimentsOf,
  isoExpiry,
  itemPendencies,
  linesOf,
  nextPending,
  noteLotsDiffer,
  progressOf,
  targetOf,
  totalsOf,
  type Context,
  type DocumentContext,
} from "@/features/stock/receiving/model";
import { readNfeXml } from "@/lib/nfe/read-nfe-xml";
import { getSuppliesStore, resetSuppliesStore, supplyId } from "@/mocks/supplies/store";
import { admin, unitId } from "./fixtures";
import { NOTE_UNIT, noteXml, sevenItems, type NoteItem } from "../support/receipt-note";

beforeEach(resetSuppliesStore);
const products = () => getSuppliesStore(admin()).products.filter((p) => p.status === "active");
const consumables = () => getSuppliesStore(admin()).consumables;
const read = (items: readonly NoteItem[]) => readNfeXml(noteXml({ number: 7001, items }));
const context = (source: C.NfeDraft | null, orders: C.StockReceiptOrderItemOption[] = []): Context => ({
  source,
  products: products(),
  consumables: consumables(),
  orders,
  today: "2026-12-21",
});
const open = (note: C.NfeDraft) => valuesFromNote(blankReceipt(unitId, NOTE_UNIT), note, products(), true);
const ready: DocumentContext = {
  supplier: { status: "ready", id: supplyId(201), name: "Fornecedor" },
  branchPurchase: false,
  unitCnpj: NOTE_UNIT,
};
const codes = (item: ItemValue, ctx: Context) => itemPendencies(item, 0, ctx).map((p) => p.code);

describe("dinheiro", () => {
  it("a máscara põe a vírgula e os pontos sem passar por Number", () => {
    expect(["", "3", "30", "30000", "123456789"].map(maskMoney)).toEqual([
      "0,00",
      "0,03",
      "0,30",
      "300,00",
      "1.234.567,89",
    ]);
    expect(maskMoney("R$ 1.234,56")).toBe("1.234,56");
    expect(maskMoney("99999999999999999")).toBe("999.999.999.999,99");
  });
  it("o valor da nota chega à tela com duas casas", () => {
    expect([moneyFromNote("300"), moneyFromNote("300.5"), moneyFromNote("1234.56")]).toEqual([
      "300,00",
      "300,50",
      "1.234,56",
    ]);
  });
});

describe("unidade da nota", () => {
  it('só preenche a unidade que o texto define: "UN" e "SER" ficam por decidir, sem doses calculadas', () => {
    const note = read(sevenItems);
    const values = open(note);
    expect(values.items.map((i) => i.commercialUnit)).toEqual(["pack", "vial", "", "", "dose", "", "pack"]);
    // Sem a unidade, nenhuma dose aparece, nem a que "parece óbvia".
    expect(values.items[2]!.lots[0]!.doses).toBeNull();
    expect(values.items[3]!.lots[0]!.doses).toBeNull();
    const [line] = linesOf(values, context(note)).filter((l) => l.number === 3);
    expect(line).toMatchObject({ quantity: "10 UN", doses: null });
  });
  it("definida a unidade, as doses acompanham; as que a pessoa digitou ficam", () => {
    const note = read(sevenItems);
    const source = note.items[0]!;
    const before = itemFromNote(source, products(), true);
    expect(before.lots.map((l) => l.doses)).toEqual([10, 10]);
    const typed = { ...before, lots: [{ ...before.lots[0]!, doses: 7 }, before.lots[1]!] };
    expect(redistribute(typed, { ...typed, commercialUnit: "dose" }, source, products()).map((l) => l.doses)).toEqual([
      7, 1,
    ]);
  });
});

describe("pendências", () => {
  it("a nota de sete itens tem duas sem unidade definida, e o agrupamento diz quais", () => {
    const note = read(sevenItems);
    const values = open(note);
    // O insumo da nota vira insumo; as vacinas sem GTIN chegam pelo registro da Anvisa.
    const result: C.StockReceiptMatch = {
      items: note.items.map((i, n) => ({
        productId:
          n === 5 ? null : (products().find((p) => p.anvisaRegistration === i.anvisaCode)?.id ?? supplyId(101)),
        matchedBy: "anvisa",
        commercialUnit: null,
        conflict: false,
        suggestions: [],
        consumable: n === 5 ? { id: supplyId(701), name: "Seringa", unit: "unit", unitsPerPackage: 1 } : null,
      })) as C.StockReceiptMatch["items"],
    };
    const matched = applyMatch(values, note, result, supplyId(201), products());
    const lines = linesOf(matched, context(note));
    expect(lines.map((l) => l.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(lines[5]!.kind).toBe("consumables");
    expect(progressOf(lines)).toEqual({ total: 7, ready: 5, pending: 2 });
    const groups = groupPendencies(lines);
    expect(groups.map((g) => [g.label, g.lines.map((l) => l.number)])).toEqual([["Sem unidade definida", [3, 4]]]);
    expect(lines[0]).toMatchObject({ nextExpiry: "2099-03-31", doses: 20 });
    // Próxima pendência anda na ordem da nota e volta ao começo.
    expect(nextPending(lines)!.number).toBe(3);
    expect(nextPending(lines, lines[2])!.number).toBe(4);
    expect(nextPending(lines, lines[3])!.number).toBe(3);
  });
  it("a soma dos lotes diferente do item aparece, com e sem a conversão definida", () => {
    const [item] = sevenItems;
    const note = read([{ ...item!, quantity: 3 }]);
    expect(noteLotsDiffer(note.items[0])).toEqual({ lots: "2", item: "3" });
    const values = open(note);
    const found = itemPendencies(values.items[0]!, 0, context(note));
    expect(found).toEqual([
      { code: "doses", field: "items.0.lots.0.doses", message: "Os lotes somam 20 doses e o item tem 30 doses." },
    ]);
    const unknown = read([{ ...item!, quantity: 3, unit: "UN" }]);
    expect(itemPendencies(open(unknown).items[0]!, 0, context(unknown)).map((p) => p.message)).toContain(
      "Na nota, os lotes somam 2 e o item tem 3 UN.",
    );
  });
  it("lote vencido, validade curta, lote repetido e retenção sem motivo", () => {
    const base = open(read([sevenItems[0]!])).items[0]!;
    const ctx = context(null);
    const lot = { ...blankLot, lotNumber: "A1", expiresOn: "2099-01-31", doses: 20 };
    expect(codes({ ...base, lots: [lot] }, ctx)).toEqual([]);
    expect(codes({ ...base, lots: [{ ...lot, expiresOn: "2026-12-20" }] }, ctx)).toEqual(["expired"]);
    const short = { ...base, lots: [{ ...lot, expiresOn: "2027-01-10" }] };
    expect(codes(short, ctx)).toEqual(["short"]);
    expect(codes({ ...short, confirmShortExpiry: true }, ctx)).toEqual([]);
    expect(
      codes(
        {
          ...base,
          lots: [
            { ...lot, doses: 10 },
            { ...lot, doses: 10 },
          ],
        },
        ctx,
      ),
    ).toEqual(["lot"]);
    expect(codes({ ...base, lots: [{ ...lot, held: true, holdReason: "" }] }, ctx)).toEqual(["hold"]);
    expect(codes({ ...base, lots: [{ ...lot, manufacturedOn: "2099-02-01" }] }, ctx)).toEqual(["expiry"]);
    expect(isoExpiry("12/2027")).toBe("2027-12-31");
    expect(isoExpiry("31/02/2027")).toBeNull();
  });
  it("o insumo pede o cadastro, a embalagem e a recusa completa", () => {
    const line = {
      ...open(read(sevenItems)).consumables[0],
      consumableId: "",
      quantity: 2,
      unitsPerPackage: 0,
      refused: true,
      refusedQuantity: null,
      refusalReason: "",
      costs: {
        product: "10,00",
        discount: "0,00",
        freight: "0,00",
        insurance: "0,00",
        other: "0,00",
        ipi: "0,00",
        icmsSt: "0,00",
      },
    } as unknown as ReceiptValues["consumables"][number];
    expect(consumablePendencies(line, 2, context(null)).map((p) => [p.code, p.field])).toEqual([
      ["consumable", "consumables.2.consumableId"],
      ["factor", "consumables.2.unitsPerPackage"],
      ["refusal", "consumables.2.refusedQuantity"],
      ["refusal", "consumables.2.refusalReason"],
    ]);
  });
});

describe("procura das apresentações", () => {
  const note = () => read([sevenItems[0]!, sevenItems[2]!]);
  const match = (item: Partial<C.StockReceiptMatch["items"][number]>): C.StockReceiptMatch => ({
    items: [
      { productId: null, matchedBy: null, commercialUnit: null, conflict: false, suggestions: [], consumable: null },
      {
        productId: null,
        matchedBy: null,
        commercialUnit: null,
        conflict: false,
        suggestions: [],
        consumable: null,
        ...item,
      },
    ],
  });
  it("sem fornecedor cadastrado, procura assim mesmo", () => {
    expect(matchRequest(unitId, "", note())).toMatchObject({ unitId, supplierId: null });
    expect(matchRequest(unitId, supplyId(201), note()).supplierId).toBe(supplyId(201));
  });
  it('a unidade da última entrada é só sugestão: "UN" continua por definir, e nenhuma dose aparece', () => {
    const n = note();
    const next = applyMatch(
      open(n),
      n,
      match({ productId: supplyId(103), matchedBy: "supplier_code", commercialUnit: "pack" }),
      supplyId(201),
      products(),
    );
    expect(next.items[1]).toMatchObject({ productId: supplyId(103), commercialUnit: "" });
    expect(next.items[1]!._match).toMatchObject({ commercialUnit: "pack" });
    expect(next.items[1]!.lots[0]!.doses).toBeNull();
  });
  it("o item aberto é achado pelo número da nota quando muda de lista, e o digitado, pela ordem", () => {
    const v = open(note());
    const typed = { ...v.items[0]!, _sourceNumber: undefined };
    const before = { ...v, items: [v.items[0]!, v.items[1]!, typed] };
    const [first, second] = v.items;
    const after = {
      ...before,
      items: [second!, typed],
      consumables: [{ ...blankConsumable, _sourceNumber: first!._sourceNumber }],
    };
    expect(relocate(before, after, { kind: "items", index: 0 })).toEqual({ kind: "consumables", index: 0 });
    expect(relocate(before, after, { kind: "items", index: 1 })).toEqual({ kind: "items", index: 0 });
    expect(relocate(before, after, { kind: "items", index: 2 })).toEqual({ kind: "items", index: 1 });
  });
  it("a nota e a última entrada discordam da unidade: volta a ficar por definir", () => {
    const n = read([sevenItems[0]!]);
    const next = applyMatch(
      open(n),
      n,
      {
        ...match({}),
        items: [{ ...match({}).items[1]!, productId: supplyId(101), matchedBy: "gtin", commercialUnit: "vial" }],
      },
      supplyId(201),
      products(),
    );
    expect(next.items[0]!.commercialUnit).toBe("");
    expect(next.items[0]!.lots.map((l) => l.doses)).toEqual([null, null]);
  });
  it("sugestão pelo nome não escolhe sozinha, e a escolha da pessoa nunca é trocada", () => {
    const n = note();
    const suggestion = { id: supplyId(103), tradeName: "x", manufacturer: "y", vaccineName: "z" };
    const values = open(n);
    expect(applyMatch(values, n, match({ suggestions: [suggestion] }), "", products()).items[1]!.productId).toBe("");
    const chosen = { ...values, items: [values.items[0]!, { ...values.items[1]!, productId: supplyId(104) }] };
    const next = applyMatch(chosen, n, match({ productId: supplyId(103), matchedBy: "gtin" }), "", products());
    expect(next.items[1]!.productId).toBe(supplyId(104));
  });
  it("na retomada com o mesmo fornecedor, nada do que foi conferido muda", () => {
    const n = note();
    const values = { ...open(n), matchedWith: supplyId(201) };
    const next = applyMatch(
      values,
      n,
      match({ productId: supplyId(103), matchedBy: "gtin", commercialUnit: "pack" }),
      supplyId(201),
      products(),
    );
    expect(next.items.map((i) => [i.productId, i.commercialUnit])).toEqual(
      values.items.map((i) => [i.productId, i.commercialUnit]),
    );
  });
});

describe("guardar e continuar", () => {
  it("o que foi guardado volta igual, e a confirmação nunca volta marcada", () => {
    const note = read(sevenItems);
    const values = { ...open(note), confirmation: true, arrivalTemperatureC: 5, withoutOrderReason: "Motivo" };
    values.items[0]!.lots[0] = { ...values.items[0]!.lots[0]!, held: true, holdReason: "Caixa amassada" };
    const form = C.StockReceiptDraftFormSchema.parse(JSON.parse(JSON.stringify(draftForm(values))));
    const back = valuesFromDraft(unitId, form);
    expect(back.confirmation).toBe(false);
    expect(draftForm(back)).toEqual(draftForm(values));
    expect(linesOf(back, context(note))).toEqual(linesOf(values, context(note)));
  });
  it("a nota em branco e o preenchimento pela metade também são guardados", () => {
    const values = blankReceipt(unitId, NOTE_UNIT);
    expect(C.StockReceiptDraftFormSchema.safeParse(draftForm(values)).success).toBe(true);
    values.items = [{ ...open(read([sevenItems[0]!])).items[0]!, quantity: Number.NaN }];
    expect(C.StockReceiptDraftFormSchema.safeParse(draftForm(values)).success).toBe(true);
  });
});

describe("revisão", () => {
  it("cada impedimento leva ao campo que resolve, e um item conta uma vez só", () => {
    const note = read(sevenItems.slice(0, 4));
    const values = open(note);
    const ctx = context(note);
    const out = impedimentsOf(values, linesOf(values, ctx), ctx, ready);
    const item3 = out.filter((i) => i.message.startsWith("Item 3"));
    expect(item3).toHaveLength(1);
    expect(item3[0]!.target).toEqual({
      step: "itens",
      line: { kind: "items", index: 2 },
      field: "items.2.productId",
    });
    expect(out.map((i) => i.target.field)).toContain("arrivalTemperatureC");
    expect(out.map((i) => i.target.field)).toContain("withoutOrderReason");
    expect(targetOf("invoice.accessKey").step).toBe("nota");
    expect(targetOf("refusals.0.reason").step).toBe("itens");
  });
  it.each([
    ["loading", "Aguarde a consulta do fornecedor."],
    ["error", "Não foi possível consultar o fornecedor. Tente de novo."],
    ["missing", "Fornecedor sem cadastro. Cadastre para continuar."],
    ["inactive", "Fornecedor desativado. Reative o cadastro para receber."],
    ["own", "Esta nota é da própria rede. Receba as doses em Transferências."],
  ] as const)("fornecedor %s impede com a causa certa", (status, message) => {
    const note = read([sevenItems[0]!]);
    const values = open(note);
    const ctx = context(note);
    const doc = { ...ready, supplier: { status, error: undefined } } as DocumentContext;
    expect(impedimentsOf(values, linesOf(values, ctx), ctx, doc).map((i) => i.message)).toContain(message);
  });
  it("as doses previstas não incluem os itens sem conversão, e a retenção aparece à parte", () => {
    const note = read(sevenItems);
    const values = open(note);
    values.items[0]!.lots[0]!.held = true;
    const totals = totalsOf(values, context(note));
    expect(totals.doses).toBe(30);
    expect(totals.unknown).toBeGreaterThan(0);
    expect(totals.held).toBe(10);
    // Fora da faixa de temperatura, todas entram bloqueadas, e a mesma dose não conta duas vezes.
    const hot = totalsOf({ ...values, arrivalTemperatureC: 20 }, context(note));
    expect([hot.held, hot.outOfRange]).toEqual([0, 30]);
  });
  it("os itens que não fecham com o total da nota impedem", () => {
    const note = read([sevenItems[0]!]);
    const values = open(note);
    values.invoice.total = "350,00";
    expect(totalsOf(values, context(note)).mismatch).toBe(true);
    values.invoice.total = "300,00";
    expect(totalsOf(values, context(note)).mismatch).toBe(false);
  });
});
