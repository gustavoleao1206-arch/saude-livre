import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { patientId } from "../src/mocks/patients/store";
import { useProfile } from "./support/env";
test.beforeEach(async ({ context }) => {
  await useProfile(context, "admin");
});
test("registra, revoga parcialmente e revoga todos os canais", async ({ page }) => {
  await page.goto(`/pacientes/${patientId(1)}`);
  const section = page.getByRole("region", { name: "Consentimentos de comunicação", exact: true });
  await section.getByRole("button", { name: /^Ações: .*lembretes de vacinação/i }).click();
  await page.getByRole("menuitem", { name: "Alterar" }).click();
  let dialog = page.getByRole("dialog", { name: "Autorizar", exact: true });
  await expect(dialog.getByLabel("WhatsApp", { exact: true })).toBeChecked();
  await dialog.getByLabel("SMS", { exact: true }).check();
  await dialog.getByLabel("Forma *").selectOption("digital");
  await dialog.getByRole("button", { name: "Salvar registro" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(section.getByText("Canais: WhatsApp, SMS", { exact: true })).toBeVisible();
  await section.getByRole("button", { name: /^Ações: .*lembretes de vacinação/i }).click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  dialog = page.getByRole("dialog", { name: "Retirar canais" });
  await dialog.getByLabel("SMS", { exact: true }).uncheck();
  await dialog.getByLabel("Forma *").selectOption("digital");
  await dialog.getByRole("button", { name: "Salvar registro" }).click();
  await expect(dialog).toHaveCount(0);
  await section.getByRole("button", { name: /^Ações: .*lembretes de vacinação/i }).click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  await dialog.getByLabel("WhatsApp", { exact: true }).uncheck();
  await expect(dialog.getByLabel("Versão do termo *")).toHaveCount(0);
  await dialog.getByLabel("Forma *").selectOption("digital");
  await dialog.getByRole("button", { name: "Salvar registro" }).click();
  await expect(section.getByText("Canais: Nenhum — revogação total")).toBeVisible();
});
for (const width of [375, 768, 1440])
  for (const theme of ["light", "dark"]) {
    test(`consentimentos: axe e largura ${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const route of [`/pacientes/${patientId(3)}`, "/pacientes/novo"]) {
        await page.goto(route);
        if (route.endsWith("novo")) {
          // T-0069: o cadastro novo não registra consentimentos; eles ficam na página do paciente.
          await expect(page.getByRole("heading", { name: "Novo cadastro", exact: true })).toBeVisible();
          await expect(page.getByRole("heading", { name: "Consentimentos (opcional)" })).toHaveCount(0);
        } else {
          await expect(page.getByRole("heading", { name: "Consentimentos de comunicação", exact: true })).toBeVisible();
        }
        await expect(page.getByText("Carregando registros…")).toHaveCount(0);
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
          .toBe(true);
        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual([]);
      }
      await page.goto(`/pacientes/${patientId(3)}`);
      await page.getByRole("button", { name: /^Ações: .*lembretes de vacinação/i }).click();
      await page.getByRole("menuitem", { name: "Excluir" }).click();
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual([]);
    });
  }

test("trocar responsável na autorização exige remarcar os canais", async ({ page }) => {
  await page.goto(`/pacientes/${patientId(3)}`);
  await page.getByRole("button", { name: /^Ações: .*lembretes de vacinação/i }).click();
  await page.getByRole("menuitem", { name: "Alterar" }).click();
  const dialog = page.getByRole("dialog", { name: "Autorizar", exact: true });
  await expect(dialog.getByLabel("WhatsApp", { exact: true })).toBeChecked();
  await dialog.getByLabel("Quem autorizou *").selectOption(patientId(2));
  await expect(dialog.getByLabel("WhatsApp", { exact: true })).not.toBeChecked();
  await expect(dialog.getByText("Outra pessoa autorizando: marque os canais que ela autoriza agora")).toBeVisible();
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual([]);
  await dialog.getByLabel("SMS", { exact: true }).check();
  await dialog.getByLabel("Forma *").selectOption("digital");
  await dialog.getByRole("button", { name: "Salvar registro" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Canais: SMS", { exact: true })).toBeVisible();
});
