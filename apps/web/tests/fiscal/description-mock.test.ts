// API fictícia das funções 0.60.0 do fiscal (ADR-0049): só dados fictícios.
import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createFiscalMock, getFiscalStore, processFiscalQueue } from "@/mocks/fiscal/data";
import { getMockSession } from "@/mocks/session";
import { admin, certificateInput, nationalInput, paidSale, settingsInput, setup } from "./fixtures";

beforeEach(setup);

const rate2026: C.FiscalTaxRateCreate = {
  validFrom: "2026-01-01",
  cbsRate: "0.90",
  ibsStateRate: "0.10",
  ibsMunicipalRate: "0.00",
  legalBasis: "LC 214/2025, art. 343 (fictício para teste)",
};
const classification: C.FiscalTaxClassificationCreate = {
  cst: "200",
  classCode: "200029",
  description: "Classificação fictícia com redução de 60%",
  cbsReduction: "60",
  ibsStateReduction: "60",
  ibsMunicipalReduction: "60",
  nbsCodes: ["123019900"],
  validFrom: "2026-01-01",
  legalBasis: "LC 214/2025, art. 130 (fictício para teste)",
};
const national: C.FiscalNationalSettingsUpdate = {
  ...nationalInput,
  nbsCode: "123019900",
  dpsSeries: "10001",
  dpsNextNumber: 7,
  approximateTaxes: { federal: "13.45", state: "0.00", municipal: "3.00" },
  ibsCbs: { cst: "200", classCode: "200029", operationIndicator: "030101" },
};

async function nationalOn() {
  const api = createFiscalMock(admin());
  await api.uploadCertificate(paidSale().legalEntityId, certificateInput);
  await api.updateSettings(paidSale().legalEntityId, { ...settingsInput, issRate: "3.00", national });
  return api;
}

it("descrição: padrão sem dados do paciente, grava com versão e recusa variável desconhecida", async () => {
  const api = createFiscalMock(admin());
  const id = paidSale().legalEntityId;
  const initial = await api.descriptionConfig(id);
  expect(initial).toMatchObject({ isDefault: true, version: 0, noteTemplate: C.FISCAL_DEFAULT_NOTE_TEMPLATE });
  expect(initial.fields.some((f) => C.FISCAL_DESCRIPTION_SENSITIVE_FIELDS.includes(f))).toBe(false);
  await expect(api.updateDescriptionConfig(id, { ...initial, noteTemplate: "{{nao_existe}}" })).rejects.toMatchObject({
    code: "validation_failed",
  });
  const saved = await api.updateDescriptionConfig(id, { ...initial, groupItems: false });
  expect(saved).toMatchObject({ isDefault: false, version: 1, groupItems: false });
  await expect(api.updateDescriptionConfig(id, { ...initial, version: 0 })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  await expect(createFiscalMock(getMockSession("recepcao")).descriptionConfig(id)).rejects.toMatchObject({
    code: "access.forbidden",
  });
});

it("regras do IBS/CBS: período cruzado é recusado; revogada libera o período", async () => {
  const api = createFiscalMock(admin());
  const created = await api.createTaxRate(rate2026);
  expect(created).toMatchObject({ cbsRate: "0.90", validTo: null, revoked: null });
  await expect(api.createTaxRate({ ...rate2026, validFrom: "2026-06-01" })).rejects.toMatchObject({
    code: "fiscal.tax_rule_overlap",
  });
  await api.revokeTaxRate(created.id, { reason: "Cadastro de teste" });
  await expect(api.revokeTaxRate(created.id, { reason: "De novo" })).rejects.toMatchObject({
    code: "fiscal.tax_rule_revoked",
  });
  await api.createTaxRate(rate2026);
  await api.createTaxClassification(classification);
  await expect(api.createTaxClassification(classification)).rejects.toMatchObject({
    code: "fiscal.tax_rule_overlap",
  });
  const rules = await api.taxRules();
  expect(rules.rates).toHaveLength(2);
  expect(rules.classifications).toHaveLength(1);
});

it("prévia: sem valor fiscal, com a série e o próximo número sem reservar e os tributos da regressão", async () => {
  const api = await nationalOn();
  await api.createTaxRate(rate2026);
  await api.createTaxClassification(classification);
  const previa = await api.preview({ saleId: paidSale().id });
  expect(previa).toMatchObject({
    preview: true,
    environment: "homologation",
    dps: { series: "10001", nextNumber: 7 },
    existingDocument: null,
    canEmit: true,
  });
  expect(previa.description).toContain("VACINAS CONTRATADAS");
  expect(previa.additionalInfo).toContain("Lei nº 12.741/2012");
  // A mesma conta da API (regressão R$ 580 no e2e da API): ISS 3%, base sem o ISS, redução de 60%.
  const total = C.moneyToCents(paidSale().total);
  const iss = C.fiscalIssCents(total, "3.00");
  expect(previa.taxes?.iss.amount).toBe(C.centsToMoney(iss));
  expect(previa.taxes?.ibsCbs?.base).toBe(C.centsToMoney(total - iss));
  expect(previa.taxes?.ibsCbs?.cbs.effectiveRate).toBe("0.36");
  // A prévia não reserva número: a segunda dá o mesmo.
  expect((await api.preview({ saleId: paidSale().id })).dps?.nextNumber).toBe(7);
});

it("retrato e DPS: gravados uma vez quando a nota sai da fila; a numeração só avança", async () => {
  const api = await nationalOn();
  const d = await api.enqueue({ saleId: paidSale().id });
  expect((await api.documentContent(d.id)).snapshot).toBeNull();
  processFiscalQueue(admin());
  const content = await api.documentContent(d.id);
  expect(content.snapshot?.description).toContain("VACINAS CONTRATADAS");
  expect(content.snapshot?.lines.length).toBeGreaterThan(0);
  const state = await api.dpsState(paidSale().legalEntityId);
  expect(state.sequences).toEqual([
    expect.objectContaining({
      environment: "homologation",
      series: "10001",
      nextNumber: 8,
      lastUsedNumber: 7,
      current: true,
    }),
  ]);
  expect(state.history[0]).toMatchObject({ documentId: d.id, dpsNumber: 7, status: "authorized" });
  const preview = await api.preview({ saleId: paidSale().id });
  expect(preview).toMatchObject({ existingDocument: { id: d.id, status: "authorized" }, canEmit: false });
});

it("DPS: série com zeros preserva o piso por CNPJ, inclusive ao voltar de outra série", async () => {
  const api = createFiscalMock(admin());
  const entity = paidSale().legalEntityId;
  const other = (await api.settings()).items.find((s) => s.legalEntityId !== entity)!.legalEntityId;
  const configure = (version: number, dpsSeries: string, dpsNextNumber: number, id = entity) =>
    api.updateSettings(id, { ...settingsInput, version, national: { ...national, dpsSeries, dpsNextNumber } });
  await api.uploadCertificate(entity, certificateInput);
  await api.uploadCertificate(other, certificateInput);
  await configure(0, "00001", 7);
  await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  expect((await configure(1, "1", 1)).national).toMatchObject({ dpsSeries: "1", dpsNextNumber: 8 });
  expect((await configure(0, "01", 1, other)).national?.dpsNextNumber).toBe(1);
  await configure(2, "01", 20);
  await configure(3, "2", 5);
  expect((await configure(4, "00001", 1)).national?.dpsNextNumber).toBe(20);
  const state = await api.dpsState(entity);
  expect(state.sequences).toEqual([
    expect.objectContaining({ series: "1", current: true, nextNumber: 20, lastUsedNumber: 7 }),
    expect.objectContaining({ series: "2", current: false, nextNumber: 5, lastUsedNumber: null }),
  ]);
  expect(state.history[0]).toMatchObject({ series: "1", dpsNumber: 7 });
});

it("DPS: o reenvio espera o nacional, recusa outro ambiente e conserva a reserva ao voltar", async () => {
  const api = createFiscalMock(admin());
  const entity = paidSale().legalEntityId;
  await api.uploadCertificate(entity, certificateInput);
  await api.updateSettings(entity, { ...settingsInput, national, serviceCode: "999999" });
  const d = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  expect(await api.document(d.id)).toMatchObject({ status: "rejected", attempts: 1 });
  await api.updateSettings(entity, { ...settingsInput, version: 1, national: { environment: "disabled" } });
  await api.retry(d.id);
  processFiscalQueue(admin());
  expect(await api.document(d.id)).toMatchObject({ status: "queued", attempts: 1, environment: null });

  // Só no estado fictício, pois a configuração da tela mantém a produção travada.
  const settings = getFiscalStore(admin()).settings.find((s) => s.legalEntityId === entity)!;
  settings.national = { ...C.FiscalNationalSettingsUpdateSchema.parse(national), environment: "production" };
  processFiscalQueue(admin());
  expect(await api.document(d.id)).toMatchObject({
    status: "rejected",
    attempts: 2,
    rejection: { code: "dps_environment_mismatch" },
    number: null,
    environment: null,
  });
  await api.updateSettings(entity, { ...settingsInput, version: 2, national });
  await api.retry(d.id);
  processFiscalQueue(admin());
  expect(await api.document(d.id)).toMatchObject({ status: "authorized", environment: "homologation" });
  const state = await api.dpsState(entity);
  expect(state.sequences).toEqual([expect.objectContaining({ nextNumber: 8 })]);
  expect(state.history).toEqual([expect.objectContaining({ dpsNumber: 7, environment: "homologation" })]);
});

it("DPS legada sem ambiente: conserva o histórico e o piso e bloqueia o reenvio", async () => {
  const api = await nationalOn();
  const entity = paidSale().legalEntityId;
  await api.updateSettings(entity, { ...settingsInput, version: 1, serviceCode: "999999" });
  const d = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  Object.assign(getFiscalStore(admin()).dps[d.id]!, { environment: null, series: "00001", number: 25 });
  const saved = await api.updateSettings(entity, {
    ...settingsInput,
    version: 2,
    national: { ...national, dpsSeries: "1" },
  });
  expect(saved.national?.dpsNextNumber).toBe(26);
  await api.retry(d.id);
  processFiscalQueue(admin());
  expect(await api.document(d.id)).toMatchObject({
    status: "rejected",
    rejection: { code: "dps_environment_unknown" },
  });
  expect((await api.dpsState(entity)).history[0]).toMatchObject({ environment: null, series: "00001", dpsNumber: 25 });
});

it("diagnóstico: um painel por CNPJ, com o desligado e o configurado", async () => {
  const api = await nationalOn();
  const panel = await api.diagnostics();
  const mine = panel.items.find((i) => i.legalEntityId === paidSale().legalEntityId)!;
  const status = Object.fromEntries(mine.checks.map((c) => [c.check, c.status]));
  expect(status).toMatchObject({ certificate: "ok", dps_series: "ok", ibs_cbs: "warning", description: "ok" });
  expect(mine.status).toBe("warning");
  expect(panel.items.some((i) => i.status === "disabled")).toBe(true);
  await api.createTaxRate(rate2026);
  await api.createTaxClassification(classification);
  const after = (await api.diagnostics()).items.find((i) => i.legalEntityId === paidSale().legalEntityId)!;
  expect(after.checks.find((c) => c.check === "tax_classification")).toMatchObject({ status: "ok", fix: null });
});
