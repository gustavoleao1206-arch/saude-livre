import { expect, it } from "vitest";
import * as C from "@sl/contracts";
import { describeChanges } from "@/features/admin/audit-changes";

it.each(["data_import.started", "data_import.completed", "data_import.failed", "data_import.canceled"] as const)(
  "traduz ação %s do contrato",
  (action) => {
    expect(describeChanges({ action })).toEqual([{ label: "Ação", value: C.AUDIT_ACTION_LABELS[action] }]);
  },
);
it("traduz todos os campos da importação, tipo e situação", () => {
  const changes = {
    kind: "patients",
    format: "xlsx",
    rows: 1000,
    created: 2,
    minors: 1,
    pending: 1,
    linked: 2,
    alreadyImported: 3,
    conflicts: 1,
    excluded: 2,
    review: 1,
    warnings: 2,
    errors: 1,
    alreadyRegistered: 3,
    invalid: 2,
    processed: 10,
    errorType: "ApiShutdownError",
    previousStatus: "checking",
  };
  expect(describeChanges(changes)).toEqual([
    { label: "Tipo", value: "Pacientes" },
    { label: "Formato", value: "Excel (.xlsx)" },
    { label: "Linhas", value: "1.000" },
    { label: "Novos", value: "2" },
    { label: "Menores", value: "1" },
    { label: "Ainda sem CPF", value: "1" },
    { label: "Ligados a um cadastro que já existia", value: "2" },
    { label: "Já importados", value: "3" },
    { label: "CPF de outra pessoa", value: "1" },
    { label: "Fora da carga", value: "2" },
    { label: "Para a recepção conferir", value: "1" },
    { label: "Campos descartados", value: "2" },
    { label: "Recusas do cadastro", value: "1" },
    { label: "Já cadastrados", value: "3" },
    { label: "Inválidos", value: "2" },
    { label: "Linhas processadas", value: "10" },
    { label: "Tipo da falha", value: "ApiShutdownError" },
    { label: "Situação anterior", value: C.DATA_IMPORT_STATUS_LABELS.checking },
  ]);
  expect(describeChanges({ kind: "suppliers" })[0]?.value).toBe("Fornecedores");
});

it("preserva exportações e distingue a situação ready pelo tipo", () => {
  expect(describeChanges({ previousStatus: "ready" })[0]?.value).toBe(C.TENANT_EXPORT_STATUS_LABELS.ready);
  expect(describeChanges({ kind: "patients", previousStatus: "ready" })[1]?.value).toBe(
    C.DATA_IMPORT_STATUS_LABELS.ready,
  );
});
