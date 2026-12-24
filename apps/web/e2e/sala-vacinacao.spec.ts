// ADR-0074 (T-0111): a sala de vacinação por atendimento, no navegador, com a API fictícia. Os números entre colchetes são os
// critérios de aceite da especificação (docs/central-vacinacao/sala/CENARIOS.md). O caminho com o banco de verdade está em
// sala-vacinacao-real.spec.ts; a disputa, os lotes e o consumo, em apps/api/test/vaccination-center.
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { CENTER, HERE, SISTER } from "../src/mocks/vaccination-center/store";
import { useProfile as signIn, WEB_ORIGIN } from "./support/env";

test.skip(
  process.env.VACCINATION_CENTER_UNITS !== "*" || process.env.VACCINATION_ROOM_REDESIGN_UNITS !== "*",
  "Ative a Central e a sala por atendimento nas unidades sintéticas.",
);
test.use({ reducedMotion: "reduce", viewport: { width: 1073, height: 817 } });

const SIZES = [
  ["1073x817", 1073, 817],
  ["1366x768", 1366, 768],
  ["768x1024", 768, 1024],
  ["390x844", 390, 844],
] as const;
const VIEWS = ["visao", "sala", "retornos", "carteira", "pendentes", "reacoes", "historico"] as const;
const LONG = "Maria Aparecida Fictícia dos Prazeres Albuquerque de Vasconcelos Montenegro";

const settled = async (page: Page) => {
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.getByText(/Carregando|^carregando$/)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
};
const evidence = async (page: Page, name: string) => {
  if (!process.env.CCA_EVIDENCE) return;
  await settled(page);
  await page.screenshot({ path: join(process.env.CCA_EVIDENCE, `${name}.png`), animations: "disabled" });
};
/** Nada passa da borda da página, e nada da fila fica para fora do quadro ou por cima da coluna do lado. */
const fits = async (page: Page, name: string) => {
  const measure = () =>
    page.evaluate(() => {
      const out: string[] = [];
      for (const row of document.querySelectorAll("table[data-stage] tbody tr")) {
        // Só o que aparece: um elemento escondido mede a posição zero.
        const seen = (c: Element) => [...c.querySelectorAll("*")].filter((e) => e.getClientRects().length > 0);
        const cells = [...row.querySelectorAll<HTMLElement>("td")].map((c) => ({
          name: c.dataset.cell!,
          box: c.getBoundingClientRect(),
          // O conteúdo de verdade: um botão pode ser maior que a célula.
          right: Math.max(c.getBoundingClientRect().left, ...seen(c).map((e) => e.getBoundingClientRect().right)),
          left: Math.min(c.getBoundingClientRect().right, ...seen(c).map((e) => e.getBoundingClientRect().left)),
        }));
        for (const a of cells)
          for (const b of cells)
            if (
              a !== b &&
              a.box.left < b.box.left &&
              a.box.top < b.box.bottom - 1 &&
              b.box.top < a.box.bottom - 1 &&
              a.right > b.left + 1
            )
              out.push(`${a.name} sobre ${b.name}: ${row.textContent!.slice(0, 40)}`);
      }
      return { page: document.documentElement.scrollWidth - innerWidth, out };
    });
  await expect
    .poll(async () => (await measure()).page, { timeout: 2_000 })
    .toBeLessThanOrEqual(0)
    .catch(() => undefined);
  const over = await measure();
  expect.soft(over.page, `rolagem lateral: ${name}`).toBeLessThanOrEqual(0);
  expect.soft(over.out, `sobreposição na fila: ${name}`).toEqual([]);
};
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
/** Recomeça a massa fictícia deste navegador. */
async function world(
  context: BrowserContext,
  data: { room?: boolean; queue?: number; pending?: number; empty?: boolean } = { room: true },
) {
  const result = await context.request.post("/api/v1/e2e/vaccination-center", {
    headers: { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN },
    data,
  });
  expect(result.ok()).toBe(true);
}
async function enter(page: Page, context: BrowserContext, address = "/aplicacoes", data?: Parameters<typeof world>[1]) {
  await signIn(context, "admin");
  await world(context, data);
  await page.goto(address);
  await settled(page);
}
const rows = (page: Page, list: string) =>
  page
    .getByRole("table", { name: list, exact: true })
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
const counter = (page: Page, name: RegExp) =>
  page.getByRole("region", { name: "Situação da sala" }).getByRole("button", { name });
const search = (page: Page) => page.getByRole("searchbox", { name: "Buscar na sala" });
const panel = (page: Page, name = "Ana Exemplo") => page.getByRole("dialog", { name, exact: true });
/** O que a atualização automática faz, sem esperar o intervalo dela. */
const wake = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));
async function begin(page: Page, name: string) {
  const p = panel(page, name);
  await p.getByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }).check();
  await p.getByRole("button", { name: "Iniciar atendimento" }).click();
  return p;
}
/** Da triagem à última marca, sem confirmar. */
async function conference(page: Page, name: string, capture?: string) {
  const p = panel(page, name);
  const sure = p.getByRole("checkbox", { name: /Confirmei o nome e o nascimento/ });
  await expect(sure).toBeVisible();
  await sure.check();
  for (const radio of await p.getByRole("radio", { name: "Não" }).all()) await radio.check();
  if (capture) await evidence(page, `${capture}-triagem`);
  await p.getByRole("button", { name: "Continuar", exact: true }).click();
  await p.getByRole("checkbox", { name: /Conferi no frasco/ }).check();
  if (capture) await evidence(page, `${capture}-lote`);
  await p.getByRole("button", { name: "Continuar", exact: true }).click();
  await p.getByLabel("Local da aplicação").selectOption("left_deltoid");
  if (capture) await evidence(page, `${capture}-registro`);
  await p.getByRole("button", { name: "Continuar", exact: true }).click();
  await p.getByRole("checkbox", { name: /A dose já foi administrada/ }).check();
  if (capture) await evidence(page, `${capture}-resumo`);
  return p;
}
/** O que saiu da tela para gravar. */
function sent(page: Page, path: RegExp) {
  const keys: (string | undefined)[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && path.test(new URL(r.url()).pathname)) keys.push(r.headers()["idempotency-key"]);
  });
  return keys;
}
const APPLY = /^\/api\/v1\/applications$/;

for (const [size, width, height] of SIZES)
  test(`[02] as sete áreas cabem e são acessíveis em ${size}, com o menu aberto no computador`, async ({
    page,
    context,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height });
    await enter(page, context, "/aplicacoes", { room: true, queue: 6 });
    for (const view of VIEWS) {
      await page.goto(`/aplicacoes?aba=${view}${view === "visao" ? "&escopo=rede" : ""}`);
      await settled(page);
      await fits(page, view);
      await accessible(page, view);
      if (view !== "sala") await evidence(page, `${size}-${view}`);
    }
    await world(context);
    for (const [name, query] of [
      ["fila", ""],
      ["em-atendimento", "?etapa=atendimento"],
      ["a-chegar", "?etapa=chegar"],
      ["compras", "?etapa=compras"],
      ["todas-as-unidades", "?escopo=rede"],
      ["doses-por-data", "?periodo=all"],
    ] as const) {
      await page.goto(`/aplicacoes${query}`);
      await settled(page);
      await fits(page, name);
      await accessible(page, name);
      await evidence(page, `${size}-sala-${name}`);
    }
    // O painel, com o nome comprido e as três doses.
    await page.goto(`/aplicacoes?atendimento=${CENTER.longVisit}`);
    await expect(panel(page, LONG).getByRole("button", { name: "Iniciar atendimento" })).toBeVisible();
    await fits(page, "painel");
    await accessible(page, "painel");
    await evidence(page, `${size}-painel-identidade`);
    const box = (await panel(page, LONG).boundingBox())!;
    if (width < 640) expect(box.width, "o atendimento ocupa a tela inteira").toBe(width);
    else expect(box.width).toBeLessThan(width);
    await world(context, { empty: true });
    await page.goto("/aplicacoes");
    await expect(page.getByText("Ninguém está esperando agora")).toBeVisible();
    await accessible(page, "fila vazia");
    await evidence(page, `${size}-sala-vazia`);
  });

for (const [width, height] of [
  [1073, 817],
  [390, 844],
] as const)
  test(`[02] tema escuro em ${width} × ${height}: a fila, o atendimento e a Visão geral continuam legíveis`, async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    await page.setViewportSize({ width, height });
    const check = async (name: string) => {
      await settled(page);
      await fits(page, `escuro ${width} ${name}`);
      await accessible(page, `escuro ${width} ${name}`);
      await evidence(page, `escuro-${width}-${name}`);
    };
    await enter(page, context);
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(rows(page, "Na fila")).toHaveCount(4);
    await check("sala");
    await counter(page, /Em atendimento/).click();
    await expect(rows(page, "Em atendimento")).toHaveCount(2);
    await check("em-atendimento");
    await counter(page, /Na fila/).click();
    await page.getByRole("button", { name: "Conferir: Ana Exemplo" }).click();
    await check("identidade");
    const p = await begin(page, "Ana Exemplo");
    await p
      .getByRole("button", { name: /Influenza/ })
      .first()
      .click();
    await conference(page, "Ana Exemplo");
    await check("resumo");
    await p.getByRole("button", { name: "Confirmar aplicação" }).click();
    await expect(p.getByText(/A aplicação foi registrada/)).toBeVisible();
    await check("concluir");
    await page.goto("/aplicacoes?aba=visao");
    await expect(page.getByRole("region", { name: "Agora" }).getByText("Aguardando agora")).toBeVisible();
    await check("visao");
  });

test("[02] em 1073 × 817, com o menu aberto, cabem quatro atendimentos completos, a busca e a ação principal", async ({
  page,
  context,
}) => {
  await enter(page, context);
  await expect(page.getByRole("link", { name: "Agendamentos" }), "menu aberto").toBeVisible();
  await expect(search(page)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Ver próximo" })).toBeInViewport({ ratio: 1 });
  const list = rows(page, "Na fila");
  await expect(list).toHaveCount(4);
  for (const row of await list.all()) {
    await expect(row).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole("button", { name: /^Conferir: / })).toBeInViewport({ ratio: 1 });
    const { height } = (await row.boundingBox())!;
    // 60 a 72 px, já com a linha que separa uma da outra; o nome de duas linhas é o caso maior.
    expect(height).toBeGreaterThanOrEqual(60);
    expect(height).toBeLessThanOrEqual(72);
  }
  const type = await list
    .first()
    .getByText("Ana Exemplo")
    .evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(type).toBeGreaterThanOrEqual(14);
  expect(type).toBeLessThanOrEqual(16);
});

test("[02] a linha não passa de 72 px com a letra mais larga de outro sistema, nem com nome e vacina longos", async ({
  page,
  context,
}) => {
  // Cada sistema desenha a mesma letra com uma largura um pouco diferente: a folga das colunas tem de cobrir isso.
  const lists = [
    ["Na fila", /Na fila/, 4],
    ["Em atendimento", /Em atendimento/, 2],
    ["A chegar", /A chegar/, 4],
  ] as const;
  const tallest = (list: string) =>
    rows(page, list).evaluateAll((all) => Math.max(...all.map((row) => row.getBoundingClientRect().height)));
  for (const [width, height] of [
    [1073, 817],
    [1280, 720],
    [1366, 768],
  ] as const) {
    await page.setViewportSize({ width, height });
    await enter(page, context);
    const wider = await page.addStyleTag({ content: "main table * { letter-spacing: 0.03em !important }" });
    for (const [list, button, count] of lists) {
      await counter(page, button).click();
      await expect(rows(page, list)).toHaveCount(count);
      expect.soft(await tallest(list), `${list} em ${width} px, letra 6% mais larga`).toBeLessThanOrEqual(72);
    }
    await wider.evaluate((e) => (e as HTMLElement).remove());
    for (const [list, button, count] of lists) {
      await counter(page, button).click();
      await expect(rows(page, list)).toHaveCount(count);
      await rows(page, list).evaluateAll((all, name) => {
        for (const row of all) {
          // Quem tem dois atendimentos no dia mostra também o código: é o único caso que pode ter mais uma linha.
          if (/Atend\./.test(row.textContent!)) row.remove();
          row.querySelector('[data-cell="main"] > span')!.firstChild!.nodeValue = name;
          row.querySelector('[data-cell="doses"] > span')!.firstChild!.nodeValue =
            "Pneumocócica 20-valente conjugada de demonstração";
        }
      }, LONG);
      expect.soft(await tallest(list), `${list} em ${width} px, nome e vacina longos`).toBeLessThanOrEqual(72);
    }
  }
});

test("[02] só com o teclado: do indicador ao painel, e o foco volta para a linha", async ({ page, context }) => {
  await enter(page, context);
  await counter(page, /Em atendimento/).focus();
  await page.keyboard.press("Enter");
  await expect(rows(page, "Em atendimento")).toHaveCount(2);
  await counter(page, /Na fila/).focus();
  await page.keyboard.press("Space");
  const confer = page.getByRole("button", { name: "Conferir: Bia Menor Exemplo" });
  await confer.focus();
  await page.keyboard.press("Enter");
  await expect(panel(page, "Bia Menor Exemplo")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page, "Bia Menor Exemplo")).toHaveCount(0);
  await expect(confer).toBeFocused();
  await page.getByRole("button", { name: "Mais: Bia Menor Exemplo" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Ver carteira" })).toBeVisible();
});

test("[01] as sete áreas, os links salvos, voltar e avançar, e o que cada perfil encontra", async ({
  page,
  context,
}) => {
  await enter(page, context);
  const nav = page.getByRole("navigation", { name: "Áreas da Central de Vacinação" });
  await nav.getByRole("button", { name: /^Mais/ }).click();
  await page.getByRole("menuitem", { name: "Histórico" }).click();
  await expect(page).toHaveURL(/aba=historico/);
  await expect(page.locator("main header")).toContainText("Histórico");
  await nav.getByRole("link", { name: "Aprazamentos" }).click();
  await expect(page).toHaveURL(/aba=retornos/);
  await page.goBack();
  await expect(page.locator("main header")).toContainText("Histórico");
  await page.goForward();
  await expect(page.locator("main header")).toContainText("Aprazamentos");
  // Links que já existiam: a dose abre a conferência; quem está na sala abre no atendimento.
  await page.goto(`/aplicacoes?entitlementId=${CENTER.anaFlu}`);
  await expect(panel(page)).toContainText(`Atendimento ${C.attendanceCode(CENTER.anaVisit)}`);
  await page.goto("/aplicacoes?situacao=reserved");
  await expect(page.getByRole("table", { name: "Fila de doses" })).toBeVisible();
  // O Histórico leva ao relatório com exportação.
  await page.goto("/aplicacoes?aba=historico");
  await expect(page.getByRole("link", { name: /Relatório e exportação/ })).toHaveAttribute(
    "href",
    /\/relatorios\/doses-aplicadas/,
  );

  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(context, "recepcao");
  await page.goto("/aplicacoes");
  await expect(nav.getByRole("link")).toHaveText([
    "Visão geral",
    "Sala de vacinação",
    "Aprazamentos",
    "Doses pendentes",
  ]);
  await expect(page.getByRole("button", { name: "Ver próximo" })).toHaveCount(0);
  await expect(counter(page, /Doses aplicadas/)).toContainText("sem acesso");
  await evidence(page, "recepcao-sala");
  await signIn(context, "aplicador");
  await page.goto("/aplicacoes?aba=visao");
  await expect(page.getByText("Pede atenção")).toBeVisible();
  await expect(page.getByText(/Faturamento/)).toHaveCount(0);
});

test("[03] vazio, sem resultado, falha, sem conexão, sem acesso e envio desligado são estados diferentes", async ({
  page,
  context,
}) => {
  await enter(page, context, "/aplicacoes", { room: true, queue: 30 });
  await search(page).fill("zzzz");
  await expect(page.getByText("Ninguém encontrado com esta busca")).toBeVisible();
  await expect(page.getByRole("button", { name: "Procurar em todas as datas" })).toBeVisible();
  // Quem está fora da primeira página é achado no servidor.
  await expect(page.getByText("Pessoa na Fila 30 Exemplo")).toHaveCount(0);
  await search(page).fill("fila 30");
  await expect(rows(page, "Na fila")).toHaveCount(1);
  await expect(rows(page, "Na fila")).toContainText("Pessoa na Fila 30 Exemplo");
  await expect(counter(page, /Na fila/)).toContainText("34");
  await search(page).fill("");
  await expect(rows(page, "Na fila")).toHaveCount(25);
  // Sem conexão: a última resposta fica, com a hora dela.
  const before = await counter(page, /Na fila/).textContent();
  await context.setOffline(true);
  await wake(page);
  await expect(page.getByRole("alert").filter({ hasText: "Sem conexão com o sistema" })).toContainText(
    /O que está na tela é das \d\d:\d\d/,
  );
  await expect(rows(page, "Na fila")).toHaveCount(25);
  expect(await counter(page, /Na fila/).textContent()).toBe(before);
  await evidence(page, "estado-sem-conexao");
  await context.setOffline(false);
  await wake(page);
  await expect(page.getByText(/Sem conexão com o sistema/)).toHaveCount(0);
  // Falha já na primeira resposta: nem vazio, nem zero.
  await page.route("**/api/v1/vaccination-center/room/query", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/problem+json",
      json: { type: "about:blank", title: "Erro", status: 500, code: "internal_error" },
    }),
  );
  await page.goto("/aplicacoes");
  await expect(counter(page, /Na fila/)).toContainText("indisponível");
  await expect(page.getByText("Ninguém está esperando agora")).toHaveCount(0);
  await evidence(page, "estado-falha");
  await page.unroute("**/api/v1/vaccination-center/room/query");
  // O envio desligado, escrito.
  await page.goto("/aplicacoes?aba=visao");
  await expect(
    page.getByRole("region", { name: "Agora" }).getByRole("link", { name: /Envio ao DATASUS/ }),
  ).toContainText("Envio desligado");
  await signIn(context, "caixa");
  await page.goto("/aplicacoes");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  await expect(page.getByText("Ninguém está esperando agora")).toHaveCount(0);
});

test("[03] ao trocar a unidade da consulta, a resposta antiga que chega depois é descartada", async ({
  page,
  context,
}) => {
  await enter(page, context);
  let release: () => void = () => undefined;
  const held = new Promise<void>((go) => (release = go));
  await page.route("**/api/v1/vaccination-center/room/query", async (route) => {
    const body = route.request().postDataJSON() as C.VaccinationRoomRequest;
    const response = await route.fetch();
    if (body.unitId === SISTER.id) await held;
    await route.fulfill({ response }).catch(() => undefined);
  });
  const scope = page.getByLabel("Unidade da consulta");
  await scope.selectOption(SISTER.id);
  await expect(page.getByText(`Consulta de ${SISTER.name}.`)).toBeVisible();
  await scope.selectOption("");
  await expect(rows(page, "Na fila")).toHaveCount(4);
  release();
  await wake(page);
  await page.waitForTimeout(400);
  await expect(rows(page, "Na fila")).toHaveCount(4);
  await expect(counter(page, /Na fila/)).toContainText("4");
  await expect(rows(page, "Na fila").first()).toContainText("Ana Exemplo");
});

test("[04] a chegada registrada em duas telas é um atendimento só, e a espera não recomeça ao recarregar", async ({
  page,
  context,
}) => {
  await enter(page, context, "/aplicacoes?etapa=chegar");
  const other = await context.newPage();
  await other.goto("/aplicacoes?etapa=chegar");
  const arrive = (p: Page) => p.getByRole("button", { name: "Registrar chegada: Rita Convênio Exemplo" });
  await expect(arrive(other)).toBeVisible();
  await arrive(page).click();
  await expect(page.getByText("Chegada de Rita Convênio Exemplo registrada.")).toBeVisible();
  await arrive(other).click();
  await expect(arrive(other)).toHaveCount(0);
  await other.goto("/aplicacoes");
  await expect(rows(other, "Na fila").filter({ hasText: "Rita Convênio" })).toHaveCount(1);
  await expect(counter(other, /Na fila/)).toContainText("5");
  const wait = () => rows(other, "Na fila").first().locator("td[data-cell=time]").innerText();
  const minutes = parseInt(await wait());
  expect(minutes).toBeGreaterThanOrEqual(19);
  await other.reload();
  await settled(other);
  expect(parseInt(await wait())).toBeGreaterThanOrEqual(minutes);
});

test("[04] duas telas iniciam a mesma pessoa: uma assume, a outra é avisada, e assumir pede motivo", async ({
  page,
  context,
}) => {
  await enter(page, context, `/aplicacoes?atendimento=${CENTER.anaVisit}`);
  const colleague = await context.newPage();
  await colleague.goto(`/aplicacoes?atendimento=${CENTER.claraVisit}`);
  const p = panel(colleague, "Clara Modelo");
  await expect(p.getByRole("alert")).toContainText("Enfermagem Exemplo está com este atendimento");
  await expect(p.getByRole("button", { name: /^Conferir/ })).toHaveCount(0);
  await evidence(colleague, "atendimento-de-outra-pessoa");
  await p.getByRole("button", { name: "Assumir atendimento" }).click();
  await p.getByLabel("Motivo da troca").selectOption({ label: "Troca de turno" });
  await p.getByRole("button", { name: "Confirmar a troca" }).click();
  await expect(p.getByRole("button", { name: /^Conferir/ })).toBeVisible();
  await expect(p.getByText("Quem já atendeu")).toBeVisible();

  // A mesma pessoa em duas abas: o segundo início não cria outro nem falha; mostra o que já vale.
  const starts = sent(page, /\/start$/);
  await colleague.goto(`/aplicacoes?atendimento=${CENTER.anaVisit}`);
  await begin(colleague, "Ana Exemplo");
  await expect(panel(colleague).getByText("Falta conferir 2 doses")).toBeVisible();
  await begin(page, "Ana Exemplo");
  await expect(panel(page).getByText("Falta conferir 2 doses")).toBeVisible();
  expect(starts.length).toBe(1);
  await page.goto("/aplicacoes");
  await expect(counter(page, /Em atendimento/)).toContainText("3");
});

test("[04] a atualização automática não mexe na busca, no foco, na rolagem nem no painel aberto", async ({
  page,
  context,
}) => {
  await enter(page, context, "/aplicacoes", { room: true, queue: 20 });
  await rows(page, "Na fila").nth(18).scrollIntoViewIfNeeded();
  const confer = page.getByRole("button", { name: "Conferir: Pessoa na Fila 12 Exemplo" });
  await confer.focus();
  const top = await page.evaluate(() => scrollY);
  expect(top).toBeGreaterThan(0);
  const answer = page.waitForResponse((r) => r.url().endsWith("/vaccination-center/room/query"));
  await wake(page);
  await answer;
  await expect(confer).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(top);

  await page.goto(`/aplicacoes?atendimento=${CENTER.heitorVisit}&entitlementId=${CENTER.heitorFlu}`);
  const p = panel(page, "Heitor Exemplo");
  await p.getByRole("checkbox", { name: /Confirmei o nome/ }).check();
  await p.getByRole("radio", { name: "Não" }).first().check();
  await wake(page);
  await page.waitForTimeout(400);
  await expect(p.getByRole("checkbox", { name: /Confirmei o nome/ })).toBeChecked();
  await expect(p.getByRole("radio", { name: "Não" }).first()).toBeChecked();
  // Sair com algo preenchido pergunta antes.
  await page.keyboard.press("Escape");
  const ask = page.getByRole("dialog", { name: "Sair sem registrar?" });
  await expect(ask).toBeVisible();
  // O que a pessoa largou não volta a abrir com o "voltar" do navegador.
  await ask.getByRole("button", { name: "Sair sem registrar" }).click();
  await expect(p).toHaveCount(0);
  await page.goBack();
  await page.waitForTimeout(400);
  await expect(p).toHaveCount(0);
});

test("[05] duas crianças do mesmo responsável e homônimos: cada um com a sua identificação e as suas doses", async ({
  page,
  context,
}) => {
  await enter(page, context);
  for (const [name, birth] of [
    ["Bia Menor Exemplo", null],
    ["Davi Menor Exemplo", null],
  ] as const) {
    void birth;
    const row = rows(page, "Na fila").filter({ hasText: name });
    const code = /cód\.\s(\d+)/.exec(await row.innerText())![1]!;
    await row.getByRole("button", { name: `Conferir: ${name}` }).click();
    const p = panel(page, name);
    await expect(p).toContainText(`cód. ${code}`);
    await expect(p).toContainText("Responsável legal");
    await expect(p.getByRole("list", { name: "Doses deste atendimento" }).getByRole("listitem")).toHaveCount(1);
    await p.getByRole("button", { name: "Fechar", exact: true }).click();
    await expect(p).toHaveCount(0);
  }
  // Homônimos: um comprou agora, o outro tem horário. A busca mostra os dois lugares.
  await search(page).fill("jose exemplo");
  await page.getByRole("button", { name: "A chegar (1)" }).click();
  await expect(rows(page, "A chegar")).toContainText("06/05/2001");
  await page.getByRole("button", { name: "Compras fora da fila (1)" }).click();
  await expect(rows(page, "Compras fora da fila")).toContainText("06/05/1971");
  // A carteira de cada criança é a dela.
  await page.goto(`/aplicacoes?aba=carteira&pessoa=${CENTER.davi}`);
  await expect(page.getByRole("region", { name: "Contratadas e ainda não aplicadas" })).toContainText("Hexavalente");
  await expect(page.locator("main")).toContainText("Davi Menor Exemplo");
  await expect(page.locator("main")).not.toContainText("Bia Menor Exemplo");
});

test("[06] do pacote de três doses, aplicar a primeira deixa as outras duas contratadas", async ({ page, context }) => {
  await enter(page, context, `/aplicacoes?atendimento=${CENTER.anaVisit}`);
  const open = async () => {
    const other = await context.newPage();
    await other.goto(`/aplicacoes?aba=carteira&pessoa=${CENTER.ana}`);
    const list = other.getByRole("region", { name: "Contratadas e ainda não aplicadas" }).getByRole("listitem");
    await expect(list.first()).toBeVisible();
    const texts = await list.allInnerTexts();
    await other.close();
    return texts.filter((t) => t.includes("Hexavalente")).length;
  };
  expect(await open()).toBe(3);
  const p = await begin(page, "Ana Exemplo");
  await p.getByRole("button", { name: "Conferir Hexavalente de demonstração · Dose 1 de 3" }).click();
  await conference(page, "Ana Exemplo");
  await p.getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(p.getByText(/A aplicação foi registrada, e uma dose/)).toBeVisible();
  expect(await open()).toBe(2);
});

test("[07] duas vacinas: a resposta perdida da primeira é conferida, e a segunda continua não aplicada", async ({
  page,
  context,
}) => {
  await enter(page, context);
  const keys = sent(page, APPLY);
  await page.getByRole("button", { name: "Ver próximo" }).click();
  await evidence(page, "atendimento-1-identidade");
  const p = await begin(page, "Ana Exemplo");
  await expect(p.getByText("Falta conferir 2 doses")).toBeVisible();
  await evidence(page, "atendimento-2-doses");
  await p.getByRole("button", { name: "Conferir Influenza de demonstração · Dose única da compra" }).click();
  await conference(page, "Ana Exemplo", "atendimento-3");
  // O sistema grava, mas a resposta não chega.
  await page.route(/\/api\/v1\/applications$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await p.getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(p.getByText(/A aplicação foi registrada, e uma dose/)).toBeVisible();
  await expect(p.getByText("Falta 1 dose deste atendimento.")).toBeVisible();
  // [11] Desligado, o registro vale aqui dentro, e a tela não promete que o envio vai sair sozinho.
  await expect(p.getByText("Envio desligado, guardada na fila")).toBeVisible();
  await expect(p.getByText("Aguardando envio")).toHaveCount(0);
  await evidence(page, "atendimento-4-concluir");
  expect(keys).toHaveLength(1);
  await p.getByRole("button", { name: "Voltar à fila" }).click();
  await expect(counter(page, /Doses aplicadas/)).toContainText("1");
  await expect(counter(page, /Em atendimento/)).toContainText("3");
  await counter(page, /Doses aplicadas/).click();
  await expect(rows(page, "Doses aplicadas hoje")).toHaveCount(1);
  await expect(rows(page, "Doses aplicadas hoje")).toContainText(/Influenza.*Lote/s);
  await evidence(page, "doses-aplicadas");
});

test("[07] [08] sem saber se gravou, a tela não orienta outra dose; a dúvida continua depois de recarregar", async ({
  page,
  context,
}) => {
  await enter(page, context, `/aplicacoes?atendimento=${CENTER.heitorVisit}&entitlementId=${CENTER.heitorFlu}`);
  const p = await conference(page, "Heitor Exemplo");
  await page.route(/\/api\/v1\/(applications$|vaccination-center\/doses\/[^/]+\/outcome)/, (route) =>
    route.abort("internetdisconnected"),
  );
  await p.getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(
    p.getByText(/Ainda não dá para saber se a aplicação foi registrada.*Não aplique outra dose/),
  ).toBeVisible();
  await evidence(page, "gravacao-sem-resposta");
  page.once("dialog", (d) => void d.accept());
  await page.goto("/aplicacoes");
  const pending = page.getByRole("list", { name: "Gravações sem resposta" });
  await expect(pending).toContainText("ficou sem resposta");
  const saved = await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]));
  expect(saved).not.toMatch(/Heitor|Influenza/);
  await page.unroute(/\/api\/v1\/(applications$|vaccination-center\/doses\/[^/]+\/outcome)/);
  await pending.getByRole("button", { name: "Conferir a gravação" }).click();
  await expect(pending).toContainText("Essa gravação não entrou no sistema.");
  await evidence(page, "gravacao-conferida");
  await pending.getByRole("button", { name: "Abrir a conferência" }).click();
  await expect(panel(page, "Heitor Exemplo")).toBeVisible();
});

test("[08] se o lote acabou enquanto a pessoa conferia, a gravação é recusada e volta à escolha do lote", async ({
  page,
  context,
}) => {
  await enter(page, context, `/aplicacoes?atendimento=${CENTER.heitorVisit}&entitlementId=${CENTER.heitorFlu}`);
  const p = await conference(page, "Heitor Exemplo");
  await page.route(/\/api\/v1\/applications$/, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: {
        type: "about:blank",
        title: C.problemCodeInfo("application.lot_unavailable").message,
        status: 409,
        code: "application.lot_unavailable",
      },
    }),
  );
  await p.getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(p.getByText(/O lote escolhido não tem mais dose livre/)).toBeVisible();
  // Nenhum lote fica escolhido por conta própria: a pessoa confere o frasco outra vez.
  await expect(p.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Confirmar aplicação" })).toHaveCount(0);
  await expect(p.getByText(/A aplicação foi registrada/)).toHaveCount(0);
});

test("[09] no consolidado, iniciar pede a unidade em que a dose vai ser aplicada", async ({ page, context }) => {
  await enter(page, context, `/aplicacoes?escopo=${SISTER.id}&periodo=all`);
  await expect(page.getByText(`Consulta de ${SISTER.name}.`)).toBeVisible();
  await page
    .getByRole("button", { name: /^Conferir dose/ })
    .first()
    .click();
  const ask = page.getByRole("dialog", { name: `Trocar para ${SISTER.name}?` });
  await expect(ask).toBeVisible();
  await evidence(page, "trocar-de-unidade");
  await ask.getByRole("button", { name: "Trocar e conferir" }).click();
  await expect(page.getByRole("dialog", { name: "Ana Exemplo" })).toBeVisible();
  // De volta à consulta de todas: a fila mostra a unidade em cada linha.
  await page.goto("/aplicacoes?escopo=rede");
  await expect(rows(page, "Na fila").first()).toContainText(HERE.name);
  await expect(page.getByRole("button", { name: "Ver próximo" })).toHaveCount(0);
});

test("[10] sem regra aprovada, o retorno fica para revisão; encerrar com dose em aberto leva a marcar outra data", async ({
  page,
  context,
}) => {
  await enter(page, context, `/aplicacoes?atendimento=${CENTER.heitorVisit}`);
  const p = panel(page, "Heitor Exemplo");
  await p.getByRole("button", { name: "Encerrar atendimento" }).click();
  const ask = page.getByRole("dialog", { name: "Encerrar o atendimento?" });
  await expect(ask).toContainText(/continuam contratadas/);
  await evidence(page, "encerrar-com-doses");
  await ask.getByRole("button", { name: "Encerrar atendimento" }).click();
  await expect(p.getByText("Atendimento encerrado: 0 doses aplicadas")).toBeVisible();
  await expect(p.getByRole("link", { name: /^Agendar Influenza/ })).toHaveAttribute("href", /\/agendamentos\/novo\?/);
  await evidence(page, "atendimento-encerrado");
  await p.getByRole("button", { name: /^Programar retorno de Hexavalente/ }).click();
  const forecast = page.getByRole("dialog", { name: /^Retorno de Hexavalente/ });
  await expect(forecast).toContainText(/revis/i);
  await evidence(page, "retorno-sem-regra");
  await page.goto("/aplicacoes?aba=retornos&ver=review");
  await expect(page.getByRole("button", { name: /^Validar data: .*Clara Modelo/ })).toBeVisible();
});

test("[11] com o DATASUS desligado, o registro interno vale e nada é enviado", async ({ page, context }) => {
  const official = sent(page, /official|rnds|envios/);
  await enter(page, context, "/aplicacoes?aba=visao");
  const tile = page.getByRole("region", { name: "Agora" }).getByRole("link", { name: /Envio ao DATASUS/ });
  await expect(tile).toContainText("Envio desligado");
  await tile.click();
  await expect(page).toHaveURL(/\/aplicacoes\/envios/);
  expect(official.filter(Boolean)).toHaveLength(0);
});

test("[12] reimprimir, carteira, intercorrência, retificar e a volta à Central anterior com tudo o que foi gravado", async ({
  page,
  context,
}) => {
  await enter(page, context, `/aplicacoes?atendimento=${CENTER.heitorVisit}&entitlementId=${CENTER.heitorFlu}`);
  const p = await conference(page, "Heitor Exemplo");
  await p.getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(p.getByText(/A aplicação foi registrada, e uma dose/)).toBeVisible();
  const writes = sent(page, APPLY);
  for (const [button, title] of [
    ["Emitir comprovante", "Comprovante de aplicação"],
    ["Imprimir etiqueta", /[Ee]tiqueta/],
    ["Emitir comprovante", "Comprovante de aplicação"],
  ] as const) {
    await p.getByRole("button", { name: button }).click();
    const paper = page.getByRole("dialog", { name: title });
    await expect(paper).toBeVisible();
    await paper.getByRole("button", { name: "Fechar", exact: true }).last().click();
    await expect(paper).toHaveCount(0);
  }
  expect(writes).toHaveLength(0);
  await p.getByRole("button", { name: "Voltar à fila" }).click();
  await counter(page, /Doses aplicadas/).click();
  await page.getByRole("button", { name: /^Ver registro: .*Heitor Exemplo/ }).click();
  const record = page.getByRole("dialog", { name: "Heitor Exemplo" });
  await record.getByRole("button", { name: /^Mais:/ }).press("Enter");
  await expect(page.getByRole("menuitem", { name: "Registrar reação" })).toBeVisible();
  await evidence(page, "registro-acoes");
  await page.keyboard.press("Escape");
  await record.getByRole("button", { name: "Fechar", exact: true }).first().click();
  // A volta: a Central anterior lê a mesma aplicação e o mesmo atendimento.
  await page.getByRole("button", { name: "Usar a Central anterior" }).click();
  await expect(page.getByRole("region", { name: "Indicadores" })).toBeVisible();
  await evidence(page, "central-anterior");
  await page.goto("/aplicacoes?aba=historico&periodo=hoje");
  await expect(page.getByRole("button", { name: /^Ver registro: .*Heitor Exemplo/ })).toHaveCount(1);
  await page.goto("/aplicacoes");
  await expect(page.getByRole("table", { name: "Fila de doses" })).toContainText("Heitor Exemplo");
  await page.getByRole("button", { name: /[Ss]ala nova|Central nova/ }).click();
  await expect(counter(page, /Doses aplicadas/)).toContainText("1");
});

// ---------------------------------------------------------------- as Doses pendentes (T-0113)

const PENDING = "/aplicacoes?aba=pendentes";
const doseRows = (page: Page) =>
  page
    .getByRole("table", { name: "Fila de doses" })
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
const dayTile = (page: Page, name: RegExp) =>
  page.getByRole("group", { name: "Período" }).getByRole("button", { name });

for (const [size, width, height] of SIZES)
  test(`[T-0113] as Doses pendentes cabem e são acessíveis em ${size}: cheia, agendadas, todas as unidades e vazias`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await signIn(context, "admin");
    for (const [name, address, data] of [
      ["cheia", PENDING, { pending: 22 }],
      ["agendadas", `${PENDING}&situacao=scheduled`, { pending: 22 }],
      ["todas-as-unidades", `${PENDING}&situacao=open&escopo=rede`, { pending: 6 }],
      ["vazia", PENDING, { empty: true }],
      ["sem-resultado", `${PENDING}&situacao=reserved&periodo=next&origem=package`, {}],
    ] as const) {
      await world(context, data);
      await page.goto(address);
      await settled(page);
      await fits(page, `pendentes ${name} ${size}`);
      await accessible(page, `pendentes ${name} ${size}`);
      await evidence(page, `pendentes-${name}-${size}`);
    }
  });

for (const [width, height] of [
  [1366, 768],
  [390, 844],
] as const)
  test(`[T-0113] tema escuro em ${width} × ${height}: as Doses pendentes continuam legíveis`, async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width, height });
    for (const [name, data] of [
      ["cheia", { pending: 22 }],
      ["vazia", { empty: true }],
    ] as const) {
      await enter(page, context, PENDING, data);
      await fits(page, `pendentes ${name} escuro`);
      await accessible(page, `pendentes ${name} escuro`);
      await evidence(page, `pendentes-${name}-escuro-${width}x${height}`);
    }
  });

test("[T-0113] da data à dose e ao agendamento, só com o teclado; o voltar devolve o recorte", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await enter(page, context, PENDING, { pending: 22 });
  const late = dayTile(page, /Dias anteriores/);
  const n = Number(/\d+/.exec((await late.textContent())!)![0]);
  await late.focus();
  await page.keyboard.press("Enter");
  await expect(late).toHaveAttribute("aria-pressed", "true");
  await expect(doseRows(page)).toHaveCount(n);
  await expect(page).toHaveURL(/periodo=previous/);
  const vaccine = doseRows(page)
    .first()
    .getByRole("button", { name: /^Abrir a dose/ });
  await vaccine.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page).toHaveURL(/entitlementId=/);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(vaccine).toBeFocused();
  await expect(doseRows(page)).toHaveCount(n);
  await doseRows(page)
    .first()
    .getByRole("link", { name: /^Agendar: / })
    .press("Enter");
  await expect(page).toHaveURL(/\/agendamentos\/novo/);
  await page.goBack();
  await expect(late).toHaveAttribute("aria-pressed", "true");
  await expect(doseRows(page)).toHaveCount(n);
});

test("[T-0113] carregando, com falha e com a atualização parada: nada vira zero, e a lista que já veio fica", async ({
  page,
  context,
}) => {
  await signIn(context, "admin");
  await world(context, { pending: 6 });
  let mode: "hold" | "fail" | "pass" = "hold";
  let release = () => undefined as void;
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/v1/vaccination-center/doses/query", async (route) => {
    if (mode === "hold") await held;
    if (mode === "fail") return route.fulfill({ status: 503, json: {} });
    return route.continue();
  });
  await page.goto(PENDING);
  const total = dayTile(page, /Todas as datas/);
  await expect(total).toHaveText(/^–.*carregando/);
  await expect(page.getByText(/Nenhuma dose/)).toHaveCount(0);
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({ path: join(process.env.CCA_EVIDENCE, "pendentes-carregando.png"), animations: "disabled" });
  mode = "fail";
  release();
  await expect(page.getByRole("button", { name: "Recarregar" })).toBeVisible();
  await expect(total).toHaveText(/^–.*indisponível/);
  await expect(page.getByText(/Nenhuma dose/)).toHaveCount(0);
  await accessible(page, "pendentes com falha");
  await evidence(page, "pendentes-falha");
  mode = "pass";
  await page.getByRole("button", { name: "Recarregar" }).click();
  await expect(total).toHaveText(/^\d/);
  const n = await doseRows(page).count();
  expect(n).toBeGreaterThan(5);
  mode = "fail";
  await wake(page);
  await expect(page.getByRole("alert").filter({ hasText: "O que está na tela é das" })).toBeVisible();
  await expect(doseRows(page)).toHaveCount(n);
  await expect(total).toHaveText(/^\d/);
  await accessible(page, "pendentes sem atualizar");
  await evidence(page, "pendentes-sem-atualizar");
});

test("nenhum nome, CPF ou texto buscado vai para endereço, título da página, console ou armazenamento", async ({
  page,
  context,
}) => {
  const urls: string[] = [];
  const logs: string[] = [];
  page.on("request", (r) => urls.push(decodeURIComponent(r.url())));
  page.on("console", (m) => logs.push(m.text()));
  await enter(page, context);
  await search(page).fill("529.982.247-25");
  await expect(page.getByText(/a lista não se atualiza sozinha/)).toBeVisible();
  await search(page).fill("ana exemplo");
  await expect(rows(page, "Na fila")).toHaveCount(1);
  await page.getByRole("button", { name: "Conferir: Ana Exemplo" }).click();
  await expect(panel(page)).toBeVisible();
  expect(await page.title()).not.toMatch(/Ana/);
  for (const url of urls) expect(url).not.toMatch(/ana exemplo|529\.?982|heitor/i);
  expect(logs.join("\n")).not.toMatch(/ana exemplo|529\.?982|heitor/i);
  const saved = await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]));
  expect(saved).not.toMatch(/ana exemplo|529\.?982/i);
});
