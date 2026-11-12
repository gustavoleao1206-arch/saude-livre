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
    for (let index = 0; index < 24; index++) {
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
test("estados de demonstração do dashboard", async ({ page }) => {
  test.skip(!!process.env.CI, "Controles de demonstração são desativados em produção.");
  for (const state of ["loading", "empty", "error"]) {
    await page.goto(`/dashboard?state=${state}`);
    if (state === "loading") await expect(page.getByLabel("Carregando dashboard")).toBeVisible();
    if (state === "empty") await expect(page.getByText("Seu dia começa aqui")).toBeVisible();
    if (state === "error") {
      await page.getByRole("button", { name: "Tentar novamente" }).click();
      await expect(page.getByRole("heading", { name: "Vendas do dia" })).toBeVisible();
    }
  }
});
test("menu segue as permissões da sessão (recepção e aplicador)", async ({ page, context }) => {
  // O perfil vem da sessão (GET /me na API fictícia), não mais da URL.
  await useProfile(context, "recepcao");
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Navegação principal" });
  await expect(nav.getByRole("link", { name: "Pacientes" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Estoque de vacinas" })).toHaveCount(0);
  await useProfile(context, "aplicador");
  await page.goto("/dashboard");
  await expect(nav.getByRole("link", { name: "Estoque de vacinas" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Pacientes" })).toHaveCount(0);
});
