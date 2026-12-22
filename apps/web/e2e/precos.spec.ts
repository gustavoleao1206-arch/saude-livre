// ADR-0062 (T-0099): a tela nova de "Preços e serviços", com a API fictícia e só dados sintéticos. Os critérios de
// aceite do pedido: oito itens na primeira tela a 1300 × 950 com o menu aberto, nada de valor ou data quebrados, sem
// rolagem lateral em 1366, 1024 e 390 px, busca sem acento, filtros, ordem numérica, histórico em painel, troca de
// unidade, preço novo (cancelar não grava; imediato atualiza; futuro não troca antes da hora), perfis e as abas
// Serviços e Alçadas. Nenhum valor aqui é preço real.
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { useProfile } from "./support/env";

test.skip(process.env.PRICES_REDESIGN_UNITS !== "*", "Ativar a tela nova de preços para as unidades de demonstração");
test.use({ reducedMotion: "reduce", timezoneId: "America/Maceio", actionTimeout: 15_000 });

const WIDE = { width: 1300, height: 950 };
/** Itens sintéticos a mais que a massa do catálogo: as duas apresentações, o nome comprido e um valor de 4 dígitos. */
const EXTRA = [
  { name: "Hepatite A adulto", abbreviation: "HA-ad", price: "236.40" },
  { name: "Hepatite A pediátrica", abbreviation: "HA-ped", price: "171.90" },
  { name: "Tríplice viral (sarampo, caxumba e rubéola)", abbreviation: "SCR", price: "189.90" },
  { name: "Imunobiológico de valor alto sintético", abbreviation: "IVA", price: "4321.09" },
] as const;

const headers = { "content-type": "application/json", "x-sl-requested-with": "fetch" };
/** Uma chamada à API com a sessão da página: o que o servidor responde, fora da tela. */
const call = <T>(page: Page, path: string, method = "GET", body?: unknown) =>
  page.evaluate(
    async ([url, verb, data, head]) => {
      const response = await fetch(url, { method: verb, headers: head, body: data });
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    },
    [
      `/api/v1${path}`,
      method,
      body === undefined ? undefined : JSON.stringify(body),
      method === "GET" ? headers : { ...headers, "idempotency-key": randomUUID() },
    ] as const,
  ) as Promise<{ status: number; body: T }>;

async function me(page: Page) {
  const { body } = await call<C.SessionContext>(page, "/me");
  return body;
}
/** A massa do catálogo (ADR-0060) e os itens a mais, com preço da rede. */
async function seed(page: Page) {
  await page.goto("/vendas/precos");
  await expect(page.getByRole("heading", { level: 2, name: "Preços vigentes" })).toBeVisible();
  await call(page, "/e2e/catalog-demo", "POST", {});
  const ids: Record<string, string> = {};
  for (const item of EXTRA) {
    const { status, body } = await call<C.Vaccine>(page, "/vaccines", "POST", {
      name: item.name,
      abbreviation: item.abbreviation,
      route: "intramuscular",
    });
    expect(status, JSON.stringify(body)).toBe(201);
    ids[item.name] = body.id;
    const price = await call(page, "/sale-prices", "POST", {
      itemKind: "vaccine",
      itemId: body.id,
      unitId: null,
      price: item.price,
      validFrom: null,
    });
    expect(price.status, JSON.stringify(price.body)).toBe(201);
  }
  return ids;
}
async function open(page: Page) {
  await page.goto("/vendas/precos");
  await ready(page);
}
async function ready(page: Page) {
  await expect(page.getByRole("status").filter({ hasText: /^\d+( de \d+)? ite(m|ns)/ })).toBeVisible();
  await expect(page.getByText("Carregando preços da unidade…")).toHaveCount(0);
}
const count = (page: Page) =>
  page
    .getByRole("status")
    .filter({ hasText: /ite(m|ns)/ })
    .first();
const rows = (page: Page) => page.locator("[data-price-row]");
const row = (page: Page, name: string) => rows(page).filter({ has: page.getByText(name, { exact: true }) });
const search = (page: Page) => page.getByRole("searchbox", { name: "Buscar nos preços" });
const names = async (page: Page) =>
  (await rows(page).locator("td:first-child > div:first-child, li p.font-medium").allTextContents()).map((n) =>
    n.trim(),
  );
const money = (text: string) => Number(text.replace(/[^\d,]/g, "").replace(",", "."));

async function shot(page: Page, name: string) {
  if (!process.env.CCA_EVIDENCE) return;
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    document.querySelector("nextjs-portal")?.remove();
    return document.fonts.ready.then(() => true);
  });
  await page.screenshot({ path: `${process.env.CCA_EVIDENCE}/${name}.png`, animations: "disabled" });
}
/** Sem rolagem lateral da página e sem violação de acessibilidade (WCAG 2.2 AA). */
async function check(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(async () => {
    const found = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(found.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary])])).toEqual(
      [],
    );
  }).toPass({ intervals: [250, 500, 1000], timeout: 10_000 });
}
/** As gravações que a página mandou: consultar e cancelar não gravam; clique repetido não duplica. */
function writes(page: Page) {
  const list: { method: string; path: string; body: string | null }[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== "GET" && pathname.startsWith("/api/v1/") && !pathname.includes("/e2e/"))
      list.push({ method: request.method(), path: pathname.replace("/api/v1", ""), body: request.postData() });
  });
  return list;
}
/** O texto de cada elemento numa linha só: todos os pedaços do texto na mesma altura. */
async function singleLine(locator: Locator) {
  for (const element of await locator.all()) {
    const lines = await element.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const tops = new Set<number>();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!node.textContent?.trim() || !parent || parent.closest(".sr-only")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(Math.round(rect.top / 4));
      }
      return tops.size;
    });
    expect(lines, (await element.textContent()) ?? "").toBeLessThanOrEqual(1);
  }
}
/** Nenhum par de botões da linha se sobrepõe, e nenhum sai da linha. */
async function noOverlap(target: Locator) {
  const boxes = await target.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { l: r.left, r: r.right, t: r.top, b: r.bottom };
    }),
  );
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlap = a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
      expect(overlap, JSON.stringify([a, b])).toBe(false);
    }
}

test.beforeEach(async ({ context }) => useProfile(context, "admin"));

test("1300 × 950 com o menu aberto: oito itens na primeira tela, sem quebrar valor, data ou palavra curta", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(WIDE);
  await seed(page);
  await open(page);
  await expect(page.getByRole("navigation", { name: "Navegação principal" })).toBeVisible();
  // A unidade ativa em destaque no cabeçalho.
  const session = await me(page);
  const unit = session.units.find((u) => u.id === session.activeUnitId)!.name;
  await expect(page.locator("main header").getByText(unit, { exact: true })).toBeVisible();
  // O cabeçalho da coluna é "Ações", e as ações são só "Histórico" e "Novo preço", com o nome inteiro no rótulo.
  await expect(page.getByRole("columnheader", { name: "Ações" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Histórico/ })).toHaveCount(0);
  const first = rows(page).first();
  await expect(first.getByRole("button")).toHaveCount(2);
  await expect(first.getByRole("button", { name: /^Histórico de / })).toHaveText("Histórico");
  await expect(first.getByRole("button", { name: /^Novo preço de / })).toHaveText("Novo preço");
  // Oito itens inteiros na primeira tela, sem rolar.
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const inside = await rows(page).evaluateAll(
    (els, height) => els.filter((el) => el.getBoundingClientRect().bottom <= height).length,
    WIDE.height,
  );
  expect(inside).toBeGreaterThanOrEqual(8);
  // Preço, data, hora, origem e botões numa linha só; o nome só quebra quando não cabe.
  const table = page.getByRole("table", { name: "Preços vigentes da unidade" });
  await singleLine(table.locator("tbody td:nth-child(2) > div:first-child"));
  await singleLine(table.locator("tbody td:nth-child(3)"));
  await singleLine(table.locator("tbody td:nth-child(4) > div"));
  await singleLine(table.locator("tbody td:nth-child(5) button"));
  await singleLine(rows(page).filter({ hasText: "HPV nonavalente" }).locator("td:first-child > div:first-child"));
  // Linhas da mesma altura: o nome comprido não empurra as ações das outras.
  const heights = await rows(page).evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
  expect(Math.max(...heights) - Math.min(...heights.filter(Boolean))).toBeLessThanOrEqual(24);
  const lefts = await table
    .locator("tbody td:nth-child(5) button:first-child")
    .evaluateAll((els) => [...new Set(els.map((el) => Math.round(el.getBoundingClientRect().left)))]);
  expect(lefts).toHaveLength(1);
  await shot(page, "depois-1300x950");
  await check(page);
  // O cabeçalho da tabela fica visível ao rolar.
  await page.mouse.wheel(0, 900);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  const header = (await page.getByRole("columnheader", { name: "Preço vigente" }).boundingBox())!;
  expect(header.y).toBeGreaterThanOrEqual(79);
  expect(header.y).toBeLessThan(140);
});

for (const size of [
  { width: 1366, height: 768, layout: "wide" },
  { width: 1024, height: 768, layout: "compact" },
  { width: 390, height: 844, layout: "list" },
] as const)
  test(`${String(size.width)} × ${String(size.height)}: sem rolagem lateral e sem texto ou botão sobrepostos`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    await seed(page);
    await open(page);
    const hpv = row(page, "HPV nonavalente");
    await expect(hpv).toBeVisible();
    // O valor inteiro, sem cortar os centavos.
    await expect(hpv.getByText("R$ 980,00")).toBeVisible();
    await expect(row(page, "Imunobiológico de valor alto sintético").getByText("R$ 4.321,09")).toBeVisible();
    for (const r of await rows(page).all()) await noOverlap(r.getByRole("button"));
    await shot(page, `depois-${String(size.width)}x${String(size.height)}`);
    if (size.layout === "list") {
      await expect(page.getByRole("table")).toHaveCount(0);
      await expect(page.getByRole("list", { name: "Preços vigentes da unidade" })).toBeVisible();
      // No celular, as ações são alvos de toque com nome visível.
      const box = (await hpv.getByRole("button", { name: "Histórico de HPV nonavalente" }).boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(40);
      await expect(page.getByLabel("Ordenar")).toBeVisible();
    } else if (size.layout === "compact") {
      // Em espaço menor, só os ícones, com dica no foco e o nome inteiro no rótulo.
      const action = hpv.getByRole("button", { name: "Novo preço de HPV nonavalente" });
      await expect(action).toHaveText("");
      // A dica fecha quando a página rola: rola até o botão e espera a rolagem assentar antes do foco.
      await action.evaluate(async (el) => {
        el.scrollIntoView({ block: "center" });
        for (let i = 0; i < 3; i++) await new Promise((done) => requestAnimationFrame(done));
      });
      await action.focus();
      await expect(page.getByRole("tooltip", { name: "Novo preço" })).toBeVisible();
      await page.keyboard.press("Escape");
    } else {
      await expect(hpv.getByRole("button", { name: "Histórico de HPV nonavalente" })).toHaveText("Histórico");
    }
    await check(page);
  });

test("Hepatite A adulto e pediátrica separadas, HPV inteiro e o nome comprido sem empurrar as ações", async ({
  page,
}) => {
  await page.setViewportSize(WIDE);
  await seed(page);
  await open(page);
  await search(page).fill("hepatite a");
  await expect(count(page)).toHaveText(/^\d+ de \d+ itens/);
  expect(await names(page)).toEqual(expect.arrayContaining(["Hepatite A adulto", "Hepatite A pediátrica"]));
  await expect(row(page, "Hepatite A adulto").getByText("R$ 236,40")).toBeVisible();
  await expect(row(page, "Hepatite A pediátrica").getByText("R$ 171,90")).toBeVisible();
  await search(page).fill("caxumba");
  const long = row(page, "Tríplice viral (sarampo, caxumba e rubéola)");
  await expect(long).toBeVisible();
  await search(page).fill("");
  const action = (name: string) =>
    row(page, name)
      .getByRole("button", { name: `Histórico de ${name}` })
      .boundingBox();
  const [a, b] = await Promise.all([action("Tríplice viral (sarampo, caxumba e rubéola)"), action("HPV nonavalente")]);
  expect(Math.round(a!.x)).toBe(Math.round(b!.x));
});

test("busca sem acento, filtros, ordem pelo valor e volta do histórico com tudo no lugar", async ({ page }) => {
  test.setTimeout(120_000);
  const sent = writes(page);
  await page.setViewportSize(WIDE);
  await seed(page);
  await open(page);
  sent.length = 0;
  const total = Number(/^(\d+)/.exec((await count(page).textContent()) ?? "")![1]);
  // "meningo" acha a B e a ACWY (a C não tem preço e não entra); sem Enter, sem recarregar.
  await search(page).fill("meningo");
  await expect(count(page)).toHaveText(`2 de ${String(total)} itens`);
  expect(await names(page)).toEqual(["Meningocócica ACWY", "Meningocócica B"]);
  // Sem acento e sem diferença de maiúsculas.
  await search(page).fill("TRIPLICE");
  expect((await names(page)).every((n) => n.startsWith("Tríplice"))).toBe(true);
  expect(await names(page)).toEqual(
    expect.arrayContaining(["Tríplice viral (sarampo, caxumba e rubéola)", "Tríplice bacteriana acelular do adulto"]),
  );
  // Pela marca alternativa (nome do cadastro) e pela sigla.
  await search(page).fill("catapora");
  expect(await names(page)).toEqual(["Varicela"]);
  await search(page).fill("hpv9");
  expect(await names(page)).toEqual(["HPV nonavalente"]);
  // Nada achado: a mensagem e o "Limpar filtros".
  await search(page).fill("zzzz sem resultado");
  await expect(page.getByText("Nenhum item encontrado para “zzzz sem resultado”.")).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(search(page)).toHaveValue("");
  await expect(count(page)).toHaveText(`${String(total)} itens`);
  // Esc limpa a busca; o X também, e devolve o foco ao campo.
  await search(page).fill("raiva");
  await page.keyboard.press("Escape");
  await expect(search(page)).toHaveValue("");
  await search(page).fill("raiva");
  await page.getByRole("button", { name: "Limpar busca" }).click();
  await expect(search(page)).toBeFocused();
  // Filtro de origem: tudo é da rede nesta massa.
  await page.getByLabel("Origem").selectOption("unit");
  await expect(page.getByText("Nenhum item encontrado com estes filtros.")).toBeVisible();
  await page.getByLabel("Origem").selectOption("network");
  await expect(count(page)).toHaveText(`${String(total)} de ${String(total)} itens`);
  await page.getByLabel("Origem").selectOption("");
  // Ordem pelo valor (número, não texto): do maior para o menor, e de volta.
  await page.getByRole("columnheader", { name: "Preço vigente" }).getByRole("button").click();
  await expect(page.getByRole("columnheader", { name: "Preço vigente" })).toHaveAttribute("aria-sort", "descending");
  let prices = (await rows(page).locator("td:nth-child(2) > div:first-child").allTextContents()).map(money);
  expect(prices).toEqual([...prices].sort((x, y) => y - x));
  expect(prices[0]).toBe(4321.09);
  await page.getByRole("columnheader", { name: "Preço vigente" }).getByRole("button").click();
  prices = (await rows(page).locator("td:nth-child(2) > div:first-child").allTextContents()).map(money);
  expect(prices).toEqual([...prices].sort((x, y) => x - y));
  // O histórico abre ao lado, sem sair da lista; ao fechar, a busca, a ordem e o foco continuam.
  await search(page).fill("pneumo");
  const before = await names(page);
  const trigger = row(page, "Pneumocócica 23-valente").getByRole("button", {
    name: "Histórico de Pneumocócica 23-valente",
  });
  await trigger.click();
  const panel = page.getByRole("dialog", { name: "Histórico de Pneumocócica 23-valente" });
  await expect(panel.getByText("Preço vigente nesta unidade")).toBeVisible();
  await expect(panel.getByRole("list", { name: "Alterações de preço" }).getByRole("listitem").first()).toContainText(
    "Vigente",
  );
  await shot(page, "depois-historico");
  await check(page);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(search(page)).toHaveValue("pneumo");
  expect(await names(page)).toEqual(before);
  await expect(page.getByRole("columnheader", { name: "Preço vigente" })).toHaveAttribute("aria-sort", "ascending");
  expect(sent).toEqual([]);
});

test("preço novo: cancelar não grava, o imediato atualiza a linha e o futuro não troca o preço antes da hora", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const sent = writes(page);
  await page.setViewportSize(WIDE);
  const ids = await seed(page);
  await open(page);
  sent.length = 0;
  const name = "Hepatite A pediátrica";
  const line = row(page, name);
  // Cancelar: a diferença aparece enquanto se digita, e nada é gravado.
  await line.getByRole("button", { name: `Novo preço de ${name}` }).click();
  let dialog = page.getByRole("dialog", { name: "Novo preço" });
  await expect(dialog.getByLabel("Item", { exact: true })).toHaveValue(ids[name]!);
  await dialog.getByLabel("Novo preço", { exact: true }).fill("189,09");
  const summary = dialog.locator("[data-price-summary]");
  await expect(summary.getByText(/Hoje em .+: R\$\s171,90/)).toContainText("R$ 189,09");
  await expect(summary).toContainText("diferença +R$ 17,19 (+10,00%)");
  await expect(summary).toContainText(/Vale só em .+, a partir de agora\./);
  await shot(page, "depois-novo-preco");
  await check(page);
  await dialog
    .getByRole("button", { name: /Cancelar|Fechar/ })
    .first()
    .click();
  await expect(dialog).toHaveCount(0);
  expect(sent).toEqual([]);
  await expect(line.getByText("R$ 171,90")).toBeVisible();

  // Imediato: depois da confirmação do servidor, a linha, a origem e o anúncio mudam, sem recarregar a página.
  await line.getByRole("button", { name: `Novo preço de ${name}` }).click();
  dialog = page.getByRole("dialog", { name: "Novo preço" });
  await dialog.getByLabel("Novo preço", { exact: true }).fill("180,00");
  await dialog.getByLabel("Conferi os dados e confirmo esta operação").check();
  const submit = dialog.getByRole("button", { name: "Cadastrar preço" });
  await submit.dblclick();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`Preço de ${name} atualizado: R$ 180,00 vale a partir de agora.`)).toBeVisible();
  await expect(line.getByText("R$ 180,00")).toBeVisible();
  await expect(line.locator("td").nth(2)).toHaveText("Unidade");
  expect(sent.filter((w) => w.path === "/sale-prices")).toHaveLength(1);
  // O mesmo preço que uma venda nova usaria (a regra do balcão, GET /sale-prices/current).
  const session = await me(page);
  const current = await call<C.SaleCurrentPriceList>(page, `/sale-prices/current?unitId=${session.activeUnitId!}`);
  const table = await call<C.SalePriceTable>(page, `/sale-prices/table?unitId=${session.activeUnitId!}`);
  const pick = (items: { itemId: string; price?: string; current?: { price: string } | null }[]) =>
    Object.fromEntries(items.map((i) => [i.itemId, i.price ?? i.current?.price]));
  const inEffect = pick(current.body.items);
  for (const [id, price] of Object.entries(pick(table.body.items)))
    if (price !== undefined) expect(inEffect[id], id).toBe(price);
  expect(inEffect[ids[name]!]).toBe("180.00");

  // Futuro: amanhã às 09:00; o preço de hoje continua, com a troca sinalizada.
  sent.length = 0;
  await line.getByRole("button", { name: `Novo preço de ${name}` }).click();
  dialog = page.getByRole("dialog", { name: "Novo preço" });
  await dialog.getByLabel("Novo preço", { exact: true }).fill("195,50");
  await dialog.getByRole("button", { name: "Data da vigência" }).click();
  // O calendário abre com o foco em hoje; a seta leva a amanhã.
  await expect(page.getByRole("grid").locator(":focus")).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(dialog.locator("[data-price-summary]")).toContainText(/a partir de \d{2}\/\d{2}\/\d{4} às 09:00/);
  await expect(dialog.locator("[data-price-summary]")).toContainText("Até lá, continua valendo R$ 180,00");
  await dialog.getByLabel("Conferi os dados e confirmo esta operação").check();
  await dialog.getByRole("button", { name: "Cadastrar preço" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(new RegExp(`Preço de ${name} agendado: R\\$\\s195,50 a partir de`))).toBeVisible();
  await expect(line.locator("td").nth(1)).toContainText("R$ 180,00");
  await expect(line.locator("td").nth(1)).toContainText("R$ 195,50 em");
  const after = await call<C.SaleCurrentPriceList>(page, `/sale-prices/current?unitId=${session.activeUnitId!}`);
  expect(after.body.items.find((i) => i.itemId === ids[name])?.price).toBe("180.00");
  // O histórico mostra o vigente, o próximo e o anterior.
  await line.getByRole("button", { name: `Histórico de ${name}` }).click();
  const panel = page.getByRole("dialog", { name: `Histórico de ${name}` });
  const list = panel.getByRole("list", { name: "Alterações de preço" }).getByRole("listitem");
  await expect(list).toHaveCount(3);
  await expect(list.nth(0)).toContainText("Próximo");
  await expect(list.nth(1)).toContainText("Vigente");
  await expect(list.nth(2)).toContainText("Anterior");
  await page.keyboard.press("Escape");
  expect(sent.filter((w) => w.path === "/sale-prices")).toHaveLength(1);
});

test("a troca agendada entra sozinha, sem recarregar a página", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize(WIDE);
  const ids = await seed(page);
  await open(page);
  const name = "Hepatite A adulto";
  const session = await me(page);
  const soon = new Date(Date.now() + 15_000).toISOString();
  const created = await call(page, "/sale-prices", "POST", {
    itemKind: "vaccine",
    itemId: ids[name],
    unitId: session.activeUnitId,
    price: "240.00",
    validFrom: soon,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  // Quem abre a tela depois do agendamento vê o preço de hoje e a troca marcada; na hora, a linha muda sozinha.
  await page.reload();
  await ready(page);
  await expect(row(page, name).locator("td").nth(1)).toContainText("R$ 236,40");
  await expect(row(page, name).locator("td").nth(1)).toContainText("R$ 240,00 em");
  await expect(row(page, name).locator("td").nth(1).locator("div").first()).toHaveText("R$ 240,00", {
    timeout: 30_000,
  });
});

test("recepção consulta sem as ações de gestão, e a troca de unidade não mostra a tabela da anterior", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(WIDE);
  await seed(page);
  await useProfile(context, "recepcao");
  await open(page);
  await expect(page.getByRole("button", { name: "Novo preço", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Novo preço de / })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Alçadas" })).toHaveCount(0);
  const name = "HPV nonavalente";
  await row(page, name)
    .getByRole("button", { name: `Histórico de ${name}` })
    .click();
  const panel = page.getByRole("dialog", { name: `Histórico de ${name}` });
  await expect(panel.getByRole("list", { name: "Alterações de preço" })).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Ações:/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Troca de unidade com conexão lenta: a lista some na hora e só volta com a tabela da unidade nova.
  await useProfile(context, "admin");
  await open(page);
  const before = await count(page).textContent();
  await search(page).fill("hpv");
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/sale-prices/table**", async (route) => {
    await gate;
    await route.continue();
  });
  await page.getByRole("combobox", { name: /^Unidade ativa: / }).click();
  await page.getByRole("option", { name: /Arapiraca/ }).click();
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Arapiraca" })).toBeVisible();
  await expect(page.locator("main header").getByText("Arapiraca", { exact: true })).toBeVisible();
  await expect(page.getByText("Carregando preços da unidade…")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(search(page)).toHaveValue("");
  release();
  await ready(page);
  const session = await me(page);
  const table = await call<C.SalePriceTable>(page, `/sale-prices/table?unitId=${session.activeUnitId!}`);
  expect(table.body.unitId).toBe(session.activeUnitId);
  await expect(count(page)).toHaveText(
    `${String(table.body.items.length)} ${table.body.items.length === 1 ? "item" : "itens"}`,
  );
  expect(before).not.toBeNull();
});

test("as abas Serviços e Alçadas continuam com as mesmas operações", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await open(page);
  await page.getByRole("tab", { name: "Serviços" }).click();
  await expect(page.getByRole("tab", { name: "Serviços" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Novo serviço" }).click();
  let dialog = page.getByRole("dialog", { name: "Novo serviço" });
  await dialog.getByLabel("Nome do serviço").fill("Aplicação domiciliar sintética");
  await dialog.getByRole("button", { name: "Salvar serviço" }).click();
  await expect(page.getByText("Serviço salvo.")).toBeVisible();
  const service = page.getByRole("row").filter({ hasText: "Aplicação domiciliar sintética" });
  await expect(service).toContainText("Ativo");
  await shot(page, "depois-servicos");
  await check(page);
  await service.getByRole("button", { name: "Ações: Aplicação domiciliar sintética" }).click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: /Desativar|Confirmar|Excluir/ })
    .last()
    .click();
  await expect(service).toContainText("Desativado");
  await service.getByRole("button", { name: "Reativar Aplicação domiciliar sintética" }).click();
  dialog = page.getByRole("dialog", { name: "Reativar serviço" });
  await dialog.getByLabel("Conferi os dados e confirmo esta operação").check();
  await dialog.getByRole("button", { name: "Confirmar" }).click();
  await expect(service).toContainText("Ativo");

  await page.getByRole("tab", { name: "Alçadas" }).click();
  await expect(page.getByRole("heading", { name: "Alçadas de desconto" })).toBeVisible();
  const field = page.getByRole("textbox").first();
  await field.fill("7,50");
  await page.getByLabel("Conferi os dados e confirmo esta operação").check();
  await page.getByRole("button", { name: "Salvar tabela de alçadas" }).click();
  await expect(page.getByText("Tabela de alçadas substituída.")).toBeVisible();
  await shot(page, "depois-alcadas");
  await check(page);
});
