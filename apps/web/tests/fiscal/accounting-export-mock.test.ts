import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { adminStore } from "@/mocks/admin/store";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { admin, setup } from "./fixtures";

beforeEach(() => {
  setup();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-02T15:00:00Z"));
});
afterEach(() => vi.useRealTimers());
const exporter = (): C.SessionContext => ({ ...admin(), permissions: [], networkPermissions: ["fiscal.export"] });

it.each([false, true])("exige rede nas opções e no download, inclusive com permissão local: %s", async (local) => {
  const api = createFiscalMock({ ...exporter(), permissions: local ? ["fiscal.export"] : [], networkPermissions: [] });
  await expect(api.accountingExportOptions()).rejects.toMatchObject({ code: "access.forbidden" });
  await expect(
    api.downloadAccountingExport({ legalEntityId: admin().units[0]!.legalEntityId, month: "2026-11" }),
  ).rejects.toMatchObject({ code: "access.forbidden" });
});

it("retorna opções válidas, todos os CNPJs, situação e mês anterior sem exigir configuração fiscal", async () => {
  adminStore.entities[1]!.status = "inactive";
  const options = await createFiscalMock({ ...exporter(), units: admin().units.slice(0, 1) }).accountingExportOptions();
  expect(C.FiscalExportOptionsSchema.safeParse(options).success).toBe(true);
  expect(options).toMatchObject({ earliestMonth: C.FISCAL_EXPORT_EARLIEST_MONTH, exportsPerHour: 10 });
  expect(options.legalEntities).toHaveLength(adminStore.entities.length);
  for (const entity of options.legalEntities) {
    expect(entity.latestMonth).toBe("2026-12");
    expect(entity.suggestedMonth).toBe(C.previousFiscalMonth(entity.latestMonth));
  }
  expect(options.legalEntities.find((item) => item.id === adminStore.entities[1]!.id)?.status).toBe("inactive");
});

it("sugere dezembro em janeiro e respeita o mês local na virada UTC", async () => {
  const api = createFiscalMock(exporter());
  vi.setSystemTime(new Date("2027-01-01T02:00:00Z"));
  expect((await api.accountingExportOptions()).legalEntities.every((item) => item.latestMonth === "2026-12")).toBe(
    true,
  );
  vi.setSystemTime(new Date("2027-01-01T15:00:00Z"));
  expect(
    (await api.accountingExportOptions()).legalEntities.every(
      (item) => item.latestMonth === "2027-01" && item.suggestedMonth === "2026-12",
    ),
  ).toBe(true);
});

it("entrega blob fictício com MIME e nome do contrato para o mês anterior e o corrente", async () => {
  const api = createFiscalMock(exporter());
  const { legalEntities } = await api.accountingExportOptions();
  for (const entity of legalEntities) {
    for (const month of [entity.suggestedMonth, entity.latestMonth]) {
      const file = await api.downloadAccountingExport({ legalEntityId: entity.id, month });
      expect(file.fileName).toBe(C.fiscalExportFileName(entity.cnpj, month));
      expect(file.fileName).toBe(`exportacao-contabil_${entity.cnpj}_${month}.zip`);
      expect(file.blob.type).toBe("application/zip");
      expect(file.blob.size).toBeGreaterThan(0);
    }
  }
});

it("recusa mês futuro em month e valida o formato, o início e o CNPJ", async () => {
  const api = createFiscalMock(exporter());
  const entity = (await api.accountingExportOptions()).legalEntities[0]!;
  await expect(api.downloadAccountingExport({ legalEntityId: entity.id, month: "2027-01" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "month", message: "Este mês ainda não começou." }] },
  });
  for (const month of ["2019-12", "2026-13", "11/2026"])
    await expect(api.downloadAccountingExport({ legalEntityId: entity.id, month })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: expect.arrayContaining([expect.objectContaining({ path: "month" })]) },
    });
  await expect(
    api.downloadAccountingExport({ legalEntityId: "80000000-0000-4000-8000-000000000099", month: "2026-11" }),
  ).rejects.toMatchObject({ code: "resource.not_found" });
});

it.each([
  { code: "fiscal.export_limit_reached", retryAfterSeconds: 121 },
  { code: "fiscal.export_too_large", detail: "Mês fictício com notas demais." },
] as const)("simula $code por CNPJ e permite recuperação", async (rejection) => {
  const session = exporter();
  const api = createFiscalMock(session);
  const [entity, other] = (await api.accountingExportOptions()).legalEntities;
  const db = getFiscalStore(session);
  db.accountingExportRejections[entity!.id] = rejection;
  const query = { legalEntityId: entity!.id, month: "2026-11" };
  await expect(api.downloadAccountingExport(query)).rejects.toMatchObject({ code: rejection.code, problem: rejection });
  expect((await api.downloadAccountingExport({ ...query, legalEntityId: other!.id })).blob.size).toBeGreaterThan(0);
  delete db.accountingExportRejections[entity!.id];
  expect((await api.downloadAccountingExport(query)).blob.size).toBeGreaterThan(0);
});
