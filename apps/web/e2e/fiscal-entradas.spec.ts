// Notas de entrada em XML (ADR-0054), com a API fictícia: guardar as notas, ver os impostos de cada item, as pendências e
// o envio da Matriz para a Filial com a nota. Nada sai da máquina: notas, CNPJs e produtos são fictícios.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { SUPPLIER, nfe, type FakeNfe } from "../tests/support/nfe";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

const MATRIZ = "11222333000181";

async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
const xmlFile = (input: FakeNfe) => ({
  name: `nota-${input.number}.xml`,
  mimeType: "text/xml",
  buffer: Buffer.from(nfe(input)),
});

for (const [width, theme] of [
  [1440, "light"],
  [375, "dark"],
] as const) {
  test.describe(`${width} px, ${theme}`, () => {
    test.beforeEach(async ({ page, context }) => {
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    });

    test("guarda as notas, mostra os impostos do item e as pendências", async ({ page }, info) => {
      await page.goto("/fiscal");
      await page
        .getByRole("navigation", { name: "Fiscal", exact: true })
        .getByRole("link", { name: "Notas de entrada (XML)", exact: true })
        .click();
      await expect(page.getByRole("heading", { name: "Notas de entrada (XML)", exact: true })).toBeVisible();
      await expect(page.getByText("Nenhuma nota guardada")).toBeVisible();
      await axe(page);

      await page.getByLabel("Enviar XML", { exact: true }).setInputFiles([
        xmlFile({
          number: 801,
          recipient: MATRIZ,
          taxes:
            "<ICMS><ICMS00><CST>00</CST><vBC>100.00</vBC><pICMS>19.00</pICMS><vICMS>19.00</vICMS></ICMS00></ICMS>" +
            "<PIS><PISAliq><CST>01</CST><vBC>100.00</vBC><pPIS>1.65</pPIS><vPIS>1.65</vPIS></PISAliq></PIS>",
        }),
        xmlFile({ number: 802, recipient: "99888777000100" }),
      ]);
      const results = page.getByRole("list", { name: "Resultado do envio" });
      await expect(results.getByRole("listitem")).toHaveCount(2);
      await expect(results.getByText(/Esta nota não é do CNPJ da unidade escolhida/)).toBeVisible();
      const notes = page.getByRole("region", { name: "Notas de entrada", exact: true });
      await expect(notes.getByRole("link", { name: "Nota 801", exact: true })).toBeVisible();
      await axe(page);
      await info.attach("lista", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      await page.getByRole("tab", { name: "Pendências (2)", exact: true }).click();
      await expect(page.getByRole("region", { name: "Recebimentos sem o XML" })).toBeVisible();
      await axe(page);
      await info.attach("pendências", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      await page.getByRole("tab", { name: "Notas", exact: true }).click();

      await notes.getByRole("link", { name: "Nota 801", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Nota 801", exact: true })).toBeVisible();
      await expect(page.getByRole("table", { name: "Impostos do item 1" })).toContainText(/19%/);
      await axe(page);
      await info.attach("nota", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "Baixar XML" }).click();
      expect((await download).suggestedFilename()).toMatch(/^NFe-\d{44}\.xml$/);
      // Nada da nota vai para o endereço da página.
      expect(new URL(page.url()).search).toBe("");
      expect(page.url()).not.toContain(SUPPLIER);
    });

    test("da Matriz para a Filial, o envio pede o XML da nota e mostra o que não confere", async ({ page }, info) => {
      const unit = (n: number, name: string, legalEntity: number) => ({
        id: `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
        name,
        code: `UN-0${n}`,
        legalEntityId: `30000000-0000-4000-8000-${String(legalEntity).padStart(12, "0")}`,
        companyRoot: "11222333",
      });
      await page.route("**/api/v1/stock/transfers/units", (route) =>
        route.fulfill({ json: { items: [unit(1, "Ponta Verde", 1), unit(9, "Filial fictícia", 9)] } }),
      );
      await page.route("**/api/v1/stock/transfers", (route) =>
        route.fulfill({
          status: 422,
          contentType: "application/problem+json",
          json: {
            type: "about:blank",
            title: "A NF-e de transferência não confere com o envio.",
            status: 422,
            code: "stock.transfer_nfe_mismatch",
            errors: [
              { path: "nfeKey", message: "Item 1: o CFOP não é de transferência (5.152 ou 5.409)." },
              { path: "nfeKey", message: "O lote enviado não está na nota." },
            ],
          },
        }),
      );
      await page.goto("/estoque/transferencias/enviar");
      await page.getByLabel("Destino", { exact: true }).selectOption({ label: "Filial fictícia" });
      await expect(page.getByLabel("Chave da NF-e de transferência")).toHaveCount(0);
      const lot = page.getByLabel("Lote 1", { exact: true });
      await lot.selectOption({ index: 1 });
      await page.getByLabel("Doses do lote 1", { exact: true }).fill("1");
      await page.getByLabel("Temperatura da caixa na saída (°C)", { exact: true }).fill("4,5");
      await page.getByRole("button", { name: "Revisar envio", exact: true }).click();
      await expect(page.getByText(/Envie o XML da NF-e de transferência/).first()).toBeVisible();

      const upload = page.getByLabel("Enviar o XML da nota", { exact: true });
      await upload.setInputFiles(xmlFile({ number: 811, recipient: MATRIZ }));
      await expect(page.getByText(/não é uma nota de transferência para Filial fictícia/)).toBeVisible();
      await upload.setInputFiles(xmlFile({ number: 812, issuer: MATRIZ, recipient: "12ABC34501DE35" }));
      await expect(page.getByText(/Nota 812 de/)).toBeVisible();
      await axe(page);
      await info.attach("envio", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      await page.getByRole("button", { name: "Revisar envio", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Confirmar envio", exact: true }).click();
      const problems = page.getByRole("list", { name: "O que não confere na nota" });
      await expect(problems.getByRole("listitem")).toHaveCount(2);
      await axe(page);
      await info.attach("divergências", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    });
  });
}
