// ADR-0061 (T-0098): a tela nova do estoque e a entrada da nota em etapas, com dados fictícios. Os cenários de aceite do
// pedido: unidade sem saldo, nota de sete itens com duas unidades por definir, cadastros vazios, vários lotes, falha de
// conexão, troca de unidade, perfis, voltar à lista e confirmação repetida. Nada aqui fala com a API real.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { StockCenterSchema } from "@sl/contracts";
import { noteXml, sevenItems, type Note } from "../tests/support/receipt-note";
import { useProfile } from "./support/env";

test.skip(process.env.STOCK_REDESIGN_UNITS !== "*", "Ativar a tela nova para as unidades de demonstração");
test.use({ reducedMotion: "reduce", timezoneId: "America/Maceio", actionTimeout: 15_000 });

const COMPUTER = { width: 1158, height: 762 };
const PHONE = { width: 360, height: 740 };
const seven: Note = { number: 7001, items: sevenItems };
const one: Note = { number: 7100, items: [sevenItems[0]!] };

async function check(page: Page) {
  await page.mouse.move(0, 0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
  const found = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(found.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary])])).toEqual([]);
}
async function shot(page: Page, name: string) {
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({ path: `${process.env.CCA_EVIDENCE}/${name}.png`, animations: "disabled" });
}
/** Inteiro dentro da janela, sem rolar. */
async function visibleWithoutScroll(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  const { height } = page.viewportSize()!;
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
}
async function upload(page: Page, ...notes: Note[]) {
  await page
    .getByLabel("Enviar a nota (XML, PDF ou foto)")
    .setInputFiles(
      notes.map((n) => ({ name: `${String(n.number)}.xml`, mimeType: "text/xml", buffer: Buffer.from(noteXml(n)) })),
    );
  await expect(page.getByRole("region", { name: "Itens da nota" })).toBeVisible();
}
const items = (page: Page) => page.getByRole("region", { name: "Itens da nota" }).getByRole("listitem");
const step = (page: Page, name: RegExp) =>
  page.getByRole("navigation", { name: "Etapas da entrada" }).getByRole("button", { name });
const available = (page: Page) => page.getByRole("group", { name: "Indicadores" }).getByRole("button").first();
/** O saldo pela API fictícia, com a sessão do navegador: o que está registrado, não o que a tela mostra. */
async function balance(page: Page) {
  const response = await page.request.get("/api/v1/stock/center?periodDays=90");
  expect(response.ok(), await response.text()).toBe(true);
  const { kpis, rows } = StockCenterSchema.parse(await response.json());
  return { ...kpis.quantity, rows: rows.length };
}
async function arrival(page: Page) {
  await step(page, /Revisão/).click();
  await page.getByLabel("Temperatura (°C)").fill("5");
  await page.getByLabel("Justificativa do recebimento sem pedido").fill("Conferência sintética sem pedido");
  await page.getByLabel(/Conferi os dados e confirmo a entrada em/).check();
}

test.beforeEach(async ({ context }) => useProfile(context, "admin"));

for (const [where, size] of [
  ["1158 × 762", COMPUTER],
  ["360 px", PHONE],
] as const)
  test(`${where}: da lista à entrada confirmada, com teclado, e o saldo só muda no fim`, async ({ page }) => {
    test.setTimeout(120_000);
    const phone = size === PHONE;
    await page.setViewportSize(size);
    await page.goto("/estoque");
    const list = page.getByRole("region", { name: "Vacinas" });
    const line = list.getByRole("button", { name: /sintética/ }).first();
    await expect(line).toBeVisible();
    // A ação principal e o começo da lista cabem na primeira tela.
    await visibleWithoutScroll(page, page.getByRole("link", { name: "Nova entrada" }));
    await visibleWithoutScroll(page, line);
    await shot(page, `${String(size.width)}-estoque`);
    await check(page);
    const before = await balance(page);

    // A linha abre com Enter; Esc fecha e devolve o foco.
    await line.focus();
    await page.keyboard.press("Enter");
    const detail = page.getByRole("dialog");
    await expect(detail.getByRole("heading", { name: "Composição do saldo" })).toBeVisible();
    if (phone) expect((await detail.boundingBox())!.width).toBe(size.width);
    await shot(page, `${String(size.width)}-composicao`);
    await check(page);
    await page.keyboard.press("Escape");
    await expect(line).toBeFocused();

    await page.getByRole("link", { name: "Nova entrada" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Nova entrada" })).toBeVisible();
    await visibleWithoutScroll(page, page.getByRole("button", { name: "Enviar a nota" }));
    await shot(page, `${String(size.width)}-nova-entrada`);
    await check(page);
    await upload(page, seven);
    await expect(page.getByText("5 de 7 itens")).toBeVisible();
    await visibleWithoutScroll(page, items(page).first());
    await visibleWithoutScroll(page, page.getByRole("button", { name: "Próxima pendência" }));
    await expect(items(page)).toHaveCount(7);
    await shot(page, `${String(size.width)}-itens`);
    await check(page);

    // O filtro mostra exatamente os dois itens com unidade por definir.
    await page.getByRole("button", { name: "Sem unidade definida 2" }).click();
    await expect(items(page)).toHaveCount(2);
    await expect(items(page).nth(0)).toContainText("VACINA SINTETICA TRES");
    await expect(items(page).nth(1)).toContainText("VACINA SINTETICA QUATRO");
    await shot(page, `${String(size.width)}-sem-unidade`);

    // Pelo teclado: a próxima pendência abre o item com o foco no campo que falta.
    await page.getByRole("button", { name: "Próxima pendência" }).focus();
    await page.keyboard.press("Enter");
    const item = page.getByRole("dialog");
    await expect(item.getByText("VACINA SINTETICA TRES")).toBeVisible();
    await expect(item.getByRole("radio", { name: /^Embalagem/ })).toBeFocused();
    await expect(item.getByRole("radio", { checked: true })).toHaveCount(0);
    if (phone) expect((await item.boundingBox())!.width).toBe(size.width);
    await shot(page, `${String(size.width)}-item`);
    await check(page);
    await item.getByRole("radio", { name: /^Dose/ }).check();
    await expect(item.getByText("Item conferido")).toBeVisible();
    await item.getByRole("button", { name: "Próxima pendência" }).click();
    await expect(item.getByText(/VACINA SINTETICA QUATRO/)).toBeVisible();
    await item.getByRole("radio", { name: /^Embalagem/ }).check();
    await item.getByRole("button", { name: "Revisar entrada" }).click();

    // A revisão diz o que falta, e cada impedimento leva ao campo.
    await expect(page.getByRole("region", { name: "Resumo da entrada" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirmar entrada" })).toBeDisabled();
    await page.getByRole("button", { name: /Informe a temperatura de chegada/ }).click();
    await expect(page.getByLabel("Temperatura (°C)")).toBeFocused();
    await shot(page, `${String(size.width)}-revisao`);
    await check(page);
    expect(await balance(page)).toEqual(before);
    await arrival(page);
    await page.getByRole("button", { name: "Confirmar entrada" }).click();
    await expect(page.getByRole("heading", { name: "Entrada confirmada" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continuar conferência" })).toHaveCount(0);
    await shot(page, `${String(size.width)}-confirmada`);
    await check(page);
    const after = await balance(page);
    expect(after.available - before.available).toBe(79 + 45);
    await page.goto("/estoque");
    await expect(available(page)).toContainText(new Intl.NumberFormat("pt-BR").format(after.available));
    await expect(page.getByRole("link", { name: "Continuar conferência" })).toHaveCount(0);
  });

test("a nota em conferência fica fora do saldo, volta de onde parou e o histórico não muda", async ({ page }) => {
  await page.setViewportSize(COMPUTER);
  await page.goto("/estoque");
  await expect(page.getByRole("region", { name: "Vacinas" })).toBeVisible();
  const before = await balance(page);
  const history = async () => (await page.request.get("/api/v1/stock/movements?limit=100")).json() as Promise<unknown>;
  const movements = await history();
  await page.goto("/estoque/recebimentos/novo");
  await upload(page, seven);
  await expect(page.getByText("5 de 7 itens")).toBeVisible();
  await items(page).nth(2).getByRole("button").click();
  await page.getByRole("dialog").getByRole("radio", { name: /^Dose/ }).check();
  await page.getByRole("dialog").getByRole("button", { name: "Voltar à lista" }).click();
  await expect(page.getByText("6 de 7 itens")).toBeVisible();
  await expect(page.getByText("Guardada", { exact: true })).toBeVisible();

  await page.goto("/estoque");
  const attention = page.getByRole("region", { name: "Precisa de atenção" });
  await expect(attention.getByText(/NF 7001 em conferência/)).toBeVisible();
  await expect(attention.getByText(/1 item com pendência de 7/)).toContainText("ainda não entrou no saldo");
  expect(await balance(page)).toEqual(before);
  expect(await history()).toEqual(movements);
  await shot(page, "1158-estoque-com-nota");
  await check(page);
  await attention.getByRole("link", { name: "Continuar conferência" }).click();
  await expect(page.getByText("6 de 7 itens")).toBeVisible();
  await items(page).nth(2).getByRole("button").click();
  await expect(page.getByRole("dialog").getByRole("radio", { name: /^Dose/ })).toBeChecked();

  // Voltar do navegador fecha o item antes de sair da nota.
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Itens da nota" })).toBeVisible();
});

test("sem conexão: nada se perde, e a confirmação repetida lança uma vez só", async ({ page }) => {
  await page.setViewportSize(COMPUTER);
  await page.goto("/estoque/recebimentos/novo");
  const before = await balance(page);
  await upload(page, one);
  await expect(page.getByText("1 de 1 itens")).toBeVisible();
  await expect(page.getByText("Guardada", { exact: true })).toBeVisible();
  await page.route("**/api/v1/stock/receipt-drafts/*", (r) =>
    r.request().method() === "PUT" ? r.abort("internetdisconnected") : r.continue(),
  );
  await arrival(page);
  await expect(page.getByText("Ainda não guardada")).toBeVisible();
  await page.unroute("**/api/v1/stock/receipt-drafts/*");
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.getByText("Guardada", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Temperatura (°C)")).toHaveValue("5");

  // A entrada chega à API, mas a resposta se perde.
  const keys: (string | undefined)[] = [];
  await page.route("**/api/v1/stock/receipts", async (r) => {
    if (r.request().method() !== "POST") return r.continue();
    keys.push(r.request().headers()["idempotency-key"]);
    if (keys.length === 1) {
      await r.fetch();
      return r.abort("connectionreset");
    }
    return r.continue();
  });
  await page.getByRole("button", { name: "Confirmar entrada" }).click();
  await expect(page.getByText(/a entrada pode ter sido registrada/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Entrada confirmada" })).toHaveCount(0);
  await check(page);
  await page.getByRole("button", { name: "Confirmar entrada" }).dblclick();
  await expect(page.getByRole("heading", { name: "Entrada confirmada" })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect((await balance(page)).available - before.available).toBe(20);

  // A mesma nota de novo: a tela diz que já entrou e leva ao recebimento.
  await page.goto("/estoque/recebimentos/novo");
  await page.getByLabel("Enviar a nota (XML, PDF ou foto)").setInputFiles({
    name: "repetida.xml",
    mimeType: "text/xml",
    buffer: Buffer.from(noteXml(one)),
  });
  await expect(page.getByText(/já tinha dado entrada|já deu entrada|já foi recebida/i)).toBeVisible();
  await expect(page.getByRole("link", { name: "Ver recebimento" })).toBeVisible();
  expect((await balance(page)).available - before.available).toBe(20);
});

for (const [where, size] of [
  ["1158 × 762", COMPUTER],
  ["360 px", PHONE],
] as const)
  test(`${where}: sair sem conexão não perde a conferência, e o item tirado volta`, async ({ page }) => {
    await page.setViewportSize(size);
    // A guarda do XML falha: a conferência segue, e o aviso fica à vista.
    await page.route("**/api/v1/fiscal/nfe-documents**", (r) =>
      r.request().method() === "POST" ? r.abort("connectionreset") : r.continue(),
    );
    await page.goto("/estoque/recebimentos/novo");
    await upload(page, seven);
    await expect(page.getByText("5 de 7 itens")).toBeVisible();
    await expect(page.getByText(/Aviso da leitura/)).toBeVisible();
    await visibleWithoutScroll(page, items(page).first());

    await items(page).nth(2).getByRole("button").click();
    const panel = page.getByRole("dialog");
    await panel.getByLabel("Quantidade da nota").fill("9");
    await expect(panel.getByText("A nota traz 10 UN. Confira a quantidade.")).toBeVisible();
    await check(page);
    await shot(page, `${String(size.width)}-item-diferente`);
    await panel.getByRole("button", { name: "Tirar o item da entrada" }).click();
    const back = page.getByRole("button", { name: /^Pôr de volta/ });
    await expect(back).toBeFocused();
    await expect(page.getByText("5 de 6 itens")).toBeVisible();
    await check(page);
    await shot(page, `${String(size.width)}-fora-da-entrada`);
    await page.keyboard.press("Enter");
    await expect(page.getByText("5 de 7 itens")).toBeVisible();
    await expect(items(page).nth(2)).toContainText("na entrada: 9");
    await expect(page.getByText("Guardada", { exact: true })).toBeVisible();

    // Sem conexão, sai pela lista e vai a outra tela do estoque, sem recarregar a página.
    await page.route("**/api/v1/stock/receipt-drafts/*", (r) => r.abort("internetdisconnected"));
    await step(page, /Revisão/).click();
    await page.getByLabel("Temperatura (°C)").fill("6");
    await page.getByRole("button", { name: /Notas em conferência/ }).click();
    await expect(page.getByText("Parte ainda não guardada: está só nesta aba.")).toBeVisible();
    await check(page);
    await shot(page, `${String(size.width)}-nao-guardada`);
    await page.getByRole("button", { name: "Continuar conferência" }).click();
    await step(page, /Revisão/).click();
    await expect(page.getByLabel("Temperatura (°C)")).toHaveValue("6");
    await expect(page.getByText("Item 3: a nota traz 10 UN e a entrada, 9.")).toBeVisible();
    // Ainda sem conexão, a conferência aberta de novo tenta guardar e diz que não deu. Só depois a conexão volta: no
    // build de produção a tela é rápida, e a tentativa (0,7 s depois de abrir) já acharia a conexão de volta.
    const retry = page.getByRole("button", { name: "Tentar de novo" });
    await expect(retry).toBeVisible();
    await page.unroute("**/api/v1/stock/receipt-drafts/*");
    await retry.click();
    await expect(page.getByText("Guardada", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Temperatura (°C)")).toHaveValue("6");
  });

test("cadastros: carregando, falha, sem acesso e nenhum cadastro são coisas diferentes", async ({ page }) => {
  await page.setViewportSize(COMPUTER);
  const products = "**/api/v1/vaccine-products?**";
  await page.route(products, (r) => r.abort("internetdisconnected"));
  await page.goto("/estoque/recebimentos/novo");
  await upload(page, one);
  await items(page).first().getByRole("button").click();
  const item = page.getByRole("dialog");
  const field = item.getByLabel("Apresentação que chegou");
  await expect(field.locator("option:checked")).toHaveText("Lista indisponível");
  await item.getByLabel("Lote 1").fill("CONFERIDO-1");
  await check(page);

  await page.unroute(products);
  await page.route(products, (r) =>
    r.fulfill({ status: 403, contentType: "application/problem+json", json: forbidden }),
  );
  await item.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(item.getByText(/não tem acesso/)).toBeVisible();
  await expect(item.getByRole("button", { name: "Tentar de novo" })).toHaveCount(0);
  // Continua onde estava, com o que foi preenchido.
  await expect(item.getByLabel("Lote 1")).toHaveValue("CONFERIDO-1");
  await expect(page.getByText("Guardada", { exact: true })).toHaveCount(1);

  await page.unroute(products);
  await page.route(products, (r) => r.fulfill({ json: { items: [], nextCursor: null } }));
  // Recarregar a página volta ao mesmo item, com o que já estava guardado.
  await page.reload();
  await expect(field.locator("option:checked")).toHaveText("Nenhum cadastro");
  await expect(item.getByText("Ainda não há apresentação de vacina cadastrada.")).toBeVisible();
  await expect(item.getByLabel("Lote 1")).toHaveValue("CONFERIDO-1");
  await expect(item.getByText(/^Procurando a apresentação/)).toHaveCount(0);
  await shot(page, "1158-sem-cadastro");
  await item.getByRole("button", { name: "Cadastrar apresentação" }).click();
  await expect(page.getByRole("dialog", { name: "Cadastrar apresentação" })).toBeVisible();
  await check(page);
});
const forbidden = {
  type: "about:blank",
  title: "Acesso negado",
  status: 403,
  code: "access.forbidden",
  requestId: "01890000-0000-7000-8000-000000000009",
};

test("unidade sem saldo e troca de unidade: cada nota fica na sua", async ({ page }) => {
  await page.setViewportSize(COMPUTER);
  await page.goto("/estoque/recebimentos/novo");
  await upload(page, seven);
  await expect(page.getByText("5 de 7 itens")).toBeVisible();
  await expect(page.getByText("Guardada", { exact: true })).toBeVisible();
  const link = page.url();
  await page.getByRole("combobox", { name: /^Unidade ativa: / }).click();
  await page.getByRole("option", { name: /Arapiraca/ }).click();
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Arapiraca" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Itens da nota" })).toHaveCount(0);
  await expect(page.getByText("Nenhuma nota esperando conferência.")).toBeVisible();

  await page.goto("/estoque");
  await expect(page.getByText("Nenhuma dose nesta unidade")).toBeVisible();
  const list = page.getByRole("region", { name: "Vacinas" });
  await visibleWithoutScroll(page, list.getByRole("link", { name: "Nova entrada" }));
  const zero = list.getByText(/^Sem saldo \(\d+\)$/);
  await expect(zero).toBeVisible();
  await expect(list.getByRole("button", { name: /Influenza/ })).toBeHidden();
  await page.getByRole("searchbox", { name: /Pesquisar no estoque/ }).fill("influenza");
  await expect(list.getByRole("button", { name: /Influenza/ })).toBeVisible();
  await shot(page, "1158-sem-saldo");
  await check(page);

  // O link da nota da outra unidade não abre aqui: oferece a troca.
  await page.goto(link);
  await expect(page.getByText("Esta nota é de Ponta Verde")).toBeVisible();
  await page.getByRole("button", { name: "Trocar para Ponta Verde" }).click();
  await expect(page.getByText("5 de 7 itens")).toBeVisible();
});

test("perfis: quem aplica confere sem ver custo, o financeiro só consulta e a recepção não entra", async ({
  page,
  context,
}) => {
  await page.setViewportSize(COMPUTER);
  await page.goto("/estoque/recebimentos/novo");
  await upload(page, one);
  await expect(page.getByText("Guardada", { exact: true })).toBeVisible();
  const link = page.url();

  await useProfile(context, "aplicador");
  await page.goto("/estoque");
  await expect(page.getByText(/NF 7100 em conferência/)).toBeVisible();
  // A conferência aberta por outra pessoa traz os valores da nota: quem não vê custo não a abre.
  await expect(page.getByRole("link", { name: "Continuar conferência" })).toHaveCount(0);
  await page.goto(link);
  await expect(page.getByText("Você não pode abrir esta conferência")).toBeVisible();
  await page.goto("/estoque/recebimentos/novo");
  await expect(page.getByRole("button", { name: "Enviar a nota" })).toBeVisible();

  await useProfile(context, "financeiro");
  await page.goto("/estoque");
  await expect(page.getByRole("region", { name: "Vacinas" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Nova entrada" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Movimentar" })).toHaveCount(0);

  await useProfile(context, "recepcao");
  await page.goto("/estoque");
  await expect(page.getByRole("region", { name: "Vacinas" })).toHaveCount(0);
  await expect(page.getByText(/não tem (acesso|permissão)/i).first()).toBeVisible();
});

test("a central anterior continua à mão, com os mesmos números", async ({ page }) => {
  await page.setViewportSize(COMPUTER);
  await page.goto("/estoque");
  await expect(page.getByRole("region", { name: "Vacinas" })).toBeVisible();
  const before = await balance(page);
  await page.getByRole("button", { name: "Mais ações" }).click();
  await page.getByRole("menuitem", { name: "Usar a central anterior" }).click();
  await expect(page.getByRole("region", { name: "Vacinas" })).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Pesquisar no estoque", exact: true })).toBeVisible();
  await page.goto("/estoque/recebimentos/novo");
  await expect(page.getByRole("button", { name: "Confirmar recebimento" })).toBeVisible();
  await page.goto("/estoque");
  await page.getByRole("button", { name: "Mais ações" }).click();
  await page.getByRole("menuitem", { name: "Usar a tela nova do estoque" }).click();
  await expect(page.getByRole("region", { name: "Vacinas" })).toBeVisible();
  expect(await balance(page)).toEqual(before);
});
