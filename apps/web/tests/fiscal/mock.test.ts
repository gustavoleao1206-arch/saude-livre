import { beforeEach, expect, it } from "vitest";
import { createFiscalMock, processFiscalQueue, getFiscalStore } from "@/mocks/fiscal/data";
import { getCommerceStore } from "@/mocks/commerce/store";
import { admin, configured, paidSale, saleOfTwo, settingsInput, setup } from "./fixtures";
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
it("depois da devolução parcial, a nota substituta sai pelo saldo", async () => {
  const api = await configured();
  const sale = await saleOfTwo();
  const original = await api.enqueue({ saleId: sale.id });
  processFiscalQueue(admin());
  expect(original.amount).toBe(sale.total);
  expect(await sale.refund()).toMatchObject({ paymentStatus: "partially_refunded", total: sale.half });
  await expect(api.enqueue({ saleId: sale.id })).rejects.toMatchObject({ code: "fiscal.document_exists" });
  await api.cancel(original.id, { reason: "Devolução parcial da venda" });
  expect(await api.preview({ saleId: sale.id })).toMatchObject({ canEmit: true, sale: { paid: true } });
  expect((await api.enqueue({ saleId: sale.id })).amount).toBe(sale.half);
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

it("certificado por CNPJ guarda somente metadados, troca e remove", async () => {
  const { certificateInput } = await import("./fixtures");
  const api = createFiscalMock(admin());
  const entity = paidSale().legalEntityId;
  expect(await api.certificate(entity)).toEqual({ certificate: null });
  await expect(api.uploadCertificate(entity, { ...certificateInput, pfxBase64: "" })).rejects.toMatchObject({
    code: "fiscal.certificate_invalid",
  });
  await expect(
    api.uploadCertificate(entity, { ...certificateInput, password: " senha-de-teste " }),
  ).rejects.toMatchObject({ code: "fiscal.certificate_invalid" });
  const first = await api.uploadCertificate(entity, certificateInput);
  const second = await api.uploadCertificate(entity, certificateInput);
  expect(second.certificate!.id).not.toBe(first.certificate!.id);
  expect(second.certificate!.cnpj).toBe((await api.settings()).items.find((s) => s.legalEntityId === entity)!.cnpj);
  const serialized = JSON.stringify(getFiscalStore(admin()));
  expect(serialized).not.toContain(certificateInput.password);
  expect(serialized).not.toContain(certificateInput.pfxBase64);
  const other = (await api.settings()).items.find((s) => s.legalEntityId !== entity)!;
  expect(await api.certificate(other.legalEntityId)).toEqual({ certificate: null });
  expect((await api.settings()).items.find((s) => s.legalEntityId === entity)).toMatchObject({
    certificateConfigured: true,
    certificateExpiresAt: second.certificate!.notAfter,
  });
  await api.removeCertificate(entity);
  expect(await api.certificate(entity)).toEqual({ certificate: null });
  expect((await api.settings()).items.find((s) => s.legalEntityId === entity)).toMatchObject({
    certificateConfigured: false,
    certificateExpiresAt: null,
  });
  await expect(api.removeCertificate(entity)).rejects.toMatchObject({ code: "resource.not_found" });
});

it("nacional exige certificado ativo, valida campos, trava produção e mantém sequência e clientes antigos", async () => {
  const { certificateInput, nationalInput } = await import("./fixtures");
  const api = createFiscalMock(admin());
  const entity = paidSale().legalEntityId;
  await expect(
    api.updateSettings(entity, { ...settingsInput, national: { environment: "homologation" } }),
  ).rejects.toMatchObject({ code: "validation_failed" });
  await expect(api.updateSettings(entity, { ...settingsInput, national: nationalInput })).rejects.toMatchObject({
    code: "fiscal.national_certificate_required",
  });
  await api.uploadCertificate(entity, certificateInput);
  await expect(
    api.updateSettings(entity, { ...settingsInput, national: { ...nationalInput, environment: "production" } }),
  ).rejects.toMatchObject({ code: "fiscal.national_production_locked" });
  await expect(
    api.updateSettings(entity, {
      ...settingsInput,
      national: { ...nationalInput, ibsCbs: { cst: "000", classCode: "111111" } },
    }),
  ).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: expect.arrayContaining([expect.objectContaining({ path: "national.ibsCbs.classCode" })]) },
  });
  await api.updateSettings(entity, { ...settingsInput, national: nationalInput });
  const same = await api.updateSettings(entity, {
    ...settingsInput,
    version: 1,
    national: { ...nationalInput, dpsNextNumber: 2 },
  });
  expect(same.national!.dpsNextNumber).toBe(10);
  const legacy = await api.updateSettings(entity, { ...settingsInput, version: 2 });
  expect(legacy.national).toEqual(same.national);
  const newSeries = await api.updateSettings(entity, {
    ...settingsInput,
    version: 3,
    national: { ...nationalInput, dpsSeries: "124", dpsNextNumber: 2 },
  });
  expect(newSeries.national!.dpsNextNumber).toBe(2);
  getFiscalStore(admin()).certificates[entity]!.notAfter = "2020-01-01T00:00:00.000Z";
  await expect(
    api.updateSettings(entity, { ...settingsInput, version: 4, national: nationalInput }),
  ).rejects.toMatchObject({ code: "fiscal.national_certificate_required" });
});

it("recusa Sefin mantém a nota autorizada e cancelamento aceita o motivo nacional", async () => {
  const api = await configured();
  const d = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  const db = getFiscalStore(admin());
  db.cancelRejections[d.id] = "E0822: Cancelamento fora do prazo.";
  await expect(api.cancel(d.id, { reason: "Serviço não foi prestado", reasonCode: "2" })).rejects.toMatchObject({
    code: "fiscal.cancel_rejected",
    problem: { detail: db.cancelRejections[d.id] },
  });
  expect((await api.document(d.id)).status).toBe("authorized");
  delete db.cancelRejections[d.id];
  await api.cancel(d.id, { reason: "Serviço não foi prestado", reasonCode: "2" });
  expect(db.cancelReasons[d.id]).toBe("2");
});

it("certificados exigem permissão de rede em todas as operações", async () => {
  const { certificateInput } = await import("./fixtures");
  const api = createFiscalMock({ ...admin(), networkPermissions: [] });
  const entity = paidSale().legalEntityId;
  for (const operation of [
    () => api.certificate(entity),
    () => api.uploadCertificate(entity, certificateInput),
    () => api.removeCertificate(entity),
  ])
    await expect(operation()).rejects.toMatchObject({ code: "access.forbidden" });
});
