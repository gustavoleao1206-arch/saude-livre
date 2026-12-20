// Contábil (ADR-0056 e ADR-0058) com a API fictícia: DRE, lançamentos, balancete, perdas, imobilizado, fechamento e plano de contas.
// A massa é de `src/mocks/accounting/data.ts`: o mês anterior a fechar e o corrente em andamento.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });
async function axe(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
}
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Maceio" }).format(new Date());
/** O mês anterior, no fuso das unidades: "novembro de 2026". */
function previousMonth() {
  const [year, month] = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Maceio",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date())
    .split("-")
    .map(Number) as [number, number];
  return new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 2, 15)),
  );
}

const SCREENS = [
  ["/contabil/dre", "DRE", /^Resultado de /],
  ["/contabil/lancamentos", "Lançamentos", /^Lançamentos de /],
  ["/contabil/balancete", "Balancete", /^Balancete de /],
  ["/contabil/perdas", "Perdas de vacina", "Perdas a resolver"],
  ["/contabil/imobilizado", "Imobilizado", "Compras a cadastrar"],
  ["/contabil/fechamento", "Fechamento do mês", "Impedem o fechamento"],
  ["/contabil/plano-de-contas", "Plano de contas", "Contas"],
  ["/contabil/plano-de-contas?aba=vinculos", "Plano de contas", "Categorias do Financeiro"],
  ["/contabil/exportacao", "Exportação contábil", "Diário em débito e crédito"],
] as const;
for (const theme of ["light", "dark"] as const)
  test(`as telas abrem sem falha de acessibilidade nem rolagem lateral · ${theme}`, async ({ page, context }) => {
    test.setTimeout(180_000);
    await useProfile(context, "financeiro");
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    for (const [path, title, section] of SCREENS) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: title, exact: true }), path).toBeVisible();
      await expect(page.getByRole("heading", { level: 2, name: section }).first(), path).toBeVisible();
      await expect(page.getByText(/^Carregando/), path).toHaveCount(0);
      await axe(page);
      await page.setViewportSize({ width: 375, height: 812 });
      await expect.poll(() => overflow(page), { message: path }).toBeLessThanOrEqual(0);
      await axe(page);
    }
  });

test("da DRE aos lançamentos, e das pendências ao mês fechado", async ({ page, context }) => {
  test.setTimeout(120_000);
  await useProfile(context, "financeiro");
  const month = previousMonth();
  await page.goto("/contabil/dre");
  await page.getByLabel("De", { exact: true }).selectOption({ label: month });
  await page.getByLabel("Até", { exact: true }).selectOption({ label: month });
  await expect(page.getByRole("heading", { name: `Resultado de ${month}` })).toBeVisible();
  await page.getByRole("link", { name: /Vacinação particular/ }).click();
  await expect(page).toHaveURL(/\/contabil\/lancamentos\?/);
  await expect(page.getByRole("heading", { name: `Lançamentos de ${month}` })).toBeVisible();
  await expect(page.getByText("Venda nº 101: Vacina Exemplo aplicada")).toBeVisible();
  await expect(page.getByText("1 registro carregado")).toBeVisible();

  await page.goto("/contabil/fechamento");
  await expect(page.getByText("2 pendências impedem o fechamento.")).toBeVisible();
  await page.getByRole("button", { name: "Dispensar o documento de Conta de luz" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motivo").fill("Conta no nome do dono do imóvel");
  await axe(page);
  await dialog.getByRole("button", { name: "Dispensar" }).click();
  await expect(page.getByText("Documento dispensado.")).toBeVisible();
  await page.getByRole("link", { name: /^Energia elétrica/ }).click();

  await expect(page.getByRole("tab", { name: "Vínculos" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Usar a sugestão" }).click();
  await page.getByLabel("Conta de Café da equipe").selectOption({ label: "5.3.03 Sistemas e assinaturas" });
  await page.getByRole("button", { name: "Salvar vínculos" }).click();
  await expect(page.getByText("2 vínculos salvos.")).toBeVisible();

  await page.goto("/contabil/fechamento");
  await page.getByRole("button", { name: `Fechar ${month}` }).click();
  await expect(dialog.getByRole("region", { name: "Avisos deste fechamento" })).toBeVisible();
  await axe(page);
  await dialog.getByRole("button", { name: "Fechar o mês" }).click();
  await expect(page.getByText(/ fechado\.$/)).toBeVisible();
  await expect(page.getByRole("button", { name: `Reabrir ${month}` })).toBeVisible();

  // Fechado, o diário ganha número.
  await page.goto("/contabil/lancamentos");
  await page.getByLabel("Mês", { exact: true }).selectOption({ label: month });
  await expect(page.getByText("Nº 1", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Mês em aberto/)).toHaveCount(0);
});

test("o Contábil confere o laudo e a perda passa a dedutível", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/contabil/perdas");
  await page.getByRole("button", { name: "Conferir do lote EX-02" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Decisão").selectOption("deductible");
  await dialog.getByLabel("Número do laudo").fill("L-10");
  await dialog.getByLabel("Data do laudo").fill("2026-06-10");
  await dialog.getByLabel("Quem emitiu o laudo").fill("Vigilância Sanitária");
  await axe(page);
  await dialog.getByRole("button", { name: "Gravar a decisão" }).click();
  await expect(page.getByText("Perda marcada como dedutível.")).toBeVisible();
  await expect(page.getByText(/Lote EX-02/)).toHaveCount(0);
});

test("a compra vira bem com a depreciação do tipo, e a ficha registra a baixa", async ({ page, context }) => {
  test.setTimeout(120_000);
  await useProfile(context, "financeiro");
  await page.goto("/contabil/imobilizado");
  await page.getByRole("button", { name: "Cadastrar o bem de Refrigerador e nobreak" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome do bem").fill("Nobreak da sala de vacina");
  await dialog.getByLabel("Tipo", { exact: true }).selectOption({ label: "Gerador ou nobreak" });
  await expect(dialog.getByLabel("Uso", { exact: true })).toHaveValue("service");
  await expect(dialog.getByLabel("Vida útil, em meses")).toHaveValue("120");
  await dialog.getByLabel("Custo").fill("6.000,00");
  await dialog.getByLabel("Início do uso").fill(await dialog.getByLabel("Data da compra").inputValue());
  await axe(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);
  await dialog.getByRole("button", { name: "Cadastrar o bem" }).click();
  await expect(page.getByText("Bem cadastrado: 0004 · Nobreak da sala de vacina.")).toBeVisible();
  await expect(page.getByText("R$ 12.000,00").first()).toBeVisible();

  await page.getByRole("button", { name: "Ver ficha de 0004 · Nobreak da sala de vacina" }).click();
  await expect(dialog.getByText("10 anos (120 meses)")).toBeVisible();
  await dialog.getByText("Depreciação de cada ano", { exact: true }).click();
  await expect(dialog.getByRole("table")).toBeVisible();
  await axe(page);
  await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);
  await dialog.getByRole("button", { name: "Dar baixa" }).click();
  await dialog.getByLabel("O que aconteceu").selectOption({ label: "Perda ou roubo" });
  await dialog.getByLabel("Data da baixa").fill(today());
  await dialog.getByLabel("Motivo").fill("Queimou na queda de energia");
  await axe(page);
  await dialog.getByRole("button", { name: "Registrar a baixa" }).click();
  await expect(dialog.getByText("Baixado: perda ou roubo")).toBeVisible();
  await page.keyboard.press("Escape");
  // No mês da baixa o bem continua na lista, com a quota que está na DRE.
  await expect(page.getByRole("row", { name: /0004 · Nobreak da sala de vacina/ })).toContainText("Baixado em");
  await page.getByLabel("Situação", { exact: true }).selectOption({ label: "Em uso" });
  await expect(page.getByRole("row", { name: /0004 · Nobreak da sala de vacina/ })).toHaveCount(0);
});

test("o Gerente de unidade não vê o Contábil no menu nem abre pelo endereço", async ({ page, context }) => {
  await useProfile(context, "gerente");
  const calls: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/v1/accounting")) calls.push(r.url());
  });
  await page.goto("/contabil/dre");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Navegação principal" }).getByRole("link", { name: "DRE" }),
  ).toHaveCount(0);
  expect(calls).toEqual([]);
});
