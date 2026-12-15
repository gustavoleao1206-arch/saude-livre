// M06 frente 1 (T-0033): E2E com mocks das telas novas do caixa e do financeiro, pela API fictícia
// (e2e/support/fake-commerce-api.ts) com os mocks da T-0033 por trás do HTTP: a receita extra e o pedido de estorno no
// caixa, a decisão por outra pessoa na conferência, a despesa já paga com a conferência posterior e a despesa fixa
// mensal. Acessibilidade (axe) e sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

const cid = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
test.use({ reducedMotion: "reduce" });

// Antes de trocar o perfil, a página sai da tela (about:blank) e, depois da troca, cada passo abre a página pelo endereço.
// A corrida que motivou isso (a leitura que sobrava da tela anterior voltava 401 e levava ao login) foi resolvida na
// própria troca: `replaceSession` em e2e/support/env.ts substitui o cookie de sessão numa só operação.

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
async function confirm(scope: Page | Locator, label: string) {
  // Espera o diálogo abrir antes de procurar a caixa: contar cedo demais pulava a caixa e o envio não saía.
  const button = scope.getByRole("button", { name: label, exact: true });
  await expect(button).toBeVisible();
  const check = scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
  await button.click();
}

/** O operador abre o caixa 102 e lança uma receita extra; devolve o cartão do lançamento. */
async function openWithIncome(page: Page, description: string) {
  await page.goto("/vendas/caixa");
  await settled(page);
  await page.getByLabel("Caixa da unidade", { exact: true }).selectOption(cid(102));
  await confirm(page, "Confirmar abertura");
  await expect(page.getByText("Caixa aberto. Você já pode receber vendas.")).toBeVisible();
  await page.getByRole("button", { name: "Receita extra", exact: true }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Valor da receita extra", { exact: true }).fill("20,00");
  await d.getByLabel("Categoria", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Descrição da receita extra", { exact: true }).fill(description);
  await d.getByLabel("Número do comprovante", { exact: true }).fill("RX-1");
  await confirm(d, "Confirmar receita extra");
  const card = page.locator("article").filter({ hasText: description });
  await expect(card).toContainText("R$ 20,00");
  return card;
}

test("caixa: receita extra, pedido de estorno e a decisão por outra pessoa", async ({ page, context }) => {
  await page.goto("about:blank");
  await useProfile(context, "caixa");
  const card = await openWithIncome(page, "Aluguel de sala sintético");
  await card.getByRole("button", { name: /^Ações: / }).click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Motivo", { exact: true }).fill("Valor lançado em duplicidade");
  await d.getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(card.getByText("Estorno pedido — aguardando decisão")).toBeVisible();
  await expect(card.getByRole("button", { name: "Retirar pedido", exact: true })).toBeVisible();
  await axe(page);

  await page.goto("about:blank");

  await useProfile(context, "gerente");
  await page.goto("/vendas/aprovacoes");
  await settled(page);
  const request = page.locator("article").filter({ hasText: "Valor lançado em duplicidade" });
  await request.getByRole("button", { name: "Aprovar estorno", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar decisão");
  await expect(page.getByText("Decisão do estorno registrada.")).toBeVisible();
  await axe(page);

  await page.goto("about:blank");

  await useProfile(context, "caixa");
  await page.goto("/vendas/caixa");
  await settled(page);
  const after = page.locator("article").filter({ hasText: "Aluguel de sala sintético" });
  await expect(after).toContainText(/Estornad/);
  await after.getByRole("button", { name: /^Ações: / }).click();
  await expect(page.getByRole("menuitem", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
});

test("financeiro: despesa já paga com a conferência posterior e a despesa fixa aprovada por outra pessoa", async ({
  page,
  context,
}) => {
  await page.goto("about:blank");
  await useProfile(context, "admin");
  await page.goto("/financeiro/pagar");
  await settled(page);
  await page.getByRole("button", { name: "Despesa já paga", exact: true }).click();
  let d = page.getByRole("dialog");
  await d.getByLabel("Unidade do título", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Nome da contraparte", { exact: true }).fill("Energia sintética");
  await d.getByLabel("Categoria", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Descrição", { exact: true }).fill("Conta de luz paga no débito");
  await d.getByLabel("Valor", { exact: true }).fill("15,00");
  await d.getByLabel("Conta de onde saiu", { exact: true }).selectOption({ index: 1 });
  await confirm(d, "Registrar despesa já paga");
  await expect(page.getByText("Título e baixa registrados.")).toBeVisible();
  await page.getByLabel("Conferência pendente", { exact: true }).check();
  await settled(page);
  await page
    .getByRole("link", { name: /Conta de luz paga no débito/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/financeiro\/titulos\/[0-9a-f-]{36}$/);
  await settled(page);
  await expect(page.getByText("Conferência posterior pendente")).toBeVisible();
  await expect(page.getByRole("button", { name: "Conferir", exact: true })).toHaveCount(0);
  const titleUrl = page.url();

  await page.goto("about:blank");

  await useProfile(context, "financeiro");
  await page.goto(titleUrl);
  await settled(page);
  await page.getByRole("button", { name: "Conferir", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar");
  await expect(page.getByText(/Conferido por/)).toBeVisible();

  // Despesa fixa: quem cria não aprova.
  await page.goto("about:blank");
  await useProfile(context, "admin");
  await page.goto("/financeiro/despesas-fixas");
  await settled(page);
  await page.getByRole("button", { name: "Nova despesa fixa", exact: true }).click();
  d = page.getByRole("dialog");
  await d.getByLabel("Unidade", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Nome da contraparte", { exact: true }).fill("Imobiliária sintética");
  await d.getByLabel("Categoria de despesa", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Descrição", { exact: true }).fill("Aluguel da unidade sintético");
  await d.getByLabel("Valor", { exact: true }).fill("1.200,00");
  await d.getByLabel("Primeiro vencimento", { exact: true }).fill("2026-12-10");
  await confirm(d, "Criar rascunho");
  await page.getByRole("link", { name: "Aluguel da unidade sintético", exact: true }).click();
  await expect(page).toHaveURL(/\/financeiro\/despesas-fixas\/[0-9a-f-]{36}$/);
  await settled(page);
  await page.getByRole("button", { name: "Enviar para aprovação", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar ação");
  // Espera o envio terminar antes de sair da página: sair cedo cancelava o pedido e o modelo ficava em rascunho.
  await expect(page.getByText("Despesa fixa atualizada.")).toBeVisible();
  await expect(page.locator("main")).toContainText("A aprovar");
  await expect(page.getByRole("button", { name: "Aprovar", exact: true })).toHaveCount(0);
  const modelUrl = page.url();

  await page.goto("about:blank");

  await useProfile(context, "financeiro");
  await page.goto(modelUrl);
  await settled(page);
  await page.getByRole("button", { name: "Aprovar", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar ação");
  await expect(page.locator("main")).toContainText("Ativa");
  await axe(page);
});

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1440])
    test(`frente 1 do financeiro: ${theme} ${String(width)}px, axe e largura`, async ({ page, context }) => {
      test.setTimeout(180000);
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);

      await page.goto("about:blank");

      await useProfile(context, "caixa");
      const card = await openWithIncome(page, `Receita ${theme} ${String(width)}`);
      await card.getByRole("button", { name: /^Ações: / }).click();
      await page.getByRole("menuitem", { name: "Excluir" }).click();
      await page.getByRole("dialog").getByLabel("Motivo", { exact: true }).fill("Teste de largura");
      await page.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" }).click();
      await expect(card.getByText("Estorno pedido — aguardando decisão")).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await fits(page);
      await axe(page);

      await page.goto("about:blank");

      await useProfile(context, "gerente");
      await page.goto("/vendas/aprovacoes");
      await settled(page);
      await expect(page.getByRole("heading", { name: "Estornos do caixa" })).toBeVisible();
      await fits(page);
      await axe(page);

      await page.goto("about:blank");

      await useProfile(context, "admin");
      for (const url of ["/financeiro/pagar", "/financeiro/receber", "/financeiro/despesas-fixas"]) {
        await page.goto(url);
        await settled(page);
        await fits(page);
        await axe(page);
      }
    });
