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
it("traduz a linha do cartão, inclusive a remoção e valores nulos", () => {
  expect(describeChanges({ cardGroup: "hexa_penta" })).toEqual([
    { label: "Linha no cartão de vacinas", value: "Hexavalente / Pentavalente" },
  ]);
  expect(describeChanges({ before: { cardGroup: "hepatitis_b" }, after: { cardGroup: null } })).toEqual([
    { label: "Linha no cartão de vacinas", value: "Hepatite B → Outras vacinas" },
  ]);
  expect(describeChanges({ cardGroup: null })).toEqual([
    { label: "Linha no cartão de vacinas", value: "Outras vacinas" },
  ]);
  expect(describeChanges({ fields: ["cardGroup"] })).toEqual([
    { label: "Campos alterados", value: "Linha no cartão de vacinas" },
  ]);
});
