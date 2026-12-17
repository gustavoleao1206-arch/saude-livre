import { expect, it } from "vitest";
import type * as C from "@sl/contracts";
import {
  appointmentRows,
  asCart,
  available,
  catalogSearch,
  immediateIssues,
  itemIssues,
  itemKey,
  matchingRights,
  newRow,
  quote,
  type Stock,
} from "@/features/sales/quick-sale-model";
import { cid } from "./fixtures";

const unitId = cid(101);
const person = { name: "Paciente sintético", personId: cid(102) };
const vaccine: C.SaleCurrentPrice = {
  itemKind: "vaccine",
  itemName: "Hepatite A",
  itemId: cid(103),
  source: "unit",
  price: "100.05",
  validFrom: "2026-12-01T00:00:00Z",
  unitPriceOlderThanNetwork: false,
};
const service: C.SaleCurrentPrice = { ...vaccine, itemKind: "service", itemName: "Atendimento", itemId: cid(104) };
const pack: C.SaleCurrentPrice = { ...vaccine, itemKind: "package", itemName: "Pacote de teste", itemId: cid(105) };
const stock: Stock = {
  vaccineId: vaccine.itemId,
  vaccineName: "Hepatite A",
  available: 4,
  physical: 12,
  pending: 1,
  expired: 1,
  blocked: 1,
  quarantine: 1,
  recalled: 1,
  inTransit: 2,
  promised: 3,
  reserved: 3,
  ownReserved: 1,
  products: [{ id: cid(112), name: "Apresentação infantil", gtin: "7891000315507", available: 4 }],
};
function context(overrides: Partial<Stock> = {}): C.SaleContext {
  return {
    unitId,
    appointments: [],
    drafts: [],
    entitlements: [],
    truncated: false,
    vaccines: [{ ...stock, ...overrides }],
  };
}
function complete() {
  return { ...asCart(), payer: person, rows: [newRow(vaccine, "a", person), newRow(service, "b", person)] };
}
it("arredonda centavos por item, desconta sobre o líquido e fecha o rateio exatamente", () => {
  const cart = complete();
  cart.rows[0]!.discount = { kind: "percent", value: "10" };
  cart.discount = { kind: "amount", value: "1,01" };
  const value = quote(cart, [service, vaccine], "10.00", unitId);
  expect(value.totals).toMatchObject({
    gross: "200.10",
    discount: "11.02",
    total: "189.08",
    lines: ["89.56", "99.52"],
    approval: false,
  });
  expect(value.input?.items[0]).toMatchObject({
    beneficiaryPersonId: person.personId,
    intent: "scheduled",
    discount: { kind: "percent", value: "10.00" },
  });
  expect(value.input?.items[1]).toMatchObject({ beneficiaryPersonId: null, intent: null });
  expect(value.input?.items[1]).not.toHaveProperty("price");
});
it("não usa percentual arredondado para aprovar e exige segunda pessoa na cortesia", () => {
  const cart = complete();
  cart.rows.pop();
  const prices = [{ ...vaccine, price: "10000.00" }];
  cart.discount = { kind: "amount", value: "1.000,49" };
  expect(quote(cart, prices, "10.00", unitId).totals).toMatchObject({ approval: true, effective: "10.00" });
  cart.discount = { kind: "percent", value: "100" };
  expect(quote(cart, prices, "100.00", unitId).totals).toMatchObject({ approval: true, total: "0.00" });
});
it("impede valor fictício, quantidade inválida, desconto excessivo e ausência de beneficiário", () => {
  const cart = complete();
  expect(quote(cart, [service], "0.00", unitId).totals).toBeUndefined();
  for (const quantity of ["0", "1.5", "51", "", "1e1"]) {
    cart.rows[0]!.quantity = quantity;
    expect(quote(cart, [service, vaccine], "0.00", unitId).input).toBeUndefined();
  }
  cart.rows[0]!.quantity = "1";
  cart.rows[0]!.beneficiary = null;
  expect(quote(cart, [service, vaccine], "0.00", unitId).input).toBeUndefined();
  cart.rows[0]!.beneficiary = person;
  for (const value of ["100,01", "-5", "3.14"]) {
    cart.discount = { value, kind: "percent" };
    expect(quote(cart, [service, vaccine], "0.00", unitId).input).toBeUndefined();
  }
  cart.discount = { value: "200,11", kind: "amount" };
  expect(quote(cart, [service, vaccine], "0.00", unitId).input).toBeUndefined();
});
it("o contrato admite vacina sem beneficiário, mas proíbe pacote e pagador individual", () => {
  const cart = { ...complete(), contractId: cid(106), customerKind: "company" as const };
  const prices = [service, vaccine, pack];
  expect(quote(cart, prices, "0.00", unitId).input).toBeUndefined();
  const company = { ...cart, payer: null };
  company.rows[0]!.beneficiary = null;
  expect(quote(company, prices, "0.00", unitId).input?.contractId).toBe(cart.contractId);
  company.rows.push(newRow(pack, "c", person));
  expect(quote(company, prices, "0.00", unitId).input).toBeUndefined();
});
it("considera a reserva do próprio paciente uma vez e partilha o saldo livre entre dependentes", () => {
  const p2 = { ...person, personId: cid(120) };
  const rows = [person, person, p2].map((p, i) => ({ ...newRow(vaccine, String(i), p), intent: "immediate" as const }));
  const stockByPerson = new Map([
    [person.personId, context()],
    [p2.personId, context({ ownReserved: 0 })],
  ]);
  expect(available(stock)).toBe(2);
  expect([...immediateIssues(rows, stockByPerson).keys()]).toEqual(["2"]);
  expect(immediateIssues(rows, new Map()).size).toBe(3);
  expect(immediateIssues(rows.slice(0, 2), stockByPerson).size).toBe(0);
  expect(available({ ...stock, available: 0 })).toBe(1);
});
it("aceita nome sem acentos, apresentação e GTIN exato, recusa leitura ambígua", () => {
  const prices = [vaccine, pack, service];
  for (const query of ["hepatite infantil", "apresentacao", "7891000315507", "(01)07891000315507"]) {
    const found = catalogSearch(prices, [stock], query, false);
    expect(found.results.map((r) => itemKey(r.item))).toEqual([itemKey(vaccine)]);
  }
  expect(catalogSearch(prices, [stock], "7891000315508", false).issue).toBeDefined();
  expect(
    catalogSearch(prices, [{ ...stock, products: [...stock.products, ...stock.products] }], "7891000315507", false)
      .issue,
  ).toBeDefined();
  expect(catalogSearch(prices, [stock], "pacote", true).results).toHaveLength(0);
});
it("traz somente itens abertos sem direito, revalida pessoa, unidade, dia e vínculo", () => {
  const day = "2026-12-17";
  const item = { id: cid(200), toSell: true, status: "open", vaccine: { id: vaccine.itemId, name: vaccine.itemName } };
  const a = {
    id: cid(201),
    startsAt: "2026-12-17T13:00:00Z",
    patient: { id: person.personId },
    unitId,
    date: day,
    status: "arrived",
    items: [
      item,
      { ...item, status: "applied" },
      { ...item, status: "released" },
      { ...item, entitlementId: cid(320) },
      { ...item, package: { packageId: cid(321) } },
    ],
  } as unknown as C.AppointmentDetail;
  const c = context();
  c.appointments = [
    { id: a.id, startsAt: a.startsAt, status: "arrived", itemIds: [item.id], vaccineIds: [vaccine.itemId] },
  ];
  const rows = appointmentRows(a, c, person, day);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ intent: "immediate", sourceAppointmentItemId: item.id, quantity: "1" });
  expect(quote({ ...complete(), rows }, [vaccine], "0.00", unitId).input?.items[0]?.sourceAppointmentItemId).toBe(
    item.id,
  );
  expect(
    appointmentRows(
      { ...a, date: "2026-12-18", status: "scheduled" },
      { ...c, appointments: [{ ...c.appointments[0]!, status: "scheduled" }] },
      person,
      day,
    )[0]!.intent,
  ).toBe("scheduled");
  expect(appointmentRows({ ...a, unitId: cid(121) }, c, person, day)).toEqual([]);
  expect(appointmentRows({ ...a, status: "cancelled" }, c, person, day)).toEqual([]);
  expect(appointmentRows(a, { ...c, appointments: [] }, person, day)).toEqual([]);
  expect(appointmentRows(a, { ...c, appointments: [{ ...c.appointments[0]!, itemIds: [] }] }, person, day)).toEqual([]);
  expect(appointmentRows(a, c, { ...person, personId: cid(122) }, day)).toEqual([]);
  expect(appointmentRows(a, c, person, "2026-12-18")).toEqual([]);
  expect(appointmentRows(a, { ...c, truncated: true }, person, day)).toEqual([]);
  c.entitlements = [
    { status: "pending", vaccineId: vaccine.itemId, package: { packageId: pack.itemId } },
  ] as C.SaleContext["entitlements"];
  expect(matchingRights(pack, c)).toHaveLength(1);
  expect(appointmentRows(a, c, person, day)).toEqual([]);
  const contexts = new Map([[person.personId, c]]);
  const planned = newRow(vaccine, "future", person);
  const linked = { ...planned, sourceAppointmentItemId: item.id, key: "linked" };
  expect([...itemIssues([...rows, planned, linked, newRow(pack, "pack", person)], contexts).keys()]).toEqual([
    item.id,
    "linked",
    "pack",
  ]);
  expect(itemIssues([planned], contexts).size).toBe(0);
});
