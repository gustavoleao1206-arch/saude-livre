// ADR-0075 (T-0112): o Envio ao DATASUS como operação da matriz, com a API fictícia e só dados inventados. Nada aqui fala com
// a RNDS. Os oito cenários da especificação, um a um: matriz bloqueada, catálogo pendente, ambientes e falhas, fila com
// movimento, perfil sem administração, matriz e filial, larguras e temas, e a Central e a configuração com volta.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";
import { getMatrixSession, type MatrixScenario } from "../src/mocks/official-records/matrix";
import type { MockProfile } from "../src/mocks/session";
import { signInMatrix } from "./support/env";

test.skip(process.env.OFFICIAL_RECORDS_MATRIX_UNITS !== "*", "Ative a tela da matriz nas unidades sintéticas.");
test.use({ reducedMotion: "reduce", timezoneId: "America/Maceio", actionTimeout: 15_000 });

const PATH = "/aplicacoes/envios";
const WIDTHS = [1440, 1070, 768, 390] as const;
const units = getMatrixSession("admin").units;
const MATRIX = units[0]!;
const BRANCH = units[1]!;
/** Imagens para a documentação, só quando pedidas: `ENVIO_CAPTURAS=<pasta>`. */
const SHOTS = process.env.ENVIO_CAPTURAS;
const shot = async (page: Page, name: string, fullPage = false) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled", fullPage });
};

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const situation = (page: Page) => page.getByRole("region", { name: "Situação do envio", exact: true });
const card = (page: Page, name: string) =>
  page
    .getByRole("region", { name: "Aplicações por situação do envio" })
    .getByRole("button", { name: new RegExp(name) });
const rows = (page: Page) =>
  page.getByRole("table", { name: "Fila de aplicações do envio ao DATASUS" }).locator("tbody tr");
const rowOf = (page: Page, name: string) => rows(page).filter({ hasText: name });
const value = async (page: Page, name: string) => Number(/\d+/.exec(await card(page, name).innerText())![0]);

const settled = async (page: Page) => {
  await expect(page.getByText(/^Carregando/)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
};
async function open(
  page: Page,
  context: BrowserContext,
  scenario: MatrixScenario,
  search = "",
  profile: MockProfile = "admin",
) {
  await signInMatrix(context, profile, scenario);
  await page.goto(`${PATH}${search}`);
  await expect(heading(page, "Envio ao DATASUS")).toBeVisible();
  // A primeira visita no `next dev` compila a rota.
  await expect(situation(page).getByText("Atualizado às")).toBeVisible({ timeout: 20_000 });
  await settled(page);
}
/** Nada cortado, nada por cima do título e nenhuma rolagem lateral. */
async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const cut = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "main h1, main h2, main h3, main button, main td, main th, main dd, main p, [role=dialog] h2, [role=dialog] h3, [role=dialog] button, [role=dialog] dd, [role=dialog] p",
      ),
    ]
      .filter((e) => e.offsetParent && !e.closest(".sr-only") && getComputedStyle(e).overflowX !== "visible")
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.innerText.slice(0, 60)),
  );
  expect(cut).toEqual([]);
  const covered = await page.evaluate(() => {
    const title = document.querySelector("main h1")!.getBoundingClientRect();
    const bar = document.querySelector("header.sticky")!.getBoundingClientRect();
    return scrollY === 0 && title.top < bar.bottom;
  });
  expect(covered, "título encoberto pela barra do alto").toBe(false);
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
/** As gravações do envio que a tela pediu. Consultar é POST por causa do nome do paciente, e não conta. */
function writes(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r: Request) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "GET" || !path.includes("/official-records/")) return;
    if (!/\/(overview|search)$/.test(path)) seen.push(`${r.method()} ${path}`);
  });
  return seen;
}
const theme = async (page: Page, dark: boolean) => {
  await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
  await page.addInitScript((t) => localStorage.setItem("theme", t), dark ? "dark" : "light");
};

// ------------------------------------------------------------------ cenários 1 e 2
test("cenários 1 e 2: bloqueada e sem doses, a primeira tela diz a causa e o próximo passo; o catálogo fica no diagnóstico", async ({
  page,
  context,
}) => {
  const sent = writes(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, context, "bloqueada");
  await expect(page.getByText(`${MATRIX.name} · Matriz responsável pelo envio`)).toBeVisible();
  await expect(situation(page)).toContainText("Envio oficial ainda não liberado");
  await expect(situation(page)).toContainText("Ainda não testada");
  await expect(situation(page)).not.toContainText("Envio ativo");
  await expect(page.getByRole("main")).not.toContainText(/registradas sozinhas|Enviar agora/);
  for (const name of ["Exigem ação", "Em processamento", "Em conferência", "Confirmados"])
    expect(await value(page, name)).toBe(0);
  await expect(page.getByText("Ainda não há doses registradas neste período")).toBeInViewport();
  await situation(page).getByRole("button", { name: "Ver pendências da matriz" }).click();
  const panel = page.getByRole("dialog", { name: "Pendências da matriz" });
  const team = panel.getByRole("region", { name: "O que a equipe pode resolver" });
  await expect(team).toContainText("7 apresentações em estoque estão sem o código oficial");
  await expect(team.getByRole("link", { name: /Abrir no catálogo/ })).toHaveAttribute(
    "href",
    new RegExp(`unidade=${MATRIX.id}&estoque=disponivel&integracao=pendente`),
  );
  await expect(panel.getByRole("region", { name: "O que depende de liberação" })).toContainText("Ambiente do servidor");
  await expect(panel).not.toContainText(BRANCH.name);
  await axe(page);
  await shot(page, "matriz-pendencias");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(situation(page).getByRole("button", { name: "Ver pendências da matriz" })).toBeFocused();
  expect(sent).toEqual([]);
});

// ------------------------------------------------------------------ cenário 3
test("cenário 3: só a produção confirma; o ambiente de testes diz que não vale", async ({ page, context }) => {
  await open(page, context, "homologacao");
  await expect(situation(page)).toContainText("Ambiente de testes");
  await expect(situation(page)).toContainText("não valem como confirmação oficial");
  await expect(situation(page)).toContainText("Último aceite de teste");
  await expect(situation(page)).not.toContainText("Última confirmação oficial");
  await expect(card(page, "Aceites de teste")).toContainText("Sem valor");
  await expect(card(page, "Confirmados")).toHaveCount(0);
  await expect(rowOf(page, "Olívia Exemplo")).toContainText("Aceito em homologação");
  await expect(page.getByRole("button", { name: /^Ver confirmação/ })).toHaveCount(0);
  await rowOf(page, "Olívia Exemplo")
    .getByRole("button", { name: /^Ver histórico/ })
    .click();
  const panel = page.getByRole("dialog", { name: "Olívia Exemplo" });
  await expect(panel).toContainText("Não vale como confirmação oficial");
  await expect(panel.getByText("Identificador na RNDS:")).toHaveCount(0);

  await open(page, context, "movimento");
  await expect(situation(page)).toContainText("Envio ativo");
  await expect(situation(page)).toContainText("Última confirmação oficial");
  await rowOf(page, "Olívia Exemplo")
    .getByRole("button", { name: /^Ver confirmação/ })
    .click();
  await expect(panel.getByText("Identificador na RNDS:")).toBeVisible();
  await expect(panel).toContainText("A RNDS aceitou o registro em produção");
});

test("cenário 3: a falha de leitura não vira fila zerada, marca os dados antigos e se recupera no mesmo lugar", async ({
  page,
  context,
}) => {
  let broken = false;
  await page.route(/\/official-records\//, (route) =>
    broken
      ? route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          body: JSON.stringify({ type: "about:blank", title: "Erro", status: 500, code: "internal_error" }),
        })
      : route.fallback(),
  );
  await open(page, context, "movimento");
  const total = await rows(page).count();
  const action = await value(page, "Exigem ação");
  broken = true;
  await page.getByRole("button", { name: /^Atualizar/ }).click();
  await expect(situation(page)).toContainText("Não foi possível atualizar");
  await expect(situation(page)).toContainText("podem estar desatualizados");
  await expect(situation(page)).not.toContainText("Envio ativo");
  await expect(page.getByText(/Dados das \d{2}h\d{2}, desatualizados/)).toBeVisible();
  await expect(rows(page)).toHaveCount(total);
  expect(await value(page, "Exigem ação")).toBe(action);
  await axe(page);
  await shot(page, "matriz-falha");
  broken = false;
  await situation(page).getByRole("button", { name: "Tentar novamente" }).click();
  await expect(situation(page)).toContainText("Envio ativo");

  // Aberta já com a consulta fora do ar: diz a falha, e não "zero doses".
  broken = true;
  await page.goto(PATH);
  await expect(situation(page)).toContainText("Não foi possível atualizar", { timeout: 20_000 });
  await expect(page.getByText("Ainda não há doses registradas neste período")).toHaveCount(0);
  await expect(card(page, "Exigem ação")).not.toContainText("0");
  await expect(page.getByText("A fila não pôde ser lida agora.")).toBeVisible();
  broken = false;
  await situation(page).getByRole("button", { name: "Tentar novamente" }).click();
  await expect(rows(page)).toHaveCount(total);
});

// ------------------------------------------------------------------ cenário 4
test("cenário 4: cartões, busca, período e filtros combinam, e o número é o de linhas", async ({ page, context }) => {
  await open(page, context, "movimento");
  const total = await rows(page).count();
  for (const name of ["Exigem ação", "Em processamento", "Em conferência", "Confirmados"]) {
    const expected = await value(page, name);
    await card(page, name).click();
    await expect(rows(page)).toHaveCount(expected);
    await expect(card(page, name)).toHaveAttribute("aria-pressed", "true");
    await card(page, name).click();
    await expect(rows(page)).toHaveCount(total);
  }
  await card(page, "Exigem ação").click();
  await page.getByRole("searchbox").fill("Alice");
  await expect(rows(page)).toHaveCount(1);
  expect(await value(page, "Exigem ação")).toBe(1);
  expect(page.url()).not.toContain("Alice");
  expect(await page.title()).not.toContain("Alice");
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(
    "Alice",
  );
  await expect(page.getByText("1 registro", { exact: true })).toBeVisible();
  await page.getByRole("searchbox").fill("nada com este nome");
  await expect(page.getByText("Nenhum registro encontrado")).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).last().click();
  await expect(rows(page)).toHaveCount(total);

  await page.getByRole("button", { name: /^Mais filtros/ }).click();
  await page.getByRole("combobox", { name: "Situação" }).selectOption("retrying");
  await page.keyboard.press("Escape");
  await expect(rows(page)).toHaveCount(1);
  await expect(page).toHaveURL(/situacao=retrying/);
  await page.getByRole("button", { name: /Remover.*Nova tentativa/i }).click();
  await expect(rows(page)).toHaveCount(total);
});

test("cenário 4: o painel mantém filtros, rolagem e foco, também só pelo teclado", async ({ page, context }) => {
  await page.setViewportSize({ width: 1070, height: 700 });
  await open(page, context, "movimento", "?periodo=30");
  const last = rows(page).last();
  await last.scrollIntoViewIfNeeded();
  const opener = last.getByRole("button", { name: /^Ver / });
  const before = await page.evaluate(() => scrollY);
  expect(before).toBeGreaterThan(100);
  await opener.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog");
  await expect(panel.getByText("Próximo passo:")).toBeVisible();
  await expect(panel.getByText("O que aconteceu")).toBeVisible();
  for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
  expect(await panel.evaluate((e) => e.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThanOrEqual(2);
  await expect(page).toHaveURL(/periodo=30$/);
  // O clique na linha abre a mesma dose e devolve o foco ao botão dela.
  await last.getByRole("cell").nth(1).click();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
});

test("cenário 4: a retificação e o menu da linha usam as mesmas proteções de sempre", async ({ page, context }) => {
  const sent = writes(page);
  await open(page, context, "movimento");
  await rowOf(page, "Heitor Teste")
    .getByRole("button", { name: /^Mais ações/ })
    .click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Abrir a ficha do paciente" })).toBeVisible();
  await axe(page);
  await menu.getByRole("menuitem", { name: "Já foi registrada" }).click();
  // Marcar como já registrada pede motivo e confirmação: nada foi gravado só com o clique no menu.
  await expect(page.getByRole("dialog").last().getByRole("textbox")).toBeVisible();
  expect(sent).toEqual([]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Sem resposta da RNDS: o caminho é o histórico, e não um reenvio.
  await expect(rowOf(page, "Iara Exemplo").getByRole("button", { name: /^Ver histórico/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Enviar agora/ })).toHaveCount(0);
  expect(sent).toEqual([]);
});

// ------------------------------------------------------------------ cenário 5
test("cenário 5: quem não administra só consulta, sem configuração nem decisão", async ({ page, context }) => {
  const settings: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/official-records/settings")) settings.push(r.url());
  });
  await open(page, context, "bloqueada", "", "aplicador");
  await expect(situation(page)).toContainText("fale com o administrador da rede");
  await expect(page.getByRole("button", { name: "Ver pendências da matriz" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Configuração da matriz" })).toHaveCount(0);
  await open(page, context, "movimento", "?ver=pendencias&escopo=rede", "aplicador");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/Aplicações da matriz/)).toBeVisible();
  await expect(rowOf(page, "Nicolas Teste")).toHaveCount(0);
  await rowOf(page, "Olívia Exemplo")
    .getByRole("button", { name: /^Ver confirmação/ })
    .click();
  await expect(page.getByRole("dialog").getByText("O que aconteceu")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Retificar/ })).toHaveCount(0);
  await page.goto(`${PATH}/configuracao`);
  await expect(heading(page, "Configuração da matriz")).toBeVisible();
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  await expect(page.getByRole("button", { name: "Testar conexão" })).toHaveCount(0);
  expect(settings).toEqual([]);
  await signInMatrix(context, "financeiro", "movimento");
  await page.goto(PATH);
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
});

// ------------------------------------------------------------------ cenário 6
test("cenário 6: na filial, a tela de sempre e nenhuma gravação; a origem só filtra e não troca a unidade", async ({
  page,
  context,
}) => {
  const sent = writes(page);
  await open(page, context, "movimento");
  const own = await rows(page).count();
  await page.getByRole("button", { name: /^Mais filtros/ }).click();
  await page.getByRole("combobox", { name: "Origem da aplicação" }).selectOption("rede");
  await page.keyboard.press("Escape");
  await expect(rows(page)).toHaveCount(own + 1);
  await expect(rowOf(page, "Nicolas Teste")).toContainText(BRANCH.name);
  // A unidade ativa e a situação continuam as da matriz.
  await expect(page.getByText(`${MATRIX.name} · Matriz responsável pelo envio`)).toBeVisible();
  await expect(situation(page)).toContainText("Envio ativo");
  await rowOf(page, "Nicolas Teste").getByRole("button", { name: /^Ver / }).click();
  const panel = page.getByRole("dialog", { name: "Nicolas Teste" });
  await expect(panel).toContainText(`Dose aplicada em ${BRANCH.name}`);
  // A credencial de lá não se abre a partir da matriz.
  await expect(panel.getByRole("link", { name: /configuração/i })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Remover.*Origem/ }).click();
  await expect(rows(page)).toHaveCount(own);
  await page.getByRole("searchbox").fill("Alice");
  await expect(rows(page)).toHaveCount(1);

  // Troca para a filial pelo próprio menu: a tela de sempre, sem nada da matriz.
  await page.getByRole("combobox", { name: new RegExp(MATRIX.name) }).click();
  await page.getByRole("option", { name: new RegExp(BRANCH.name) }).click();
  const before = page.getByRole("table", { name: "Doses aplicadas e a situação do envio" });
  await expect(before).toBeVisible();
  await expect(before.locator("tbody tr")).toHaveCount(1);
  await expect(page.getByText("Matriz responsável pelo envio")).toHaveCount(0);
  await expect(situation(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /tela da matriz/ })).toHaveCount(0);
  await expect(page.getByText("Alice Exemplo")).toHaveCount(0);
  await shot(page, "filial-sem-mudanca");
  await page.goto(`${PATH}/configuracao`);
  await expect(page.getByRole("heading", { level: 1, name: "Configuração da matriz" })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2, name: BRANCH.name })).toBeVisible();
  expect(sent).toEqual([]);
});

test("cenário 6: a pessoa volta à tela anterior e retorna à da matriz na mesma aba", async ({ page, context }) => {
  await open(page, context, "movimento");
  await page.getByRole("button", { name: "Usar a tela anterior dos envios" }).click();
  await expect(page.getByRole("table", { name: "Doses aplicadas e a situação do envio" })).toBeVisible();
  await page.getByRole("button", { name: "Voltar para a tela da matriz" }).click();
  await expect(situation(page)).toBeVisible();
});

// ------------------------------------------------------------------ cenário 7
for (const dark of [false, true])
  test(`cenário 7: ${dark ? "escuro" : "claro"} em 1440, 1070, 768 e 390 px, nada cortado nem encoberto`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const tag = dark ? "-escuro" : "";
    await theme(page, dark);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await open(page, context, "bloqueada");
      if (dark) await expect(page.locator("html")).toHaveClass(/dark/);
      await expect(situation(page).getByRole("button", { name: "Ver pendências da matriz" })).toBeInViewport();
      await expect(card(page, "Exigem ação")).toBeInViewport();
      await fits(page);
      await axe(page);
      await shot(page, `matriz-bloqueada-${String(width)}${tag}`);

      await open(page, context, "movimento");
      await expect(heading(page, "Envio ao DATASUS")).toBeInViewport({ ratio: 1 });
      for (const name of ["Exigem ação", "Em processamento", "Em conferência", "Confirmados"])
        await expect(card(page, name)).toBeInViewport({ ratio: 1 });
      if (width >= 1070) await expect(rows(page).first()).toBeInViewport();
      // O que se lê a toda hora tem pelo menos 14 px.
      const small = await page.getByRole("table", { name: "Fila de aplicações do envio ao DATASUS" }).evaluate((t) =>
        [...t.querySelectorAll<HTMLElement>("tbody *, thead th")]
          .filter(
            (e) => e.checkVisibility() && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()),
          )
          .filter((e) => parseFloat(getComputedStyle(e).fontSize) < 14 && e.getBoundingClientRect().width > 1)
          .map((e) => e.textContent),
      );
      expect(small).toEqual([]);
      await fits(page);
      await axe(page);
      await shot(page, `matriz-fila-${String(width)}${tag}`);
      await rowOf(page, "Cecília Teste")
        .getByRole("button", { name: /^Ver pendência/ })
        .click();
      await expect(page.getByRole("dialog").getByText("O que aconteceu")).toBeVisible();
      await fits(page);
      await axe(page);
      await shot(page, `matriz-painel-${String(width)}${tag}`);

      await signInMatrix(context, "admin", "bloqueada");
      await page.goto(`${PATH}/configuracao`);
      await expect(page.getByRole("region", { name: "O que a equipe pode resolver" })).toBeVisible();
      await fits(page);
      await axe(page);
      await shot(page, `matriz-diagnostico-${String(width)}${tag}`, true);
    }
  });

// ------------------------------------------------------------------ cenário 8
test("cenário 8: a Central abre a fila certa, a configuração é a da matriz e a volta guarda os filtros", async ({
  page,
  context,
}) => {
  await open(page, context, "movimento", "?grupo=acao&periodo=30");
  const count = await rows(page).count();
  await page.getByRole("link", { name: "Configuração da matriz" }).click();
  await expect(heading(page, "Configuração da matriz")).toBeVisible();
  await expect(page.getByText(MATRIX.name).first()).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(BRANCH.name);
  await expect(page.getByText("Falta o CNES no cadastro da unidade.")).toHaveCount(0);
  // Uma credencial só: a da matriz.
  await expect(page.getByRole("button", { name: "Testar conexão" })).toHaveCount(1);
  await page.getByRole("main").getByRole("link", { name: "Envio ao DATASUS" }).click();
  await expect(page).toHaveURL(/grupo=acao&periodo=30$/);
  await expect(rows(page)).toHaveCount(count);

  // A correção de um cadastro volta para a mesma dose.
  await rowOf(page, "Alice Exemplo")
    .getByRole("button", { name: /^Ver pendência/ })
    .click();
  await page.getByRole("dialog").getByRole("link", { name: "Corrigir cadastro" }).click();
  await expect(page).toHaveURL(/\/usuarios\/[0-9a-f-]+\?voltar=envio&abrir=cns$/);
  await page.getByRole("link", { name: /Voltar ao Envio ao DATASUS/ }).click();
  await expect(page).toHaveURL(/grupo=acao&periodo=30&dose=/);
  await expect(page.getByRole("dialog", { name: "Alice Exemplo" })).toBeVisible();
  await page.keyboard.press("Escape");

  // O atalho fica na Visão geral, na Central de antes e na sala por atendimento (ADR-0074).
  await page.goto("/aplicacoes?aba=visao");
  await page.getByRole("main").locator(`a[href^="${PATH}"]`).first().click();
  await expect(situation(page)).toContainText("Envio ativo", { timeout: 20_000 });
  await expect(card(page, "Exigem ação")).toBeVisible();
});

test("a configuração explica junto do botão por que ainda não dá para testar nem ligar", async ({ page, context }) => {
  const sent = writes(page);
  await signInMatrix(context, "admin", "bloqueada");
  await page.goto(`${PATH}/configuracao`);
  const release = page.getByRole("region", { name: "O que depende de liberação" });
  await expect(release).toContainText("Ainda não testada");
  await expect(release).toContainText("O teste fica disponível depois de");
  await expect(release).not.toContainText("Falha na conexão");
  await expect(page.getByText(/Para ligar, falta .*testar a conexão com sucesso/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Enviar as doses desta unidade" })).toBeDisabled();
  await page.getByText("Outras conferências").click();
  await expect(page.getByText("Tabelas oficiais")).toBeVisible();
  expect(sent).toEqual([]);
});
