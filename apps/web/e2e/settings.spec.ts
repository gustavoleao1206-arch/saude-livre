import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { useProfile } from "./support/env";
test.beforeEach(async ({ context }) => {
  await useProfile(context, "admin");
});
test("cria rascunho e publica termo com os CNPJs controladores", async ({ page }) => {
  await page.goto("/configuracoes");
  await page.getByRole("button", { name: "Nova versão" }).click();
  await page
    .getByLabel("Texto do termo *")
    .fill("Texto fictício revisado para consentimento de lembretes de vacinação por canal.");
  await page.getByRole("button", { name: "Salvar rascunho" }).click();
  const draft = page.getByRole("article", { name: "Lembretes de vacinação, versão 2" });
  await draft.getByRole("button", { name: "Publicar", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Publicar termo?" });
  await expect(dialog.getByText(/11.222.333\/0001-81/)).toBeVisible();
  await dialog.getByRole("button", { name: "Confirmar publicação" }).click();
  await expect(page.getByText("Versão 2 · Publicado", { exact: true })).toBeVisible();
  await expect(draft.getByRole("button", { name: "Publicar", exact: true })).toHaveCount(0);
});
for (const width of [375, 1440])
  for (const theme of ["light", "dark"]) {
    test(`configurações: axe e largura ${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/configuracoes");
      await expect(page.getByRole("heading", { name: "Termos de consentimento", exact: true })).toBeVisible();
      await expect(page.getByText("Carregando registros…")).toHaveCount(0);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
      for (const action of ["page", "mfa", "draft"]) {
        if (action === "mfa") await page.getByRole("switch", { name: "Exigir MFA de todos os usuários" }).click();
        if (action === "draft") {
          await page.getByRole("button", { name: "Cancelar", exact: true }).click();
          await page.getByRole("button", { name: "Nova versão" }).click();
        }
        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual([]);
      }
    });
  }
