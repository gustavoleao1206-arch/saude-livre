import * as C from "@sl/contracts";
import { describe, expect, it } from "vitest";
import { missingDue } from "../title-payment";
import { cardDayIn, isLate } from "../workspace/reconciliation-cards";
import { parcelOf } from "./matches";

const title = {
  id: "019a0000-0000-7000-8000-000000000001",
  version: 1,
  amount: "150.00",
  dueOn: null as string | null,
  documentNumber: null,
  unitName: "Unidade fictícia",
  description: "Conta fictícia",
  installment: 1,
  installments: 1,
  paymentCode: null as string | null,
};
const parcel = (dueOn: string | null, amount: string | null, paymentCode: string | null = null) => ({
  dueOn,
  amount,
  paymentCode,
});

describe("a parcela do documento que é desta conta (ADR-0064)", () => {
  const same = [
    parcel("2027-01-10", "150.00", "1"),
    parcel("2027-02-10", "150.00", "2"),
    parcel("2027-03-10", "150.00", "3"),
  ];

  it("vale o que só uma parcela tem: o código, a data com o valor ou o valor", () => {
    expect(parcelOf({ ...title, paymentCode: "3" }, same)).toBe(2);
    expect(parcelOf({ ...title, dueOn: "2027-02-10" }, same)).toBe(1);
    expect(parcelOf(title, [parcel("2027-01-10", "100.00"), parcel("2027-02-10", "150.00")])).toBe(1);
    expect(parcelOf({ ...title, installment: 2, installments: 3 }, same)).toBe(1);
  });

  it("na dúvida, não escolhe: a pessoa diz qual é", () => {
    expect(parcelOf(title, same)).toBeNull();
    expect(parcelOf({ ...title, dueOn: "2027-05-10" }, same)).toBeNull();
    // A mesma data com outro valor não basta: seria o boleto de outra compra.
    expect(parcelOf({ ...title, amount: "90.00", dueOn: "2027-02-10" }, same)).toBeNull();
    expect(parcelOf({ ...title, installment: 2, installments: 2 }, same)).toBeNull();
  });
});

describe("a conta que ainda pode receber o vencimento à mão", () => {
  const waiting = {
    origin: "stock_receipt",
    direction: "payable",
    dueOn: null,
    status: "open",
    settledAmount: "0.00",
  } as const;
  it("vale para a nota de compra e para o lançamento manual, enquanto nada foi pago", () => {
    for (const origin of [...C.FINANCE_TITLE_EDITABLE_ORIGINS, ...C.FINANCE_TITLE_PAYMENT_ONLY_ORIGINS])
      expect(missingDue({ ...waiting, origin })).toBe(true);
    expect(missingDue({ ...waiting, dueOn: "2027-01-10" })).toBe(false);
    expect(missingDue({ ...waiting, settledAmount: "10.00", status: "partially_settled" })).toBe(false);
    expect(missingDue({ ...waiting, status: "cancelled" })).toBe(false);
    expect(missingDue({ ...waiting, origin: "refund" })).toBe(false);
    expect(missingDue({ ...waiting, direction: "receivable", origin: "manual" })).toBe(false);
  });
});

describe("repasses de cartão: a lista usa a mesma regra dos indicadores", () => {
  const today = "2026-12-22";
  const day = (dueOn: string, settled: string, open: string) => ({ dueOn, settled, open });
  it("o recebido em parte é atraso só depois do vencimento", () => {
    const late = day("2026-12-21", "40.00", "60.00");
    const next = day("2026-12-22", "40.00", "60.00");
    expect(isLate(late, today)).toBe(true);
    expect(isLate(next, today)).toBe(false);
    expect([late, next].map((d) => cardDayIn("atrasados", d, today))).toEqual([true, false]);
    expect([late, next].map((d) => cardDayIn("a-vencer", d, today))).toEqual([false, true]);
    expect([late, next].map((d) => cardDayIn("recebidos", d, today))).toEqual([true, true]);
  });
  it("o que entrou inteiro não falta mais, e o que não entrou não aparece como recebido", () => {
    const done = day("2026-12-21", "100.00", "0.00");
    expect(["atrasados", "a-vencer", "recebidos"].map((v) => cardDayIn(v as "atrasados", done, today))).toEqual([
      false,
      false,
      true,
    ]);
    expect(cardDayIn("recebidos", day("2026-12-21", "0.00", "100.00"), today)).toBe(false);
  });
});
