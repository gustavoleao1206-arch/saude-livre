// ADR-0064 (T-0101): o Financeiro novo, com a API fictícia e só dados sintéticos. As dez telas nas quatro larguras do
// pedido (1440, 1158, 768 e 390 px), com o menu aberto no computador: título, ação principal, nada cortado e sem rolagem
// lateral; os estados de carregando, erro, vazio e sem resultado; filtros à vista e no endereço; a gaveta que não perde o
// lugar; os perfis; e a volta à tela anterior.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { FinanceTitle, FinanceTitleDocumentDraft } from "@sl/contracts";
import { emptyFinanceDraft } from "../src/features/finance/documents/empty-draft";
import { useProfile } from "./support/env";

test.skip(process.env.FINANCE_REDESIGN_UNITS !== "*", "Ativar o Financeiro novo para as unidades de demonstração");
test.use({ reducedMotion: "reduce", timezoneId: "America/Maceio", actionTimeout: 15_000 });
// Com os boletos vinculados à nota ligados (ADR-0071), o boleto vai para a conferência: `boletos.spec.ts`.
const OLD_BOLETO = [process.env.BOLETO_LINKING_UNITS === "*", "O boleto abre a conferência nova"] as const;

interface Screen {
  readonly path: string;
  readonly menu: string;
  readonly title: string;
  /** A ação principal da tela; as de consulta não têm. */
  readonly action?: string;
  /** A leitura que, falhando, deixa a tela sem o que mostrar. */
  readonly api: RegExp;
}
const SCREENS: readonly Screen[] = [
  { path: "", menu: "Fluxo de caixa", title: "Fluxo de caixa", api: /\/finance\/cash-flow/ },
  {
    path: "/receber",
    menu: "Contas a receber",
    title: "Contas a receber",
    action: "Nova receita",
    api: /\/finance\/titles\/search/,
  },
  {
    path: "/pagar",
    menu: "Contas a pagar",
    title: "Contas a pagar",
    action: "Nova despesa",
    api: /\/finance\/titles\/search/,
  },
  {
    path: "/adiantamentos",
    menu: "Adiantamento de clientes",
    title: "Adiantamento de clientes",
    api: /\/finance\/customer-advances/,
  },
  {
    path: "/despesas-fixas",
    menu: "Despesas fixas",
    title: "Despesas fixas",
    action: "Nova despesa fixa",
    api: /\/finance\/recurring-payables/,
  },
  { path: "/contas", menu: "Contas e extratos", title: "Contas e extratos", api: /\/finance\/accounts/ },
  {
    path: "/transferencias",
    menu: "Transferências",
    title: "Transferências",
    action: "Nova transferência",
    api: /\/finance\/transfers/,
  },
  { path: "/conciliacao", menu: "Conciliação", title: "Conciliação", api: /\/finance\/bank-/ },
  {
    path: "/configuracoes",
    menu: "Configurações do Financeiro",
    title: "Configurações do Financeiro",
    api: /\/finance\/unit-settings/,
  },
  {
    path: "/acerto-entre-cnpjs",
    menu: "Acerto entre CNPJs",
    title: "Acerto entre CNPJs",
    api: /\/finance\/intercompany\/position/,
  },
];
const WIDTHS = [1440, 1158, 768, 390] as const;
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });

async function settled(page: Page) {
  await expect(page.getByText(/^Carregando/)).toHaveCount(0);
}
async function open(page: Page, s: Screen) {
  await page.goto(`/financeiro${s.path}`);
  await expect(heading(page, s.title)).toBeVisible();
  await settled(page);
}
/** Sem rolagem lateral, e nenhum valor, data, botão ou título maior que o lugar dele. */
async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const cut = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("main h1, main h2, main button, main td, main th, main strong, main dd")]
      .filter((e) => e.offsetParent && !e.closest(".sr-only") && getComputedStyle(e).overflowX !== "visible")
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.innerText.slice(0, 60)),
  );
  expect(cut).toEqual([]);
}
/** O R$ e o número na mesma linha, e as datas inteiras. */
async function unbroken(page: Page) {
  const broken = await page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (const m of node.textContent!.matchAll(/R\$\s[\d.]+,\d{2}|\d{2}\/\d{2}\/\d{4}/g)) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) found.push(m[0]);
      }
    return found;
  });
  expect(broken).toEqual([]);
}
async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ timeout: 12_000, intervals: [200, 500, 1000] });
}
const menu = (page: Page) => page.getByRole("navigation", { name: "Navegação principal" });

for (const s of SCREENS)
  test(`${s.title}: ação principal, nada cortado e sem rolagem lateral nas quatro larguras`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "admin");
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, s);
      if (width >= 1158) {
        // O menu fica aberto no computador, com o item da tela marcado e à vista.
        const item = menu(page).locator(`a[href="/financeiro${s.path}"]`);
        await expect(item).toHaveText(s.menu);
        await expect(item).toHaveAttribute("aria-current", "page");
        await expect(item).toBeInViewport();
        // O nome inteiro cabe no menu.
        expect(
          await item
            .locator("span")
            .first()
            .evaluate((e) => e.scrollWidth <= e.clientWidth),
        ).toBe(true);
      }
      if (s.action) await expect(page.getByRole("button", { name: s.action, exact: true }).first()).toBeInViewport();
      await fits(page);
      await unbroken(page);
      if (width === 1440 || width === 390) await axe(page);
    }
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() => localStorage.setItem("theme", "dark"));
    await open(page, s);
    await expect(page.locator("html")).toHaveClass(/dark/);
    await axe(page);
  });

test("menu: os dez endereços em quatro grupos curtos, no computador e no celular", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/financeiro");
  await settled(page);
  const links = menu(page).locator('a[href^="/financeiro"]');
  // Com o PDV ligado (ADR-0063), o caixa vira a gestão de caixas, que mora em /financeiro e entra logo depois do fluxo.
  const pdv = process.env.SALES_PDV_UNITS === "*";
  const labels = SCREENS.map((s) => s.menu);
  if (pdv) labels.splice(1, 0, "Gestão de caixas");
  await expect(links).toHaveText(labels.map((label) => new RegExp(`^${label}`)));
  for (const group of ["Visão geral", "Recebimentos e pagamentos", "Bancos", "Administração"])
    await expect(
      menu(page)
        .getByRole("listitem")
        .filter({ hasText: new RegExp(`^${group}$`) }),
    ).toHaveCount(1);
  // O caixa continua a um clique.
  await expect(
    menu(page).getByRole("link", { name: pdv ? "Gestão de caixas" : "Frente de caixa", exact: true }),
  ).toHaveAttribute("href", pdv ? "/financeiro/caixas" : "/caixa");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(menu(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Alternar menu lateral" }).click();
  await menu(page).getByRole("link", { name: "Contas a pagar", exact: true }).click();
  await expect(heading(page, "Contas a pagar")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
});

for (const s of SCREENS)
  test(`${s.title}: avisa que está carregando, explica o erro e se recupera sem recarregar a página`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "admin");
    let broken = true;
    await page.route(s.api, async (route) => {
      if (!broken) return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        body: JSON.stringify({ type: "about:blank", title: "Erro", status: 500, code: "internal_error" }),
      });
    });
    await page.goto(`/financeiro${s.path}`);
    await expect(page.getByText(/^Carregando/).first()).toBeAttached();
    const alert = page.getByRole("main").getByRole("alert").first();
    await expect(alert).toBeVisible();
    broken = false;
    const retry = page.getByRole("main").getByRole("button", { name: /^(Tentar novamente|Recarregar)$/ });
    // Cada parte da tela tenta de novo por conta própria.
    await expect(async () => {
      if (await retry.count()) await retry.first().click();
      await expect(retry).toHaveCount(0, { timeout: 1500 });
    }).toPass({ timeout: 15_000 });
    await settled(page);
    await expect(alert).toHaveCount(0);
  });

const rows = (page: Page, name: string) => page.getByRole("table", { name }).locator("tbody tr");
const applied = (page: Page) => page.getByRole("list", { name: "Filtros aplicados" }).getByRole("button");

test("Contas a pagar: o indicador filtra a lista, o filtro fica à vista e no endereço, e a busca não", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/pagar");
  await settled(page);
  await expect(rows(page, "Contas a pagar")).toHaveCount(6);
  const overdue = page.getByRole("region", { name: "Saldo a pagar por vencimento" }).getByRole("button", {
    name: /^Vencidas/,
  });
  await expect(overdue).toContainText("1 conta");
  await overdue.click();
  await expect(overdue).toHaveAttribute("aria-pressed", "true");
  await expect(rows(page, "Contas a pagar")).toHaveCount(1);
  await expect(applied(page)).toHaveCount(1);
  const url = page.url();
  expect(new URL(url).search).not.toBe("");
  // O endereço traz o filtro de volta, em outra visita.
  await page.goto("/financeiro");
  await page.goto(url);
  await expect(rows(page, "Contas a pagar")).toHaveCount(1);
  await applied(page).first().click();
  await expect(rows(page, "Contas a pagar")).toHaveCount(6);
  await expect(page).toHaveURL(/\/financeiro\/pagar$/);

  // O texto da busca pode ser um nome: fica fora do endereço.
  const search = page.getByRole("searchbox", { name: "Buscar conta a pagar" });
  await search.fill("administrativa");
  await expect(rows(page, "Contas a pagar")).toHaveCount(2);
  expect(page.url()).not.toContain("administrativa");
  // Nada encontrado é diferente de nada cadastrado.
  await search.fill("nada com este nome");
  await expect(page.getByText("Nada encontrado com esses filtros")).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).first().click();
  await expect(rows(page, "Contas a pagar")).toHaveCount(6);
});

test("Contas a pagar: Mais filtros conta o que está em uso e a gaveta volta ao mesmo lugar", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1158, height: 700 });
  await page.goto("/financeiro/pagar");
  await settled(page);
  await page.getByRole("button", { name: "Mais filtros" }).click();
  await page
    .getByRole("dialog", { name: "Mais filtros" })
    .getByLabel("Origem")
    .selectOption({ label: "Lançamento manual" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Mais filtros\s*1 em uso$/ })).toBeVisible();
  await expect(rows(page, "Contas a pagar").first()).toBeVisible();
  const count = await rows(page, "Contas a pagar").count();
  expect(count).toBeGreaterThan(0);
  await page.evaluate(() => scrollTo(0, 240));
  const before = await page.evaluate(() => scrollY);
  const opener = page.getByRole("button", { name: /abrir Conta administrativa 3$/ });
  await opener.click();
  const drawer = page.getByRole("dialog");
  await expect(drawer).toContainText("R$ 123,45");
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(80);
  await expect(rows(page, "Contas a pagar")).toHaveCount(count);
  await expect(page.getByRole("button", { name: /^Mais filtros\s*1 em uso$/ })).toBeVisible();
});

test("Contas a receber: a barra de várias contas só aparece depois da escolha e soma o que foi marcado", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/receber");
  await settled(page);
  const bar = page.getByRole("region", { name: "Contas selecionadas" });
  await expect(bar).toHaveCount(0);
  await page.getByRole("checkbox", { name: /^Selecionar Aurora.*parcela 1\/3$/ }).check();
  await page.getByRole("checkbox", { name: /^Selecionar Aurora.*parcela 3\/3$/ }).check();
  await expect(bar).toContainText("2 contas selecionadas");
  await expect(bar).toContainText("R$ 60,02");
  await expect(bar.getByRole("button", { name: "Receber selecionadas" })).toBeEnabled();
  // De pagadores diferentes, a baixa junta não vale, e a barra diz por quê.
  await page.getByRole("checkbox", { name: /^Selecionar Banco/ }).check();
  await expect(bar.getByRole("button", { name: "Receber selecionadas" })).toBeDisabled();
  await bar.getByRole("button", { name: "Limpar" }).click();
  await expect(bar).toHaveCount(0);
});

test("Contas a pagar: o erro ao gravar explica e não apaga o que foi digitado", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/pagar");
  await settled(page);
  await page.getByRole("button", { name: "Nova despesa", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Preencher manualmente/ }).click();
  const d = page.getByRole("dialog", { name: "Nova despesa" });
  await d.getByLabel("Unidade do título", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Nome da contraparte", { exact: true }).fill("Energia sintética");
  await d.getByLabel("Categoria", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Descrição", { exact: true }).fill("Conta de luz sintética");
  await d.getByLabel("Valor", { exact: true }).fill("150,00");
  await page.route(/\/api\/v1\/finance\/titles$/, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 503,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "about:blank",
            title: "Indisponível",
            status: 503,
            code: "service_unavailable",
          }),
        })
      : route.fallback(),
  );
  const check = d.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
  await d.locator('button[type="submit"]').click();
  await expect(d.getByRole("alert").first()).toBeVisible();
  await expect(d.getByLabel("Descrição", { exact: true })).toHaveValue("Conta de luz sintética");
  await expect(d.getByLabel("Valor", { exact: true })).toHaveValue(/150,00/);
});

const TITLES = "/api/v1/finance/titles";
const sameId = "019a0000-0000-7000-8000-0000000000aa";
const draftOf = (values: Partial<FinanceTitleDocumentDraft>): FinanceTitleDocumentDraft => ({
  ...emptyFinanceDraft({ source: "local", kind: "boleto", warnings: [] }),
  filled: (["description", "documentNumber", "dueOn", "amount"] as const).filter((f) => values[f]),
  ...values,
});
const refused = (code: string, status: number) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({ type: "about:blank", title: "Recusado", status, code }),
});
/** A leitura responde o que o teste quiser, um arquivo de cada vez; a busca por conta parecida não acha nada. */
async function readings(page: Page, answers: (FinanceTitleDocumentDraft | null)[]) {
  await page.route(`**${TITLES}/read-document`, (route) => {
    const next = answers.shift();
    return next ? route.fulfill({ json: next }) : route.fulfill(refused("document.unreadable", 422));
  });
  await page.route(`**${TITLES}/document-matches`, (route) => route.fulfill({ json: { items: [] } }));
}
const choose = (scope: Locator, name: string) =>
  scope
    .getByLabel("Arquivo do documento", { exact: true })
    .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.4 ${name}`) });

test("leitura: enquanto o arquivo sobe não dá para lançar a conta outra vez, e fechar não perde o aviso", async ({
  page,
  context,
}) => {
  test.skip(...OLD_BOLETO);
  await useProfile(context, "admin");
  await readings(page, [draftOf({ description: "Conta de luz fictícia", dueOn: "2027-01-15", amount: "150.00" })]);
  let created = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**${TITLES}`, (route) => {
    if (route.request().method() === "POST") created++;
    return route.fallback();
  });
  await page.route(`**${TITLES}/*/attachments`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await held;
    await route.fulfill(refused("service_unavailable", 503)).catch(() => {});
  });
  await page.goto("/financeiro/pagar");
  await settled(page);
  await page.getByRole("button", { name: "Ler documento", exact: true }).click();
  const d = page.getByRole("dialog");
  await choose(d, "luz.pdf");
  await expect(d).toHaveAccessibleName("Conferir lançamento");
  await expect(d.getByLabel(/^Valor/)).toHaveValue("150,00");
  await d.getByLabel("Unidade do título", { exact: true }).selectOption({ index: 1 });
  await d.getByLabel("Nome da contraparte", { exact: true }).fill("Energia fictícia");
  await d.getByLabel("Categoria", { exact: true }).selectOption({ index: 1 });
  const check = d.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
  await d.locator('button[type="submit"]').click();
  await expect(d.getByText(/Guardando o arquivo na conta/)).toBeVisible();
  await expect(d.locator('button[type="submit"]')).toHaveCount(0);
  await expect(d.getByLabel(/^Valor/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(d).toHaveCount(0);
  await expect(page.getByText(/^Conta lançada/)).toHaveCount(1);
  await expect(rows(page, "Contas a pagar")).toHaveCount(7);
  release();
  expect(created).toBe(1);
});

test("leitura: o segundo arquivo não herda os dados do primeiro", async ({ page, context }) => {
  test.skip(...OLD_BOLETO);
  await useProfile(context, "admin");
  await readings(page, [
    draftOf({ description: "Conta do primeiro arquivo", documentNumber: "7001", amount: "150.00" }),
  ]);
  await page.goto("/financeiro/pagar");
  await settled(page);
  await page.getByRole("button", { name: "Ler documento", exact: true }).click();
  const d = page.getByRole("dialog");
  await choose(d, "primeiro.pdf");
  await expect(d.getByLabel(/^Valor/)).toHaveValue("150,00");
  await d.getByLabel(/^Descrição/).fill("Conta corrigida à mão");
  await d.getByRole("button", { name: "Trocar arquivo" }).click();
  await choose(d, "segundo.pdf");
  await expect(d.getByRole("heading", { name: "Não foi possível ler o documento" })).toBeVisible();
  await d.getByRole("button", { name: "Preencher manualmente" }).click();
  await expect(d.getByLabel(/^Valor/)).toHaveValue("0,00");
  await expect(d.getByLabel(/^Descrição/)).toHaveValue("");
  await expect(d.getByLabel(/^Número do documento/)).toHaveValue("");
});

test("conta sem vencimento: o carnê pergunta qual parcela é a desta conta, e a data também se digita", async ({
  page,
  context,
}) => {
  test.skip(...OLD_BOLETO);
  await useProfile(context, "admin");
  const parcels = ["2027-01-10", "2027-02-10", "2027-03-10"].map((dueOn) => ({
    dueOn,
    amount: "123.45",
    paymentCode: null,
  }));
  await readings(page, [draftOf({ dueOn: parcels[0]!.dueOn, amount: "370.35", installments: 3, parcels })]);
  // A conta aberta no detalhe chega sem o vencimento, como a nota de compra que ainda não tem boleto.
  let detail: FinanceTitle | undefined;
  await page.route(new RegExp(`${TITLES}/[0-9a-f-]{36}$`), async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    // O modo de desenvolvimento repete a consulta e abandona a primeira.
    const title = (await response.json().catch(() => null)) as FinanceTitle | null;
    if (!title) return;
    detail = { ...title, dueOn: null, paymentCode: null };
    await route.fulfill({ json: detail });
  });
  const links: { titles: { parcels: { dueOn: string }[] }[] }[] = [];
  await page.route(`**${TITLES}/link-document`, (route) => {
    links.push(route.request().postDataJSON() as (typeof links)[number]);
    return route.fulfill({ json: { items: [{ ...detail!, dueOn: "2027-02-10" }] } });
  });
  await page.route(`**${TITLES}/*/attachments`, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 201,
          json: {
            id: sameId,
            titleId: detail!.id,
            fileName: "carne.pdf",
            contentType: "application/pdf",
            sizeBytes: 20,
            created: detail!.created,
          },
        })
      : route.fallback(),
  );
  await page.goto("/financeiro/pagar");
  await settled(page);
  await page.getByRole("button", { name: /abrir Conta administrativa 3$/ }).click();
  const drawer = page.getByRole("dialog").first();
  await expect(drawer.getByText("Falta o vencimento.")).toBeVisible();
  await drawer.getByRole("button", { name: "Digitar a data" }).click();
  const dating = page.getByRole("dialog", { name: "Informar o vencimento" });
  await expect(dating.getByLabel(/^Vencimento/)).toBeEditable();
  await page.keyboard.press("Escape");
  await expect(dating).toHaveCount(0);
  await expect(drawer).toBeVisible();

  await drawer.getByRole("button", { name: "Anexar boleto" }).click();
  const d = page.getByRole("dialog", { name: "Anexar documento" });
  await choose(d, "carne.pdf");
  const question = d.getByRole("group", { name: "Qual parcela do documento é a desta conta?" });
  await expect(question.getByRole("radio")).toHaveCount(3);
  await expect(question.getByRole("radio", { checked: true })).toHaveCount(0);
  // Sem a resposta, nada para confirmar.
  await expect(d.locator('button[type="submit"]')).toHaveCount(0);
  await question.getByRole("radio", { name: /10\/02\/2027/ }).check();
  const check = d.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
  await d.locator('button[type="submit"]').click();
  await expect(d).toHaveCount(0);
  expect(links).toHaveLength(1);
  expect(links[0]!.titles[0]!.parcels.map((p) => p.dueOn)).toEqual(["2027-02-10"]);
});

test("a seleção só vale para as contas à vista, e soltar um arquivo com uma janela aberta não troca de página", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/pagar?escopo=rede");
  await settled(page);
  const bar = page.getByRole("region", { name: "Contas selecionadas" });
  await page
    .getByRole("checkbox", { name: /^Selecionar/ })
    .first()
    .check();
  await expect(bar).toContainText("1 conta selecionada");
  await page.route(`**${TITLES}/search`, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.getByRole("group", { name: "Unidades da consulta" }).getByRole("button").first().click();
  await expect(rows(page, "Contas a pagar")).toHaveCount(0);
  await expect(bar).toHaveCount(0);

  await page.getByRole("button", { name: "Nova despesa", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Preencher manualmente/ }).click();
  await expect(page.getByRole("dialog", { name: "Nova despesa" })).toBeVisible();
  const taken = await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["%PDF-1.4"], "solto.pdf", { type: "application/pdf" }));
    const target = document.querySelector("[role=dialog] h2")!;
    return ["dragover", "drop"].map(
      (name) => !target.dispatchEvent(new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer })),
    );
  });
  expect(taken).toEqual([true, true]);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByRole("dialog", { name: "Nova despesa" })).toBeVisible();
});

test("a gaveta aberta por um atalho devolve o foco ao título da página", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/pagar");
  await settled(page);
  await page.getByRole("button", { name: /abrir Conta administrativa 3$/ }).click();
  await expect(page.getByRole("dialog")).toContainText("R$ 123,45");
  await page.reload();
  await expect(page.getByRole("dialog")).toContainText("R$ 123,45");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(heading(page, "Contas a pagar")).toBeFocused();
});

test("Configurações: se outra pessoa salvou antes, o aviso e o valor digitado ficam para salvar de novo", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  let refusals = 1;
  await page.route(/\/finance\/unit-settings\//, (route) =>
    route.request().method() === "PUT" && refusals-- > 0
      ? route.fulfill(refused("resource.version_conflict", 409))
      : route.fallback(),
  );
  await page.goto("/financeiro/configuracoes");
  await settled(page);
  await page.getByRole("button", { name: /^Limite por despesa paga pelo caixa/ }).click();
  const d = page.getByRole("dialog", { name: "Limite por despesa paga pelo caixa" });
  const field = d.getByLabel("Limite por despesa paga pelo caixa", { exact: true });
  await field.fill("77,00");
  await d.getByRole("button", { name: "Confirmar e salvar" }).click();
  await expect(d.getByRole("alert").first()).toContainText("alterado por outra pessoa");
  await settled(page);
  await expect(field).toHaveValue(/77,00/);
  await expect(d.getByText("Alteração pendente:")).toBeVisible();
  await d.getByRole("button", { name: "Confirmar e salvar" }).click();
  await expect(d).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Limite por despesa paga pelo caixa/ })).toContainText("R$ 77,00");
});

test("Contas a receber: o erro nos encargos abre a área recolhida e mostra o motivo", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/receber");
  await settled(page);
  await page.getByRole("checkbox", { name: /^Selecionar Aurora.*parcela 1\/3$/ }).check();
  await page.getByRole("button", { name: "Receber selecionadas" }).click();
  const d = page.getByRole("dialog");
  const box = d.locator("details").filter({ hasText: "Juros, multa, desconto ou retenção" }).first();
  const discount = d.getByLabel("Desconto", { exact: true });
  await expect(discount).toBeAttached();
  // A conta vencida já mostra os encargos do contrato; nas outras a área começa recolhida.
  if (!(await discount.isVisible())) await box.locator("summary").first().click();
  await discount.fill("1000000,00");
  await box.locator("summary").first().click();
  await expect(discount).toBeHidden();
  const account = d.getByLabel("Entra em qual conta", { exact: true });
  if (!(await account.inputValue())) await account.selectOption({ index: 1 });
  const check = d.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
  await d.locator('button[type="submit"]').click();
  await expect(d.getByRole("alert").first()).toBeVisible();
  await expect(discount).toBeVisible();
});

test("perfis: a Gerência consulta só a unidade, sem ações de rede; quem não lê o Financeiro não entra", async ({
  page,
  context,
}) => {
  await useProfile(context, "gerente");
  await page.goto("/financeiro/pagar");
  await expect(heading(page, "Contas a pagar")).toBeVisible();
  await settled(page);
  await expect(page.getByRole("group", { name: "Unidades da consulta" })).toHaveCount(0);
  for (const name of ["Nova despesa", "Ler documento"])
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(menu(page).getByRole("link", { name: "Acerto entre CNPJs", exact: true })).toHaveCount(0);
  await page.goto("/financeiro/acerto-entre-cnpjs");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();

  await page.goto("about:blank");
  await useProfile(context, "aplicador");
  await page.goto("/financeiro/pagar");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
});

for (const s of [SCREENS[2]!, SCREENS[9]!])
  test(`${s.title}: a pessoa volta à tela anterior e retorna à nova, com os mesmos dados`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "admin");
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, s);
    const grouped = menu(page)
      .getByRole("listitem")
      .filter({ hasText: /^Recebimentos e pagamentos$/ });
    await expect(grouped).toHaveCount(1);
    await page.getByRole("button", { name: "Usar a tela anterior do Financeiro" }).click();
    const back = page.getByRole("button", { name: "Voltar à tela nova" });
    await expect(back).toBeVisible();
    // O menu muda junto com a tela, e a escolha vale nas outras telas da aba.
    await expect(grouped).toHaveCount(0);
    await page.goto("/financeiro/contas");
    await expect(heading(page, "Contas financeiras")).toBeVisible();
    await page.goto(`/financeiro${s.path}`);
    await back.click();
    await expect(heading(page, s.title)).toBeVisible();
    await expect(grouped).toHaveCount(1);
  });

test("Contas e extratos: o caminho de volta para o PDV continua com o endereço de antes", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/financeiro/contas?voltar=caixa");
  await expect(heading(page, "Contas e extratos")).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Voltar ao meu caixa" })).toHaveAttribute(
    "href",
    "/caixa",
  );
});
