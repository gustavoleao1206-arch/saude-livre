import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { StockCenterSchema } from "@sl/contracts";
import { useProfile } from "./support/env";

test.skip(process.env.STOCK_CENTRAL_UNITS !== "*", "Ativar a central para as unidades de demonstração");
test.skip(process.env.STOCK_REDESIGN_UNITS === "*", "A tela nova (ADR-0061) tem o seu: stock-redesign.spec.ts");
test.use({ reducedMotion: "reduce" });

async function shot(page: Page, name: string) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({ path: process.env.CCA_EVIDENCE + "/" + name + ".png", animations: "disabled" });
}
async function check(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const findings = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(findings.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary])])).toEqual(
    [],
  );
}
async function demo(page: Page) {
  await page.route("**/api/v1/stock/alerts**", async (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/stock/center?**", async (route) => {
    const response = await route.fetch();
    const c = StockCenterSchema.parse(await response.json());
    if (!c.workspace) return route.fulfill({ response });
    const w = c.workspace;
    const unitId = c.scope.units[0]!.id;
    const names = [
      "Qdenga",
      "Influenza",
      "Hepatite B",
      "Hepatite A",
      "Febre amarela",
      "Pneumocócica 20",
      "Tríplice viral",
      "Meningocócica ACWY",
      "HPV",
      "Herpes-zóster",
      "Rotavírus",
      "Varicela",
      "DTPa",
      "Meningocócica B",
      "Hexavalente",
      "Poliomielite",
      "Raiva",
      "Pneumocócica 13",
    ];
    const amounts = [80, 46, 7, 1, ...Array<number>(13).fill(5), 8];
    w.catalog = Array.from({ length: 29 }, (_, i) => ({ id: randomUUID(), name: names[i] ?? "Imunizante " + (i + 1) }));
    w.products = [];
    w.lots = [];
    w.pending = amounts.map((doses, i) => ({
      id: randomUUID(),
      unitId,
      vaccineId: w.catalog[i]!.id,
      lotNumber: null,
      expiresOn: null,
      daysToExpiry: null,
      doses,
      money: { costValue: i === 2 ? null : ((doses * 24431 + (i === 3 ? 1 : 0)) / 100).toFixed(2) },
    }));
    c.rows = [];
    c.vaccines = [];
    Object.assign(c.kpis.quantity, {
      physical: 207,
      reserved: 0,
      pendingRegistration: 207,
      available: 0,
      inTransit: 0,
      vaccines: 29,
      expired: 0,
      quarantine: 0,
    });
    Object.assign(c.kpis.money!, { costValue: "48862.01", unknownCostDoses: 7 });
    return route.fulfill({ json: StockCenterSchema.parse(c) });
  });
}
for (const [width, theme] of [
  [1440, "light"],
  [375, "light"],
  [768, "dark"],
  [1440, "dark"],
] as const) {
  test("A e H · dados parciais, teclado e acessibilidade " + width + " " + theme, async ({ page, context }) => {
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: width === 375 ? 844 : 960 });
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await demo(page);
    await page.goto("/estoque");
    await expect(page.getByText("48.862,01", { exact: false })).toBeVisible();
    const queue = page.getByRole("region", { name: "Prioridades" });
    await expect(queue.getByText(/60,9%/)).toBeVisible();
    await expect(page.getByRole("button", { name: /A vencer em 30 dias/ })).toContainText("A verificar");
    await expect(queue.getByRole("link", { name: "Regularizar agora" })).toBeInViewport();
    await shot(page, "central-" + width + "-" + theme);
    await check(page);
    await queue.locator("summary").first().click();
    await expect(queue.getByRole("listitem")).toHaveCount(18);
    await queue.locator("summary").first().click();
    await page.getByRole("button", { name: "7 sem custo" }).click();
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await page.getByRole("button", { name: "Limpar filtros" }).click();
    const row = page.getByRole("button", { name: /^Qdenga/ }).first();
    await row.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("Qdenga");
    await page.keyboard.press("Escape");
    await expect(row).toBeFocused();
    await page.getByRole("searchbox", { name: "Pesquisar no estoque" }).fill("influenza");
    await expect(page.locator("tbody tr")).toHaveCount(1);
    const refreshed = page.waitForResponse((r) => r.url().includes("/stock/center?") && r.url().includes("workspace"));
    await page.getByRole("button", { name: "Atualizar estoque" }).click();
    await refreshed;
    await expect(page.locator("tbody tr")).toHaveCount(1);
  });
}
test("H · rede, seleção explícita, lote, painel, tela clássica e favoritos", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/estoque");
  const units = page.getByLabel("Unidade do estoque");
  await expect(page.locator("tbody tr").first()).toBeVisible();
  await shot(page, "operacional");
  await units.selectOption("0");
  await page.getByRole("button", { name: "Nova entrada", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveText(/unidade de origem/);
  await page.keyboard.press("Escape");
  const input = page.getByRole("searchbox", { name: "Pesquisar no estoque" });
  await input.fill("DEMO-1");
  await expect(page.locator("mark").first()).toBeVisible();
  await page.locator("tbody button[data-details]").first().click();
  await expect(page.getByRole("dialog")).toContainText("Histórico");
  await shot(page, "painel");
  await check(page);
  await page.keyboard.press("Escape");
  await input.fill("");
  await page.getByRole("button", { name: "Mais ações" }).click();
  await page.getByText("Usar visão clássica", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Central do estoque", exact: true })).toBeVisible();
  await page.getByText("Usar nova central", { exact: true }).click();
  await expect(units).toHaveValue("0");
  await page.getByRole("navigation", { name: "Estoque", exact: true }).getByText("Movimentações").click();
  await page.getByRole("menuitem", { name: "Histórico", exact: true }).click();
  await expect(page).toHaveURL(/estoque\/historico/);
  await page.goBack();
  await expect(units).toHaveValue("0");
});
test("H · perfil operacional não recebe preços", async ({ page, context }) => {
  await useProfile(context, "aplicador");
  await page.setViewportSize({ width: 1440, height: 960 });
  const response = page.waitForResponse((r) => r.url().includes("/stock/center?") && r.url().includes("workspace"));
  await page.goto("/estoque?filtro=cost&colunas=cost");
  const data = StockCenterSchema.parse(await (await response).json());
  expect(data.kpis.money).toBeNull();
  expect(data.workspace?.lots.every((b) => b.money === null)).toBe(true);
  await expect(page.getByRole("button", { name: /^Reservadas/ })).toBeVisible();
  await expect(page.getByText(/Capital a custo|R\$/)).toHaveCount(0);
  await expect(page.locator("tbody tr").first()).toBeVisible();
  await shot(page, "aplicador");
});

test("H · uma resposta atrasada da rede não sobrescreve a unidade selecionada", async ({ page, context }) => {
  await useProfile(context, "admin");
  const first = "20000000-0000-4000-8000-000000000001";
  const second = "20000000-0000-4000-8000-000000000002";
  let release!: () => void;
  const hold = new Promise<void>((r) => {
    release = r;
  });
  let late!: () => void;
  const reached = new Promise<void>((r) => {
    late = r;
  });
  await page.route("**/stock/center?**", async (route) => {
    const uri = new URL(route.request().url());
    if (!uri.searchParams.has("unitId")) {
      const resp = await route.fetch();
      late();
      await hold;
      return route.fulfill({ response: resp });
    }
    return route.continue();
  });
  await page.goto("/estoque");
  const units = page.getByLabel("Unidade do estoque");
  const input = page.getByRole("searchbox", { name: "Pesquisar no estoque" });
  await expect(page.getByRole("button", { name: /Doses físicas/ })).toBeVisible();
  await input.fill("DEMO-1");
  await units.selectOption("0");
  await reached;
  await units.selectOption(second);
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Arapiraca" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Doses físicas/ })).toContainText("0");
  const handled = page.waitForResponse((r) => r.url().includes("/stock/center?") && !r.url().includes("unitId"));
  release();
  await handled;
  await expect(units).toHaveValue(second);
  await expect(input).toHaveValue("DEMO-1");
  await expect(page.locator("mark")).toHaveCount(0);
  await units.selectOption(first);
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" })).toBeVisible();
  await expect(page.locator("mark").first()).toBeVisible();
});
test("H · protege formulário de outra unidade e mantém edição após retorno à aba", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/estoque/saldo-inicial");
  const reason = page.getByLabel("Motivo", { exact: true });
  await reason.fill("Conferência local sem envio");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(reason).toHaveValue("Conferência local sem envio");
  const picker = page.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" });
  await picker.click();
  const prompt = page.waitForEvent("dialog");
  const choose = page.getByRole("option", { name: /^Boa Viagem Recife/ }).click();
  const dialog = await prompt;
  expect(dialog.message()).toContain("alterações não salvas");
  await dialog.dismiss();
  await choose;
  await expect(reason).toHaveValue("Conferência local sem envio");
  await expect(picker).toBeVisible();
  await picker.click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("option", { name: /^Boa Viagem Recife/ }).click();
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();
  await expect(reason).not.toHaveValue("Conferência local sem envio");
});
