// Menu em oito grupos, Frente de caixa separada de Vendas e Contábil só da rede (ADR-0052, etapa 1), com a API fictícia.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });
const GROUPS = [
  "Visão geral",
  "Atendimento",
  "Comercial e marketing",
  "Suprimentos e estoque",
  "Financeiro",
  "Fiscal",
  "Contábil",
  "Gestão e administração",
];
const labels = (page: Page) =>
  page.getByRole("navigation", { name: "Navegação principal" }).locator('[data-slot="sidebar-group-label"]');
async function axe(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
}

for (const theme of ["light", "dark"] as const)
  test(`oito grupos na ordem, sem falha de acessibilidade no computador e no celular · ${theme}`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "admin");
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/dashboard");
    await expect(labels(page)).toHaveText(GROUPS);
    await axe(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole("button", { name: "Alternar menu lateral" }).click();
    const last = page.getByRole("dialog").getByRole("link", { name: "Configurações", exact: true });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await axe(page);
  });

test("cada item do menu do administrador abre a tela dele", async ({ page, context }) => {
  test.setTimeout(180_000);
  await useProfile(context, "admin");
  await page.goto("/dashboard");
  const menu = page.getByRole("navigation", { name: "Navegação principal" });
  const hrefs = await menu.getByRole("link").evaluateAll((links) => links.map((a) => a.getAttribute("href")!));
  expect(hrefs.length).toBeGreaterThan(25);
  for (const href of hrefs) {
    const response = await page.goto(href);
    expect(response?.status(), href).toBe(200);
    expect(new URL(page.url()).pathname, href).toBe(href);
    await expect(menu.locator(`a[href="${href}"]`)).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1 }).first(), href).toBeVisible();
    await expect(page.getByText("Você não tem acesso a esta área"), href).toHaveCount(0);
  }
});

test("a Exportação contábil abre pelo menu com os CNPJs da rede", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/dashboard");
  await page
    .getByRole("navigation", { name: "Navegação principal" })
    .getByRole("link", { name: "Exportação contábil", exact: true })
    .click();
  await expect(page).toHaveURL(/\/contabil\/exportacao$/);
  const main = page.getByRole("main");
  await expect(main.getByLabel("CNPJ")).toBeVisible();
  await expect(main.getByRole("region", { name: "O que vai no pacote" })).toContainText("notas-fiscais.csv");
});

test("o Gerente vê o Financeiro e o Fiscal da unidade, e o Contábil não", async ({ page, context }) => {
  await useProfile(context, "gerente");
  await page.goto("/dashboard");
  await expect(labels(page)).toHaveText(GROUPS.filter((g) => g !== "Contábil"));
  const menu = page.getByRole("navigation", { name: "Navegação principal" });
  for (const name of ["Frente de caixa", "Contas a pagar", "Contas a receber", "Notas emitidas"])
    await expect(menu.getByRole("link", { name, exact: true })).toBeVisible();
  for (const name of ["Emitidas e recebidas", "Configuração fiscal", "Exportação contábil"])
    await expect(menu.getByRole("link", { name, exact: true })).toHaveCount(0);
  // Pelo endereço direto: sem acesso, e nada é buscado.
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/accounting-export")) calls.push(r.url());
  });
  await page.goto("/contabil/exportacao");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(calls).toEqual([]);
});

test("o endereço antigo do caixa leva à Frente de caixa, com o recebimento", async ({ page, context }) => {
  await useProfile(context, "caixa");
  await page.goto("/vendas/caixa");
  await expect(page).toHaveURL(/\/caixa$/);
  await expect(page.getByRole("heading", { level: 1, name: "Frente de caixa" })).toBeVisible();
  const query = "receber=90000000-0000-4000-8000-000000000703&unidade=20000000-0000-4000-8000-000000000001";
  await page.goto(`/vendas/caixa?${query}&outro=x`);
  await expect(page).toHaveURL(new RegExp(`/caixa\\?${query}$`));
  await page.goto("/vendas/caixa?receber=https://exemplo.test");
  await expect(page).toHaveURL(/\/caixa$/);
});
