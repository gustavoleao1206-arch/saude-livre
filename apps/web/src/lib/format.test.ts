import { describe, it, expect } from "vitest";
import { formatBRL, formatDate, formatNumber, maskCPF, maskPhone } from "./format";
describe("Formatação pt-BR", () => {
  it("formata reais e números", () => {
    expect(formatBRL(1234.5)).toBe("R$\u00a01.234,50");
    expect(formatNumber(1234)).toBe("1.234");
  });
  it("preserva a data de calendário e trata datas inválidas", () => {
    expect(formatDate("2026-11-06")).toBe("06/11/2026");
    expect(formatDate("inválida")).toBe("—");
  });
  it("oculta início e dígitos verificadores do CPF", () => {
    expect(maskCPF("12345678909")).toBe("***.456.789-**");
    expect(maskCPF("123.456.789-09")).toBe("***.456.789-**");
    expect(maskCPF("12")).toBe("***.***.***-**");
  });
  it("aplica a máscara do telefone", () => {
    expect(maskPhone("82912345678")).toBe("(82) 91234-5678");
    expect(maskPhone("8232345678")).toBe("(82) 3234-5678");
  });
});
