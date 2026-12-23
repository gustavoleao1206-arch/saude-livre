// ADR-0070 (T-0107): o recebimento de vacinas novo, com dados FICTÍCIOS e a API fictícia. Os cenários de aceite que pedem
// navegador: a nota de dois itens sem apresentação, a identificação pelo código, o cadastro no painel, a caixa que difere,
// a retomada, a lista extensa, o celular, o teclado e a falha de rede.
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { noteXml, type Note } from "../tests/support/receipt-note";
import { ALFA_GTIN, alfa, beta, twoItems } from "../tests/support/receiving-massa";
import { useProfile, WEB_ORIGIN } from "./support/env";

test.skip(
  process.env.STOCK_REDESIGN_UNITS !== "*" || process.env.RECEIVING_REDESIGN_UNITS !== "*",
  "Ativar o recebimento novo para as unidades de demonstração",
);
test.use({ reducedMotion: "reduce", timezoneId: "America/Maceio", actionTimeout: 15_000 });

const NOTEBOOK = { width: 1366, height: 768 };
const TABLET = { width: 820, height: 1180 };
const PHONE = { width: 375, height: 740 };

async function check(page: Page) {
  await page.mouse.move(0, 0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
  const found = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(found.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary])])).toEqual([]);
}
async function shot(page: Page, name: string, fullPage = false) {
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({ path: `${process.env.CCA_EVIDENCE}/${name}.png`, animations: "disabled", fullPage });
}
async function upload(page: Page, note: Note) {
  await page.goto("/estoque/recebimentos/novo");
  await page.getByLabel("Enviar a nota (XML, PDF ou foto)").setInputFiles({
    name: `${String(note.number)}.xml`,
    mimeType: "text/xml",
    buffer: Buffer.from(noteXml(note)),
  });
  await expect(page.getByRole("region", { name: "Itens da nota" })).toBeVisible();
  await expect(page.getByText("Procurando no catálogo…")).toHaveCount(0);
}
/** Uma apresentação fictícia no catálogo da API fictícia. */
async function addProduct(page: Page, tradeName: string, gtin: string | null, manufacturer = "Laboratório X") {
  const vaccines = await page.request.get("/api/v1/vaccines?status=active");
  const { items } = (await vaccines.json()) as { items: { id: string }[] };
  const response = await page.request.post("/api/v1/vaccine-products", {
    headers: { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN, "Idempotency-Key": randomUUID() },
    data: {
      vaccineId: items[0]!.id,
      manufacturer,
      tradeName,
      anvisaRegistration: String(1_000_000_000_000 + Math.floor(Math.random() * 9e11)),
      gtin,
      dosesPerVial: 1,
      vialsPerPack: 1,
      volumeMl: 0.5,
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
}
const list = (page: Page) => page.getByRole("region", { name: "Itens da nota" });
const row = (page: Page, name: RegExp) => list(page).getByRole("button", { name });
const panel = (page: Page, n: number) => page.getByRole("region", { name: `Item ${String(n)}`, exact: true });
async function balance(page: Page) {
  const response = await page.request.get("/api/v1/stock/center?periodDays=90");
  expect(response.ok(), await response.text()).toBe(true);
  return C.StockCenterSchema.parse(await response.json()).kpis.quantity;
}

test.beforeEach(async ({ context }) => useProfile(context, "admin"));

test("notebook: identifica pelo código, resolve a pendência no painel, revisa e confirma uma vez", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(NOTEBOOK);
  await page.goto("/estoque");
  await addProduct(page, "Marcalfa sintética", ALFA_GTIN);
  const before = await balance(page);
  await upload(page, twoItems);
  await expect(page.getByRole("heading", { level: 1, name: "Recebimento de vacinas" })).toBeVisible();
  await expect(page.getByText("0 de 2 itens conferidos · 1 para identificar")).toBeVisible();

  // Identificação automática: sem abrir a lista do catálogo e sem redigitar quantidade, lote ou validade.
  await row(page, /Marcalfa sintética/).click();
  const first = panel(page, 1);
  await expect(first.getByText("Identificada pelo código de barras")).toBeVisible();
  await expect(first.getByText("20 embalagens × 1 dose por embalagem = 20 doses")).toBeVisible();
  await expect(first.getByLabel("Quantidade", { exact: true })).toHaveValue("20");
  await expect(first.getByLabel("Lote", { exact: true })).toHaveValue("LA1");
  await expect(first.getByLabel("Validade", { exact: true })).toHaveValue("31/03/2031");
  await check(page);
  await shot(page, "1-identificacao-automatica");

  // Pelo teclado: conferir leva ao próximo pendente, com o foco no título.
  await first.getByRole("button", { name: "Conferir e avançar" }).focus();
  await page.keyboard.press("Enter");
  const second = panel(page, 2);
  await expect(second.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(second.getByRole("heading", { level: 2 })).toBeInViewport();
  await expect(second.getByText("A nota não traz o código de barras.")).toBeVisible();
  await expect(second.getByLabel("Quantidade", { exact: true })).toHaveValue("21");
  await expect(second.getByLabel("Lote", { exact: true })).toHaveValue("LB1");
  await check(page);
  await shot(page, "2-pendencia");
  await second.getByRole("button", { name: "Conferir e revisar" }).click();
  await expect(second.getByText(/^Antes de avançar: /)).toBeVisible();

  // Cadastra ali mesmo, sem janela, e a apresentação já entra na linha certa.
  await second.getByRole("button", { name: "Cadastrar apresentação" }).click();
  const form = page.getByRole("region", { name: "Cadastrar apresentação" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await form.getByLabel(/^Vacina/).selectOption({ index: 1 });
  await form.getByLabel(/^Fabricante(?! na)/).fill("Laboratório X");
  await form.getByLabel(/Nome comercial/).fill("Marcabeta sintética");
  await form.getByLabel(/Doses por frasco/).fill("1");
  await form.getByLabel(/Frascos por embalagem/).fill("1");
  await form.getByLabel(/Registro/).fill("1234567890555");
  await check(page);
  await shot(page, "3-cadastro-no-painel");
  await form.getByRole("button", { name: "Salvar" }).click();
  await expect(second.getByText("Cadastrada nesta conferência")).toBeVisible();
  await expect(second.getByLabel("Doses", { exact: true })).toHaveValue("21");
  await expect(page.getByText(/^Salvo às \d{2}:\d{2}$/)).toBeVisible();
  expect(await balance(page)).toEqual(before);

  await second.getByRole("button", { name: "Conferir e revisar" }).click();
  await expect(page.getByRole("region", { name: "Resumo da entrada" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirmar entrada" })).toBeDisabled();
  await page.getByRole("button", { name: /Informe a temperatura de chegada/ }).click();
  await expect(page.getByLabel("Temperatura (°C)")).toBeFocused();
  await page.getByLabel("Temperatura (°C)").fill("5");
  await page.getByLabel(/^Justificativa/).fill("Conferência sintética sem pedido");
  await page.getByLabel(/Conferi os dados e confirmo a entrada em/).check();
  await check(page);
  await shot(page, "4-revisao-final", true);
  const receipts = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/v1/stock/receipts",
  );
  await page.getByRole("button", { name: "Confirmar entrada" }).dblclick();
  expect(((await receipts).postDataJSON() as { items: unknown[] }).items).toHaveLength(2);
  await expect(page.getByRole("heading", { name: "Entrada confirmada" })).toBeFocused();
  await expect(page.getByRole("link", { name: /Ver o lote/ })).toHaveCount(2);
  await check(page);
  await shot(page, "5-comprovante");
  expect((await balance(page)).available - before.available).toBe(41);

  // A mesma nota de novo: leva ao recebimento, sem repetir.
  await page.goto("/estoque/recebimentos/novo");
  await page.getByLabel("Enviar a nota (XML, PDF ou foto)").setInputFiles({
    name: "repetida.xml",
    mimeType: "text/xml",
    buffer: Buffer.from(noteXml(twoItems)),
  });
  await expect(page.getByRole("link", { name: "Ver recebimento" })).toBeVisible();
  expect((await balance(page)).available - before.available).toBe(41);
});

for (const [where, size] of [
  ["celular", PHONE],
  ["tablet", TABLET],
] as const)
  test(`${where}: coluna única, e voltar do item devolve à mesma posição da lista`, async ({ page }) => {
    await page.setViewportSize(size);
    const many: Note = {
      number: 7320,
      items: Array.from({ length: 24 }, (_, i) => ({
        ...beta,
        name: `VACINA FICTICIA ${String(i + 1)} CX 1SERP 0.5ML`,
        code: `91${String(i).padStart(4, "0")}`,
        lots: [{ number: `L${String(i + 1)}`, quantity: 21, expiresOn: "2030-04-30" }],
      })),
    };
    await upload(page, many);
    await expect(page.getByRole("region", { name: "Item 1", exact: true })).toBeHidden();
    await check(page);
    await shot(page, `6-${where}-lista`);
    const target = row(page, /FICTICIA 18 /);
    await target.scrollIntoViewIfNeeded();
    const top = await page.evaluate(() => window.scrollY);
    expect(top).toBeGreaterThan(200);
    await target.click();
    const item = panel(page, 18);
    await expect(item.getByRole("heading", { level: 2 })).toBeInViewport();
    await expect(target).toBeHidden();
    await check(page);
    await shot(page, `7-${where}-item`);
    await item.getByRole("button", { name: "Voltar à lista de itens" }).click();
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport();
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - top)).toBeLessThan(4);
    // Voltar pelo navegador também fecha o item antes de sair da nota.
    await target.click();
    await expect(item).toBeVisible();
    await page.goBack();
    await expect(target).toBeVisible();
  });

test("notebook: lista extensa mantém filtro, busca e posição ao trocar de item", async ({ page }) => {
  await page.setViewportSize(NOTEBOOK);
  await page.goto("/estoque");
  await addProduct(page, "Marcalfa sintética", ALFA_GTIN);
  await upload(page, {
    number: 7321,
    items: [
      alfa,
      ...Array.from({ length: 25 }, (_, i) => ({
        ...beta,
        name: `VACINA FICTICIA ${String(i + 1)} CX 1SERP 0.5ML`,
        code: `92${String(i).padStart(4, "0")}`,
        lots: [{ number: `M${String(i + 1)}`, quantity: 21, expiresOn: "2030-04-30" }],
      })),
    ],
  });
  await page.getByRole("button", { name: "Para identificar 25" }).click();
  const target = row(page, /FICTICIA 20 /);
  await target.scrollIntoViewIfNeeded();
  const scroll = () =>
    list(page).evaluate((el) => {
      let node: HTMLElement | null = el as HTMLElement;
      while (node && node.scrollHeight <= node.clientHeight + 1) node = node.parentElement;
      return node?.scrollTop ?? 0;
    });
  const top = await scroll();
  expect(top).toBeGreaterThan(100);
  await target.click();
  await expect(panel(page, 21)).toBeVisible();
  expect(await scroll()).toBe(top);
  await expect(page.getByRole("button", { name: "Para identificar 25" })).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel(/Buscar por produto/).fill("m7");
  await expect(list(page).getByRole("listitem")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(panel(page, 8)).toBeVisible();
  await check(page);
});

test("a caixa de outra vacina mostra os dois lados e não deixa avançar", async ({ page }) => {
  await page.setViewportSize(NOTEBOOK);
  await page.goto("/estoque");
  await addProduct(page, "Marcalfa sintética", ALFA_GTIN);
  await addProduct(page, "Outra marca sintética", "7890000000017", "Laboratório Y");
  await upload(page, { number: 7322, items: [alfa] });
  const item = panel(page, 1);
  await item.getByRole("button", { name: "Ler a caixa" }).click();
  // O leitor de mesa digita o código e aperta Enter.
  await item.getByLabel("Código do frasco ou da caixa").first().fill("7890000000017");
  await page.keyboard.press("Enter");
  const conflict = item.getByRole("group", { name: "A caixa lida difere da nota" });
  await expect(conflict).toBeFocused();
  await expect(conflict.getByText(/Outra marca sintética/)).toBeVisible();
  await check(page);
  await shot(page, "8-caixa-difere");
  await item.getByRole("button", { name: "Conferir e revisar" }).click();
  await expect(item.getByText(/^Antes de avançar: A caixa lida difere/)).toBeVisible();
  await expect(page.getByText("0 de 1 item conferido")).toBeVisible();
});

test("retoma no mesmo item depois de recarregar, sem conexão avisa e repete num toque", async ({ page }) => {
  await page.setViewportSize(NOTEBOOK);
  await upload(page, twoItems);
  const before = await balance(page);
  await row(page, /MARCABETA/).click();
  await panel(page, 2).getByLabel("Lote", { exact: true }).fill("LB9");
  await expect(page.getByText(/^Salvo às/)).toBeVisible();
  await expect(page.getByText("Salvando…")).toHaveCount(0);
  await page.route("**/api/v1/stock/receipt-drafts/*", (r) =>
    r.request().method() === "PUT" ? r.abort("internetdisconnected") : r.continue(),
  );
  await panel(page, 2).getByLabel("Validade", { exact: true }).fill("05/2029");
  await expect(panel(page, 2).getByText("Vale até 31/05/2029")).toBeVisible();
  await expect(page.getByText(/Falha ao salvar/)).toBeVisible();
  await check(page);
  await page.unroute("**/api/v1/stock/receipt-drafts/*");
  await page.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(page.getByText(/^Salvo às/)).toBeVisible();
  await page.reload();
  const item = panel(page, 2);
  await expect(item.getByLabel("Lote", { exact: true })).toHaveValue("LB9");
  await expect(item.getByLabel("Validade", { exact: true })).toHaveValue("05/2029");
  await item.getByRole("button", { name: "Salvar e sair" }).click();
  await page.getByRole("button", { name: "Retomar conferência" }).click();
  await expect(page.getByText(/^0 de 2 itens conferidos/)).toBeVisible();
  expect(await balance(page)).toEqual(before);
});

test("perfis: quem aplica confere e guarda a pendência, sem cadastrar nem ver custo", async ({ page, context }) => {
  await useProfile(context, "aplicador");
  await page.setViewportSize(NOTEBOOK);
  await upload(page, twoItems);
  await row(page, /MARCALFA/).click();
  const item = panel(page, 1);
  await expect(item.getByRole("button", { name: "Buscar no catálogo" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Cadastrar apresentação/ })).toHaveCount(0);
  await expect(item.getByText(/quem cuida do catálogo pode cadastrar a apresentação/)).toBeVisible();
  await check(page);
  await item.getByRole("button", { name: "Salvar e sair" }).click();
  await expect(page.getByText(/2 itens com pendência de 2/)).toBeVisible();
});
