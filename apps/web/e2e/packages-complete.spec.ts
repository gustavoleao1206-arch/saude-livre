// M09 (T-0036): E2E com mocks das telas novas dos pacotes, pela API fictícia (e2e/support/fake-commerce-api.ts), com os
// mocks da T-0036 por trás do HTTP: o detalhe com o resumo comercial e o duplicar, as abas Relatórios e Demanda para
// compras (T-0043) e a aba "Meus pacotes" da ficha. Acessibilidade (axe) e sem rolagem horizontal em 375, 768 e 1440 px, nos
// temas claro e escuro.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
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
async function confirmIfAsked(scope: Page | Locator) {
  const check = scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
}

/** Monta o pacote pela tela (gripe, 2 doses com 30 dias de intervalo) e abre o detalhe. */
async function createPackage(page: Page, name: string) {
  await page.goto("/pacotes/novo");
  await settled(page);
  await page.getByLabel("Nome do pacote", { exact: true }).fill(name);
  const vaccine = page.getByLabel("Vacina 1", { exact: true });
  const option = vaccine.locator("option", { hasText: /Influenza|Gripe/i }).first();
  await vaccine.selectOption((await option.getAttribute("value"))!);
  await page.getByLabel("Número de doses da vacina 1", { exact: true }).fill("2");
  await page.getByLabel("Intervalo sugerido em dias da vacina 1", { exact: true }).fill("30");
  await confirmIfAsked(page);
  await page.getByRole("button", { name: "Salvar pacote", exact: true }).click();
  await page.getByRole("link", { name: `Abrir ${name}`, exact: true }).click();
  await expect(page).toHaveURL(/\/pacotes\/[0-9a-f-]{36}$/);
  await settled(page);
}

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1440])
    test(`pacotes completos: ${theme} ${String(width)}px, axe e largura`, async ({ page, context }) => {
      test.setTimeout(180000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);

      // Detalhe do pacote: as condições da versão e o resumo comercial na unidade ativa.
      await createPackage(page, `Pacote E2E ${theme} ${String(width)}`);
      await expect(page.getByRole("heading", { name: "Resumo comercial na unidade ativa" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Duplicar", exact: true })).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await fits(page);
      await axe(page);

      // (T-0043) Os relatórios e a demanda para as compras são abas de Pacotes, com a exportação do M12 para quem tem
      // `reports.export`; os endereços de Gestão › Relatórios levam para as abas.
      const tab = (name: string) => page.getByRole("navigation", { name: "Pacotes" }).getByRole("link", { name });
      await page.goto("/pacotes/demanda");
      await settled(page);
      await expect(page.locator("main").getByRole("heading", { level: 1, name: "Pacotes" })).toBeVisible();
      await expect(tab("Demanda para compras")).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("button", { name: "Baixar CSV (Excel)" })).toBeVisible();
      await fits(page);
      await axe(page);
      await page.goto("/pacotes/relatorios");
      await expect(page).toHaveURL(/\/pacotes\/relatorios$/);
      await settled(page);
      await expect(tab("Relatórios")).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("table", { name: "Relatório por pacote" })).toBeAttached();
      await expect(page.getByRole("table", { name: "Relatório por vacina" })).toBeAttached();
      await expect(page.getByRole("link", { name: /Imprimir ou salvar em PDF/ })).toHaveAttribute(
        "href",
        /^\/relatorios\/pacotes\/imprimir\?.*groupBy=package/,
      );
      await fits(page);
      await axe(page);
      await page.goto("/relatorios/pacotes");
      await expect(page).toHaveURL(/\/pacotes\/relatorios$/);
      await page.goto("/relatorios/demanda-para-compras");
      await expect(page).toHaveURL(/\/pacotes\/demanda$/);

      // A aba "Meus pacotes" da ficha de uma pessoa do mock.
      await page.goto("/pacientes?aba=buscar");
      await settled(page);
      await page.getByLabel("Buscar pessoa").fill("Ana Família Exemplo");
      await page.getByRole("button", { name: "Buscar", exact: true }).click();
      await page.getByRole("link", { name: "Ana Família Exemplo" }).first().click();
      await expect(page).toHaveURL(/\/pacientes\/[0-9a-f-]{36}$/);
      await settled(page);
      await page.getByRole("tab", { name: "Meus pacotes", exact: true }).click();
      await settled(page);
      await expect(page.getByRole("region", { name: "Meus pacotes" })).toBeVisible();
      // As abas que quebram de linha ficam dentro da lista, sem cobrir o conteúdo da aba (target-size na CI).
      await expect
        .poll(() =>
          page.getByRole("tablist", { name: "Ficha do paciente" }).evaluate((list) => {
            const bottom = list.getBoundingClientRect().bottom + 0.5;
            return [...list.querySelectorAll('[role="tab"]')].every((t) => t.getBoundingClientRect().bottom <= bottom);
          }),
        )
        .toBe(true);
      await fits(page);
      await axe(page);
    });

test("duplicar o pacote: a composição e as condições, com outro nome", async ({ page, context }) => {
  await useProfile(context, "admin");
  await createPackage(page, "Pacote para duplicar");
  await page.getByRole("button", { name: "Duplicar", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/nome/i).first().fill("Pacote duplicado E2E");
  await confirmIfAsked(dialog);
  await dialog
    .getByRole("button", { name: /Duplicar/ })
    .last()
    .click();
  await settled(page);
  await expect(page.locator("main").getByText("Pacote duplicado E2E").first()).toBeVisible();
});
