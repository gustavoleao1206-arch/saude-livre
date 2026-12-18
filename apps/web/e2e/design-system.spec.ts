import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { useProfile } from "./support/env";
const viewports = [
  { width: 360, height: 800 },
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1024, height: 900 },
  { width: 1440, height: 900 },
];
for (const viewport of viewports)
  for (const theme of ["light", "dark"])
    for (const route of ["/dashboard", "/dev/design-system"]) {
      test(`${route} · ${viewport.width}px · ${theme}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
        await page.emulateMedia({ reducedMotion: "reduce" });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });
        const response = await page.goto(route);
        if (process.env.CI && route === "/dev/design-system") {
          expect(response?.status()).toBe(404);
          return;
        }
        expect(response?.status()).toBe(200);
        await expect(
          page.getByRole("heading", { level: 1, name: route === "/dashboard" ? "Dashboard" : "Design system" }),
        ).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
          .toBe(true);
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(
          results.violations
            .filter((item) => ["serious", "critical"].includes(item.impact ?? ""))
            .map((item) => ({ id: item.id, nodes: item.nodes.map((node) => node.target) })),
        ).toEqual([]);
        await page.screenshot({
          path: `e2e/__screenshots__/T-0001/${route === "/dashboard" ? "dashboard" : "design-system"}-${viewport.width}-${theme}.png`,
          fullPage: true,
        });
        expect(errors).toEqual([]);
      });
    }
for (const viewport of [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
])
  test(`drawer prende o foco, fecha e devolve o foco ao gatilho (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/dashboard");
    const trigger = page.getByRole("button", { name: "Alternar menu lateral" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Navegação principal" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Dashboard", exact: true })).toBeFocused();
    // Uma volta inteira: todos os itens do menu e o retorno ao primeiro.
    const links = await dialog.getByRole("link").count();
    for (let index = 0; index < links + 3; index++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });
test("sidebar restaura cookie após recarregar", async ({ page }) => {
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Alternar menu lateral" }).click();
  await page.reload();
  await expect(page.locator('[data-slot="sidebar"]').first()).toHaveAttribute("data-state", "collapsed");
});
test("dashboard e shell sem dados fictícios: blocos honestos, sessão real, sino vazio, busca sem pacientes", async ({
  page,
}) => {
  await page.goto("/dashboard");
  const main = page.getByRole("main");
  for (const name of ["Vendas e caixa (M05)", "Registro de aplicações (M08)"])
    await expect(main.getByText(`Disponível quando o módulo de ${name} for implantado.`)).toBeVisible();
  // ADR-0045 (T-0075): o cartão do estoque mostra os lotes que vencem em 30 dias, com os números da API (aqui, da
  // API fictícia), sem dinheiro.
  await expect(main.getByRole("heading", { name: "Lotes vencendo em 30 dias", exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: /doses.*Ver vencimentos/ })).toHaveAttribute(
    "href",
    /^\/estoque\/lotes\?faixa=d0_7,d8_15,d16_30&unidade=/,
  );
  // M07a (T-0028): a agenda já está no painel, só com as contagens (sem nomes nem vacinas).
  for (const name of ["Agendamentos de hoje", "Próximos agendamentos"])
    await expect(main.getByRole("heading", { name, exact: true })).toBeVisible();
  // Dados da sessão (GET /me da API fictícia), não números inventados.
  const access = main.locator('[data-slot="card"]').filter({ has: page.getByRole("heading", { name: "Seu acesso" }) });
  await expect(access.getByText("Rede Saúde Livre · Demo", { exact: true })).toBeVisible();
  await expect(access.getByText("Administradora", { exact: true })).toBeVisible();
  await expect(access.getByText("Ponta Verde · Maceió/AL", { exact: true })).toBeVisible();
  // (T-0053) O painel gerencial mostra valores da API (aqui, da API fictícia); o resto da página não inventa números.
  await expect(main.getByRole("region", { name: "Painel gerencial" })).toBeVisible();
  const outside = await main.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelector('[aria-labelledby="management-title"]')?.remove();
    return copy.textContent ?? "";
  });
  expect(outside).not.toMatch(/R\$|\(demo\)|DEMO-0/);

  const nav = page.getByRole("navigation", { name: "Navegação principal" });
  await expect(nav.getByRole("link", { name: "Agendamentos" })).not.toContainText(/\d/);

  // M14 (T-0052): o sino da central de avisos, sem avisos na API fictícia.
  await page.getByRole("button", { name: "Avisos: 0 não vistos" }).click();
  await expect(page.getByText("Nenhum aviso nesta unidade.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Pesquisa global" }).click();
  const search = page.getByRole("dialog", { name: "Pesquisa global" });
  await expect(search.getByRole("group", { name: "Navegação" })).toBeVisible();
  await expect(search.getByRole("group", { name: "Pacientes" })).toHaveCount(0);
  await expect(search).not.toContainText(/\(demo\)|\*{3}\./);
});
test("dashboard de outro perfil: MFA opcional e atalhos conforme as permissões", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await page.goto("/dashboard");
  const main = page.getByRole("main");
  await expect(main.getByText("Opcional — não ativada (ative em Meu perfil)")).toBeVisible();
  const shortcuts = main.locator('[data-slot="card"]').filter({ has: page.getByRole("heading", { name: "Atalhos" }) });
  await expect(shortcuts.getByRole("link")).toHaveText(["Meu perfil"]);
});
test("menu segue as permissões da sessão (recepção e aplicador)", async ({ page, context }) => {
  // O perfil vem da sessão (GET /me na API fictícia), não mais da URL.
  await useProfile(context, "recepcao");
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Navegação principal" });
  await expect(nav.getByRole("link", { name: "Pacientes" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Estoque e lotes" })).toHaveCount(0);
  await useProfile(context, "aplicador");
  await page.goto("/dashboard");
  await expect(nav.getByRole("link", { name: "Estoque e lotes" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Pacientes" })).toHaveCount(0);
});
