// ADR-0073 (T-0110): a lista nova de Pacientes no navegador, com a API fictícia e pessoas fictícias. As regras do servidor
// (busca pelo responsável, permissões, limites) estão em apps/api/test/patients/patients-directory.e2e.test.ts.
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import * as C from "@sl/contracts";
import { generatedCpf } from "../src/mocks/patients/store";
import { useProfile as signIn } from "./support/env";
import { BABY, HOMONYM, LONG_NAME, registerListPeople, SIBLING } from "./support/patients-people";

test.skip(process.env.PATIENTS_LIST_REDESIGN_UNITS !== "*", "Ative a lista nova de Pacientes nas unidades sintéticas.");
test.use({ reducedMotion: "reduce" });

const DIRECTORY = "**/api/v1/patients/directory";
const SIZES = [
  ["1073", 1073, 818],
  ["1366", 1366, 768],
  ["390", 390, 844],
] as const;

const table = (page: Page) => page.getByRole("table");
const rows = (page: Page) => page.locator("tr[data-patient]");
const row = (page: Page, name: string) => rows(page).filter({ has: page.getByRole("link", { name, exact: true }) });
const search = (page: Page) => page.getByRole("textbox", { name: "Buscar paciente" });
const total = (page: Page) => page.locator("main header").getByRole("status");
const params = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

async function settled(page: Page) {
  await expect(page.getByText("Buscando…")).toHaveCount(0);
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}
async function open(page: Page, address = "/pacientes") {
  await page.goto(address);
  await expect(page.getByRole("heading", { level: 1, name: "Pacientes" })).toBeVisible();
  await settled(page);
}
async function evidence(page: Page, name: string) {
  if (!process.env.CCA_EVIDENCE) return;
  await page.screenshot({ path: join(process.env.CCA_EVIDENCE, `${name}.png`), animations: "disabled" });
}
/** Nada passa da borda: nem a página, nem a tabela no quadro dela. */
async function fits(page: Page, name: string) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), { message: name })
    .toBeLessThanOrEqual(0);
  const over = await page.evaluate(() =>
    Math.max(
      0,
      ...[...document.querySelectorAll("main table, main [role=search]")].map(
        (t) => t.getBoundingClientRect().right - t.parentElement!.getBoundingClientRect().right,
      ),
    ),
  );
  expect(over, name).toBeLessThanOrEqual(1);
}
/** Contraste medido com a tela parada. */
async function accessible(page: Page, name: string) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => (a.playState !== "running" && !a.pending) || a.effect?.getComputedTiming().endTime === Infinity),
  );
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(
    result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
    `acessibilidade: ${name}`,
  ).toEqual([]);
}
/** As linhas inteiras à vista, abaixo do cabeçalho da tabela. */
const fullRows = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector("main thead th")!.getBoundingClientRect();
    const top = head.height > 2 ? head.bottom : 80;
    return [...document.querySelectorAll("tr[data-patient]")].filter((r) => {
      const box = r.getBoundingClientRect();
      return box.top >= top - 1 && box.bottom <= innerHeight;
    }).length;
  });
const inView = (locator: Locator) =>
  locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.top >= 80 && box.bottom <= innerHeight;
  });

test.beforeEach(async ({ context }) => {
  await signIn(context, "admin");
});

for (const [name, width, height] of SIZES)
  test(`primeira tela em ${width}×${height}: busca à vista, linhas inteiras, sem rolar para o lado`, async ({
    page,
    context,
  }) => {
    test.slow();
    await registerListPeople(context);
    await page.setViewportSize({ width, height });
    await open(page);
    await expect(search(page)).toBeInViewport({ ratio: 1 });
    await expect(total(page)).toHaveText("67 pacientes");
    // Sem o caminho repetido ("Pacientes > Pacientes") e sem abas.
    await expect(page.getByRole("navigation", { name: "Caminho de navegação" })).toHaveCount(0);
    await expect(page.getByRole("tab")).toHaveCount(0);
    const visible = await fullRows(page);
    test.info().annotations.push({ type: "linhas inteiras", description: `${width}×${height}: ${visible}` });
    expect(visible).toBeGreaterThanOrEqual(width === 390 ? 4 : 6);
    if (width >= 1073) await expect(page.getByRole("navigation", { name: "Navegação principal" })).toBeVisible();
    await fits(page, "lista");
    await accessible(page, "lista");
    await evidence(page, `depois-lista-${name}`);

    await search(page).fill("familia ana");
    await expect(total(page)).toHaveText("5 pacientes encontrados");
    await fits(page, "busca");
    await accessible(page, "busca");
    await evidence(page, `depois-busca-${name}`);

    await search(page).fill("Nome Inexistente");
    await expect(page.getByRole("heading", { name: "Nenhum paciente encontrado" })).toBeVisible();
    await fits(page, "sem resultado");
    await accessible(page, "sem resultado");
    await evidence(page, `depois-sem-resultado-${name}`);

    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.evaluate(() => localStorage.setItem("theme", "dark"));
    await open(page);
    await expect(page.locator("html")).toHaveClass(/dark/);
    await accessible(page, "lista no tema escuro");
  });

test("larguras intermediárias: a busca continua à vista e nada passa da borda", async ({ page, context }) => {
  await registerListPeople(context);
  for (const width of [375, 640, 768, 900, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "/pacientes?inicial=A&situacao=all");
    await expect(search(page)).toBeInViewport({ ratio: 1 });
    await fits(page, `${width}`);
  }
});

test("distingue homônimos, irmãos do mesmo responsável, bebê, nome comprido e quem não tem CPF", async ({
  page,
  context,
}) => {
  await registerListPeople(context);
  await page.setViewportSize({ width: 1073, height: 818 });
  await open(page);
  const homonyms = row(page, HOMONYM);
  await expect(homonyms).toHaveCount(2);
  for (const birth of ["12/03/1958", "02/11/1987"]) {
    const one = homonyms.filter({ hasText: birth });
    await expect(one).toHaveCount(1);
    // Quem ouve a tela também distingue: o link é descrito pelo nascimento.
    await expect(one.getByRole("link")).toHaveAccessibleDescription(new RegExp(birth));
  }

  await expect(row(page, BABY)).toContainText("4 meses");
  await expect(row(page, BABY)).toContainText("Sem CPF");
  await expect(row(page, BABY)).toContainText("Menor ainda sem CPF");
  await expect(row(page, HOMONYM).first()).toContainText("Sem pendências");
  // O nome comprido aparece inteiro, sem reticências.
  const long = page.getByRole("link", { name: LONG_NAME, exact: true });
  expect(await long.evaluate((el) => el.scrollWidth <= el.parentElement!.clientWidth + 1)).toBe(true);

  // Pela mãe: ela primeiro, e cada filho com o próprio nascimento e por quem veio.
  await search(page).fill("Ana Família");
  await expect(total(page)).toHaveText("5 pacientes encontrados");
  const names = await rows(page).getByRole("link").allTextContents();
  expect(names).toEqual(["Ana Família Exemplo", BABY, SIBLING, "Clara Família Exemplo", "Davi Família Exemplo"]);
  for (const child of [BABY, SIBLING])
    await expect(row(page, child)).toContainText("Encontrado pelo responsável: Ana Família Exemplo (mãe)");
  await expect(row(page, SIBLING)).toContainText("3 anos");
  await expect(row(page, "Ana Família Exemplo")).not.toContainText("Encontrado pelo responsável");
});

test("busca por nome, CPF e telefone, com e sem pontuação, e nada disso fica no endereço nem guardado", async ({
  page,
  context,
}) => {
  await registerListPeople(context);
  const urls: string[] = [];
  const logs: string[] = [];
  page.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  page.on("console", (message) => logs.push(message.text()));
  await open(page);
  const cpf = generatedCpf(501);
  for (const term of ["antonio carlos", "ANTÔNIO CARLOS", cpf, C.formatCpf(cpf), "82980000501", "(82) 98000-0501"]) {
    await search(page).fill(term);
    await search(page).press("Enter");
    await expect(row(page, HOMONYM).filter({ hasText: "12/03/1958" })).toHaveCount(1);
    await expect(rows(page)).toHaveCount(term.toLowerCase().includes("carlos") ? 2 : 1);
    await settled(page);
    const kept = await page.evaluate(() =>
      JSON.stringify([document.title, location.href, history.state, { ...localStorage }, { ...sessionStorage }]),
    );
    expect(kept).not.toContain(term);
  }
  const everything = urls.concat(logs).join("\n");
  for (const secret of ["ntonio", "NTÔNIO", cpf, C.formatCpf(cpf), "82980000501", "98000-0501"])
    expect(everything).not.toContain(secret);
  await page.getByRole("button", { name: "Limpar busca" }).click();
  await expect(search(page)).toBeFocused();
  await expect(total(page)).toHaveText("67 pacientes");
});

test("unidade, situação, inicial e busca em sequência mantêm a lista e a contagem; Limpar volta ao padrão", async ({
  page,
  context,
}) => {
  await registerListPeople(context);
  await page.setViewportSize({ width: 1366, height: 768 });
  const asked: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/patients/directory")) asked.push(request.postDataJSON() as Record<string, unknown>);
  });
  await open(page);
  expect(asked).toHaveLength(1);
  const count = async () => Number((await total(page).textContent())!.replace(/\D/g, ""));
  await expect(page.getByRole("button", { name: "Limpar filtros" })).toHaveCount(0);

  await page.getByRole("button", { name: "Próxima página" }).click();
  await expect(page.getByText("51–67 de 67 pacientes")).toBeVisible();
  expect(params(page)).toMatchObject({ pagina: "2" });

  await page.getByLabel("Unidade do cadastro").selectOption({ label: "Ponta Verde" });
  await settled(page);
  expect(params(page)).toMatchObject({ pagina: "1" });
  await expect(rows(page).first()).toBeVisible();
  await page.getByLabel("Situação").selectOption("all");
  await settled(page);
  const all = await count();
  await expect(rows(page)).toHaveCount(Math.min(all, 50));

  await page.getByRole("button", { name: "Inicial · Todas" }).click();
  await page.getByRole("button", { name: "A", exact: true }).click();
  await expect(page.getByRole("button", { name: "Inicial · A" })).toBeVisible();
  await settled(page);
  const withA = await count();
  expect(withA).toBeLessThan(all);
  await expect(rows(page)).toHaveCount(withA);
  for (const name of await rows(page).getByRole("link").allTextContents())
    expect(C.normalizePersonName(name)).toMatch(/^a/);

  await search(page).fill("exemplo silva");
  await expect(total(page)).toHaveText("2 pacientes encontrados");
  await expect(rows(page)).toHaveCount(2);
  expect(asked.at(-1)).toMatchObject({ query: "exemplo silva", initial: "A", status: "all", page: 1, pageSize: 50 });
  // Cada mudança pediu a lista uma vez só.
  expect(asked).toHaveLength(6);

  await page.getByRole("button", { name: "Remover a inicial A" }).click();
  await expect(page.getByRole("button", { name: "Inicial · Todas" })).toBeVisible();
  await settled(page);
  await expect(rows(page)).toHaveCount(2);

  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(total(page)).toHaveText("67 pacientes");
  await expect(search(page)).toHaveValue("");
  await expect(page.getByLabel("Unidade do cadastro")).toHaveValue("");
  await expect(page.getByLabel("Situação")).toHaveValue("active");
  await expect(page.getByRole("button", { name: "Limpar filtros" })).toHaveCount(0);
  expect(params(page)).toEqual({ aba: "todos", pagina: "1", tamanho: "50", situacao: "active" });
});

test("ao mudar o filtro, a lista anterior sai na hora, e a resposta atrasada não volta por cima", async ({
  page,
  context,
}) => {
  await registerListPeople(context);
  await open(page);
  const held: Route[] = [];
  await page.route(DIRECTORY, async (route) => {
    const body = route.request().postDataJSON() as { initial?: string };
    if (body.initial === "B") held.push(route);
    else await route.continue();
  });
  const initial = page.getByRole("button", { name: /^Inicial · / });
  await initial.click();
  await page.getByRole("button", { name: "B", exact: true }).click();
  await expect.poll(() => held.length).toBe(1);
  // "Inicial · B" à vista: nem as linhas nem o total de antes.
  await expect(initial).toHaveText(/B/);
  await expect(rows(page)).toHaveCount(0);
  await expect(total(page)).toHaveText("Buscando…");

  await initial.click();
  await page.getByRole("button", { name: "C", exact: true }).click();
  await expect(rows(page).first()).toContainText(/^C/);
  await settled(page);
  const before = await rows(page).getByRole("link").allTextContents();
  await held[0]!.continue();
  await page.waitForResponse(DIRECTORY);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await rows(page).getByRole("link").allTextContents()).toEqual(before);
});

test("a falha de rede não parece falta de pacientes, e o que foi digitado fica", async ({ page, context }) => {
  await registerListPeople(context);
  await open(page);
  await page.route(DIRECTORY, (route) => route.abort());
  await search(page).fill("Beatriz Modelo");
  await expect(page.getByRole("heading", { name: "Não foi possível carregar a lista" })).toBeVisible();
  await expect(page.getByText(/Nenhum paciente/)).toHaveCount(0);
  await expect(total(page)).toHaveText("");
  await expect(rows(page)).toHaveCount(0);
  await expect(search(page)).toHaveValue("Beatriz Modelo");
  await accessible(page, "falha");
  await evidence(page, "depois-falha-1280");
  await page.unroute(DIRECTORY);
  await page.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(row(page, "Beatriz Modelo Exemplo")).toHaveCount(1);
});

test("termo incompleto não busca: avisa depois da pausa e acusa o erro no Enter", async ({ page }) => {
  await open(page);
  let asked = 0;
  page.on("request", (request) => void (asked += Number(request.url().endsWith("/patients/directory"))));
  await search(page).fill("an");
  await expect(page.getByRole("heading", { name: "Continue digitando" })).toBeVisible();
  await expect(search(page)).toHaveAttribute("aria-invalid", "false");
  await search(page).press("Enter");
  await expect(page.locator("main").getByRole("alert")).toHaveText(C.PATIENT_QUERY_HINT);
  await expect(search(page)).toHaveAttribute("aria-invalid", "true");
  expect(asked).toBe(0);
  await search(page).fill("ana");
  await expect(total(page)).toHaveText(/encontrados/);
  await expect(rows(page).first()).toContainText("Ana Família Exemplo");
  expect(asked).toBe(1);
});

for (const way of ["Voltar do navegador", "link Pacientes da ficha"])
  test(`da 2ª página à ficha e de volta, pelo ${way}: mesma busca, filtros, altura e paciente`, async ({
    page,
    context,
  }) => {
    await registerListPeople(context);
    await page.setViewportSize({ width: 1073, height: 818 });
    await open(page, "/pacientes?tamanho=25");
    await search(page).fill("exemplo");
    await expect(total(page)).toHaveText(/encontrados/);
    await page.getByRole("button", { name: "Próxima página" }).click();
    await expect(page.getByText("26–47 de 47 pacientes")).toBeVisible();
    await expect(rows(page)).toHaveCount(22);
    const link = rows(page).nth(17).getByRole("link");
    const name = (await link.textContent())!;
    const id = await rows(page).nth(17).getAttribute("data-patient");
    await link.scrollIntoViewIfNeeded();
    const y = await page.evaluate(() => scrollY);
    expect(y).toBeGreaterThan(200);
    const address = page.url();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/pacientes/${id}$`));
    await expect(page.getByRole("heading", { name, level: 2 }).or(page.getByText(name)).first()).toBeVisible();
    if (way.startsWith("Voltar")) await page.goBack();
    else
      await page
        .getByRole("navigation", { name: "Caminho de navegação" })
        .getByRole("link", { name: "Pacientes" })
        .click();
    await expect(page).toHaveURL(address);
    await expect(search(page)).toHaveValue("exemplo");
    await expect(rows(page)).toHaveCount(22);
    await expect(page.locator(`tr[data-patient="${id}"]`).getByRole("link")).toBeFocused();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
    expect(await inView(page.locator(`tr[data-patient="${id}"]`))).toBe(true);
    await settled(page);
    // O item do menu recomeça: sem busca, na primeira página.
    await page
      .getByRole("navigation", { name: "Navegação principal" })
      .getByRole("link", { name: "Pacientes", exact: true })
      .click();
    await expect(search(page)).toHaveValue("");
    await expect(total(page)).toHaveText("67 pacientes");
    expect(params(page)).toMatchObject({ pagina: "1", tamanho: "50" });
  });

test("só com o teclado: buscar, filtrar pela letra, abrir a ficha com Enter e usar o menu da linha", async ({
  page,
  context,
}) => {
  await registerListPeople(context);
  await page.setViewportSize({ width: 1366, height: 768 });
  await open(page);
  await search(page).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Unidade do cadastro")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Situação")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Inicial · Todas" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Filtrar pela inicial do nome" })).toBeVisible();
  await accessible(page, "letras abertas");
  await evidence(page, "depois-inicial-1366");
  await page.keyboard.press("d");
  await expect(page.getByRole("button", { name: "Inicial · D" })).toBeFocused();
  await expect(rows(page).first()).toContainText(/^D/);
  await settled(page);

  const first = rows(page).first();
  const name = (await first.getByRole("link").textContent())!;
  await first.getByRole("button", { name: /^Mais ações/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Abrir ficha" })).toBeFocused();
  await accessible(page, "menu da linha");
  await evidence(page, "depois-menu-1366");
  await page.keyboard.press("Escape");
  await expect(first.getByRole("button", { name: /^Mais ações/ })).toBeFocused();
  await first.getByRole("link").focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/pacientes\/[0-9a-f-]{36}$/);
  await expect(page.getByText(name).first()).toBeVisible();
  await page.goBack();
  await expect(rows(page).first().getByRole("link")).toBeFocused();
  // Uma linha lá embaixo recebe o foco sem ficar atrás do cabeçalho fixo.
  await page.getByRole("button", { name: "Remover a inicial D" }).click();
  await settled(page);
  await rows(page).nth(30).getByRole("link").focus();
  for (let i = 0; i < 24; i++) await page.keyboard.press("Shift+Tab");
  const head = await table(page).getByRole("columnheader").first().boundingBox();
  const focused = await page.evaluate(() => document.activeElement!.getBoundingClientRect().top);
  expect(focused).toBeGreaterThanOrEqual(head!.y + head!.height - 1);
});

test("o cabeçalho da tabela acompanha a rolagem; o menu da linha altera e inativa", async ({ page, context }) => {
  await registerListPeople(context);
  await page.setViewportSize({ width: 1073, height: 818 });
  await open(page);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(500);
  await expect(page.getByRole("columnheader", { name: "Nascimento" })).toBeInViewport({ ratio: 1 });
  await evidence(page, "depois-rolagem-1073");

  await search(page).fill("Fábio Teste");
  const person = row(page, "Fábio Teste Exemplo");
  await expect(person).toHaveCount(1);
  await settled(page);
  await person.getByRole("button", { name: /^Mais ações/ }).click();
  await page.getByRole("menuitem", { name: "Inativar cadastro" }).click();
  const dialog = page.getByRole("dialog", { name: "Inativar cadastro" });
  await expect(dialog).toContainText("Fábio Teste Exemplo");
  await dialog.getByRole("button", { name: /Confirmar|Inativar/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Nenhum paciente encontrado" })).toBeVisible();
  await page.getByRole("button", { name: "Procurar também nos inativos" }).click();
  await expect(person).toContainText("Inativo");
  await person.getByRole("button", { name: /^Mais ações/ }).click();
  await expect(page.getByRole("menuitem", { name: "Alterar cadastro" })).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("menu")).toContainText("Reative na ficha");
});

test("pendências: a quantidade abre os detalhes sem sair da lista", async ({ page }) => {
  await open(page);
  const several = page.getByRole("button", { name: /pendências de .+: ver quais/ }).first();
  await several.click();
  const details = page.getByRole("dialog", { name: "Pendências do cadastro" });
  await expect(details.getByRole("listitem").first()).toBeVisible();
  await accessible(page, "pendências");
  await page.keyboard.press("Escape");
  await expect(several).toBeFocused();
});

test("no celular: painel de filtros com a quantidade de ativos, cartões e toque confortável", async ({
  page,
  context,
}) => {
  await registerListPeople(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.getByRole("button", { name: "Filtros", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Filtros" });
  await sheet.getByLabel("Situação").selectOption("all");
  await sheet.getByRole("button", { name: "A", exact: true }).click();
  await expect(sheet.getByRole("button", { name: /^Ver \d+ pacientes$/ })).toBeVisible();
  await accessible(page, "painel de filtros");
  await evidence(page, "depois-filtros-390");
  await sheet.getByRole("button", { name: /^Ver \d+ pacientes$/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: "Filtros, 2 ativos" })).toBeVisible();
  const small = await page.locator("main").evaluate((main) =>
    [...main.querySelectorAll("button, input, select, header a")]
      .map((el) => [el.textContent || el.getAttribute("aria-label"), el.getBoundingClientRect()] as const)
      .filter(([, box]) => box.width > 0 && (box.height < 36 || box.width < 36))
      .map(([name]) => name),
  );
  expect(small).toEqual([]);
  await fits(page, "celular com filtros");
  // O toque em qualquer ponto do cartão abre a ficha.
  const card = row(page, LONG_NAME);
  await card.scrollIntoViewIfNeeded();
  const box = (await card.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 8);
  await expect(page).toHaveURL(/\/pacientes\/[0-9a-f-]{36}$/);
  await page.goBack();
  await expect(card.getByRole("link")).toBeFocused();
});

test("Novo cadastro, busca avançada e os endereços antigos continuam", async ({ page }) => {
  await open(page, "/pacientes?aba=todos&pagina=1&tamanho=25&situacao=inactive");
  await expect(page.getByLabel("Situação")).toHaveValue("inactive");
  await expect(page.getByLabel("Por página")).toHaveValue("25");
  await page.getByRole("link", { name: "Busca avançada" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Busca avançada" })).toBeVisible();
  await page.getByRole("button", { name: "Documento estrangeiro" }).click();
  await expect(page.getByLabel("Número do documento")).toBeVisible();
  await accessible(page, "busca avançada");
  await evidence(page, "depois-busca-avancada-1280");
  await page.getByRole("link", { name: "Voltar para a lista" }).click();
  await expect(page.getByLabel("Situação")).toHaveValue("inactive");
  await page.goto("/pacientes?aba=buscar");
  await expect(page.getByLabel("Buscar pessoa")).toBeVisible();
  await page.goto("/pacientes");
  await page.getByRole("link", { name: "Novo cadastro" }).click();
  await expect(page).toHaveURL(/\/pacientes\/novo$/);
});

test("a recepção começa pelos últimos abertos e recebe a lista com a busca", async ({ page, context }) => {
  await signIn(context, "recepcao");
  const asked: unknown[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/patients/directory")) asked.push(request.postDataJSON());
  });
  await open(page);
  expect(asked).toEqual([]);
  await expect(page.getByRole("navigation", { name: "Paginação da tabela" })).toHaveCount(0);
  await search(page).fill("clara");
  await expect(row(page, "Clara Família Exemplo")).toHaveCount(1);
  await row(page, "Clara Família Exemplo").getByRole("link").click();
  await expect(page).toHaveURL(/\/pacientes\/[0-9a-f-]{36}$/);
  await page.goBack();
  await expect(search(page)).toHaveValue("clara");
  await page.getByRole("button", { name: "Limpar busca" }).click();
  await expect(page.getByRole("heading", { name: "Últimos cadastros abertos" })).toBeVisible();
  await expect(row(page, "Clara Família Exemplo")).toHaveCount(1);
  await accessible(page, "recepção");
});
