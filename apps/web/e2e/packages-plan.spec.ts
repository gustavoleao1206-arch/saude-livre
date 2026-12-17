import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";
import { packageFixture, catalogFixture } from "../tests/packages/catalog-fixture";

test.skip(process.env.PACKAGE_WORKSPACE_UNITS !== "*", "Assistente de pacotes optativo");
test.use({ reducedMotion: "reduce" });
const next = (page: Page) => page.getByRole("button", { name: "Continuar", exact: true }).click();
async function prepare(page: Page) {
  await page.route("**/api/v1/vaccine-packages/offers?*", async (route) => {
    const url = new URL(route.request().url());
    const book = catalogFixture(url.searchParams.get("unitId")!, []);
    book.termId = null;
    return route.fulfill({ json: book });
  });
  await page.goto("/pacotes/novo");
  await expect(page.getByLabel("Nome do pacote", { exact: true })).toBeVisible();
}
async function check(page: Page, key: string) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.mouse.move(1, 1);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])])).toEqual([]);
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({
      path: process.env.CCA_EVIDENCE + "/assistente-" + key + ".png",
      fullPage: true,
      animations: "disabled",
    });
}
for (const theme of ["light", "dark"])
  for (const width of [1280, 768, 390]) {
    test("Assistente por teclado · " + theme + " · " + width, async ({ page, context }) => {
      test.setTimeout(100000);
      await useProfile(context, "admin");
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 915 });
      await prepare(page);
      await page.getByLabel("Nome do pacote", { exact: true }).fill("Cuidado em família");
      await page.getByLabel("Idade inicial (meses)").fill("0");
      await page.getByLabel("Idade final (meses)").fill("36");
      await check(page, "identificacao-" + theme + "-" + width);
      await next(page);
      const search = page.getByLabel("Buscar vacina");
      await search.fill("influ");
      await search.press("Enter");
      await page.getByLabel("Número de doses da vacina 1").fill("3");
      await search.fill("amarela");
      await search.press("Enter");
      await page.getByLabel("Número de doses da vacina 2").fill("2");
      await expect(page.getByText("2 vacinas · 5 doses", { exact: true }).first()).toBeVisible();
      await check(page, "doses-" + theme + "-" + width);
      await next(page);
      await page.getByLabel("Valor final (R$)").fill("900,00");
      await page.getByText(/Gestão · Custo/).click();
      await expect(page.getByText(/Margem bruta estimada · R\$ 270,00 \(30%\)/)).toBeVisible();
      await check(page, "preco-" + theme + "-" + width);
      await next(page);
      await expect(page.getByRole("button", { name: "Salvar pacote", exact: true })).toBeDisabled();
      await check(page, "revisao-" + theme + "-" + width);
    });
  }
test("Preserva ordem, protege a revisão de outra aba e mantém os limites", async ({ context, page }) => {
  await useProfile(context, "admin");
  await prepare(page);
  await page.getByLabel("Nome do pacote", { exact: true }).fill("Modelo da equipe");
  await page.getByLabel("Idade inicial (meses)").fill("12");
  await page.getByLabel("Idade final (meses)").fill("0");
  await next(page);
  await expect(page.getByText(/idade final não pode/i)).toBeVisible();
  await page.getByLabel("Idade inicial (meses)").fill("");
  await expect(page.getByLabel("Idade inicial (meses)")).toHaveValue("");
  await next(page);
  await page.getByRole("button", { name: "Influenza", exact: true }).click();
  await page.getByLabel("Número de doses da vacina 1").fill("11");
  await next(page);
  await expect(page.getByText(/No máximo 10 doses/)).toBeVisible();
  await page.getByLabel("Número de doses da vacina 1").fill("3");
  await page.getByRole("button", { name: "Febre amarela", exact: true }).click();
  await page.getByRole("button", { name: "Subir vacina 2" }).click();
  await page.getByRole("button", { name: "Remover vacina 2" }).click();
  await page.getByRole("button", { name: "Desfazer remoção" }).click();
  const save = page.getByRole("button", { name: "Salvar rascunho" });
  await save.click();
  await expect(page.getByText(/Rascunho salvo\./)).toBeVisible();
  const other = await context.newPage();
  await prepareWithoutFirst(other);
  await expect(other.getByLabel("Número de doses da vacina 2")).toHaveValue("3");
  await page.getByLabel("Número de doses da vacina 2").fill("4");
  await save.click();
  await expect(page.getByText(/Rascunho salvo\./)).toBeVisible();
  await other.getByLabel("Número de doses da vacina 2").fill("5");
  await other.getByRole("button", { name: "Salvar rascunho" }).click();
  await expect(other.getByText(/Outra aba alterou/)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Número de doses da vacina 2")).toHaveValue("4");
});
async function prepareWithoutFirst(page: Page) {
  await page.route("**/api/v1/vaccine-packages/offers?*", (route) =>
    route.fulfill({
      json: catalogFixture(new URL(route.request().url()).searchParams.get("unitId")!, [packageFixture()]),
    }),
  );
  await page.goto("/pacotes/novo");
  await expect(page.getByText(/Rascunho retomado/)).toBeVisible();
}
test("Reenvia o mesmo cadastro após perda de resposta sem assumir sucesso", async ({ page, context }) => {
  await useProfile(context, "admin");
  const keys: string[] = [];
  await page.route("**/api/v1/vaccine-packages", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    keys.push(route.request().headers()["idempotency-key"]!);
    if (keys.length === 1) return route.abort("failed");
    const model = packageFixture();
    return route.fulfill({ status: 201, json: { ...model, versions: [model.current] } });
  });
  await prepare(page);
  await page.getByLabel("Nome do pacote", { exact: true }).fill("Proteção de férias");
  await next(page);
  await page.getByRole("button", { name: "Influenza", exact: true }).click();
  await page.getByLabel("Número de doses da vacina 1").fill("3");
  await page.getByRole("button", { name: "Febre amarela", exact: true }).click();
  await page.getByLabel("Número de doses da vacina 2").fill("2");
  await next(page);
  await next(page);
  await page.getByLabel(/Conferi o modelo/).check();
  const save = page.getByRole("button", { name: "Salvar pacote", exact: true });
  await save.click();
  await expect(page.getByText(/O rascunho está salvo/)).toBeVisible();
  await expect(page.getByText("Pacote criado", { exact: true })).toHaveCount(0);
  await save.click();
  await expect(page.getByText("Pacote criado", { exact: true })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
});
test("Informa bloqueio de armazenamento local e mantém o cadastro on-line acessível", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.addInitScript(() => Object.defineProperty(window, "indexedDB", { value: undefined }));
  await prepare(page);
  await expect(page.getByText(/Armazenamento indisponível/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Salvar rascunho" })).toBeDisabled();
  await page.getByLabel("Nome do pacote", { exact: true }).fill("Acompanhamento");
  await next(page);
  await expect(page.getByLabel("Buscar vacina")).toBeVisible();
});
