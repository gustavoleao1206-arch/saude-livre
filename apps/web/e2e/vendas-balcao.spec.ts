import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.skip(process.env.SALES_DESK_UNITS !== "*", "Habilite a frente de caixa nas unidades de teste");
test.use({ reducedMotion: "reduce" });
const volumes = [
  [1280, 800],
  [1366, 768],
  [768, 1024],
  [390, 844],
] as const;
const first = (page: Page) => page.locator('button[id^="atendimento-"]').first();
const evidence = async (page: Page, name: string) => {
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({ path: process.env.CCA_EVIDENCE + "/depois-" + name + ".png", animations: "disabled" });
};
test("balcão responsivo, primeiro atendimento visível e sem rolagem horizontal", async ({ page, context }) => {
  test.setTimeout(120000);
  await useProfile(context, "admin");
  for (const [width, height] of volumes) {
    await page.setViewportSize({ width, height });
    for (const [url, name] of [
      ["/vendas", "balcao"],
      ["/vendas/nova", "nova"],
      ["/vendas/caixa", "caixa"],
    ] as const) {
      await page.goto(url);
      await expect(page.getByText("Consultando caixa…")).toHaveCount(0);
      if (name === "balcao") await expect(first(page)).toBeVisible();
      if (name === "nova") await expect(page.getByRole("combobox", { name: /Buscar vacina/ })).toBeVisible();
      if (name === "caixa") await expect(page.getByText(/Carregando dados…/)).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      await evidence(page, name + "-" + width);
      expect
        .soft(await page.evaluate(() => document.documentElement.scrollWidth), name + " " + width)
        .toBeLessThanOrEqual(width);
      if (name === "balcao" && width >= 1280) await expect(first(page)).toBeInViewport({ ratio: 1 });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  for (let i = 0; i < 6; i++) {
    const start = Date.now();
    await page.goto("/vendas");
    await expect(first(page)).toBeVisible();
    console.warn("balcao_ms", Date.now() - start);
  }
});
test("busca privada, fila, teclado, histórico, foco e reversão", async ({ page, context }) => {
  await useProfile(context, "admin");
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  await page.goto("/vendas");
  await expect(first(page)).toBeVisible();
  await page.keyboard.press("/");
  const search = page.getByRole("searchbox", { name: "Buscar atendimento" });
  await expect(search).toBeFocused();
  await search.fill("NinguemComEsseNome");
  await expect(page.getByText("Nenhum atendimento com estes filtros")).toBeVisible();
  expect(urls.join(" ")).not.toContain("NinguemComEsseNome");
  await page.getByRole("button", { name: "Limpar tudo" }).click();
  await expect(first(page)).toBeVisible();
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  await expect(page.getByLabel("Até", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  const button = page.getByRole("button", { name: /^Venda \d/ }).first();
  await button.click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("heading", { name: "Histórico do atendimento" })).toBeVisible();
  await evidence(page, "historico-1280");
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await page.getByRole("button", { name: "Visão clássica" }).click();
  await expect(page.getByRole("button", { name: "Voltar ao novo balcão" })).toBeVisible();
  await page.getByRole("button", { name: "Voltar ao novo balcão" }).click();
  await expect(first(page)).toBeVisible();
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
});
test("uma falha de rede não vira fila vazia", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.route("**/sales-desk/query", (r) => r.abort(), { times: 1 });
  await page.goto("/vendas");
  await expect(page.getByText(/Fila sem atualização/)).toBeVisible();
  await page.getByRole("button", { name: "Tentar novamente", exact: true }).click();
  await expect(first(page)).toBeVisible();
});

test("caixa fechado permite abrir e retomar, sem registrar dinheiro sozinho", async ({ page, context }) => {
  await useProfile(context, "caixa");
  let payments = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/payments")) payments++;
  });
  await page.goto("/vendas");
  const sale = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /^Venda 3\b/ }) });
  await sale.getByRole("link", { name: "Abrir e receber" }).click();
  await expect(page.getByText(/Após a abertura/)).toBeVisible();
  await page.getByLabel("Caixa da unidade", { exact: true }).selectOption("90000000-0000-4000-8000-000000000102");
  await page.getByLabel("Dinheiro contado na abertura", { exact: true }).fill("0,00");
  await page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await page.getByRole("button", { name: "Confirmar abertura", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("Valor a receber", { exact: true })).toHaveValue("100,00");
  expect(payments).toBe(0);
});

test("tema escuro e filtro de situação sobrevivem ao retorno da venda", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.goto("/vendas");
  const quick = page.getByRole("button", { name: "Em aberto", exact: true });
  await quick.click();
  await expect(quick).toHaveAttribute("aria-pressed", "true");
  const order = page.getByRole("button", { name: /^Venda 3\b/ });
  await order.click();
  await page.getByRole("link", { name: "Venda completa" }).click();
  await page.getByRole("navigation", { name: "Vendas e caixa" }).getByRole("link", { name: "Balcão" }).click();
  await expect(quick).toHaveAttribute("aria-pressed", "true");
  await expect(order).toBeFocused();
  await evidence(page, "escuro-1280");
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
});
