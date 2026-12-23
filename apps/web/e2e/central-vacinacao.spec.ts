// ADR-0068 (T-0105): a Central de Vacinação no navegador, com a API fictícia. O caminho com o banco de verdade está em
// central-vacinacao-real.spec.ts; as regras do servidor, em apps/api/test/vaccination-center.
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { CENTER, HERE, plusDays, SISTER } from "../src/mocks/vaccination-center/store";
import { useProfile as signIn, WEB_ORIGIN } from "./support/env";

test.skip(process.env.VACCINATION_CENTER_UNITS !== "*", "Ative a Central de Vacinação nas unidades sintéticas.");
test.use({ reducedMotion: "reduce" });

const volumes = [
  ["computador", 1440, 906],
  ["tablet", 768, 1024],
  ["celular", 375, 812],
] as const;
const VIEWS = ["visao", "sala", "retornos", "carteira", "pendentes", "reacoes", "historico"] as const;
const LONG = "Maria Aparecida Fictícia dos Prazeres Albuquerque de Vasconcelos Montenegro";
const today = () => C.localDateTimeOf(new Date(), HERE.timezone).date;

const settled = async (page: Page) => {
  // Por seletor: com o painel aberto, a página atrás dele sai da árvore de acessibilidade.
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
};
const evidence = async (page: Page, name: string) => {
  if (!process.env.CCA_EVIDENCE) return;
  await settled(page);
  await page.screenshot({ path: join(process.env.CCA_EVIDENCE, `${name}.png`), animations: "disabled" });
};
/** O que passa da borda. A barra do alto do sistema leva um instante para se ajustar à largura nova: mede depois disso. */
const fits = async (page: Page, name: string) => {
  const measure = () =>
    page.evaluate(() => ({
      page: document.documentElement.scrollWidth - innerWidth,
      // A tabela também não passa da borda do quadro em que está: a página não rola, mas o botão ficaria para fora.
      table: Math.max(
        0,
        ...[...document.querySelectorAll("main table")].map(
          (t) => t.getBoundingClientRect().right - t.parentElement!.getBoundingClientRect().right,
        ),
      ),
    }));
  await expect
    .poll(async () => (await measure()).page, { timeout: 2_000 })
    .toBeLessThanOrEqual(0)
    .catch(() => undefined);
  const over = await measure();
  expect.soft(over.page, `rolagem lateral: ${name}`).toBeLessThanOrEqual(0);
  expect.soft(over.table, `tabela fora do quadro: ${name}`).toBeLessThanOrEqual(1);
};
/** Mede o contraste com a tela parada: no meio da passagem de desligado para ligado, o botão ainda está apagado. */
const accessible = async (page: Page, name: string) => {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => (a.playState !== "running" && !a.pending) || a.effect?.getComputedTiming().endTime === Infinity),
  );
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect
    .soft(
      result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
      `acessibilidade: ${name}`,
    )
    .toEqual([]);
};
/** Recomeça a massa fictícia deste navegador: vazia, ou com mais doses na fila. */
async function world(context: BrowserContext, data: { many?: number; empty?: boolean }) {
  const result = await context.request.post("/api/v1/e2e/vaccination-center", {
    headers: { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN },
    data,
  });
  expect(result.ok()).toBe(true);
}
const queue = (page: Page) => page.getByRole("table", { name: "Fila de doses" });
/** As linhas de doses, sem o cabeçalho. */
const rows = (page: Page) =>
  queue(page)
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
const indicator = (page: Page, name: RegExp) =>
  page.getByRole("region", { name: "Indicadores" }).getByRole("button", { name });
/** O que saiu da tela para registrar aplicação. */
function applications(page: Page) {
  const sent: (string | undefined)[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/v1/applications")
      sent.push(r.headers()["idempotency-key"]);
  });
  return sent;
}
async function conference(page: Page, person: string, capture?: string) {
  const panel = page.getByRole("dialog", { name: person });
  await panel.getByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }).check();
  for (const radio of await panel.getByRole("radio", { name: "Não" }).all()) await radio.check();
  if (capture) await evidence(page, `${capture}-1-paciente`);
  await panel.getByRole("button", { name: "Continuar", exact: true }).click();
  await panel.getByRole("checkbox", { name: /Conferi no frasco/ }).check();
  if (capture) await evidence(page, `${capture}-2-lote`);
  await panel.getByRole("button", { name: "Continuar", exact: true }).click();
  await panel.getByLabel("Local da aplicação").selectOption("left_deltoid");
  if (capture) await evidence(page, `${capture}-3-aplicacao`);
  await panel.getByRole("button", { name: "Continuar", exact: true }).click();
  await panel.getByRole("checkbox", { name: /A dose já foi administrada/ }).check();
  if (capture) await evidence(page, `${capture}-4-confirmar`);
  return panel;
}

for (const [device, width, height] of volumes)
  test(`as sete áreas cabem e são acessíveis no ${device}, com a fila cheia e vazia`, async ({ page, context }) => {
    test.setTimeout(150_000);
    await signIn(context, "admin");
    await world(context, { many: 40 });
    await page.setViewportSize({ width, height });
    for (const view of VIEWS) {
      await page.goto(`/aplicacoes?aba=${view}`);
      await settled(page);
      await fits(page, view);
      await accessible(page, view);
      await evidence(page, `${device}-${view}`);
    }
    await page.goto(`/aplicacoes?aba=carteira&pessoa=${CENTER.longName}`);
    await expect(page.getByText(LONG).first()).toBeVisible();
    await settled(page);
    await fits(page, "carteira aberta");
    await accessible(page, "carteira aberta");
    await evidence(page, `${device}-carteira-aberta`);
    // Nome comprido na linha, com os detalhes abertos onde a linha é compacta.
    await page.goto("/aplicacoes?periodo=previous");
    await expect(rows(page)).toHaveCount(1);
    const details = page.getByRole("button", { name: `Detalhes: ${LONG}` });
    if (width < 900) await details.click();
    else await expect(details).toBeHidden();
    await fits(page, "nome comprido");
    await evidence(page, `${device}-nome-comprido`);

    await world(context, { empty: true });
    for (const view of ["sala", "retornos", "historico", "reacoes"] as const) {
      await page.goto(`/aplicacoes?aba=${view}`);
      await settled(page);
      await fits(page, `${view} vazia`);
      await accessible(page, `${view} vazia`);
    }
    await page.goto("/aplicacoes");
    await expect(page.getByText("Nenhuma dose encontrada para estes filtros")).toBeVisible();
    await evidence(page, `${device}-sala-vazia`);
  });

test("a tabela cabe no quadro em toda largura de janela, para a administração e para a recepção", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  for (const profile of ["admin", "recepcao"] as const) {
    await signIn(context, profile);
    await world(context, { many: 40 });
    const views =
      profile === "admin" ? (["sala", "retornos", "historico", "reacoes"] as const) : (["sala", "retornos"] as const);
    for (const view of views) {
      await page.goto(`/aplicacoes?aba=${view}&periodo=all${view === "retornos" ? "&ver=all" : ""}`);
      await settled(page);
      for (const width of [1600, 1440, 1366, 1280, 1152, 1024, 900, 768, 600, 480, 375]) {
        await page.setViewportSize({ width, height: 900 });
        await fits(page, `${profile}, ${view}, ${width} px`);
      }
    }
  }
});

test("cenário 1: fila vazia, busca sem resultado, falha e falta de acesso têm mensagens e saídas próprias", async ({
  page,
  context,
}) => {
  await signIn(context, "admin");
  await world(context, { many: 40 });
  await page.goto("/aplicacoes");
  await expect(page).toHaveTitle(/Central de Vacinação/);
  await expect(page.getByRole("link", { name: "Central de Vacinação" }).first()).toHaveAttribute("href", "/aplicacoes");
  await expect(rows(page)).toHaveCount(25);
  // Fora da primeira página, a busca no servidor acha: os dois homônimos, separados pelo nascimento.
  await expect(queue(page).getByText(/2001/)).toHaveCount(0);
  const search = page.getByLabel("Buscar na fila");
  await search.fill("jose exemplo");
  await expect(rows(page)).toHaveCount(2);
  await expect(queue(page).getByText(/06\/05\/1971/)).toBeVisible();
  await expect(queue(page).getByText(/06\/05\/2001/)).toBeVisible();
  await evidence(page, "homonimos");
  expect(page.url()).not.toMatch(/jos/i);

  await search.fill("nome que nao existe");
  await expect(page.getByText("Nenhuma dose encontrada para estes filtros")).toBeVisible();
  await expect(page.getByText(/Confira a escrita do nome/)).toBeVisible();
  await expect(page.getByRole("status").getByRole("link", { name: "Ver agenda" })).toHaveAttribute(
    "href",
    "/agendamentos",
  );
  await evidence(page, "busca-sem-resultado");
  await page.getByRole("status").getByRole("button", { name: "Limpar filtros" }).click();
  await expect(rows(page)).toHaveCount(25);

  await page.route("**/api/v1/vaccination-center/doses/query", (r) => r.abort());
  await page
    .getByRole("group", { name: "Situação" })
    .getByRole("button", { name: /^Agendadas/ })
    .click();
  const failure = page.getByRole("alert").filter({ has: page.getByRole("button", { name: "Recarregar" }) });
  await expect(failure).toBeVisible();
  await expect(page.getByText("Nenhuma dose encontrada para estes filtros")).toHaveCount(0);
  await evidence(page, "falha");
  await page.unroute("**/api/v1/vaccination-center/doses/query");
  await failure.getByRole("button", { name: "Recarregar" }).click();
  await expect(rows(page)).toHaveCount(25);
  await expect(failure).toHaveCount(0);

  await signIn(context, "caixa");
  await page.goto("/aplicacoes");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  await accessible(page, "sem acesso");
});

test("cada indicador abre a lista com o mesmo número, e as situações fecham a conta", async ({ page, context }) => {
  await signIn(context, "admin");
  await page.goto("/aplicacoes");
  const number = async (name: RegExp) =>
    Number(/\d+/.exec((await indicator(page, name).innerText()).replace(/[^\d\s]/g, " "))![0]);
  await expect(indicator(page, /Aguardando agora/)).toBeVisible();
  for (const name of [/Aguardando agora/, /Pagas sem aplicação/]) {
    const total = await number(name);
    await indicator(page, name).click();
    await expect(rows(page)).toHaveCount(total);
    await expect(indicator(page, name)).toHaveAttribute("aria-pressed", "true");
  }
  await page.goto("/aplicacoes?periodo=all");
  const count = async (label: RegExp) =>
    Number(
      /\d+$/.exec(
        (await page.getByRole("group", { name: "Situação" }).getByRole("button", { name: label }).innerText()).trim(),
      )![0],
    );
  await expect(page.getByRole("group", { name: "Situação" }).getByRole("button", { name: /\d$/ })).toHaveCount(4);
  const total = await count(/^Todas/);
  expect((await count(/^Agendadas/)) + (await count(/^Pendentes/))).toBe(total);
  await expect(rows(page)).toHaveCount(total);
  // Voltar no navegador devolve a visão anterior, com os filtros dela.
  const late = await number(/Retornos em atraso/);
  await indicator(page, /Retornos em atraso/).click();
  await expect(page).toHaveURL(/aba=retornos&ver=overdue/);
  await expect(
    page
      .getByRole("table")
      .getByRole("row")
      .filter({ has: page.getByRole("cell") }),
  ).toHaveCount(late);
  await page.goBack();
  await expect(page).toHaveURL(/periodo=all/);
  await expect(rows(page)).toHaveCount(total);
});

for (const [device, width, height] of volumes)
  test(`o atendimento inteiro no ${device}: uma aplicação e os próximos passos`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await signIn(context, "admin");
    await page.setViewportSize({ width, height });
    const sent = applications(page);
    await page.goto("/aplicacoes");
    await page.getByRole("button", { name: "Atender próximo" }).click();
    const panel = page.getByRole("dialog", { name: "Ana Exemplo" });
    await expect(panel).toContainText("Nascimento 12/03/1990");
    await fits(page, "conferência");
    await accessible(page, "conferência, etapa 1");
    // Em tela pequena, a conferência ocupa a tela inteira.
    if (width < 500) expect((await panel.boundingBox())!.width).toBeGreaterThanOrEqual(width - 1);
    await conference(page, "Ana Exemplo", `${device}-atendimento`);
    await accessible(page, "conferência, confirmação");
    // O contexto da pessoa continua à vista na última etapa.
    await expect(panel.getByText(/Nascimento 12\/03\/1990/)).toBeInViewport();
    await panel.getByRole("button", { name: "Confirmar aplicação" }).dblclick();
    const done = page.getByRole("dialog", { name: "Aplicação registrada" });
    await expect(done).toBeVisible();
    expect(sent).toHaveLength(1);
    await accessible(page, "aplicação registrada");
    await evidence(page, `${device}-atendimento-5-registrada`);
    await done.getByRole("button", { name: "Imprimir etiqueta" }).click();
    const label = page.getByRole("dialog", { name: /etiqueta/i });
    await expect(label.getByText("HEXA-A1")).toBeVisible();
    await evidence(page, `${device}-etiqueta`);
    await label.getByRole("button", { name: "Fechar", exact: true }).last().click();
    await done.getByRole("button", { name: "Voltar à fila" }).click();
    await expect(done).toHaveCount(0);
    await expect(rows(page)).toHaveCount(2);
    await expect(indicator(page, /Aplicadas hoje/)).toContainText("1");
    expect(sent).toHaveLength(1);
  });

test("só com o teclado: abre, confere, volta sem registrar, e o foco retorna à linha", async ({ page, context }) => {
  await signIn(context, "admin");
  const sent = applications(page);
  await page.goto("/aplicacoes");
  const confer = page.getByRole("button", { name: /^Conferir dose: .*Ana Exemplo/ }).first();
  await confer.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "Ana Exemplo" });
  await expect(panel).toBeVisible();
  const identity = panel.getByRole("checkbox", { name: /Confirmei o nome/ });
  // O Tab chega à conferência sem sair do painel.
  for (let i = 0; i < 15 && !(await identity.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
    expect(await panel.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await expect(identity).toBeFocused();
  await page.keyboard.press("Space");
  await expect(identity).toBeChecked();
  await page.keyboard.press("Escape");
  const leave = page.getByRole("dialog", { name: "Sair sem registrar?" });
  await leave.getByRole("button", { name: "Sair sem registrar" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(confer).toBeFocused();
  expect(sent).toHaveLength(0);
});

test("o voltar do navegador e o recarregar não levam embora a conferência sem perguntar", async ({ page, context }) => {
  await signIn(context, "admin");
  const sent = applications(page);
  await page.goto("/agendamentos");
  // Pelo menu, sem recarregar: o "voltar" passa pelo roteador do Next, e não pela pergunta do navegador.
  await page.getByRole("link", { name: "Central de Vacinação" }).first().click();
  await page
    .getByRole("button", { name: /^Conferir dose: .*Ana Exemplo/ })
    .first()
    .click();
  const panel = page.getByRole("dialog", { name: "Ana Exemplo" });
  const identity = panel.getByRole("checkbox", { name: /Confirmei o nome/ });
  await identity.check();
  const leave = page.getByRole("dialog", { name: "Sair sem registrar?" });
  await page.goBack();
  await expect(leave).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/aplicacoes\\?entitlementId=${CENTER.anaFirst}`));
  await leave.getByRole("button", { name: "Continuar a conferência" }).click();
  await expect(identity).toBeChecked();
  let asked = 0;
  page.once("dialog", (d) => {
    asked += d.type() === "beforeunload" ? 1 : 0;
    void d.dismiss();
  });
  await page.reload({ timeout: 3_000 }).catch(() => undefined);
  expect(asked).toBe(1);
  await expect(identity).toBeChecked();
  await page.goBack();
  await leave.getByRole("button", { name: "Sair sem registrar" }).click();
  await expect(panel).toHaveCount(0);
  await expect(rows(page)).toHaveCount(3);
  // Sem nada por gravar, o "voltar" volta mesmo.
  await page.goBack();
  await expect(page).toHaveURL(/\/agendamentos/);
  await expect(page.locator("main h1")).toContainText(/Agenda/);
  expect(sent).toHaveLength(0);
});

test("depois de gravar, o voltar traz a fila sem a dose e não reabre o registro substituído", async ({
  page,
  context,
}) => {
  await signIn(context, "admin");
  const sent = applications(page);
  await page.goto("/aplicacoes");
  await expect(rows(page)).toHaveCount(3);
  await page
    .getByRole("button", { name: /^Conferir dose: .*Ana Exemplo/ })
    .first()
    .click();
  await conference(page, "Ana Exemplo");
  await page.getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(page.getByRole("dialog", { name: "Aplicação registrada" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(rows(page)).toHaveCount(2);
  await expect(indicator(page, /Aplicadas hoje/)).toContainText("1");
  expect(sent).toHaveLength(1);

  await page.getByRole("link", { name: "Histórico" }).first().click();
  await page.getByRole("button", { name: /^Todo o período/ }).click();
  await page.getByRole("button", { name: /^Ver registro: .*Maria Aparecida/ }).click();
  const drawer = page.getByRole("dialog", { name: /Maria Aparecida/ });
  await drawer.getByRole("button", { name: /^Mais:/ }).click();
  const old = new URL(page.url()).searchParams.get("registro");
  await page.getByRole("menuitem", { name: "Corrigir registro" }).click();
  const form = page.getByRole("dialog", { name: "Corrigir registro" });
  await form.getByLabel("Local da aplicação").selectOption("right_deltoid");
  await form.getByLabel("O que estava errado").fill("Local anotado errado");
  await form.getByRole("button", { name: "Gravar a correção" }).click();
  await expect(form).toHaveCount(0);
  await expect(drawer).toContainText("Local anotado errado");
  await expect.poll(() => new URL(page.url()).searchParams.get("registro")).not.toBe(old);
  await page.goBack();
  expect(new URL(page.url()).searchParams.get("registro")).not.toBe(old);
  await expect(page.getByRole("dialog", { name: "Corrigir registro" })).toHaveCount(0);
});

test("duas abas confirmam a mesma dose: uma registra, a outra é avisada", async ({ page, context }) => {
  await signIn(context, "admin");
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.goto(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    await conference(tab, "Ana Exemplo");
  }
  await page.getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(page.getByRole("dialog", { name: "Aplicação registrada" })).toBeVisible();
  await other.getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(other.getByRole("alert").first()).toContainText(
    C.problemCodeInfo("application.entitlement_unavailable").message,
  );
  await expect(other.getByRole("dialog", { name: "Aplicação registrada" })).toHaveCount(0);
  await other.goto("/aplicacoes?aba=historico&periodo=hoje");
  await expect(other.getByRole("button", { name: /^Ver registro: .*Ana Exemplo/ })).toHaveCount(1);
});

test("no consolidado, registrar pede a unidade; a recepção vê a fila sem dado clínico", async ({ page, context }) => {
  await signIn(context, "admin");
  await page.goto("/aplicacoes?periodo=all");
  await page
    .getByRole("group", { name: "Unidades da consulta" })
    .getByRole("button", { name: "Todas as unidades" })
    .click();
  await expect(page.getByText(/Você está vendo todas as unidades/)).toBeVisible();
  await evidence(page, "todas-as-unidades");
  await rows(page)
    .filter({ hasText: SISTER.name })
    .getByRole("button", { name: /^Conferir dose/ })
    .click();
  const ask = page.getByRole("dialog", { name: `Trocar para ${SISTER.name}?` });
  await expect(ask).toBeVisible();
  await evidence(page, "trocar-de-unidade");
  await ask.getByRole("button", { name: "Trocar e conferir" }).click();
  await expect(page.getByRole("dialog", { name: "Ana Exemplo" })).toContainText(/Dose única da compra/);

  await signIn(context, "recepcao");
  await page.goto("/aplicacoes");
  const areas = page.getByRole("navigation", { name: "Áreas da Central de Vacinação" }).getByRole("link");
  await expect(areas).toHaveText(["Visão geral", "Sala de vacinação", "Aprazamentos", "Doses pendentes"]);
  await expect(page.getByRole("button", { name: /^Conferir dose/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Novo agendamento" })).toBeVisible();
  await evidence(page, "recepcao");
});

test("aprazamento: a data validada leva ao agendamento, e nenhum nome vai para o endereço", async ({
  page,
  context,
}) => {
  const urls: string[] = [];
  page.on("request", (r) => urls.push(decodeURIComponent(r.url())));
  await signIn(context, "admin");
  await page.goto("/aplicacoes?aba=retornos&ver=review");
  await page.getByRole("button", { name: /^Validar data: .*Clara Modelo/ }).click();
  const form = page.getByRole("dialog", { name: /^Retorno de/ });
  const day = plusDays(today(), 20);
  await form.getByLabel("Data", { exact: true }).fill(day);
  await form.getByRole("radio", { name: /Validar agora/ }).check();
  await evidence(page, "retorno-validar");
  await form.getByRole("button", { name: "Validar a data" }).click();
  const saved = page.getByRole("dialog", { name: "Retorno definido" });
  await expect(saved.getByRole("link", { name: "Agendar retorno" })).toHaveAttribute(
    "href",
    new RegExp(`/agendamentos/novo\\?.*dia=${day}`),
  );
  await saved.getByRole("button", { name: "Concluir" }).click();
  await page
    .getByRole("group")
    .getByRole("button", { name: /^Próximos/ })
    .click();
  await page.getByLabel("Buscar nos retornos").fill("clara modelo");
  await expect(page.getByRole("link", { name: /^Agendar retorno: .*Clara Modelo/ })).toBeVisible();
  for (const url of urls) expect(url).not.toMatch(/clara|ana exemplo|maria/i);
});

for (const [name, width, height] of volumes)
  test(`corrigir diz antes o que acontece na RNDS (ADR-0072): ${name}`, async ({ page, context }) => {
    await signIn(context, "admin");
    await page.setViewportSize({ width, height });
    await page.route(/\/api\/v1\/applications\/[^/]+\/rectification$/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const options = (await response.json()) as C.RectificationOptions;
      await route.fulfill({ response, json: { ...options, officialEffect: "replace" } });
    });
    await page.goto("/aplicacoes?aba=historico");
    await page.getByRole("button", { name: /^Todo o período/ }).click();
    await page
      .getByRole("button", { name: /^Ver registro: .*Maria Aparecida/ })
      .first()
      .click();
    const drawer = page.getByRole("dialog", { name: /Maria Aparecida/ });
    // Pelo teclado: no celular, o selo do `next dev` fica por cima do rodapé do painel.
    await drawer.getByRole("button", { name: /^Mais:/ }).press("Enter");
    await page.getByRole("menuitem", { name: "Corrigir registro" }).click();
    const form = page.getByRole("dialog", { name: "Corrigir registro" });
    await expect(form).toContainText(C.RECTIFICATION_OFFICIAL_EFFECT_MESSAGES.replace);
    const save = form.getByRole("button", { name: "Gravar e retificar na RNDS" });
    await expect(save).toBeDisabled();
    await form.getByLabel("Local da aplicação").selectOption("right_deltoid");
    await form.getByLabel("O que estava errado").fill("Local anotado errado");
    await expect(save).toBeEnabled();
    await fits(page, `corrigir ${name}`);
    await accessible(page, `corrigir ${name}`);
    await evidence(page, `corrigir-rnds-${name}`);
    await save.click();
    await expect(form).toHaveCount(0);
    await expect(drawer).toContainText("Local anotado errado");
  });
