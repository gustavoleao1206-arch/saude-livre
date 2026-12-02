import * as C from "@sl/contracts";

const zeros = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, 0]));
export const patients = C.PatientImportCountsSchema.parse({
  kind: "patients",
  total: 20,
  created: 8,
  createdMinors: 3,
  createdCpfPending: 2,
  linked: 2,
  alreadyImported: 4,
  cpfConflicts: 1,
  excluded: { ...zeros(C.PATIENT_IMPORT_EXCLUSIONS), adulto_sem_cpf: 5 },
  review: { ...zeros(C.PATIENT_IMPORT_REVIEW_REASONS), adulto_sem_telefone: 2 },
  warnings: { ...zeros(C.PATIENT_IMPORT_FIELD_WARNINGS), email: 2 },
  errors: {},
});
export const suppliers = C.SupplierImportCountsSchema.parse({
  kind: "suppliers",
  total: 20,
  created: 12,
  alreadyRegistered: 5,
  invalid: 3,
  invalidReasons: { ...zeros(C.SUPPLIER_IMPORT_INVALID_REASONS), cnpj_invalido: 3 },
  warnings: { ...zeros(C.SUPPLIER_IMPORT_FIELD_WARNINGS), telefone: 2 },
  errors: {},
});
export function item(kind: C.DataImportKind = "patients", overrides: Partial<C.DataImport> = {}): C.DataImport {
  return C.DataImportSchema.parse({
    id: kind === "patients" ? "019a0000-0000-7000-8000-000000000009" : "019a0000-0000-7000-8000-000000000008",
    kind,
    status: "ready",
    format: "xlsx",
    fileName: "Planilha sintética.xlsx",
    rows: 20,
    unit:
      kind === "patients" ? { id: "019a0000-0000-7000-8000-000000000001", name: "Unidade fictícia de origem" } : null,
    progress: { processed: 20, total: 20 },
    createdAt: "2026-12-02T15:34:00.000Z",
    createdBy: { userId: "019a0000-0000-7000-8000-000000000002", name: "Administrador fictício" },
    expiresAt: "2026-12-02T16:04:00.000Z",
    confirmed: null,
    finishedAt: null,
    preview: kind === "patients" ? patients : suppliers,
    result: null,
    issues: [{ line: 3, reasons: [kind === "patients" ? "adulto_sem_cpf" : "cnpj_invalido"] }],
    issuesTotal: 1,
    failureType: null,
    can: { confirm: true, cancel: true },
    ...overrides,
  });
}
