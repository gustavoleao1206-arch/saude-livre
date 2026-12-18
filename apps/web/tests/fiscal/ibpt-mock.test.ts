// API fictícia da tabela do IBPT (contratos 0.63.0, ADR-0049 etapa 2): só dados e percentuais fictícios.
import { beforeEach, expect, it } from "vitest";
import type * as C from "@sl/contracts";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { ibptMockDay, ibptMockTable } from "@/mocks/fiscal/ibpt";
import { getMockSession } from "@/mocks/session";
import { admin, certificateInput, nationalInput, paidSale, settingsInput, setup } from "./fixtures";

beforeEach(setup);

const TOKEN = "token-ficticio-do-teste";
// Função: o relógio dos testes só fica fixo dentro do `setup`.
const manual = (): C.FiscalIbptManualRate => ({
  federal: "10.1",
  state: "0",
  municipal: "1.1",
  validFrom: ibptMockDay(-1),
  validTo: ibptMockDay(20),
  tableVersion: "00.0.M",
  reason: "Percentuais fictícios do teste",
});
const csv = (federal: string, version: string, name = `TabelaIBPTaxAL${version}.csv`) =>
  new File(
    [
      "codigo;ex;tipo;descricao;nacionalfederal;importadosfederal;estadual;municipal;vigenciainicio;vigenciafim;chave;versao;fonte\n",
      `123019900;;1;Serviço fictício;${federal};0;0.00;3.33;${ibptMockDay(-5)};${ibptMockDay(40)};K;${version};IBPT\n`,
    ],
    name,
    { type: "text/csv" },
  );

async function configurado() {
  const api = createFiscalMock(admin());
  const id = paidSale().legalEntityId;
  await api.uploadCertificate(id, certificateInput);
  await api.updateSettings(id, { ...settingsInput, national: { ...nationalInput, nbsCode: "123019900" } });
  return { api, id };
}

it("o token entra e não volta; ligar pede token; a versão antiga é recusada", async () => {
  const { api, id } = await configurado();
  expect(await api.ibpt(id)).toMatchObject({ version: 0, enabled: false, tokenConfigured: false, status: "missing" });
  await expect(api.updateIbpt(id, { version: 0, enabled: true })).rejects.toMatchObject({
    code: "fiscal.ibpt_token_required",
  });
  const on = await api.updateIbpt(id, { version: 0, enabled: true, token: TOKEN });
  expect(on).toMatchObject({ version: 1, enabled: true, tokenConfigured: true });
  expect(JSON.stringify([on, getFiscalStore(admin())])).not.toContain(TOKEN);
  await expect(api.updateIbpt(id, { version: 0, enabled: false })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  await expect(createFiscalMock(getMockSession("recepcao")).ibpt(id)).rejects.toMatchObject({
    code: "access.forbidden",
  });
});

it("testar não guarda; sincronizar guarda uma vez; a falha não mexe na tabela guardada", async () => {
  const { api, id } = await configurado();
  await api.updateIbpt(id, { version: 0, enabled: true, token: TOKEN });
  expect(await api.syncIbpt(id, "test")).toMatchObject({
    outcome: "tested",
    state: { status: "missing", history: [] },
  });
  expect(await api.syncIbpt(id, "sync")).toMatchObject({ outcome: "updated", state: { status: "valid" } });
  expect(await api.syncIbpt(id, "sync")).toMatchObject({ outcome: "unchanged" });
  getFiscalStore(admin()).ibptAnswers[id] = "unavailable";
  await expect(api.syncIbpt(id, "sync")).rejects.toMatchObject({ code: "fiscal.ibpt_unavailable" });
  const after = await api.ibpt(id);
  expect(after).toMatchObject({ lastResult: "unavailable", status: "valid", current: { source: "api" } });
  expect(after.history).toHaveLength(1);
  getFiscalStore(admin()).ibptAnswers[id] = ibptMockTable({ validTo: ibptMockDay(-1) });
  await expect(api.syncIbpt(id, "sync")).rejects.toMatchObject({ code: "fiscal.ibpt_table_expired" });
});

it("CSV do estado do CNPJ; manual vale antes e se restaura; a prévia e o diagnóstico acompanham", async () => {
  const { api, id } = await configurado();
  await expect(api.importIbptTable(id, csv("8.88", "00.1.A", "TabelaIBPTaxSP00.1.A.csv"))).rejects.toMatchObject({
    code: "fiscal.ibpt_file_other_uf",
  });
  await expect(api.importIbptTable(id, csv("", "00.1.A"))).rejects.toMatchObject({ code: "fiscal.ibpt_file_invalid" });
  expect(await api.importIbptTable(id, csv("8.88", "00.1.A"))).toMatchObject({
    outcome: "updated",
    quote: { federal: "8.88", uf: "AL" },
  });
  const approximate = async () => (await api.preview({ saleId: paidSale().id })).taxes!.approximate;
  expect(await approximate()).toMatchObject({ federalRate: "8.88", source: "IBPT", version: "00.1.A" });

  await expect(api.restoreIbpt(id, { reason: "Sem manual ainda" })).rejects.toMatchObject({
    code: "fiscal.ibpt_no_manual_rate",
  });
  expect(await api.saveIbptRate(id, manual())).toMatchObject({ current: { source: "manual", federal: "10.10" } });
  expect(await approximate()).toMatchObject({
    federalRate: "10.10",
    source: "tabela informada pelo administrador",
    version: "00.0.M",
  });
  const back = await api.restoreIbpt(id, { reason: "Voltar à tabela oficial" });
  expect(back).toMatchObject({ current: { source: "csv" } });
  expect(back.history.find((r) => r.source === "manual")?.revoked?.reason).toBe("Voltar à tabela oficial");

  const panel = (await api.diagnostics()).items.find((i) => i.legalEntityId === id)!;
  expect(panel.checks.find((c) => c.check === "approximate_taxes")).toMatchObject({
    status: "ok",
    message: expect.stringContaining("IBPT, versão 00.1.A"),
  });
});

it("sem NBS ou município na configuração, pede para completar", async () => {
  const api = createFiscalMock(admin());
  const id = paidSale().legalEntityId;
  await api.updateIbpt(id, { version: 0, enabled: false, token: TOKEN });
  await expect(api.syncIbpt(id, "test")).rejects.toMatchObject({ code: "fiscal.ibpt_config_incomplete" });
});
