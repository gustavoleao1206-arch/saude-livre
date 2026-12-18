// M12 (T-0040): E2E com mocks das telas dos relatórios, pela API fictícia (e2e/support/fake-reports-api.ts), com o mock
// da T-0040 por trás do HTTP: o catálogo, o relatório com os filtros, o CSV, a impressão e o perfil que só vê.
// Acessibilidade (axe) e sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro. Só agregados (RL4).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

async function settled(page: Page) {
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
}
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
  for (const width of [375, 768, 1440])
    test(`relatórios: ${theme} ${String(width)}px, axe e largura`, async ({ page, context }) => {
      test.setTimeout(120000);
      await useProfile(context, "gerente");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);

      await page.goto("/relatorios");
      await settled(page);
      await expect(page.getByRole("link", { name: "Doses aplicadas" })).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await fits(page);
      await axe(page);

      // O relatório com o padrão (últimos 30 dias, a unidade ativa) e o movimento do estoque por lote, o mais largo.
      for (const url of ["/relatorios/doses-aplicadas", "/relatorios/movimento-do-estoque?groupBy=lot"]) {
        await page.goto(url);
        await settled(page);
        await expect(page.getByRole("table")).toBeVisible();
        await fits(page);
        await axe(page);
      }
    });

test("relatórios: filtros na URL, CSV com o nome da API e a impressão uma vez", async ({ page, context }) => {
  test.setTimeout(120000);
  await useProfile(context, "gerente");
  await context.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed += 1;
    };
  });
  await page.goto("/relatorios/perdas");
  await settled(page);
  await page.getByLabel("Agrupamento", { exact: true }).selectOption("vaccine");
  await page.getByLabel("Comparação", { exact: true }).selectOption("previous_period");
  await page.getByRole("button", { name: "Gerar relatório", exact: true }).click();
  await expect(page).toHaveURL(/groupBy=vaccine/);
  await expect(page).toHaveURL(/compare=previous_period/);
  await settled(page);
  // Só filtros na URL: nenhuma outra chave.
  const keys = [...new URL(page.url()).searchParams.keys()];
  expect(
    keys.every((k) =>
      ["unitIds", "from", "to", "groupBy", "compare", "vaccineId", "packageId", "lossReason"].includes(k),
    ),
  ).toBe(true);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Baixar CSV (Excel)", exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^perdas_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
  await expect(page.getByText("Arquivo gerado. A exportação fica registrada na auditoria.")).toBeVisible();

  const [popup] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("link", { name: /Imprimir ou salvar em PDF/ }).click(),
  ]);
  await popup.waitForLoadState();
  await expect(popup.getByText(/uso interno/)).toBeVisible();
  await expect.poll(() => popup.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
});

test("relatórios: o Auditor vê, mas não exporta", async ({ page, context }) => {
  await useProfile(context, "auditor");
  await page.goto("/relatorios/doses-aplicadas");
  await settled(page);
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("button", { name: "Baixar CSV (Excel)", exact: true })).toBeDisabled();
});
