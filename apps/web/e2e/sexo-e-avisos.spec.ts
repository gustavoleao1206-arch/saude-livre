// ADR-0069 e ADR-0025: E2E com mocks do card "Sexo pelo primeiro nome" (Importar planilhas) e das rotinas de avisos com
// três prazos, pela API fictícia: conferir não grava, preencher pede a confirmação; axe e sem rolagem horizontal a 375 px.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

async function tidy(page: Page) {
  const found = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(found.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

for (const width of [375, 1440]) {
  test(`sexo pelo primeiro nome (${String(width)}px): confere sem gravar e só preenche com a confirmação`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "admin");
    // A massa fictícia não tem paciente sem o sexo: a rota responde com os números de uma base importada.
    const writes: unknown[] = [];
    const preview = () => ({
      withoutSex: writes.length ? 200 : 1140,
      fillable: writes.length ? 0 : 940,
      female: writes.length ? 0 : 500,
      male: writes.length ? 0 : 440,
      ambiguousName: 200,
      checkedAt: new Date().toISOString(),
    });
    await page.route("**/api/v1/patients/sex-backfill/preview", (route) => route.fulfill({ json: preview() }));
    await page.route("**/api/v1/patients/sex-backfill", (route) => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { filled: 940, skipped: 0, preview: preview() } });
    });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/importar-planilhas");
    const card = page.getByRole("region", { name: "Sexo pelo primeiro nome" });
    await card.getByRole("button", { name: "Conferir" }).click();
    await expect(card.getByText("Pacientes sem o sexo informado:")).toBeVisible();
    const fill = card.getByRole("button", { name: "Preencher 940 cadastros" });
    await expect(fill).toBeEnabled();
    expect(writes).toEqual([]);
    await tidy(page);
    await fill.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("não informado pelo paciente");
    await tidy(page);
    await dialog.getByRole("button", { name: "Preencher" }).click();
    await expect(card.getByRole("status")).toHaveText("940 cadastros preenchidos.");
    expect(writes).toEqual([{ expectedFillable: 940 }]);
    await expect(card.getByText("Nada a preencher agora.")).toBeVisible();
  });

  test(`rotinas de avisos (${String(width)}px): três prazos com nome próprio e a compra desligada`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/configuracoes/avisos");
    await expect(page.getByRole("spinbutton", { name: "Avisar quantos dias antes de o título vencer" })).toHaveValue(
      "7",
    );
    await expect(page.getByRole("spinbutton", { name: "Avisar quantos dias antes de o lote vencer" })).toHaveValue(
      "30",
    );
    await expect(page.getByRole("switch", { name: "Sugestão de compra da semana" })).not.toBeChecked();
    await expect(page.getByRole("switch", { name: "Título vencendo nos próximos dias" })).toBeChecked();
    await tidy(page);
  });
}
