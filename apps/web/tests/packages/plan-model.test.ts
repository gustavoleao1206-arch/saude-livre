import { describe, expect, it } from "vitest";
import { VaccinePackageCreateRequestSchema } from "@sl/contracts";
import {
  ageLabel,
  currency,
  emptyPlan,
  percentLabel,
  planIssues,
  planPayload,
  rearrange,
  simulate,
} from "../../src/features/packages/plan-model";
import { packageFixture, catalogFixture } from "./catalog-fixture";

const original = packageFixture();
const book = catalogFixture(original.id, [original]);
const plan = { ...emptyPlan(original), amount: "900,00" };
const simulateAt = (amount: string) => simulate({ ...plan, amount }, book.vaccines);
describe("Assistente comercial", () => {
  it("preserva zero, extremos abertos e ano e mês", () => {
    expect([ageLabel(""), ageLabel("0"), ageLabel("13")]).toEqual(["Sem limite", "0 meses", "1 ano e 1 mês"]);
    const payload = planPayload({ ...plan, max: "", limited: false });
    expect(VaccinePackageCreateRequestSchema.parse(payload)).toMatchObject({
      ageFromMonths: 0,
      ageToMonths: null,
      usageMonths: null,
    });
    expect(planIssues({ ...plan, min: "8", max: "3" })[0]?.step).toBe(0);
    expect(planIssues({ ...plan, min: "-1" })[0]?.step).toBe(0);
  });
  it("o contrato limita doses, vacinas e repetições", () => {
    expect(planIssues({ ...plan, items: [{ ...plan.items[0]!, count: "11" }] })[0]?.step).toBe(1);
    expect(planIssues({ ...plan, items: plan.items.concat(plan.items) })[0]?.step).toBe(1);
    const many = Array.from({ length: 21 }, (_, i) => ({
      ...plan.items[0]!,
      id: "70000000-0000-4000-8000-" + String(100 + i).padStart(12, "0"),
    }));
    expect(planIssues({ ...plan, items: many.slice(0, 20) })).toEqual([]);
    expect(planIssues({ ...plan, items: many })[0]?.step).toBe(1);
  });
  it("reordena preservando quantidades e intervalos", () => {
    const reordered = rearrange(plan.items, 1, 0);
    expect(reordered.map((i) => i.count)).toEqual(["2", "3"]);
    expect(plan.items.map((i) => i.count)).toEqual(["3", "2"]);
    expect(rearrange(plan.items, -1, 1)).toEqual(plan.items);
  });
  it("reconcilia cinco doses, preço avulso, economia, custo e margem", () => {
    const s = simulateAt("900,00");
    expect(s).toMatchObject({
      doses: 5,
      amount: 90000n,
      cost: 63000n,
      margin: 27000n,
      loose: 100000n,
      difference: 10000n,
      percent: 1000n,
      marginPercent: 3000n,
    });
    expect(s.shares.reduce((a, b) => a + b)).toBe(s.amount);
    expect(percentLabel(s.marginPercent)).toBe("30%");
    expect(simulate({ ...plan, mode: "discount", amount: "10" }, book.vaccines)).toEqual(s);
  });
  it("preserva o centavo e sinal de margem negativa", () => {
    const s = simulateAt("599,99");
    expect(s.shares.reduce((a, b) => a + b)).toBe(59999n);
    expect(currency(s.margin)).toBe("−R$ 30,01");
    expect(percentLabel(s.marginPercent)).toBe("−5%");
    expect(simulateAt("1.001,10").difference).toBe(-110n);
  });
  it("ausência de custo e de preço não produz margem ou economia", () => {
    const s = simulate(
      plan,
      book.vaccines.map((v, i) => (i ? v : { ...v, price: null, cost: null })),
    );
    expect(s).toMatchObject({
      loose: null,
      difference: null,
      cost: null,
      margin: null,
      marginPercent: null,
      shares: [],
    });
    for (const input of ["0", "-1", "0,001", "ABC"]) expect(simulateAt(input).issue).toBeTruthy();
    expect(simulate({ ...plan, mode: "discount", amount: "100" }, book.vaccines).issue).toBeTruthy();
  });
});
