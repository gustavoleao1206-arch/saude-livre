import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page, type Locator } from "@playwright/test";
import { useProfile } from "./support/env";
const cid = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
test.use({ reducedMotion: "reduce" });
async function settled(page: Page) {
  await expect(page.getByText(/Carregando (dados|registros)…/)).toHaveCount(0);
}
async function confirm(scope: Page | Locator, label = "Confirmar") {
  await scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await scope.getByRole("button", { name: label, exact: true }).click();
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
for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1440])
    test(`4b: axe ${theme} ${width}`, async ({ page, context }) => {
      test.setTimeout(240000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      for (const url of [
        "/empresas",
        `/empresas/${cid(1000)}`,
        "/empresas/contratos",
        `/empresas/contratos/${cid(1011)}`,
        `/vendas/${cid(1020)}`,
        "/financeiro",
        "/financeiro/receber",
        "/financeiro/pagar",
        `/financeiro/titulos/${cid(1040)}`,
        `/financeiro/titulos/${cid(1073)}`,
        "/financeiro/contas",
        `/financeiro/contas/${cid(200)}`,
        "/financeiro/transferencias",
        "/financeiro/configuracoes",
        `/financeiro/baixas/${cid(1030)}`,
      ]) {
        await page.goto(url);
        await settled(page);
        await expect(page.locator("main").getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await axe(page);
      }
      await page.goto("/financeiro/pagar");
      await page.getByRole("button", { name: "Lançamento manual", exact: true }).click();
      await axe(page);
    });
test("cadastra empresa, contrato, ativa e vende com fatura", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/empresas");
  await page.getByRole("button", { name: "Nova empresa", exact: true }).click();
  let d = page.getByRole("dialog");
  await d.getByLabel("CNPJ", { exact: true }).fill("60701190000104");
  await d.getByLabel("Razão social", { exact: true }).fill("Empresa E2E Sintética");
  await confirm(d, "Salvar empresa");
  await expect(page.getByText("Empresa cadastrada.", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Empresa E2E Sintética", exact: true }).click();
  await page.getByRole("button", { name: "Novo contrato", exact: true }).click();
  d = page.getByRole("dialog");
  await d.getByLabel("Início", { exact: true }).fill("2026-01-01");
  await d.getByLabel("Parcelas (1 a 12)", { exact: true }).fill("3");
  await d.getByRole("button", { name: "Adicionar preço", exact: true }).click();
  await d.getByLabel("Tipo do item 1", { exact: true }).selectOption("service");
  await d.getByLabel("Item 1", { exact: true }).selectOption(cid(500));
  await d.getByLabel("Preço do item 1", { exact: true }).fill("30,01");
  await confirm(d, "Salvar contrato");
  await expect(d).toHaveCount(0);
  await page.getByRole("table", { name: "Contratos", exact: true }).getByRole("link").first().click();
  await expect(page).toHaveURL(/\/empresas\/contratos\/[^/]+$/);
  const contractId = new URL(page.url()).pathname.split("/").at(-1)!;
  // Quem lançou não ativa (ADR-0067, item 27): outra pessoa que cuida das empresas ativa.
  await expect(page.getByText(/^Quem lançou ou alterou não ativa/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Ativar contrato", exact: true })).toHaveCount(0);
  const contractUrl = page.url();
  await page.goto("about:blank");
  await useProfile(context, "financeiro");
  await page.goto(contractUrl);
  await page.getByRole("button", { name: "Ativar contrato", exact: true }).click();
  await confirm(page.getByRole("dialog"));
  // T-0051: o encerramento é o "Excluir" do contrato ativo.
  await expect(page.getByRole("button", { name: "Excluir", exact: true })).toBeEnabled();
  await page.goto("about:blank");
  await useProfile(context, "admin");
  await page.goto("/vendas/nova");
  await page.getByLabel("Cliente da venda", { exact: true }).selectOption("company");
  await page.getByLabel("Contrato ativo da unidade", { exact: true }).selectOption(contractId);
  await page.getByLabel("Tipo do item", { exact: true }).selectOption("service");
  await page.getByLabel("Vacina ou serviço", { exact: true }).selectOption(cid(500));
  await page.getByLabel("Quantidade em doses / unidades", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Salvar rascunho", exact: true }).click();
  await expect(page.getByText("Rascunho salvo. Confira os valores antes de confirmar a venda.")).toBeVisible();
  await page.getByRole("button", { name: "Confirmar venda", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar operação");
  await page.getByRole("link", { name: "Abrir detalhes da venda" }).click();
  await expect(page.getByRole("table", { name: "Fatura da empresa" })).toContainText("R$ 30,01");
  await expect(page.getByRole("button", { name: "Receber", exact: true })).toHaveCount(0);
  await axe(page);
});
test("baixa agrupada de fatura no banco e estorno por outra pessoa", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/receber");
  await page.getByLabel("Origem", { exact: true }).selectOption("sale_invoice");
  await settled(page);
  const selected = page.getByRole("checkbox", { name: /Selecionar Fatura da venda/ });
  await expect(selected).toHaveCount(2);
  for (const c of await selected.all()) await c.check();
  await page.getByRole("button", { name: "Baixar selecionados (2)", exact: true }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Conta da baixa", { exact: true }).selectOption(cid(200));
  await confirm(d, "Confirmar baixa");
  await expect(page.getByRole("table", { name: "Linhas do lote" })).toContainText("R$ 30,01");
  await page.getByRole("link", { name: "Abrir extrato da conta", exact: true }).click();
  await page
    .getByRole("table", { name: "Extrato financeiro" })
    .getByRole("link", { name: "Ver lote e estornos" })
    .first()
    .click();
  await expect(page).toHaveURL(/\/financeiro\/baixas\/[^/]+$/);
  const batchUrl = page.url();
  // Quem registrou a baixa vê o "Excluir" (estornar) desabilitado, com o motivo (T-0049).
  const lineActions = page.getByRole("table", { name: "Linhas do lote" }).getByRole("button", { name: /^Ações: / });
  await lineActions.first().click();
  await expect(page.getByRole("menuitem", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await page.goto("about:blank");
  await useProfile(context, "financeiro");
  await page.goto(batchUrl);
  await lineActions.first().click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  const reverse = page.getByRole("dialog");
  await reverse.getByLabel("Motivo", { exact: true }).fill("Baixa duplicada no extrato sintético");
  await reverse.getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(page.getByText("Linha estornada por um novo movimento. Título atualizado.")).toBeVisible();
  await axe(page);
});
test("lança conta manual, outro perfil aprova e baixa no banco", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/pagar");
  await page.getByRole("button", { name: "Lançamento manual", exact: true }).click();
  let d = page.getByRole("dialog");
  await d.getByLabel("Nome da contraparte", { exact: true }).fill("Prestador sintético E2E");
  await d.getByLabel("Descrição", { exact: true }).fill("Conta manual E2E");
  await d.getByLabel("Número do documento", { exact: true }).fill("DOC-E2E");
  await d.getByLabel("Categoria", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Valor", { exact: true }).fill("123,45");
  await confirm(d, "Lançar títulos");
  await expect(d).toHaveCount(0);
  await page.getByRole("link", { name: /Conta manual E2E/ }).click();
  await expect(page).toHaveURL(/\/financeiro\/titulos\/[^/]+$/);
  const titleUrl = page.url();
  await expect(page.getByRole("button", { name: "Aprovar pagamento", exact: true })).toHaveCount(0);
  await useProfile(context, "financeiro");
  await page.goto(titleUrl);
  await page.getByRole("button", { name: "Aprovar pagamento", exact: true }).click();
  d = page.getByRole("dialog");
  await expect(d).toContainText("Prestador sintético E2E");
  await expect(d).toContainText("DOC-E2E");
  await expect(d).toContainText("R$ 123,45");
  await confirm(d);
  await page.getByRole("button", { name: "Baixar título", exact: true }).click();
  d = page.getByRole("dialog");
  await d.getByLabel("Conta da baixa", { exact: true }).selectOption(cid(200));
  await confirm(d, "Confirmar baixa");
  await expect(page.getByRole("table", { name: "Linhas do lote" })).toContainText("R$ 123,45");
  await axe(page);
});
test("baixa adquirente agrupado, débito e ajuste por diferença", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/receber");
  await page.getByLabel("Origem", { exact: true }).selectOption("card");
  await settled(page);
  for (const i of [1, 2])
    await page.getByRole("checkbox", { name: `Selecionar Recebível de cartão · parcela ${i}/2`, exact: true }).check();
  await page.getByRole("button", { name: "Baixar selecionados (2)", exact: true }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Conta da baixa", { exact: true }).selectOption(cid(200));
  await d.getByLabel("Valor depositado pelo adquirente", { exact: true }).fill("183,52");
  await d.getByLabel("Categoria do ajuste", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Justificativa do ajuste", { exact: true }).fill("Tarifa adicional no extrato sintético");
  await expect(d).toContainText("saída / débito");
  await confirm(d, "Confirmar baixa");
  await expect(page.getByRole("table", { name: "Linhas do lote" })).toContainText("Débito do adquirente");
  await expect(page.getByText(/Ajuste/).last()).toBeVisible();
  await axe(page);
});
test("depósito sai do cofre e confirmação aparece no extrato", async ({ page, context }) => {
  await useProfile(context, "financeiro");
  await page.goto("/financeiro/transferencias");
  await page.getByRole("button", { name: "Nova transferência ou depósito", exact: true }).click();
  let d = page.getByRole("dialog");
  await d.getByLabel("Tipo da movimentação", { exact: true }).selectOption("deposit");
  await d.getByLabel("Conta de origem", { exact: true }).selectOption(cid(101));
  await d.getByLabel("Conta de destino", { exact: true }).selectOption(cid(200));
  await d.getByLabel("Valor a transferir", { exact: true }).fill("100,01");
  await d.getByLabel("Nota", { exact: true }).fill("Depósito E2E centavos");
  await confirm(d, "Confirmar movimentação");
  await expect(d).toHaveCount(0);
  await useProfile(context, "admin");
  await page.reload();
  const row = page.getByRole("row").filter({ hasText: "Depósito E2E centavos" });
  await expect(row).toContainText("Em trânsito");
  await row.getByRole("button", { name: "Confirmar depósito", exact: true }).click();
  d = page.getByRole("dialog");
  await d.getByLabel("Valor recebido", { exact: true }).fill("99,99");
  await d.getByLabel("Nota da confirmação", { exact: true }).fill("Dois centavos de diferença conferidos");
  await confirm(d, "Confirmar recebimento no banco");
  await expect(row).toContainText("Concluída");
  await row.getByRole("link", { name: "Ver extrato", exact: true }).click();
  await expect(page.getByRole("table", { name: "Extrato financeiro" })).toContainText("99,99");
  await axe(page);
});
test("não recebido anula PIX e devolve saldo à venda", async ({ page, context }) => {
  await useProfile(context, "financeiro");
  await page.goto(`/financeiro/titulos/${cid(1053)}`);
  await page.getByRole("button", { name: "Não recebido", exact: true }).click();
  const d = page.getByRole("dialog");
  await expect(d).toContainText("venda voltará a ter saldo em aberto");
  await d.getByLabel("Motivo", { exact: true }).fill("PIX não localizado no extrato bancário");
  await confirm(d);
  await expect(page.getByRole("heading", { name: "Cancelado", exact: true })).toBeVisible();
  await useProfile(context, "admin");
  await page.goto(`/vendas/${cid(1050)}`);
  await expect(page.getByText(/Em aberto/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Receber", exact: true })).toBeVisible();
  await axe(page);
});
test("fluxo consolidado e alertas preservam dados pessoais", async ({ page, context }) => {
  await useProfile(context, "financeiro");
  await page.goto("/financeiro");
  await page.getByLabel("Alcance", { exact: true }).selectOption("network");
  await page.getByLabel("Agrupamento", { exact: true }).selectOption("month");
  await settled(page);
  await expect(page.getByRole("table", { name: "Fluxo de caixa: valores exatos em reais" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Alertas financeiros", exact: true })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Ana Família");
  await expect(page.locator("main")).not.toContainText("Vacina sintética");
  await expect(page.locator('a[href="/vendas"]')).toHaveCount(0);
  await axe(page);
});
