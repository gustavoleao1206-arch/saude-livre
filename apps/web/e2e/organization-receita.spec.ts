// ADR-0022 (T-0042): E2E com mocks do cartão CNPJ e do endereço da unidade, pela API fictícia (e2e/support/
// fake-admin-api.ts), com o provedor simulado do mock: "Atualizar pela Receita" no CNPJ e o endereço na unidade nova.
// Acessibilidade (axe) e sem rolagem horizontal em 375 e 1440 px, nos temas claro e escuro.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

test.use({ reducedMotion: "reduce" });

async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map(
        (v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }),
      ),
    ).toEqual([]);
  }).toPass({ timeout: 8000, intervals: [200, 500, 1000] });
}
async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 1440])
    test(`cartão CNPJ: ${theme} ${String(width)}px, atualizar pela Receita, axe e largura`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await page.goto("/unidades");
      await page.getByRole("tab", { name: "Pessoas jurídicas (CNPJ)" }).click();
      const row = page.getByRole("row").filter({ hasText: "Saúde Livre Alagoas · CNPJ demo 01" });
      await row.getByRole("button", { name: /^Ações: / }).click();
      await page.getByRole("menuitem", { name: "Alterar" }).click();
      const sheet = page.getByRole("dialog");
      // A massa do administrador é a mesma nos casos que rodam em paralelo: o CNPJ pode já ter sido consultado.
      await sheet.getByRole("button", { name: "Atualizar pela Receita" }).click();
      await expect(sheet.getByText("Cartão atualizado pela Receita.")).toBeVisible();
      await expect(sheet.getByText("Consulta simulada: sem valor oficial.")).toBeVisible();
      await expect(sheet.getByText(/8630-5\/06/)).toBeVisible();
      await fits(page);
      await axe(page);
    });

test("endereço da unidade: os campos opcionais na unidade nova e o resumo na lista", async ({ page }) => {
  await page.goto("/unidades");
  await page.getByRole("tab", { name: "Unidades", exact: true }).click();
  await page.getByRole("button", { name: "Nova unidade" }).click();
  const unit = page.getByRole("dialog", { name: "Nova unidade" });
  await unit.getByLabel("Pessoa jurídica (CNPJ)").selectOption({ index: 1 });
  await unit.getByLabel("Nome da unidade").fill("Unidade Endereço E2E");
  await unit.getByLabel("Código", { exact: true }).fill("END-E2E");
  await unit.getByLabel("Cidade").fill("Maceió");
  await unit.getByLabel("UF", { exact: true }).selectOption("AL");
  await unit.getByLabel("Fuso horário").selectOption("America/Maceio");
  await unit.getByLabel("CEP (opcional)").fill("57073-470");
  await unit.getByLabel("Logradouro (opcional)").fill("Rua de Teste");
  await unit.getByLabel("Número (opcional)").fill("10");
  await unit.getByLabel("Bairro (opcional)").fill("Centro");
  await unit.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(unit).not.toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "Unidade Endereço E2E" });
  await expect(row.getByText(/Rua de Teste/)).toBeVisible();
  await expect(row.getByText(/57073-470/)).toBeVisible();
});
