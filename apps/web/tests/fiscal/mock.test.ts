import { beforeEach, expect, it } from "vitest";
import { createFiscalMock, processFiscalQueue, getFiscalStore } from "@/mocks/fiscal/data";
import { getCommerceStore } from "@/mocks/commerce/store";
import { admin, configured, paidSale, settingsInput, setup } from "./fixtures";
beforeEach(setup);
it("exige campos, versão atual e normaliza as alíquotas", async () => {
  const api = createFiscalMock(admin());
  await expect(
    api.updateSettings(paidSale().legalEntityId, { enabled: true, version: 0, issRate: "2" }),
  ).rejects.toMatchObject({ code: "validation_failed" });
  const saved = await api.updateSettings(paidSale().legalEntityId, { ...settingsInput, issRate: "2" });
  expect(saved).toMatchObject({ configured: true, enabled: true, version: 1, issRate: "2.00" });
  await expect(api.updateSettings(paidSale().legalEntityId, settingsInput)).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
});
it("valida venda paga, emissão ligada e unicidade inclusive da rejeitada", async () => {
  const api = createFiscalMock(admin());
  await expect(api.enqueue({ saleId: paidSale().id })).rejects.toMatchObject({ code: "fiscal.not_configured" });
  await configured("999999");
  const unpaid = getCommerceStore(admin()).sales.find((s) => s.paymentStatus !== "paid")!;
  await expect(api.enqueue({ saleId: unpaid.id })).rejects.toMatchObject({ code: "fiscal.sale_not_paid" });
  await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  await expect(api.enqueue({ saleId: paidSale().id })).rejects.toMatchObject({ code: "fiscal.document_exists" });
});
it("reenvia com configuração atual, calcula tributos e numera substituições", async () => {
  const api = await configured("999999");
  const d = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  expect(await api.document(d.id)).toMatchObject({ status: "rejected", attempts: 1, rejection: { code: "E0312" } });
  await expect(api.cancel(d.id, { reason: "Cancelamento de teste" })).rejects.toMatchObject({
    code: "fiscal.invalid_status",
  });
  await api.updateSettings(d.legalEntity.id, { ...settingsInput, version: 1, issRate: "5" });
  await api.retry(d.id);
  processFiscalQueue(admin());
  const authorized = await api.document(d.id);
  expect(authorized).toMatchObject({
    status: "authorized",
    environment: "simulated",
    number: "1",
    attempts: 2,
    issRate: "5.00",
    rejection: null,
  });
  expect(authorized.accessKey).toMatch(/^SIM/);
  expect(Number(authorized.issAmount)).toBeCloseTo(Number(d.amount) * 0.05, 2);
  await expect(api.retry(d.id)).rejects.toMatchObject({ code: "fiscal.invalid_status" });
  await expect(api.cancel(d.id, { reason: "curto" })).rejects.toMatchObject({ code: "validation_failed" });
  await expect(api.cancel(d.id, { reason: "a".repeat(256) })).rejects.toMatchObject({ code: "validation_failed" });
  expect(await api.cancel(d.id, { reason: "Cancelamento de teste" })).toMatchObject({
    status: "cancelled",
    cancelled: { name: admin().user.name, reason: "Cancelamento de teste" },
  });
  const replacement = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  expect((await api.document(replacement.id)).number).toBe("2");
});
it("filtra situação e unidade, pagina sem repetir notas e protege escopos", async () => {
  const api = await configured();
  const d = await api.enqueue({ saleId: paidSale().id });
  const db = getFiscalStore(admin());
  db.documents.push({ ...d, id: "80000000-0000-4000-8000-000000000001", status: "cancelled" });
  const first = await api.documents({ unitId: d.unit.id, limit: 1 });
  const second = await api.documents({ unitId: d.unit.id, limit: 1, cursor: first.nextCursor! });
  expect(first.items[0]!.id).not.toBe(second.items[0]!.id);
  expect(second.nextCursor).toBeNull();
  expect((await api.documents({ unitId: d.unit.id, status: "queued" })).items).toHaveLength(1);
  const reader = { ...admin(), permissions: ["fiscal.read"] as const, networkPermissions: [] };
  const limited = createFiscalMock({ ...reader, permissions: [...reader.permissions] });
  await expect(limited.retry(d.id)).rejects.toMatchObject({ code: "access.forbidden" });
  await expect(limited.settings()).rejects.toMatchObject({ code: "access.forbidden" });
  await expect(limited.documents({ unitId: admin().units[2]!.id })).rejects.toMatchObject({
    code: "validation_failed",
  });
});

it("gestão de rede lista todos os CNPJs mesmo com uma só unidade na sessão", async () => {
  const session = { ...admin(), units: admin().units.slice(0, 1) };
  const result = await createFiscalMock(session).settings();
  expect(result.items).toHaveLength(2);
  expect(result.items.every((s) => !s.configured && s.version === 0)).toBe(true);
});
