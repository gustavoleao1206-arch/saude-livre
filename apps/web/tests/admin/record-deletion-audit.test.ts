import { expect, it } from "vitest";
import { AUDIT_ACTION_LABELS } from "@sl/contracts";
import { describeChanges } from "@/features/admin/audit-changes";
it("ações novas e campos do estorno têm rótulos legíveis", () => {
  expect(AUDIT_ACTION_LABELS["finance.transfer_reversed"]).toBe("Transferência ou depósito estornado");
  expect(AUDIT_ACTION_LABELS["sale_price.cancelled"]).toBe("Preço agendado cancelado");
  expect(AUDIT_ACTION_LABELS["crm.contact_voided"]).toBe("Registro de contato do CRM anulado");
  expect(
    describeChanges({ kind: "deposit", previousStatus: "done", amount: "100.00", reason: "Conta incorreta" }),
  ).toEqual([
    { label: "Tipo", value: "Depósito do cofre no banco" },
    { label: "Situação anterior", value: "Concluída" },
    { label: "Valor", value: "100.00" },
    { label: "Motivo", value: "Conta incorreta" },
  ]);
});
it("campos do preço e anulação são traduzidos, inclusive enum e autoria", () => {
  expect(
    describeChanges(
      { itemKind: "service", itemId: "item", unitId: "unit", price: "100.00", validFrom: "2026-12-01T12:00:00Z" },
      { units: [{ id: "unit", name: "Unidade exemplo" }] },
    ).map((row) => row.label),
  ).toEqual(["Tipo do item", "Item", "Unidade", "Preço", "Início da vigência"]);
  expect(
    describeChanges({
      contactId: "contato",
      list: "purchased",
      outcome: "will_come",
      reason: "duplicate",
      byAuthor: true,
    }),
  ).toEqual([
    { label: "Registro de contato", value: "contato" },
    { label: "Lista", value: "Doses compradas" },
    { label: "Resultado do contato", value: "Vai à unidade" },
    { label: "Motivo", value: "Registro em dobro" },
    { label: "Anulado pelo autor", value: "Sim" },
  ]);
});
