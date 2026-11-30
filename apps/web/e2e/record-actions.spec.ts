// T-0034 ("Alterar" e "Excluir", parte 1): E2E com mocks, pela API fictícia (e2e/support/fake-commerce-api.ts), do
// menu de ações e da confirmação com o efeito real: o estorno da transferência por outra pessoa, o preço em vigor que
// não se cancela e a anulação do registro de contato do CRM pelo autor. Axe e sem rolagem horizontal em 375 e 1440 px,
// nos temas claro e escuro.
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

test("transferência: o estorno por outra pessoa, com motivo, e o selo Estornada", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/transferencias");
  await settled(page);
  await page
    .getByRole("button", { name: /^Ações: Depósito/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  const dialog = page.getByRole("dialog", { name: "Excluir esta transferência?" });
  await expect(dialog).toBeVisible();
  await axe(page);
  // O motivo é obrigatório (3 a 300 caracteres): sem ele, o botão fica desabilitado.
  await expect(dialog.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
  await dialog.getByLabel("Motivo", { exact: true }).fill("Depósito não foi feito");
  await dialog.getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(dialog).toHaveCount(0);
  await settled(page);
  await expect(page.locator("main").getByText("Estornada").first()).toBeVisible();
  await expect(
    page
      .locator("main")
      .getByText(/Depósito não foi feito/)
      .first(),
  ).toBeVisible();
});

test("preço: o em vigor não se exclui, com o motivo em texto", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/vendas/precos");
  await settled(page);
  await page
    .getByRole("button", { name: /^Histórico de / })
    .first()
    .click();
  const history = page.getByRole("dialog");
  await history
    .getByRole("button", { name: /^Ações: / })
    .first()
    .click();
  const remove = page.getByRole("menuitem", { name: "Excluir" });
  await expect(remove).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByText("Preço em vigor: para trocá-lo, cadastre um preço novo.").first()).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Alterar" })).toBeVisible();
  await page.keyboard.press("Escape");
  await axe(page);
});

test("CRM: o autor anula o próprio registro, com o motivo da lista fechada", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await page.goto("/crm");
  await settled(page);
  const card = page.locator("main").locator("article, li, tr, section").filter({ hasText: "Ana Exemplo CRM" }).first();
  await card.getByRole("button", { name: "Registrar contato" }).click();
  const register = page.getByRole("dialog");
  await register.getByLabel("Canal").selectOption("whatsapp");
  await register.getByLabel("Resultado").selectOption("no_answer");
  await register.getByRole("button", { name: "Salvar contato" }).click();
  await expect(register).toHaveCount(0);

  await page.goto("/crm/historico");
  await settled(page);
  await page
    .getByRole("button", { name: /^Ações: Ana Exemplo CRM/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  const dialog = page.getByRole("dialog", { name: "Excluir este registro de contato?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("textarea")).toHaveCount(0);
  await dialog
    .getByRole("radiogroup", { name: "Motivo da anulação" })
    .getByRole("radio", { name: "Resultado errado" })
    .check();
  await axe(page);
  await dialog.getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(dialog).toHaveCount(0);
  await settled(page);
  await expect(page.locator("main").getByText("Anulado").first()).toBeVisible();
  await expect(page.locator("main").getByText("Resultado errado").first()).toBeVisible();
});

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 1440])
    test(`"Alterar" e "Excluir": ${theme} ${String(width)}px, axe e largura`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await useProfile(context, "admin");
      await page.goto("/financeiro/transferencias");
      await settled(page);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await page
        .getByRole("button", { name: /^Ações: / })
        .first()
        .click();
      await expect(page.getByRole("menuitem", { name: "Excluir" })).toBeVisible();
      await fits(page);
      await axe(page);
      await page.keyboard.press("Escape");

      await page.goto("/vendas/precos");
      await settled(page);
      await page
        .getByRole("button", { name: /^Histórico de / })
        .first()
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await fits(page);
      await axe(page);

      await page.goto("about:blank");
      await useProfile(context, "recepcao");
      await page.goto("/crm/historico");
      await settled(page);
      await fits(page);
      await axe(page);
    });

// T-0049 (parte 2, o financeiro): o menu de ações aberto nas telas do financeiro, com axe e sem rolagem horizontal.
for (const [theme, width] of [
  ["light", 375],
  ["dark", 1440],
] as const)
  test(`financeiro: menu de ações ${theme} ${String(width)}px, axe e largura`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await useProfile(context, "admin");
    for (const url of [
      "/financeiro/contas",
      "/financeiro/categorias",
      "/financeiro/adquirentes",
      "/financeiro/pagar",
    ]) {
      await page.goto(url);
      await settled(page);
      await page
        .getByRole("button", { name: /^Ações: / })
        .first()
        .click();
      await expect(page.getByRole("menuitem").first()).toBeVisible();
      await fits(page);
      await axe(page);
      await page.keyboard.press("Escape");
    }
  });
