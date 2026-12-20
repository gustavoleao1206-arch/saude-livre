import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page, type Locator } from "@playwright/test";
import { useProfile } from "./support/env";
import { createFakeCommerceApi } from "./support/fake-commerce-api";
import { getMockSession } from "../src/mocks/session";
import { commerceMockControls, resetCommerceStore } from "../src/mocks/commerce/store";
import { ProblemError } from "../src/lib/api/problem";
const cid = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
test.use({ reducedMotion: "reduce" });
async function settled(page: Page) {
  await expect(page.getByText(/Carregando (dados|registros)…/)).toHaveCount(0);
}
async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
}
async function confirm(scope: Page | Locator, label: string) {
  await scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await scope.getByRole("button", { name: label, exact: true }).click();
}
async function nav(page: Page, label: string, area: "Vendas" | "Frente de caixa" = "Vendas") {
  await page
    .getByRole("navigation", { name: area, exact: true })
    .getByRole("link", { name: label, exact: true })
    .click();
  await settled(page);
}
async function newSale(page: Page, discount = "0,00", quantity = "2") {
  await page.getByRole("link", { name: "Nova venda", exact: true }).click();
  await page.getByLabel("Buscar pagador por nome", { exact: true }).fill("Ana Família");
  await expect(page.getByText("1 resultados encontrados.")).toBeVisible();
  await page.getByRole("combobox", { name: "Pagador", exact: true }).click();
  await page.getByRole("option", { name: "Ana Família Exemplo", exact: true }).click();
  await page.getByLabel("Tipo do item", { exact: true }).selectOption("service");
  await page.getByLabel("Vacina ou serviço", { exact: true }).selectOption(cid(500));
  await page.getByLabel("Quantidade em doses / unidades", { exact: true }).fill(quantity);
  await page.getByLabel("Desconto na venda", { exact: true }).fill(discount);
  await page.getByRole("button", { name: "Salvar rascunho", exact: true }).click();
  await expect(page.getByText("Rascunho salvo. Confira os valores antes de confirmar a venda.")).toBeVisible();
  await page.getByRole("button", { name: "Confirmar venda", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar operação");
  // Espera as leituras do detalhe (venda, doses e caixa) antes do passo seguinte. (A troca de perfil com leituras no ar
  // já não leva ao login: ver `replaceSession` em e2e/support/env.ts.)
  const read = (path: RegExp) =>
    page.waitForResponse((r) => r.request().method() === "GET" && path.test(new URL(r.url()).pathname));
  const loaded = Promise.all([
    read(/^\/api\/v1\/sales\/[0-9a-f-]{36}$/),
    read(/^\/api\/v1\/dose-entitlements$/),
    read(/^\/api\/v1\/cash\/sessions\/current$/),
  ]);
  await page.getByRole("link", { name: "Abrir detalhes da venda" }).click();
  await loaded;
  await settled(page);
}
for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1440]) {
    test(`comércio: axe claro/escuro e responsividade ${theme} ${width}`, async ({ page, context }) => {
      test.setTimeout(180000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      for (const [url, title] of [
        ["/vendas", "Vendas"],
        ["/vendas/nova", "Nova venda"],
        [`/vendas/${cid(704)}`, "Detalhes da venda"],
        ["/caixa", "Frente de caixa"],
        ["/vendas/aprovacoes", "Conferência e aprovações"],
        ["/vendas/precos", "Preços e serviços"],
        ["/vendas/relatorios", "Relatórios de vendas"],
        ["/financeiro/contas", "Contas financeiras"],
        ["/financeiro/saldo-inicial", "Saldo inicial"],
        ["/financeiro/unidade", "Configurações da unidade"],
        ["/financeiro/adquirentes", "Adquirentes e taxas"],
        ["/financeiro/categorias", "Categorias financeiras"],
        // M13 (T-0024)
        ["/fiscal", "Notas emitidas"],
        ["/fiscal/configuracao", "Configuração fiscal"],
        // ADR-0050 (T-0092)
        ["/fiscal/emitidas-e-recebidas", "Notas emitidas e recebidas"],
        // ADR-0054
        ["/fiscal/entradas", "Notas de entrada (XML)"],
        ["/fiscal/creditos", "Créditos de CBS e IBS"],
        // ADR-0055
        ["/fiscal/antecipacao", "Antecipação de CBS e IBS"],
        ["/fiscal/apuracao", "Apuração de CBS e IBS"],
        ["/fiscal/retencoes", "Retenções na fonte"],
        ["/financeiro/adiantamentos", "Adiantamento de clientes"],
        // ADR-0052
        ["/contabil/exportacao", "Exportação contábil"],
      ]) {
        await page.goto(url!);
        await expect(page.getByRole("heading", { name: title!, exact: true })).toBeVisible();
        await settled(page);
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await axe(page);
        if (url === "/vendas/precos") {
          await page.getByRole("tab", { name: "Alçadas" }).click();
          await settled(page);
          await axe(page);
        }
      }
    });
  }
test("abre caixa, vende dentro da alçada, recebe dinheiro/cartão e imprime recibo", async ({ page, context }) => {
  await useProfile(context, "caixa");
  await page.goto("/caixa");
  await page.getByLabel("Caixa da unidade", { exact: true }).selectOption(cid(102));
  await page.getByLabel("Dinheiro contado na abertura", { exact: true }).fill("0,00");
  await confirm(page, "Confirmar abertura");
  await expect(page.getByText("Caixa aberto. Você já pode receber vendas.")).toBeVisible();
  await nav(page, "Vendas", "Frente de caixa");
  await newSale(page, "5,00");
  await page.getByRole("button", { name: "Receber", exact: true }).click();
  let d = page.getByRole("dialog");
  await d.getByLabel("Valor a receber", { exact: true }).fill("45,00");
  await d.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("50,00");
  await expect(d.getByText("Troco: R$ 5,00")).toBeVisible();
  await confirm(d, "Confirmar recebimento");
  await expect(page.getByText("Pagamento registrado. O recibo está disponível na seção Pagamentos.")).toBeVisible();
  await expect(
    page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Pagamentos", exact: true }) })
      .getByRole("heading", { name: /^Recibo / }),
  ).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Receber", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Receber", exact: true }).click();
  d = page.getByRole("dialog");
  await d.getByLabel("Forma de pagamento", { exact: true }).selectOption("credit_card");
  await d.getByLabel("Maquininha", { exact: true }).selectOption(cid(450));
  await d.getByLabel("NSU", { exact: true }).fill("E2ECARD01");
  await d.getByLabel("Modo do crédito", { exact: true }).selectOption("installment_merchant");
  await d.getByLabel("Parcelas", { exact: true }).fill("3");
  await confirm(d, "Confirmar recebimento");
  const payments = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Pagamentos", exact: true }) });
  await expect(payments.getByRole("heading", { name: /^Recibo / })).toHaveCount(2);
  await expect(payments.getByRole("button", { name: /^Recibo / }).first()).toBeEnabled();
  // T-0051: o pedido de cancelamento com devolução é o "Excluir" da venda paga.
  await expect(page.locator("main").getByRole("button", { name: "Excluir", exact: true }).first()).toBeEnabled();
  await expect(page.getByText("A confirmar pelo banco")).toBeVisible();
  await expect(page.getByRole("button", { name: "Receber", exact: true })).toHaveCount(0);
  await page
    .getByRole("button", { name: /^Recibo \d+$/ })
    .first()
    .click();
  await expect(page.getByRole("dialog").getByText("Este documento não é nota fiscal.")).toBeVisible();
  await page.evaluate(() => {
    window.print = () => {
      document.documentElement.dataset.commercePrinted = "yes";
    };
  });
  await page.getByRole("dialog").getByRole("button", { name: "Imprimir", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-commerce-printed", "yes");
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".commerce-receipt")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Vendas", exact: true })).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: /^Recibo \d+$/ })
    .first()
    .click();
  await expect(page.getByRole("dialog").getByText(/2ª via/)).toBeVisible();
  await axe(page);
});
test("desconto acima da alçada é aprovado por outro perfil", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await page.goto("/vendas");
  await newSale(page, "10,00");
  await expect(page.getByText("Aguardando aprovação", { exact: true }).first()).toBeVisible();
  await useProfile(context, "gerente");
  await nav(page, "Preços e serviços");
  await nav(page, "Aprovações");
  const card = page.locator("article").filter({ hasText: "Percentual efetivo: 10,00%" });
  await expect(card).toContainText("Ana Família Exemplo");
  await expect(card).toContainText("R$ 90,00");
  await card.getByRole("button", { name: "Aprovar pedido", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar decisão");
  await expect(page.getByText("Decisão registrada com sucesso.")).toBeVisible();
  await nav(page, "Vendas");
  await expect(
    page.getByRole("row").filter({ hasText: "Taxa domiciliar sintética × 2" }).filter({ hasText: "R$ 90,00" }),
  ).toContainText("Confirmada");
});
test("pede cancelamento em dinheiro, outra pessoa aprova e operador devolve", async ({ page, context }) => {
  await useProfile(context, "caixa");
  await page.goto("/caixa");
  await page.getByLabel("Caixa da unidade", { exact: true }).selectOption(cid(102));
  await confirm(page, "Confirmar abertura");
  await expect(page.getByText("Caixa aberto. Você já pode receber vendas.")).toBeVisible();
  await nav(page, "Vendas", "Frente de caixa");
  await newSale(page);
  await page.getByRole("button", { name: "Receber", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar recebimento");
  const payments = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Pagamentos", exact: true }) });
  await expect(payments.getByRole("heading", { name: /^Recibo / })).toHaveCount(1);
  // T-0051: o pedido de cancelamento com devolução é o "Excluir" da venda paga.
  await expect(page.locator("main").getByRole("button", { name: "Excluir", exact: true }).first()).toBeEnabled();
  const saleUrl = page.url();
  await page.locator("main").getByRole("button", { name: "Excluir", exact: true }).first().click();
  let d = page.getByRole("dialog");
  await d.getByLabel("Doses a cancelar de Taxa domiciliar sintética", { exact: true }).fill("2");
  await d.getByLabel(/^Devolver do recibo/).fill("100,00");
  await d.getByLabel("Motivo do cancelamento", { exact: true }).fill("Cliente desistiu antes do atendimento");
  await confirm(d, "Enviar pedido de cancelamento");
  await expect(
    page.getByRole("heading", { name: "Cancelamento com devolução · Aguardando aprovação", exact: true }),
  ).toBeVisible();
  await useProfile(context, "gerente");
  await nav(page, "Preços e serviços");
  await nav(page, "Aprovações");
  const card = page.locator("article").filter({ hasText: "Cliente desistiu antes do atendimento" });
  await expect(card.getByRole("table", { name: "Plano de devolução" })).toContainText("R$ 100,00");
  await card.getByRole("button", { name: "Aprovar pedido", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar decisão");
  await expect(page.getByText("Decisão registrada com sucesso.")).toBeVisible();
  await useProfile(context, "caixa");
  await nav(page, "Vendas");
  await page.locator(`a[href="${new URL(saleUrl).pathname}"]`).click();
  await page.getByRole("button", { name: /^Executar devolução do recibo/ }).click();
  await confirm(page.getByRole("dialog"), "Confirmar devolução");
  await expect(page.getByText("Devolução executada. Imprima o comprovante para assinatura do cliente.")).toBeVisible();
  await page.getByRole("button", { name: /^Comprovante da devolução/ }).click();
  d = page.getByRole("dialog");
  await expect(d.getByText(/Assinatura do cliente/)).toBeVisible();
  await axe(page);
});
test("fecha às cegas com diferença e outro perfil confere", async ({ page, context }) => {
  await useProfile(context, "caixa");
  await page.goto("/caixa");
  await page.getByLabel("Caixa da unidade", { exact: true }).selectOption(cid(102));
  await confirm(page, "Confirmar abertura");
  await expect(page.getByText("Caixa aberto. Você já pode receber vendas.")).toBeVisible();
  expect(await page.locator("main").innerHTML()).not.toMatch(/300[,.]00|closingExpected|openingExpected/);
  await page.getByRole("button", { name: "Fechar caixa", exact: true }).click();
  await page.getByLabel("Dinheiro contado após a sangria final", { exact: true }).fill("10,00");
  await confirm(page.getByRole("dialog"), "Enviar contagem");
  await expect(page.getByText("Contagem enviada: aguardando conferência.")).toBeVisible();
  await useProfile(context, "gerente");
  await nav(page, "Vendas", "Frente de caixa");
  await nav(page, "Preços e serviços");
  await nav(page, "Aprovações");
  await page.getByRole("button", { name: /^Conferir sessão de Eva Caixa Exemplo em/ }).click();
  const d = page.getByRole("dialog");
  await expect(d.getByRole("table", { name: "Valores da conferência" })).toContainText("R$ 10,00");
  await d.getByRole("button", { name: "Conferir fechamento", exact: true }).click();
  await d.getByLabel("Justificativa da conferência", { exact: true }).fill("Diferença confirmada na recontagem");
  await confirm(d, "Confirmar decisão do caixa");
  await expect(page.getByText("Decisão registrada e caixa atualizado.")).toBeVisible();
  await axe(page);
});
test("configura conta, pede saldo inicial e outro perfil aprova", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/contas");
  await page.getByRole("button", { name: "Nova conta", exact: true }).click();
  let d = page.getByRole("dialog");
  await d.getByLabel("Nome da conta", { exact: true }).fill("Caixa implantação E2E");
  await confirm(d, "Salvar conta");
  await expect(page.getByText("Conta financeira salva.")).toBeVisible();
  await page
    .getByRole("navigation", { name: "Financeiro", exact: true })
    .getByRole("link", { name: "Configurações", exact: true })
    .click();
  await page.getByRole("link", { name: "Saldo inicial", exact: true }).click();
  await page.getByRole("button", { name: "Pedir saldo inicial", exact: true }).click();
  d = page.getByRole("dialog");
  await d.getByLabel("Conta sem movimento", { exact: true }).selectOption({ label: "Caixa implantação E2E" });
  await d.getByLabel("Saldo inicial contado", { exact: true }).fill("123,45");
  await d.getByLabel("Nota da implantação", { exact: true }).fill("Fundo de troco inicial");
  await confirm(d, "Enviar pedido de saldo");
  await expect(page.getByText("Saldo inicial solicitado. Aguarde outra pessoa aprovar.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Aprovar saldo de Caixa implantação E2E", exact: true })).toHaveCount(
    0,
  );
  await useProfile(context, "financeiro");
  await page.goto("/financeiro/saldo-inicial");
  await page.getByRole("button", { name: "Aprovar saldo de Caixa implantação E2E", exact: true }).click();
  await confirm(page.getByRole("dialog"), "Confirmar decisão do saldo");
  await expect(page.getByText("Decisão registrada. O saldo reflete os movimentos do razão.")).toBeVisible();
  await page
    .getByRole("navigation", { name: "Financeiro", exact: true })
    .getByRole("link", { name: "Contas e extratos", exact: true })
    .click();
  await expect(page.getByRole("row").filter({ hasText: "Caixa implantação E2E" })).toContainText("R$ 123,45");
  await axe(page);
});

test("Gerente consulta cancelamentos e diferenças depois do cancelamento e fechamento", async ({ page, context }) => {
  await useProfile(context, "caixa");
  await page.goto("/caixa");
  await page.getByLabel("Caixa da unidade", { exact: true }).selectOption(cid(102));
  await confirm(page, "Confirmar abertura");
  await expect(page.getByText("Caixa aberto. Você já pode receber vendas.")).toBeVisible();
  await nav(page, "Vendas", "Frente de caixa");
  await newSale(page);
  await page.locator("main").getByRole("button", { name: "Excluir", exact: true }).first().click();
  await page.getByRole("dialog").getByLabel("Motivo", { exact: true }).fill("Desistência para conferir relatório");
  await page.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(page.getByText("Cancelada", { exact: true }).first()).toBeVisible();
  await nav(page, "Frente de caixa");
  await page.getByRole("button", { name: "Suprimento", exact: true }).click();
  await page.getByLabel("Valor da transferência", { exact: true }).fill("20,00");
  await page.getByLabel("Nota da transferência", { exact: true }).fill("Fundo de troco para conferência");
  await confirm(page.getByRole("dialog"), "Confirmar transferência");
  await expect(page.getByText("Suprimento solicitado. O dinheiro chega quando outra pessoa entregar.")).toBeVisible();
  await expect(page.getByText("Aguardando entrega", { exact: false })).toBeVisible();
  await useProfile(context, "gerente");
  // A subnavegação ainda é a do Caixa (sem "Aprovações"): abre a página, que carrega a sessão do Gerente.
  await page.goto("/vendas/aprovacoes");
  await settled(page);
  await page
    .locator("article")
    .filter({ hasText: "Fundo de troco para conferência" })
    .getByRole("button", { name: "Entregar", exact: true })
    .click();
  await confirm(page.getByRole("dialog"), "Confirmar entrega");
  await expect(page.getByText("Suprimento entregue e saldo do caixa atualizado.")).toBeVisible();
  await useProfile(context, "caixa");
  await nav(page, "Frente de caixa");
  await expect(page.getByText(/R\$ 20,00 · Entregue/)).toBeVisible();
  await page.getByRole("button", { name: "Sangria para o cofre", exact: true }).click();
  await page.getByLabel("Valor da transferência", { exact: true }).fill("10,00");
  await page.getByLabel("Nota da transferência", { exact: true }).fill("Sangria final para conferência");
  await confirm(page.getByRole("dialog"), "Confirmar transferência");
  await expect(page.getByText("Sangria registrada: a receber no cofre.")).toBeVisible();
  await page.getByRole("button", { name: "Fechar caixa", exact: true }).click();
  await page.getByLabel("Dinheiro contado após a sangria final", { exact: true }).fill("5,00");
  await confirm(page.getByRole("dialog"), "Enviar contagem");
  await expect(page.getByText("Contagem enviada: aguardando conferência.")).toBeVisible();
  await useProfile(context, "gerente");
  // Como na entrega do suprimento acima: a subnavegação ainda é a do Caixa, então abre a página direto. A leitura
  // encadeada depois de "Contagem enviada" (GET /cash/options) sai durante a troca; com a sessão trocada numa só
  // operação (`replaceSession` em e2e/support/env.ts) ela vai com um cookie válido e não leva mais ao login.
  await page.goto("/vendas/aprovacoes");
  await settled(page);
  const transfer = page.locator("article").filter({ hasText: "Sangria final para conferência" });
  await transfer.getByRole("button", { name: "Confirmar recebimento no cofre" }).click();
  await page.getByLabel("Valor recebido no cofre", { exact: true }).fill("10,00");
  await confirm(page.getByRole("dialog"), "Confirmar valor recebido");
  await expect(page.getByText("Sangria recebida e saldo do cofre atualizado.")).toBeVisible();
  await page.getByRole("button", { name: /^Conferir sessão de Eva Caixa Exemplo em/ }).click();
  await page.getByRole("button", { name: "Conferir fechamento", exact: true }).click();
  await page.getByLabel("Justificativa da conferência", { exact: true }).fill("Falta de cinco reais conferida");
  await confirm(page.getByRole("dialog"), "Confirmar decisão do caixa");
  await expect(page.getByText("Decisão registrada e caixa atualizado.")).toBeVisible();
  await nav(page, "Relatórios");
  await page.getByLabel("Agrupamento", { exact: true }).selectOption("cancellations");
  await page.getByRole("button", { name: "Consultar relatório", exact: true }).click();
  await expect(page.getByRole("table", { name: "Cancelamentos por operador", exact: true })).toContainText(
    "Eva Caixa Exemplo",
  );
  await expect(page.getByRole("table", { name: "Cancelamentos por operador", exact: true })).toContainText("R$ 100,00");
  await page.getByLabel("Agrupamento", { exact: true }).selectOption("cash_differences");
  await page.getByRole("button", { name: "Consultar relatório", exact: true }).click();
  const differences = page.getByRole("table", { name: "Diferenças de caixa por operador", exact: true });
  await expect(differences).toContainText("Eva Caixa Exemplo");
  await expect(differences).toContainText("−R$ 5,00 · falta");
  await axe(page);
});

test("fechamento forçado cego: recusa caixa de hoje em uso e fecha no dia seguinte pelo relógio do mock", async ({
  page,
  context,
}) => {
  // O servidor compartilhado não expõe relógio. Este cenário usa o mesmo adaptador HTTP e mocks
  // no processo do teste, mantendo o relógio isolado e sem alterar e2e/support.
  resetCommerceStore();
  commerceMockControls.now = "2026-11-14T15:00:00Z";
  const session = getMockSession("gerente");
  const api = createFakeCommerceApi(() => session.tenant.id);
  await useProfile(context, "gerente");
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (!api.matches(url.pathname)) return route.continue();
    try {
      const response = await api.handle("forced-close-clock", session, {
        method: request.method(),
        path: url.pathname,
        search: url.searchParams,
        body: request.postDataJSON(),
        unitHeader: request.headers()["x-unit-id"] ?? null,
        idempotencyKey: request.headers()["idempotency-key"] ?? null,
      });
      if (!response) return route.continue();
      await route.fulfill({ status: response.status, json: response.body });
    } catch (error) {
      if (!(error instanceof ProblemError)) throw error;
      await route.fulfill({ status: error.status, json: error.problem });
    }
  });
  try {
    await page.goto("/vendas/aprovacoes");
    await page.getByRole("button", { name: /^Conferir sessão de Davi Exemplo em/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Fechar à força", exact: true }).click();
    await expect(dialog.getByRole("table")).toHaveCount(0);
    await expect(dialog).not.toContainText("R$ 300,00");
    await dialog.getByLabel("Dinheiro recontado", { exact: true }).fill("295,00");
    await dialog.getByLabel("Justificativa da conferência", { exact: true }).fill("Operador não encerrou o caixa");
    await confirm(dialog, "Confirmar decisão do caixa");
    await expect(dialog.getByRole("alert")).toContainText("2 horas");
    commerceMockControls.now = "2026-11-15T04:00:00Z";
    await confirm(dialog, "Confirmar decisão do caixa");
    await expect(page.getByText(/Caixa fechado à força. Esperado: R\$ 300,00 · Contado: R\$ 295,00/)).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: "Davi Exemplo" })).toContainText("Fechada");
    await axe(page);
  } finally {
    resetCommerceStore();
  }
});
