import { beforeEach, expect, it } from "vitest";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { admin, nationalNote, setup } from "./fixtures";

beforeEach(setup);
const methods = ["downloadXml", "downloadDanfse"] as const;
function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

it.each(["homologation", "production"] as const)(
  "gera arquivos fictícios da autorizada e cancelada em %s",
  async (environment) => {
    const d = await nationalNote();
    expect(d.environment).toBe("homologation");
    getFiscalStore(admin()).documents[0]!.environment = environment;
    const api = createFiscalMock({ ...admin(), permissions: ["fiscal.read"], networkPermissions: [] });
    for (const status of ["authorized", "cancelled"]) {
      if (status === "cancelled")
        await createFiscalMock(admin()).cancel(d.id, { reason: "Cancelamento fictício de teste" });
      const xml = await api.downloadXml(d.id);
      expect(xml.fileName).toBe(`NFSe-${d.number}.xml`);
      expect(xml.blob.type).toBe("application/xml");
      expect(await readBlob(xml.blob)).toMatch(/^<\?xml/);
      expect(await readBlob(xml.blob)).toContain("Documento fictício");
      const pdf = await api.downloadDanfse(d.id);
      expect(pdf.fileName).toBe(`DANFSe-${d.number}.pdf`);
      expect(pdf.blob.type).toBe("application/pdf");
      expect(await readBlob(pdf.blob)).toMatch(/^%PDF-/);
    }
  },
);

it.each([
  ["authorized", "simulated"],
  ["cancelled", "simulated"],
  ["authorized", null],
  ["queued", "homologation"],
  ["processing", "homologation"],
  ["rejected", "homologation"],
] as const)("recusa os dois arquivos da nota %s em %s", async (status, environment) => {
  const d = await nationalNote();
  Object.assign(getFiscalStore(admin()).documents[0]!, { status, environment });
  const api = createFiscalMock(admin());
  for (const method of methods)
    await expect(api[method](d.id)).rejects.toMatchObject({ code: "fiscal.document_without_xml" });
});

it("exige leitura na unidade em ambos os formatos", async () => {
  const d = await nationalNote();
  const denied = createFiscalMock({ ...admin(), permissions: ["fiscal.write"], networkPermissions: [] });
  const otherUnit = createFiscalMock({
    ...admin(),
    activeUnitId: admin().units[2]!.id,
    permissions: ["fiscal.read"],
    networkPermissions: [],
  });
  const network = createFiscalMock({
    ...admin(),
    activeUnitId: admin().units[2]!.id,
    permissions: ["fiscal.read"],
    networkPermissions: ["fiscal.read"],
  });
  for (const method of methods) {
    await expect(denied[method](d.id)).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(otherUnit[method](d.id)).rejects.toMatchObject({ code: "resource.not_found" });
    expect((await network[method](d.id)).blob.size).toBeGreaterThan(0);
  }
});

it.each(["fiscal.provider_unavailable", "fiscal.document_without_xml"] as const)(
  "simula %s com detalhe por formato e permite recuperação",
  async (code) => {
    const d = await nationalNote();
    const api = createFiscalMock(admin());
    const db = getFiscalStore(admin());
    const detail = "Detalhe fictício da recusa.";
    for (const [format, method, other] of [
      ["xml", "downloadXml", "downloadDanfse"],
      ["danfse", "downloadDanfse", "downloadXml"],
    ] as const) {
      db.downloadRejections[d.id] = { [format]: { code, detail } };
      await expect(api[method](d.id)).rejects.toMatchObject({ code, problem: { detail } });
      expect((await api[other](d.id)).blob.size).toBeGreaterThan(0);
      delete db.downloadRejections[d.id];
      expect((await api[method](d.id)).blob.size).toBeGreaterThan(0);
    }
  },
);
