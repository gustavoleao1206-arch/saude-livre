import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { patientId } from "../src/mocks/patients/store";
import { useProfile } from "./support/env";
// ADR-0043 (06/12/2026): o paciente, ao se cadastrar, já autoriza a comunicação. A ficha não tem mais a seção de
// consentimentos (T-0073), e o cadastro novo não pede consentimento desde a T-0069.
test.beforeEach(async ({ context }) => {
  await useProfile(context, "admin");
});
for (const width of [375, 768, 1440])
  for (const theme of ["light", "dark"]) {
    test(`ficha e cadastro sem consentimentos: axe e largura ${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const route of [`/pacientes/${patientId(3)}`, "/pacientes/novo"]) {
        await page.goto(route);
        if (route.endsWith("novo")) {
          await expect(page.getByRole("heading", { name: "Novo cadastro", exact: true })).toBeVisible();
        } else {
          await expect(page.getByRole("heading", { name: "Situação", exact: true })).toBeVisible();
        }
        await expect(page.getByRole("heading", { name: /Consentimentos/ })).toHaveCount(0);
        await expect(page.getByRole("button", { name: /^Ações: .*lembretes de vacinação/i })).toHaveCount(0);
        await expect(page.getByText("Carregando registros…")).toHaveCount(0);
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
          .toBe(true);
        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual([]);
      }
    });
  }
