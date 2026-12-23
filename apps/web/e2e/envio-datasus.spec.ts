// ADR-0066 (T-0103): o Envio ao DATASUS, com a API fictícia e só dados sintéticos. Nada aqui fala com a RNDS. A lista, o
// painel e a configuração em cinco larguras (1440, 1158, 768, 390 e 320 px), claro e escuro, sem nada cortado nem rolagem
// lateral; os indicadores iguais às linhas; a ida ao cadastro e a volta ao mesmo lugar; o teclado; os estados e os perfis.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { patientId } from "../src/mocks/patients/store";
import { getMockSession } from "../src/mocks/session";
import { getSuppliesStore } from "../src/mocks/supplies/store";
import { useProfile } from "./support/env";

test.skip(process.env.OFFICIAL_RECORDS_REDESIGN_UNITS !== "*", "Ative a tela nova do envio nas unidades sintéticas.");
test.use({ reducedMotion: "reduce", timezoneId: "America/Maceio", actionTimeout: 15_000 });

const PATH = "/aplicacoes/envios";
const WIDTHS = [1440, 1158, 1024, 768, 390, 320] as const;
/** Imagens para a documentação, só quando pedidas: `ENVIO_CAPTURAS=<pasta>`. */
const SHOTS = process.env.ENVIO_CAPTURAS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const rows = (page: Page) =>
  page.getByRole("table", { name: "Doses aplicadas e a situação do envio" }).locator("tbody tr");
const rowOf = (page: Page, name: string) => rows(page).filter({ hasText: name });
const metric = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}`) });

async function settled(page: Page) {
  await expect(page.getByText(/^Carregando/)).toHaveCount(0);
}
async function open(page: Page, search = "") {
  await page.goto(`${PATH}${search}`);
  await expect(heading(page, "Envio ao DATASUS")).toBeVisible();
  // A primeira visita no `next dev` compila a rota.
  await expect(rows(page).first()).toBeVisible({ timeout: 20_000 });
  await settled(page);
}
async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const cut = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "main h1, main h2, main button, main td, main th, main dd, [role=dialog] h2, [role=dialog] button, [role=dialog] dd",
      ),
    ]
      .filter((e) => e.offsetParent && !e.closest(".sr-only") && getComputedStyle(e).overflowX !== "visible")
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.innerText.slice(0, 60)),
  );
  expect(cut).toEqual([]);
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

for (const width of WIDTHS)
  test(`lista e painel em ${String(width)} px: nada cortado e sem rolagem lateral`, async ({ page, context }) => {
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    // O que pede ação e o prazo ficam à vista sem rolar.
    await expect(metric(page, "Exigem ação")).toBeInViewport();
    await expect(page.getByRole("button", { name: /atrasadas?$/ })).toBeInViewport();
    await fits(page);
    await shot(page, `lista-${String(width)}`);
    await axe(page);
    await rowOf(page, "Cecília Teste")
      .getByRole("button", { name: /^Abrir o envio/ })
      .click();
    const panel = page.getByRole("dialog", { name: "Cecília Teste" });
    await expect(panel.getByText("O que aconteceu")).toBeVisible();
    await expect(panel.getByRole("link", { name: "Abrir o catálogo" })).toBeInViewport();
    await fits(page);
    await shot(page, `painel-${String(width)}`);
    await axe(page);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    // Com as unidades juntas, cada linha diz a própria, e continua tudo no lugar.
    await page.getByRole("button", { name: "Todas as unidades" }).click();
    await expect(rowOf(page, "Nicolas Teste")).toContainText("Arapiraca");
    await fits(page);
  });

test("no escuro, a lista e o painel aberto pelo endereço passam no axe", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await open(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await axe(page);
  await shot(page, "lista-escuro");
  await page.goto(`${PATH}?dose=91000000-0000-4000-8000-000000000014`);
  const panel = page.getByRole("dialog", { name: "Pedro Modelo" });
  await expect(panel.getByText("O que aconteceu")).toBeVisible();
  await panel.getByText("Identificadores e versões").click();
  await expect(panel.getByText("Fabricante corrigido no catálogo")).toBeVisible();
  await axe(page);
});

test("configuração: as conferências de cada unidade nas cinco larguras", async ({ page, context }) => {
  test.setTimeout(60_000);
  await useProfile(context, "admin");
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${PATH}/configuracao`);
    await expect(page.getByRole("heading", { level: 2, name: "Ponta Verde" })).toBeVisible();
    await settled(page);
    await fits(page);
    await shot(page, `configuracao-${width}`);
    if (width === 1440 || width === 390) await axe(page);
  }
  const unit = page.locator("section").filter({ has: page.getByRole("heading", { name: "Ponta Verde" }) });
  await unit.getByRole("button", { name: "Testar conexão" }).click();
  await expect(page.getByText("A RNDS aceitou a credencial.").first()).toBeVisible();
  await unit.getByRole("button", { name: "Alterar ou pausar" }).click();
  await unit.getByRole("checkbox", { name: "Enviar as doses desta unidade" }).click();
  await expect(unit.getByText(/Salvar vai pausar o envio desta unidade/)).toBeVisible();
  await axe(page);
  await fits(page);
  await shot(page, "configuracao-pausar-320");
  await unit.getByRole("button", { name: "Salvar e pausar" }).click();
  await expect(unit.getByText("Envio pausado", { exact: true })).toBeVisible();
  await expect(unit.getByRole("button", { name: "Alterar ou ligar" })).toBeVisible();
});

test("menu: um item só, com o nome novo, no computador e no celular", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const menu = page.getByRole("navigation", { name: "Navegação principal" });
  const item = menu.locator(`a[href="${PATH}"]`);
  await expect(item).toHaveText("Envio ao DATASUS");
  await expect(item).toHaveAttribute("aria-current", "page");
  await expect(menu.locator('a[href*="envio"]')).toHaveCount(1);
});

test("os indicadores filtram a mesma lista, e o número é o de linhas", async ({ page, context }) => {
  await useProfile(context, "admin");
  await open(page);
  const total = await rows(page).count();
  for (const name of ["Exigem ação", "Em conferência", "Em processamento", "Confirmados"]) {
    const value = Number(/\d+/.exec(await metric(page, name).innerText())![0]);
    await metric(page, name).click();
    await expect(rows(page)).toHaveCount(value);
    await expect(metric(page, name)).toHaveAttribute("aria-pressed", "true");
    await metric(page, name).click();
    await expect(rows(page)).toHaveCount(total);
  }
  await page.getByRole("searchbox").fill("Alice");
  await expect(rows(page)).toHaveCount(1);
  expect(page.url()).not.toContain("Alice");
  await page.getByRole("searchbox").fill("nada com este nome");
  await expect(page.getByText("Nada encontrado com esses filtros")).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).first().click();
  await expect(rows(page)).toHaveCount(total);
});

test("a correção abre o cadastro no campo certo e a volta encontra os filtros e a dose", async ({ page, context }) => {
  await useProfile(context, "admin");
  await open(page, "?grupo=acao");
  const name = await rows(page).count();
  await rowOf(page, "Alice Exemplo")
    .getByRole("button", { name: /^Abrir o envio/ })
    .click();
  const panel = page.getByRole("dialog", { name: "Alice Exemplo" });
  await expect(panel).toContainText("Falta o CNS do aplicador. Abra o cadastro do profissional");
  await panel.getByRole("link", { name: "Corrigir cadastro" }).click();
  await expect(page).toHaveURL(/\/usuarios\/[0-9a-f-]+\?voltar=envio&abrir=cns$/);
  await page.getByRole("link", { name: /Voltar ao Envio ao DATASUS/ }).click();
  await expect(page).toHaveURL(/grupo=acao&dose=/);
  await expect(page.getByRole("dialog", { name: "Alice Exemplo" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rows(page)).toHaveCount(name);
});

test("cada correção já chega com o campo em foco: CNES, código do catálogo e CPF", async ({ page, context }) => {
  test.skip(!!process.env.PATIENTS_REDESIGN_UNITS, "Aqui, a ficha anterior; a nova tem o próprio teste.");
  await useProfile(context, "admin");
  const session = getMockSession("admin");
  await page.goto(`/unidades?voltar=envio&unidade=${session.units[1]!.id}`);
  await expect(page.getByRole("dialog", { name: "Editar unidade" }).getByLabel("CNES (opcional)")).toBeFocused();
  await axe(page);

  const vaccine = getSuppliesStore(session).vaccines[0]!;
  await page.goto(`/catalogo?voltar=envio&ficha=${vaccine.id}&secao=integracoes&abrir=datasus`);
  await expect(
    page.getByRole("dialog", { name: "Editar vacina" }).getByRole("combobox", { name: "Código no SI-PNI (RNDS)" }),
  ).toBeFocused();
  // Recarregar a página não abre a janela de novo.
  await expect(page).not.toHaveURL(/abrir=/);

  await page.goto(`/pacientes/${patientId(1)}/editar?voltar=envio&abrir=cpf`);
  await expect(page.getByLabel("Novo CPF")).toBeFocused();
  await page.getByRole("link", { name: "Cancelar" }).click();
  await expect(heading(page, "Envio ao DATASUS")).toBeVisible();
});

test("só pelo teclado: abre a dose, lê o que houve e volta ao mesmo botão", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1158, height: 800 });
  await open(page);
  const opener = rowOf(page, "Iara Exemplo").getByRole("button", { name: /^Abrir o envio/ });
  await opener.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "Iara Exemplo" });
  await expect(panel.getByText("Sem resposta da RNDS")).toBeVisible();
  // O foco fica dentro do painel.
  for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
  expect(await panel.evaluate((e) => e.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("retificar pede motivo e confirmação, e a linha muda sem recarregar a página", async ({ page, context }) => {
  await useProfile(context, "admin");
  await open(page);
  await page.evaluate(() => ((window as unknown as { mark: number }).mark = 1));
  await rowOf(page, "Olívia Exemplo")
    .getByRole("button", { name: /^Abrir o envio/ })
    .click();
  await page
    .getByRole("dialog", { name: "Olívia Exemplo" })
    .getByRole("button", { name: /^Retificar/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Retificar o registro oficial" });
  await expect(dialog).toContainText("Código do fabricante");
  await expect(dialog.getByRole("button", { name: "Enviar a retificação" })).toBeDisabled();
  await axe(page);
  await shot(page, "retificacao");
  await dialog.getByRole("textbox").fill("Fabricante conferido na embalagem");
  await dialog.getByRole("checkbox", { name: /Conferi os dados/ }).click();
  await dialog.getByRole("button", { name: "Enviar a retificação" }).click();
  await expect(page.getByRole("dialog").getByText("Retificação pedida")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rowOf(page, "Olívia Exemplo")).toContainText("Retificação em envio");
  expect(await page.evaluate(() => (window as unknown as { mark: number }).mark)).toBe(1);
});

test("avisa que está carregando, explica a falha e se recupera sem recarregar a página", async ({ page, context }) => {
  await useProfile(context, "admin");
  let broken = true;
  await page.route(/\/official-records\//, async (route) => {
    if (!broken) return route.fallback();
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.fulfill({
      status: 500,
      contentType: "application/problem+json",
      body: JSON.stringify({ type: "about:blank", title: "Erro", status: 500, code: "internal_error" }),
    });
  });
  await page.goto(PATH);
  await expect(page.getByText(/^Carregando/).first()).toBeAttached();
  const retry = page.getByRole("main").getByRole("button", { name: "Recarregar" });
  await expect(retry.first()).toBeVisible();
  broken = false;
  await expect(async () => {
    if (await retry.count()) await retry.first().click();
    await expect(retry).toHaveCount(0, { timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await expect(rows(page).first()).toBeVisible();
});

test("quem aplica vê só a própria unidade, sem configuração e sem decisão; o financeiro não entra", async ({
  page,
  context,
}) => {
  await useProfile(context, "aplicador");
  await open(page);
  await expect(page.getByRole("link", { name: "Configuração", exact: true })).toHaveCount(0);
  await expect(rowOf(page, "Nicolas Teste")).toHaveCount(0);
  await rowOf(page, "Olívia Exemplo")
    .getByRole("button", { name: /^Abrir o envio/ })
    .click();
  const panel = page.getByRole("dialog", { name: "Olívia Exemplo" });
  await expect(panel.getByText("O que aconteceu")).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Retificar/ })).toHaveCount(0);
  await page.goto(`${PATH}/configuracao`);
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  await useProfile(context, "financeiro");
  await page.goto(PATH);
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
});

test("a pessoa volta à tela anterior e retorna à nova na mesma aba", async ({ page, context }) => {
  await useProfile(context, "admin");
  await open(page);
  await page.getByRole("button", { name: "Usar a tela anterior dos envios" }).click();
  await expect(heading(page, "Envios ao DataSUS (RNDS)")).toBeVisible();
  await page.getByRole("button", { name: "Voltar para a tela nova" }).click();
  await expect(heading(page, "Envio ao DATASUS")).toBeVisible();
});

test("o sino avisa o prazo sem dizer de quem é, e abre a lista já filtrada, também de dentro da tela (ADR-0072)", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  const late = "4 registros fora do prazo de envio ao DATASUS";
  const soon = "3 registros perto do prazo de envio ao DATASUS";
  const { activeUnitId } = getMockSession("admin");
  await page.route(/\/api\/v1\/notifications\?/, (route) =>
    route.fulfill({
      json: {
        unseen: 2,
        items: (
          [
            ["send_late", "critical", late],
            ["send_due_soon", "warning", soon],
          ] as const
        ).map(([kind, severity, message]) => ({
          source: "official_records",
          kind,
          entityType: null,
          key: `official_records:${kind}:20261223-t8a1b2-0123456789ab`,
          severity,
          unitId: activeUnitId,
          unitName: "Unidade Fictícia",
          message,
          refId: null,
          at: "2026-12-23T12:00:00.000Z",
          seen: false,
        })),
      },
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  // A busca da visita anterior não pode esconder o que o aviso contou.
  await page.getByRole("searchbox").fill("Alice");
  await expect(rows(page)).toHaveCount(1);
  await page.goto("/dashboard");
  const bell = page.getByRole("button", { name: /^Avisos: 2 não vistos/ });
  await bell.click();
  const list = page.getByRole("list", { name: "Avisos da unidade" });
  await expect(list).toContainText("Crítico");
  await fits(page);
  await axe(page);
  await shot(page, "sino-prazo");
  await list.getByRole("link", { name: late }).click();
  await expect(page).toHaveURL(/\/aplicacoes\/envios\?prazo=atrasadas$/);
  await expect(rows(page).first()).toBeVisible({ timeout: 20_000 });
  await settled(page);
  const pressed = page.getByRole("button", { name: /atrasadas?$/ });
  await expect(pressed).toHaveAttribute("aria-pressed", "true");
  const total = Number(/^\d+/.exec((await pressed.innerText()).trim())![0]);
  await expect(rows(page)).toHaveCount(total);
  // De dentro da própria tela, o outro aviso troca o filtro.
  await bell.click();
  await list.getByRole("link", { name: soon }).click();
  await expect(page).toHaveURL(/prazo=perto$/);
  await expect(page.getByRole("button", { name: /perto do prazo$/ })).toHaveAttribute("aria-pressed", "true");
  await expect(pressed).toHaveAttribute("aria-pressed", "false");
});
