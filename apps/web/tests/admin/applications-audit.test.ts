import { expect, it } from "vitest";
import * as C from "@sl/contracts";
import { describeChanges } from "@/features/admin/audit-changes";
it("traduz a consulta de CPF e a origem da importação SBIm", () => {
  expect(describeChanges({ kind: "cpf_lookup", origin: "catalog:import-vaccines" })).toEqual([
    { label: "Tipo de busca", value: "Consulta de CPF" },
    { label: "Origem", value: "Importação do catálogo SBIm" },
  ]);
});
it("usa os rótulos de ações do contrato para aplicações e registro profissional", () => {
  const actions = Object.entries(C.AUDIT_ACTION_LABELS).filter(
    ([action]) => action.startsWith("application.") || action === "user.professional_registry_updated",
  );
  expect(actions.length).toBeGreaterThanOrEqual(4);
  for (const [action, value] of actions) expect(describeChanges({ action })).toEqual([{ label: "Ação", value }]);
});
