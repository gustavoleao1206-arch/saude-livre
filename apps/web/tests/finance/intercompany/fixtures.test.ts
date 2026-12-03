import { expect, it } from "vitest";
import * as C from "@sl/contracts";
import {
  intercompanyBalance,
  intercompanyClosing,
  intercompanyClosings,
  intercompanyEntries,
  intercompanyEntities,
  intercompanySettings,
} from "@/mocks/intercompany/fixtures";
import { previousMonth } from "@/features/finance/intercompany/shared";

it("massa de demonstração valida contratos, CNPJs e valores do razão", () => {
  C.IntercompanySettingsSchema.parse(intercompanySettings);
  C.IntercompanyEntryPageSchema.parse(intercompanyEntries);
  C.IntercompanyBalanceSchema.parse(intercompanyBalance);
  C.IntercompanyClosingPageSchema.parse(intercompanyClosings);
  intercompanyEntities.forEach((entity) => C.CnpjValueSchema.parse(entity.cnpj));
  const amount = intercompanyEntries.items.reduce((sum, entry) => {
    const cents = C.intercompanyAmountCents(entry.doses, entry.unitCost, entry.feePerDose);
    expect(cents).toBe(BigInt(entry.amount.replace(".", "")));
    return sum + cents;
  }, 0n);
  expect(amount).toBe(C.moneyToCents(intercompanyBalance.pairs[0]!.netAmount));
  expect(intercompanyClosing.closed.name).toBe("");
  expect(intercompanyClosings.items.map((closing) => closing.status)).toEqual(["closed", "reversed"]);
});
it("o mês anterior atravessa a virada de ano", () => {
  expect(previousMonth("2026-12-02")).toBe("2026-11");
  expect(previousMonth("2026-01-01")).toBe("2025-12");
});
