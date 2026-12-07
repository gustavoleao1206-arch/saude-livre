import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { useProfile } from "./support/env";
test.beforeEach(async ({ context }) => {
  await useProfile(context, "admin");
});
// ADR-0043 (06/12/2026): o cadastro autoriza a comunicação; os termos de consentimento saíram de Configurações.
test("configurações sem os termos de consentimento", async ({ page }) => {
  await page.goto("/configuracoes");
  await expect(page.getByRole("switch", { name: "Exigir MFA de todos os usuários" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Termos de consentimento" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Nova versão" })).toHaveCount(0);
});
for (const width of [375, 1440])
  for (const theme of ["light", "dark"]) {
    test(`configurações: axe e largura ${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/configuracoes");
      await expect(page.getByRole("switch", { name: "Exigir MFA de todos os usuários" })).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
      for (const action of ["page", "mfa"]) {
        if (action === "mfa") await page.getByRole("switch", { name: "Exigir MFA de todos os usuários" }).click();
        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual([]);
      }
    });
  }
