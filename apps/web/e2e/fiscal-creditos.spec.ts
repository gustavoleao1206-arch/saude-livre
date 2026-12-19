// Créditos de CBS e IBS (ADR-0054 §14), com a API fictícia: as notas de 2027 trazem a sugestão, e o Financeiro confirma,
// recusa ou estorna. Nada sai da máquina: notas, CNPJs e produtos são fictícios.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { creditTaxes, nfe, type FakeNfe } from "../tests/support/nfe";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

const syringe = (number: number, input: Partial<FakeNfe> = {}) => ({
  name: `nota-${number}.xml`,
  mimeType: "text/xml",
  buffer: Buffer.from(
    nfe({
      number,
      recipient: "11222333000181",
      issuedOn: "2027-01-10",
      description: `Seringa descartável de 3 ml com agulha, lote ${number}`,
      ncm: "90183111",
      taxes: creditTaxes("0.90", "0.10"),
      ...input,
    }),
  ),
});

async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const [width, theme] of [
  [1440, "light"],
  [375, "dark"],
] as const) {
  test(`confirma, recusa e estorna os créditos (${width} px, ${theme})`, async ({ page, context }, info) => {
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    const shot = async (name: string) =>
      info.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    await page.goto("/fiscal/entradas");
    await page
      .getByLabel("Enviar XML", { exact: true })
      .setInputFiles([
        syringe(901),
        syringe(902),
        syringe(903, { taxRegime: "1" }),
        syringe(904, { issuedOn: "2026-12-10" }),
      ]);
    await expect(page.getByRole("list", { name: "Resultado do envio" }).getByRole("listitem")).toHaveCount(4);
    await page
      .getByRole("navigation", { name: "Fiscal", exact: true })
      .getByRole("link", { name: "Créditos de CBS e IBS", exact: true })
      .click();
    await expect(page.getByRole("heading", { name: "Créditos de CBS e IBS", exact: true })).toBeVisible();

    const list = page.getByRole("region", { name: "Lista de créditos", exact: true });
    const open = (number: number) =>
      list.getByRole("button", { name: new RegExp(`^Abrir crédito .* nota ${number}$`) });
    await expect(open(903)).toBeVisible();
    await expect(open(904)).toHaveCount(0);
    await axe(page);
    await shot("lista");

    await list.getByLabel("Selecionar os 2 sugeridos", { exact: true }).check();
    await list.getByRole("button", { name: "Confirmar selecionados (2)", exact: true }).click();
    const batch = page.getByRole("dialog", { name: "Confirmar 2 créditos", exact: true });
    await axe(page);
    await shot("confirmação");
    await batch.getByRole("button", { name: "Confirmar créditos", exact: true }).click();
    await expect(page.getByText("2 créditos confirmados.", { exact: true })).toBeVisible();
    await expect(page.getByText(/^R\$\s2,00$/)).toBeVisible();

    // O fornecedor do Simples: a regra pede conferência, e o Financeiro recusa com o motivo.
    await open(903).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("region", { name: "Sugestão", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Recusar crédito", exact: true }).click();
    await dialog.getByLabel(/^Motivo/).fill("Fornecedor não informou o recolhimento");
    await axe(page);
    await shot("recusa");
    await dialog.locator("form").getByRole("button", { name: "Recusar crédito", exact: true }).click();
    await expect(page.getByText("Crédito recusado.", { exact: true })).toBeVisible();
    await expect(page.getByText("Nada esperando decisão")).toBeVisible();

    await list.getByRole("combobox", { name: "Situação", exact: true }).selectOption("confirmed");
    await open(901).click();
    await dialog.getByRole("button", { name: "Estornar crédito", exact: true }).click();
    await dialog.getByLabel(/^Motivo/).selectOption("returned");
    await dialog.getByLabel(/^O que aconteceu/).fill("Caixa devolvida ao fornecedor");
    await axe(page);
    await shot("estorno");
    await dialog.locator("form").getByRole("button", { name: "Estornar crédito", exact: true }).click();
    await expect(page.getByText("Crédito estornado.", { exact: true })).toBeVisible();
    await expect(page.getByText(/^R\$\s1,00$/)).toBeVisible();

    await list.getByRole("combobox", { name: "Situação", exact: true }).selectOption("reversed");
    await open(901).click();
    await expect(dialog.getByRole("region", { name: "Histórico", exact: true }).getByRole("listitem")).toHaveCount(2);
    await axe(page);
    await shot("histórico");
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Perdas (0)", exact: true }).click();
    await expect(page.getByText("Nenhuma perda para decidir")).toBeVisible();
    await axe(page);
  });
}
