// ADR-0063 (T-0100): Vendas e Caixa (PDV) no navegador, com a API fictícia. O caminho com o banco de verdade está em
// pdv-real.spec.ts; as regras de dinheiro, estoque e agenda, em apps/api/test/commerce/pdv.e2e.test.ts.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { useProfile as signIn } from "./support/env";

test.skip(process.env.SALES_PDV_UNITS !== "*", "Ative Vendas e Caixa (PDV) nas unidades sintéticas.");
test.use({ reducedMotion: "reduce" });

const FREE_REGISTER = "90000000-0000-4000-8000-000000000102";
const volumes = [
  [1280, 800],
  [1366, 768],
  [768, 1024],
  [390, 844],
] as const;
const rows = (page: Page) => page.locator('button[id^="atendimento-"]');
const summary = (page: Page) => page.getByRole("complementary", { name: "Resumo da venda" });
const confirmPayment = (page: Page) => page.getByRole("button", { name: "Confirmar recebimento", exact: true });
const evidence = async (page: Page, name: string) => {
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({ path: `${process.env.CCA_EVIDENCE}/pdv-${name}.png`, animations: "disabled" });
};
const settled = async (page: Page) => {
  await expect(page.getByText("Consultando caixa…")).toHaveCount(0);
  await expect(page.getByText(/Carregando dados…/)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
};
const accessible = async (page: Page, name: string) => {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect
    .soft(
      result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
      name,
    )
    .toEqual([]);
};
/** Conta os recebimentos que saíram da tela, com a chave e o corpo de cada um. */
function payments(page: Page) {
  const sent: { key: string | undefined; body: string | null }[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/payments"))
      sent.push({ key: r.headers()["idempotency-key"], body: r.postData() });
  });
  return sent;
}
async function openRegister(page: Page) {
  await page.getByRole("button", { name: "Abrir caixa", exact: true }).first().click();
  const panel = page.getByRole("dialog", { name: "Abrir caixa" });
  await panel.getByLabel("Caixa da unidade", { exact: true }).selectOption(FREE_REGISTER);
  await panel.getByLabel("Dinheiro contado na abertura", { exact: true }).fill("0,00");
  await panel.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await panel.getByRole("button", { name: "Confirmar abertura", exact: true }).click();
  await expect(panel).toHaveCount(0);
}
/** A venda 3 da API fictícia (saldo de R$ 100,00), já no recebimento e com o caixa aberto. */
async function attendance(page: Page, context: BrowserContext) {
  await signIn(context, "caixa");
  await page.goto("/vendas");
  const sale = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /^Venda 3\b/ }) });
  await sale.getByRole("link", { name: /^Receber R\$/ }).click();
  await expect(page).toHaveURL(/\/vendas\/[0-9a-f-]{36}\?acao=receber$/);
  await openRegister(page);
  await expect(page.getByLabel("Valor a receber", { exact: true })).toHaveValue("100,00");
}

for (const [width, height] of volumes)
  test(`T12 · balcão, editor, atendimento e caixa em ${width}×${height}, sem rolagem lateral`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await signIn(context, "admin");
    await page.setViewportSize({ width, height });
    await page.goto("/vendas");
    await expect(rows(page).first()).toBeVisible();
    const target = await page
      .getByRole("link", { name: /^Receber R\$/ })
      .first()
      .getAttribute("href");
    for (const [url, name] of [
      ["/vendas", "balcao"],
      ["/vendas/nova", "nova"],
      [target!, "atendimento"],
      ["/caixa", "caixa"],
      ["/vendas/aprovacoes", "aprovacoes"],
      ["/financeiro/caixas", "gestao"],
    ] as const) {
      await page.goto(url);
      if (name === "balcao") await expect(rows(page).first()).toBeVisible();
      if (name === "nova") await expect(page.getByRole("combobox", { name: /Buscar vacina/ })).toBeVisible();
      if (name === "atendimento") await expect(summary(page)).toBeVisible();
      if (name === "gestao") await expect(page.getByRole("heading", { name: "Gestão de caixas" })).toBeVisible();
      await settled(page);
      await evidence(page, `${name}-${width}`);
      expect
        .soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} ${width}`)
        .toBeLessThanOrEqual(width);
      if (name === "balcao" && width >= 1280) await expect.soft(rows(page).first()).toBeInViewport({ ratio: 1 });
      // Os extremos bastam para a acessibilidade: o desenho muda por largura, não por altura.
      if (width === 1280 || width === 390) await accessible(page, `${name} ${width}`);
    }
  });

test("T12 · tema escuro no balcão e no atendimento", async ({ page, context }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await attendance(page, context);
  await settled(page);
  await evidence(page, "receber-escuro-1280");
  await accessible(page, "atendimento escuro");
  await page.goto("/vendas");
  await expect(rows(page).first()).toBeVisible();
  await settled(page);
  await accessible(page, "balcão escuro");
});

test("T05 e T12 · do balcão ao recebimento sem trocar de módulo, com o teclado, e pronto para o próximo", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const sent = payments(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await attendance(page, context);
  // Abrir o caixa não cobra nem tira a pessoa da venda.
  expect(sent).toHaveLength(0);
  await expect(page).toHaveURL(/\?acao=receber$/);
  await settled(page);
  await evidence(page, "receber-1280");
  // A ação principal fica à vista sem rolar, na menor tela de balcão.
  await expect.soft(confirmPayment(page)).toBeInViewport({ ratio: 1 });
  await page.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("120,00");
  await expect(page.getByText("Troco: R$ 20,00")).toBeVisible();
  const check = page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  await check.focus();
  await page.keyboard.press("Space");
  await confirmPayment(page).focus();
  await page.keyboard.press("Enter");
  const result = page.getByText("Recebimento registrado. Venda quitada.");
  await expect(result).toBeFocused();
  await expect(page.getByRole("region", { name: "Recebimentos" })).toContainText("Troco R$ 20,00");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.key).toBeTruthy();
  await evidence(page, "quitada-1280");
  // Atualizar não cobra de novo nem perde o resultado.
  await page.reload();
  await expect(summary(page)).toContainText("R$ 0,00");
  await expect(confirmPayment(page)).toHaveCount(0);
  expect(sent).toHaveLength(1);
  // O próximo atendimento volta à fila com a busca pronta e a mesma sessão de caixa.
  await page.getByRole("button", { name: "Próximo atendimento" }).click();
  await expect(page).toHaveURL(/\/vendas$/);
  await expect(page.getByRole("searchbox", { name: "Buscar atendimento" })).toBeFocused();
  await expect(page.getByText(/· Aberto$/)).toBeVisible();
});

test("T07 · a resposta se perde depois de gravar: a tela consulta e não cobra outra vez", async ({ page, context }) => {
  const sent = payments(page);
  await attendance(page, context);
  await page.route(
    "**/payments",
    async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await confirmPayment(page).dblclick();
  await expect(page.getByText("Recebimento registrado. Venda quitada.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Recebimentos" }).getByRole("listitem")).toHaveCount(1);
  expect(sent).toHaveLength(1);
});

test("T03 e T07 · o envio não chega: avisa, segura a saída e repete com a mesma chave", async ({ page, context }) => {
  const sent = payments(page);
  await attendance(page, context);
  await page.route("**/payments", (route) => route.abort("connectionreset"), { times: 1 });
  await page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await confirmPayment(page).click();
  const box = page.getByRole("region", { name: "Pagamento em conferência" });
  await expect(box).toContainText("não gera uma segunda cobrança");
  await expect(page.getByRole("button", { name: "Próximo atendimento" })).toBeDisabled();
  await evidence(page, "conferencia-1280");
  await accessible(page, "pagamento em conferência");
  await box.getByRole("button", { name: "Repetir o mesmo registro" }).click();
  await expect(page.getByText("Recebimento registrado. Venda quitada.")).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  await expect(page.getByRole("region", { name: "Recebimentos" }).getByRole("listitem")).toHaveCount(1);
});

test("T05 · sem caixa cadastrado: um aviso, o cadastro com volta e a venda preparada", async ({ page, context }) => {
  await signIn(context, "admin");
  await page.route("**/cash/sessions/current?*", (r) => r.fulfill({ json: { session: null } }));
  await page.route("**/cash/options?*", async (r) => {
    const response = await r.fetch();
    await r.fulfill({ response, json: { ...((await response.json()) as object), registers: [] } });
  });
  await page.goto("/vendas");
  const notice = page.getByRole("complementary", { name: "Situação do caixa" });
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText("Esta unidade ainda não tem caixa cadastrado. Você já pode preparar vendas.");
  await evidence(page, "sem-caixa-1280");
  await expect(page.getByRole("link", { name: "Nova venda" })).toBeVisible();
  await notice.getByRole("link", { name: "Cadastrar caixa" }).click();
  await expect(page).toHaveURL(/\/financeiro\/contas\?voltar=balcao$/);
  await page.getByRole("link", { name: "Voltar ao balcão" }).click();
  await expect(page).toHaveURL(/\/vendas$/);
  await expect(notice).toHaveCount(1);
  // A tela ainda pode estar consultando o caixa: encerra a simulação sem falhar pela resposta que não terminou.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("T05 · falha na consulta do caixa não vira “sem caixa”", async ({ page, context }) => {
  await signIn(context, "caixa");
  await page.route("**/cash/sessions/current?*", (r) => r.abort());
  await page.goto("/vendas");
  await expect(page.getByText("Caixa sem conexão", { exact: true })).toBeVisible();
  await expect(page.getByText(/ainda não tem caixa cadastrado/)).toHaveCount(0);
  await page.unroute("**/cash/sessions/current?*");
  await page.getByRole("button", { name: "Consultar de novo" }).first().click();
  await expect(page.getByText("Caixa fechado", { exact: true })).toBeVisible();
});

test("T12 · volta à tela anterior e ao PDV sem perder a venda", async ({ page, context }) => {
  await attendance(page, context);
  const address = page.url();
  await page.goto("/vendas");
  await page.getByRole("button", { name: "Visão clássica" }).click();
  await expect(page.getByRole("button", { name: "Voltar ao novo balcão" })).toBeVisible();
  // O mesmo endereço funciona nas duas telas, com o mesmo saldo e a mesma sessão de caixa.
  await page.goto(address);
  await page.getByRole("button", { name: "Receber", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("Valor a receber", { exact: true })).toHaveValue("100,00");
  await page.goto("/vendas");
  await page.getByRole("button", { name: "Voltar ao novo balcão" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Vendas e Caixa" })).toBeVisible();
  await page.goto(address);
  await expect(summary(page).getByLabel("Valor a receber", { exact: true })).toHaveValue("100,00");
});
