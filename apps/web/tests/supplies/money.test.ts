import { describe, expect, it } from "vitest";
import { centsToMoney, lineTotalCents } from "@sl/contracts";
import { formatMoney, parseBrazilianMoney } from "@/features/purchases/money";
describe("dinheiro sem ponto flutuante", () => {
  it.each([
    ["1.234,50", "1234.50"],
    ["1234,5", "1234.50"],
    ["0,10", "0.10"],
    ["000,20", "0.20"],
  ])("converte %s", (input, output) => expect(parseBrazilianMoney(input!)).toBe(output));
  it.each(["1.23,50", "1,234.50", "-1", "1e3", "", "0,001", "1000000000000,00"])("recusa %s", (input) =>
    expect(() => parseBrazilianMoney(input)).toThrow(),
  );
  it("conserva quatro casas e arredonda por linha", () => {
    expect(parseBrazilianMoney("0,1234", 4)).toBe("0.1234");
    expect(formatMoney(centsToMoney(lineTotalCents(1, "0.1250")))).toBe("R$ 0,13");
    expect(formatMoney("1234.1234", 4)).toBe("R$ 1.234,1234");
  });
  it("soma 0.10 + 0.20 = 0.30", () =>
    expect(centsToMoney(lineTotalCents(1, "0.10") + lineTotalCents(1, "0.20"))).toBe("0.30"));
  it("preserva valor máximo sem conversão para Number", () =>
    expect(formatMoney("999999999999.99")).toBe("R$ 999.999.999.999,99"));
});

it.each([
  ["0.00", "R$ 0,00"],
  ["-12.34", "-R$ 12,34"],
  ["-0.01", "-R$ 0,01"],
])("formata %s diretamente", (value, expected) => expect(formatMoney(value!)).toBe(expected));
it.each(["0.005", "texto", "1e3", "1,00", "", "--1", " 1.00 "])("não arredonda nem aceita texto inválido %s", (value) =>
  expect(() => formatMoney(value)).toThrow("Valor monetário inválido"),
);
