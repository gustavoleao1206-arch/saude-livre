import { beforeEach, expect, it } from "vitest";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { runFiscalDistributionMock } from "@/mocks/fiscal/distribution";
import { admin, certificateInput, paidSale, setup } from "./fixtures";

beforeEach(setup);

async function ligada() {
  const api = createFiscalMock(admin());
  const { legalEntityId } = paidSale();
  await api.uploadCertificate(legalEntityId, certificateInput);
  const sync = await api.updateDistribution(legalEntityId, { enabled: true, version: 0 });
  return { api, legalEntityId, sync };
}

it("nasce desligada e só liga com o certificado A1", async () => {
  const api = createFiscalMock(admin());
  const { legalEntityId } = paidSale();
  const { items } = await api.distribution();
  expect(items.every((s) => s.status === "off" && !s.enabled && s.version === 0)).toBe(true);
  await expect(api.updateDistribution(legalEntityId, { enabled: true, version: 0 })).rejects.toMatchObject({
    code: "fiscal.distribution_certificate_required",
  });
  await expect(api.requestDistribution(legalEntityId)).rejects.toMatchObject({ code: "fiscal.distribution_disabled" });
});

it("a busca roda em segundo plano, traz emitidas e recebidas e fica em dia", async () => {
  const { api, legalEntityId, sync } = await ligada();
  expect(sync).toMatchObject({ enabled: true, status: "waiting", version: 1 });
  runFiscalDistributionMock(admin(), getFiscalStore(admin()));
  const atual = (await api.distribution()).items.find((s) => s.legalEntity.id === legalEntityId)!;
  expect(atual).toMatchObject({ status: "up_to_date", counts: { issued: 3, received: 1 } });
  expect((await api.requestDistribution(legalEntityId)).status).toBe("running");

  const resumo = await api.distributionSummary({ legalEntityId });
  expect(resumo).toMatchObject({
    issued: { count: 2, amount: "2720.00", cancelled: 1 },
    received: { count: 1, amount: "1500.00", cancelled: 0 },
  });
  const recebidas = await api.distributionNotes({ legalEntityId, role: "received" });
  expect(recebidas.items).toHaveLength(1);
  expect(recebidas.items[0]).not.toHaveProperty("xmlDescription");
});

it("a descrição da nota de uma pessoa não sai, e o CPF vem mascarado", async () => {
  const { api, legalEntityId } = await ligada();
  runFiscalDistributionMock(admin(), getFiscalStore(admin()));
  const { items } = await api.distributionNotes({ legalEntityId, number: "101" });
  const nota = await api.distributionNote(items[0]!.id);
  expect(nota).toMatchObject({ serviceDescription: null, serviceDescriptionHidden: true });
  expect(nota.counterparty.document).toMatch(/^•••\.•••\.•••-\d{2}$/);
  expect((await api.downloadDistributionXml(nota.id)).fileName).toBe("NFSe-101.xml");
});

it("exige vínculo de rede e confere a versão", async () => {
  const { legalEntityId } = await ligada();
  const daUnidade = createFiscalMock({ ...admin(), networkPermissions: [] });
  await expect(daUnidade.distribution()).rejects.toMatchObject({ code: "access.forbidden" });
  await expect(daUnidade.distributionNotes({ legalEntityId })).rejects.toMatchObject({ code: "access.forbidden" });
  await expect(
    createFiscalMock(admin()).updateDistribution(legalEntityId, { enabled: false, version: 0 }),
  ).rejects.toMatchObject({ code: "resource.version_conflict" });
});
