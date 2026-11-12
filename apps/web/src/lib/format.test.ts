import { describe, it, expect } from "vitest";
import {
  formatBRL,
  formatCountdown,
  formatDate,
  formatDateTimeIn,
  formatNumber,
  initials,
  maskCPF,
  maskPhone,
} from "./format";
describe("Formatação pt-BR", () => {
  it("formata reais e números", () => {
    expect(formatBRL(1234.5)).toBe("R$\u00a01.234,50");
    expect(formatNumber(1234)).toBe("1.234");
  });
  it("preserva a data de calendário e trata datas inválidas", () => {
    expect(formatDate("2026-11-06")).toBe("06/11/2026");
    expect(formatDate("inválida")).toBe("—");
  });
  it("formata data e hora no fuso informado (o mesmo no servidor e no navegador)", () => {
    expect(formatDateTimeIn("2026-11-11T23:40:00Z", "America/Maceio")).toBe("11/11/2026, 20:40");
    expect(formatDateTimeIn("2026-11-11T23:40:00Z", "America/Manaus")).toBe("11/11/2026, 19:40");
    expect(formatDateTimeIn("inválida", "America/Maceio")).toBe("—");
  });
  it("formata a contagem regressiva em minutos e segundos", () => {
    expect(formatCountdown(788)).toBe("13 min 08 s");
    expect(formatCountdown(45)).toBe("45 s");
    expect(formatCountdown(-3)).toBe("0 s");
  });
  it("monta as iniciais do avatar a partir do nome da sessão", () => {
    expect(initials("Luis Thiago Leão Amorim")).toBe("LA");
    expect(initials("  ítalo   souza ")).toBe("ÍS");
    expect(initials("Marina")).toBe("MA");
    expect(initials("")).toBe("?");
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
