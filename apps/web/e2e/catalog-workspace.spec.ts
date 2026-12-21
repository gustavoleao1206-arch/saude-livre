// Catálogo de vacinas novo (ADR-0060, T-0097): testes T01 a T11 da especificação, na tela, com a API fictícia e dados
// sintéticos. As mesmas regras na API real ficam em apps/api/test (catalog-workspace, catalog-integrity e isolamento).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { CatalogIndicators, CatalogVaccinePage } from "@sl/contracts";
import { NEW_CATALOG, openClassicCatalog } from "./support/catalog";
import { PRODUCTION_BUILD, useProfile as signIn } from "./support/env";

test.skip(!NEW_CATALOG, "Ligar o catálogo novo nas unidades de demonstração (CATALOG_WORKSPACE_UNITS=*)");
test.use({ reducedMotion: "reduce" });

type Profile = Parameters<typeof signIn>[1];
interface Demo {
  pneumo20: string;
  meningoB: string;
  mab: string;
  zoster: string;
  chikungunya: string;
  typhoid: string;
}
const headers = { "content-type": "application/json", "x-sl-requested-with": "fetch" };
/** Uma chamada à API com a sessão da página: prova o que o servidor responde, fora da tela. */
const call = <T>(page: Page, path: string, method = "GET", body?: unknown) =>
  page.evaluate(
    async ([url, verb, data, head]) => {
      const response = await fetch(url, { method: verb, headers: head, body: data });
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    },
    [`/api/v1${path}`, method, body === undefined ? undefined : JSON.stringify(body), headers] as const,
  ) as Promise<{ status: number; body: T }>;

async function go(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator("[data-catalog-workspace]")).toBeVisible();
  await ready(page);
}
async function ready(page: Page) {
  await expect(page.getByRole("status", { name: /^Carregando/ })).toHaveCount(0);
  await expect(page.getByText("Consultando…")).toHaveCount(0);
}
/** Abre o catálogo no perfil, com a massa maior (28 vacinas a mais que a semente). */
async function start(page: Page, profile: Profile = "admin", path = "/catalogo"): Promise<Demo> {
  await signIn(page.context(), profile);
  await go(page, "/catalogo");
  const { body } = await call<Demo>(page, "/e2e/catalog-demo", "POST", {});
  await go(page, path);
  return body;
}
async function unitOf(page: Page) {
  const { body } = await call<{ activeUnitId: string; units: { id: string; name: string }[] }>(page, "/me");
  return { active: body.activeUnitId, other: body.units.find((u) => u.id !== body.activeUnitId)!, units: body.units };
}
const rows = (page: Page) => page.locator("[data-catalog-row]");
const names = (page: Page) => page.locator("[data-catalog-open]").allTextContents();
const total = async (page: Page) =>
  Number(/^([\d.]+) /.exec((await page.locator("[data-catalog-count]").textContent()) ?? "")?.[1]?.replace(".", ""));
const search = (page: Page) => page.getByRole("searchbox", { name: "Buscar no catálogo" });
async function find(page: Page, text: string) {
  await search(page).fill(text);
  await expect.poll(() => new URL(page.url()).searchParams.get("busca") ?? "").toBe(text.trim());
  await expect(page.locator(".opacity-60")).toHaveCount(0);
  await ready(page);
}
async function shot(page: Page, name: string) {
  if (!process.env.CCA_EVIDENCE) return;
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    // O selo do servidor de desenvolvimento não faz parte da tela.
    document.querySelector("nextjs-portal")?.remove();
    return document.fonts.ready.then(() => true);
  });
  await page.screenshot({ path: `${process.env.CCA_EVIDENCE}/${name}.png`, animations: "disabled" });
}
/** Sem rolagem lateral da página e sem violação de acessibilidade. */
async function check(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(async () => {
    const found = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(found.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary])])).toEqual(
      [],
    );
  }).toPass({ intervals: [250, 500, 1000], timeout: 10_000 });
}
/** As gravações que a página mandou, para provar que consulta não grava e que clique duplo não duplica. */
function writes(page: Page) {
  const list: { method: string; path: string; body: string | null }[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== "GET" && pathname.startsWith("/api/v1/") && !pathname.includes("/e2e/"))
      list.push({ method: request.method(), path: pathname.replace("/api/v1", ""), body: request.postData() });
  });
  return list;
}
const sheet = (page: Page, name: string | RegExp): Locator => page.getByRole("dialog", { name });

test.describe("T01 · paridade", () => {
  test("cadastra, edita, desativa e reativa vacina e apresentação", async ({ page }) => {
    const sent = writes(page);
    await start(page);
    sent.length = 0;
    await page.getByRole("button", { name: "Nova vacina" }).click();
    let form = page.getByRole("dialog", { name: "Nova vacina" });
    await form.getByLabel("Nome da vacina *").fill("Vacina sintética do catálogo novo");
    await form.getByLabel("Sigla", { exact: true }).fill("VSCN");
    await form.getByLabel("Tipo de imunizante").selectOption("monoclonal_antibody");
    // T08: o clique duplo grava uma vez só.
    await form.getByRole("button", { name: "Cadastrar vacina" }).dblclick();
    await expect(page.getByText("Vacina cadastrada.")).toBeVisible();
    expect(sent.filter((w) => w.method === "POST" && w.path === "/vaccines")).toHaveLength(1);

    const card = sheet(page, "Vacina sintética do catálogo novo");
    await expect(card.getByText("Nenhuma apresentação cadastrada").first()).toBeVisible();
    await card.getByRole("button", { name: /^Cadastrar apresentação/ }).click();
    form = page.getByRole("dialog", { name: "Nova apresentação" });
    await expect(form.getByLabel("Vacina *")).toHaveValue(/[0-9a-f-]{36}/);
    await form.getByLabel("Nome comercial *").fill("Marca sintética nova");
    await form.getByLabel("Fabricante *", { exact: true }).fill("Laboratório Exemplo Z");
    await form.getByLabel("Registro ANVISA *").fill("1234567890123");
    await form.getByLabel("Doses por frasco *").fill("10");
    await form.getByRole("button", { name: "Cadastrar apresentação" }).click();
    await expect(form.getByLabel("Validade depois de aberto (horas)")).toHaveAttribute("aria-invalid", "true");
    await form.getByLabel("Validade depois de aberto (horas)").fill("6");
    await form.getByRole("button", { name: "Cadastrar apresentação" }).click();
    await expect(page.getByText("Apresentação cadastrada.")).toBeVisible();
    await expect(card.getByRole("tabpanel")).toContainText("Marca sintética nova");

    await card.getByRole("button", { name: "Ações: Vacina sintética do catálogo novo", exact: true }).click();
    await page.getByRole("menuitem", { name: "Excluir" }).click();
    const confirm = page.getByRole("dialog", { name: "Excluir esta vacina?" });
    await expect(confirm).toContainText("Você pode reativá-lo depois.");
    await confirm.getByRole("button", { name: /^(Excluir|Desativar|Confirmar)/ }).click();
    await expect(page.getByText("Vacina desativada.")).toBeVisible();
    await expect(card.getByText("Desativada").first()).toBeVisible();
    await card.getByRole("button", { name: "Reativar" }).first().click();
    await page.getByRole("dialog", { name: "Reativar vacina" }).getByRole("button", { name: "Reativar" }).click();
    await expect(page.getByText("Cadastro reativado.")).toBeVisible();
    // T02: nada é apagado. Desativar e reativar são duas situações do mesmo cadastro.
    expect(sent.some((w) => w.method === "DELETE")).toBe(false);
  });

  test("os links antigos abrem a mesma área e a aba de insumos continua inteira", async ({ page }) => {
    await start(page);
    await go(page, "/catalogo?aba=apresentacoes");
    await expect(page.getByRole("button", { name: "Nova apresentação" })).toBeVisible();
    await expect(page.locator("[data-catalog-count]")).toContainText("apresentações");
    await go(page, "/catalogo?aba=insumos");
    await page.getByRole("button", { name: "Novo insumo" }).click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Nome do insumo", { exact: true }).fill("Curativo sintético");
    await form.getByLabel("Categoria", { exact: true }).selectOption("application");
    await form.getByLabel("Unidade de controle", { exact: true }).selectOption("pack");
    await form.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText("Insumo salvo com sucesso.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Curativo sintético" })).toBeVisible();
  });
});

test("T02 · mudar só o nome manda só o nome, e vínculos, códigos e histórico ficam", async ({ page }) => {
  const sent = writes(page);
  const ids = await start(page);
  const before = (await call<Record<string, unknown>>(page, `/vaccines/${ids.meningoB}`)).body;
  const products = (await call<{ items: { id: string }[] }>(page, `/vaccine-products?vaccineId=${ids.meningoB}`)).body;
  await go(page, `/catalogo?ficha=${ids.meningoB}`);
  await sheet(page, "Meningocócica B")
    .getByRole("button", { name: /^Editar vacina/ })
    .click();
  const form = page.getByRole("dialog", { name: "Editar vacina" });
  await form.getByLabel("Nome da vacina *").fill("Meningocócica B recombinante");
  sent.length = 0;
  await form.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(page.getByText("Vacina atualizada.")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]!.body!)).toEqual({ name: "Meningocócica B recombinante", version: before.version });
  const after = (await call<Record<string, unknown>>(page, `/vaccines/${ids.meningoB}`)).body;
  const changed = ["name", "version", "updatedAt"];
  const rest = (v: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(v).filter(([k]) => !changed.includes(k)));
  expect(rest(after)).toEqual(rest(before));
  expect(
    (await call<{ items: { id: string }[] }>(page, `/vaccine-products?vaccineId=${ids.meningoB}`)).body.items.map(
      (p) => p.id,
    ),
  ).toEqual(products.items.map((p) => p.id));
  await page.getByRole("tab", { name: "Histórico" }).click();
  await expect(page.getByRole("tabpanel")).toContainText("Meningocócica B recombinante");
});

test("T02 · duas pessoas na mesma vacina: a segunda é avisada e não apaga a primeira", async ({ page }) => {
  const ids = await start(page);
  await go(page, `/catalogo?ficha=${ids.zoster}`);
  await sheet(page, /Herpes/)
    .getByRole("button", { name: /^Editar vacina/ })
    .click();
  const form = page.getByRole("dialog", { name: "Editar vacina" });
  await expect(form.getByLabel("Nome da vacina *")).toHaveValue("Herpes-zóster recombinante");
  await call(page, `/vaccines/${ids.zoster}`, "PATCH", { version: 1, abbreviation: "VZR2" });
  await form.getByLabel("Nome da vacina *").fill("Outro nome");
  await form.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(form.getByRole("alert").first()).toBeVisible();
  const now = (await call<{ name: string; abbreviation: string }>(page, `/vaccines/${ids.zoster}`)).body;
  expect([now.name, now.abbreviation]).toEqual(["Herpes-zóster recombinante", "VZR2"]);
});

test("T03 · busca em todo o catálogo, paginação, filtros e retorno da ficha", async ({ page }) => {
  await start(page);
  const all = await total(page);
  expect(all).toBeGreaterThan(30);
  await expect(rows(page)).toHaveCount(30);
  expect(await names(page)).not.toContain("Vírus sincicial respiratório gestante");
  // O item da última página aparece na busca sem carregar mais.
  for (const [text, expected] of [
    ["sincicial", "Vírus sincicial respiratório gestante"],
    ["gripe", "Influenza trivalente"],
    ["Pneumo 20", "Pneumocócica conjugada 20-valente"],
    ["VPC-20", "Pneumocócica conjugada 20-valente"],
    ["dengue", "Dengue tetravalente"],
    ["Qdenga", "Dengue tetravalente"],
    ["hexa", "Hexavalente acelular"],
    ["meningo B", "Meningocócica B"],
    ["HERPES ZOSTER", "Herpes-zóster recombinante"],
    ["Laboratório Exemplo C", "Dengue tetravalente"],
  ] as const) {
    await find(page, text);
    expect(await names(page), text).toContain(expected);
  }
  await find(page, "dtpa");
  expect(await names(page)).toEqual(
    expect.arrayContaining(["Tríplice bacteriana acelular do adulto", "Tríplice bacteriana acelular infantil"]),
  );
  await expect(page.getByText(/Há siglas que só mudam na letra maiúscula/)).toBeVisible();
  // Troca rápida de termo: vale a última, mesmo que a primeira responda depois.
  await page.route("**/api/v1/catalog/vaccines?**q=raiva**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 900));
    await route.continue();
  });
  await search(page).fill("raiva");
  await page.waitForTimeout(350);
  await find(page, "varicela");
  await page.waitForTimeout(900);
  expect(await names(page)).not.toContain("Raiva");
  expect(await names(page)).toContain("Varicela");
  await find(page, "nada parecido com isto");
  await expect(page.getByText("Nada encontrado com esta busca")).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(search(page)).toHaveValue("");
  await expect.poll(() => total(page)).toBe(all);
  // Filtros que se combinam e aparecem no endereço.
  await page.getByRole("button", { name: "Sem preço", exact: true }).click();
  await page.getByRole("button", { name: "Com apresentação", exact: true }).click();
  await ready(page);
  await expect(page).toHaveURL(/preco=sem/);
  await expect(page).toHaveURL(/apresentacao=ativa/);
  await expect.poll(() => names(page)).toEqual(expect.arrayContaining(["Febre tifoide", "Meningocócica C conjugada"]));
  expect(await names(page)).not.toContain("Chikungunya");
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect.poll(() => total(page)).toBe(all);
  // Carrega o resto, abre a última e volta ao mesmo lugar.
  await page.getByRole("button", { name: "Carregar mais" }).click();
  await expect(rows(page)).toHaveCount(all);
  await rows(page).last().scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => window.scrollY);
  await rows(page)
    .last()
    .getByRole("button", { name: /^Abrir a ficha/ })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(rows(page)).toHaveCount(all);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - top)).toBeLessThan(80);
});

test("T04 · cada indicador é o tamanho da lista que ele abre", async ({ page }) => {
  await start(page);
  const { active } = await unitOf(page);
  const { body } = await call<CatalogIndicators>(page, `/catalog/indicators?unitId=${active}`);
  const cards = page.getByRole("region", { name: "Indicadores do catálogo" });
  for (const [label, value] of [
    ["Vacinas cadastradas", body.registered.total],
    ["Com estoque disponível", body.inStock],
    ["Sem apresentação ativa", body.withoutActivePresentation.total],
    ["Pendências de integração", body.integration.total],
    ["Sem preço definido", body.withoutPrice],
    ["Cadastros incompletos", body.incomplete.total],
  ] as const) {
    const card = cards.getByRole("button", { name: new RegExp(label) });
    await expect(card).toContainText(String(value));
    await card.click();
    await expect(card).toHaveAttribute("aria-pressed", "true");
    await ready(page);
    await expect.poll(() => total(page), label).toBe(value);
    // Cada vacina uma vez só, mesmo com várias apresentações.
    const ids = await page
      .locator("[data-catalog-open]")
      .evaluateAll((list) => list.map((e) => e.getAttribute("data-catalog-open")));
    expect(new Set(ids).size).toBe(ids.length);
  }
});

test("T04 e T10 · sem cadastro, zero, fonte fora do ar e acesso restrito são quatro textos", async ({ page }) => {
  const ids = await start(page);
  await find(page, "chikungunya");
  await expect(rows(page).first()).toContainText("Nenhuma apresentação cadastrada");
  await find(page, "dupla adulto");
  await expect(rows(page).first()).toContainText("Sem doses livres");
  await find(page, "tifoide");
  await expect(rows(page).first()).toContainText("Sem preço definido");

  // O preço deixa de responder: o resto do catálogo continua, e nada vira zero.
  let failing = true;
  await page.route(/\/api\/v1\/catalog\/(vaccines|indicators)\?/, async (route) => {
    const response = await route.fetch();
    if (!failing) return route.fulfill({ response });
    const json = (await response.json()) as CatalogVaccinePage & CatalogIndicators;
    json.sources.prices = "unavailable";
    if (json.items) json.items.forEach((i) => (i.price = { ...i.price, state: "unavailable", amount: null }));
    else json.withoutPrice = null;
    if (new URL(route.request().url()).searchParams.get("price")) {
      Object.assign(json, { items: [], total: null, nextCursor: null, blockedBy: ["prices"] });
    }
    return route.fulfill({ response, json });
  });
  await go(page, "/catalogo?busca=meningo");
  await expect(page.getByText(/Dados indisponíveis agora: Preços/)).toBeVisible();
  await expect(rows(page).first()).toContainText(/\d+ doses/);
  await expect(page.getByRole("region", { name: "Indicadores do catálogo" })).toContainText("Dados indisponíveis");
  await shot(page, "falha-parcial-1366-claro");
  await check(page);
  await go(page, "/catalogo?preco=sem");
  await expect(page.getByText("Não foi possível aplicar este filtro agora")).toBeVisible();
  await expect(page.locator("[data-catalog-count]")).toHaveText("Total indisponível");
  failing = false;
  await page.getByRole("button", { name: "Tentar de novo" }).last().click();
  await expect.poll(() => total(page)).toBeGreaterThan(0);
  await page.unroute(/\/api\/v1\/catalog\/(vaccines|indicators)\?/);

  // Quem não vê preço lê "restrito", não recebe o filtro, e a API não manda o valor.
  await signIn(page.context(), "aplicador");
  await go(page, "/catalogo?busca=meningo");
  await expect(rows(page).first()).toContainText(/Acesso restrito/i);
  await expect(page.getByRole("button", { name: "Sem preço", exact: true })).toHaveCount(0);
  const { active } = await unitOf(page);
  const { body } = await call<CatalogVaccinePage>(page, `/catalog/vaccines?unitId=${active}&mode=attendance&q=meningo`);
  expect(body.sources.prices).toBe("restricted");
  expect(JSON.stringify(body)).not.toContain("720.00");
  await go(page, "/catalogo?preco=sem");
  await expect(page.getByText("Seu acesso não inclui este filtro")).toBeVisible();

  // A consulta toda falha: aviso e nova tentativa, sem lista vazia falsa.
  let down = true;
  await page.route("**/api/v1/catalog/vaccines?**", (route) =>
    down
      ? route.fulfill({ status: 503, json: { code: "service.unavailable", title: "x", status: 503 } })
      : route.continue(),
  );
  await page.goto(`/catalogo?busca=${encodeURIComponent("pneumo 20")}`);
  await expect(page.getByRole("alert").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Nada encontrado com esta busca")).toHaveCount(0);
  down = false;
  await page
    .getByRole("main")
    .getByRole("button", { name: /Recarregar|Tentar/ })
    .first()
    .click();
  await expect(rows(page)).toHaveCount(1);
  expect(ids.pneumo20).toBeTruthy();
});

test("T05 · cada unidade com o seu preço e o seu saldo, e o atalho não atravessa unidades", async ({ page }) => {
  const ids = await start(page);
  const { active, other } = await unitOf(page);
  await find(page, "meningo B");
  const row = rows(page).filter({ hasText: "Meningocócica B" });
  await expect(row).toContainText("R$ 720,00");
  await expect(row).toContainText("33 doses");
  await expect(row).toContainText(`Também em ${other.name} (16)`);
  await go(page, `/catalogo?unidade=${other.id}&ficha=${ids.meningoB}&secao=comercial`);
  const card = sheet(page, "Meningocócica B");
  await expect(card).toContainText(other.name);
  await expect(card).toContainText("R$ 765,00");
  await page.getByRole("tab", { name: "Estoque" }).click();
  await expect(card.getByRole("region", { name: other.name })).toContainText("16");
  await expect(card).toContainText("Tudo em doses, e não em frascos ou caixas");
  // O atalho leva a unidade da consulta; a venda da unidade ativa avisa e não preenche nada.
  const sale = `/vendas/nova?vacina=${ids.meningoB}&unidade=${other.id}&de=catalogo`;
  await page.goto(sale);
  await expect(page.getByText(`Este atalho é de ${other.name}. Nada foi preenchido`, { exact: false })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("R$ 765,00");
  await page.goto(`/agendamentos/novo?vacina=${ids.meningoB}&unidade=${other.id}&de=catalogo`);
  await expect(page.getByText(`Este atalho é de ${other.name}. Nada foi preenchido`, { exact: false })).toBeVisible();
  // O botão da própria aba Comercial: o preço da outra unidade nunca abre como se fosse o desta.
  await go(page, `/catalogo?ficha=${ids.meningoB}&secao=comercial`);
  await card.getByRole("link", { name: `Atualizar o preço em ${other.name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/vendas/precos\\?.*unidade=${other.id}`));
  await expect(page.getByText(`Este atalho é de ${other.name}. Nada foi preenchido`, { exact: false })).toBeVisible();
  // Com a tabela de preços já na tela, nenhuma janela de preço se abriu.
  await expect(page.getByRole("button", { name: "Novo preço de Meningocócica B" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(active).not.toBe(other.id);
});

test.describe("T06 · perfis e privacidade", () => {
  test("Recepção consulta, vende e agenda; custo, auditoria e rascunho clínico não saem da API", async ({ page }) => {
    const ids = await start(page);
    const draft = await call<{ id: string; version: number }>(
      page,
      `/catalog/vaccines/${ids.meningoB}/clinical-sheets`,
      "POST",
      {
        productId: null,
        content: { indications: "TEXTO SINTÉTICO EM RASCUNHO" },
        source: { title: "Documento sintético de teste", date: "2026-01-10" },
      },
    );
    // A criação pede a chave de idempotência: sem ela, a API recusa.
    expect(draft.status).toBe(400);
    await go(page, `/catalogo?ficha=${ids.meningoB}&secao=clinica`);
    await page.getByRole("button", { name: "Escrever ficha" }).click();
    const form = page.getByRole("dialog", { name: /ficha clínica/i });
    await form.getByLabel(/^Indicações/).fill("TEXTO SINTÉTICO EM RASCUNHO");
    await form
      .getByLabel(/^Documento|^Fonte/)
      .first()
      .fill("Documento sintético de teste");
    await form.getByRole("button", { name: /^Salvar/ }).click();
    await expect(page.getByText("TEXTO SINTÉTICO EM RASCUNHO")).toBeVisible();

    await signIn(page.context(), "recepcao");
    await go(page, `/catalogo?ficha=${ids.meningoB}&secao=historico`);
    // Sem Gestão, sem as abas de integração e histórico, e um link para elas cai na ficha geral.
    await expect(page.getByRole("radiogroup", { name: "Modo" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Geral" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: "Histórico" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Integrações" })).toHaveCount(0);
    await page.getByRole("tab", { name: "Clínica" }).click();
    await expect(page.getByText("Informação clínica ainda não publicada")).toBeVisible();
    await page.getByRole("tab", { name: "Comercial" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("R$ 720,00");
    await expect(page.getByRole("tabpanel")).not.toContainText(/custo|margem/i);
    const { active } = await unitOf(page);
    const at = `unitId=${active}`;
    for (const [path, status] of [
      [`/catalog/vaccines?${at}&mode=management`, 403],
      [`/catalog/indicators?${at}`, 403],
      [`/catalog/vaccines/${ids.meningoB}?${at}&mode=management`, 403],
      [`/catalog/vaccines/${ids.meningoB}/commercial?${at}&mode=management`, 403],
      [`/catalog/vaccines/${ids.meningoB}/integrations?${at}&mode=management`, 403],
      [`/catalog/vaccines/${ids.meningoB}/history`, 403],
      [`/catalog/vaccines/${ids.meningoB}/clinical?${at}&mode=attendance`, 200],
      [`/catalog/vaccines/${ids.meningoB}/commercial?${at}&mode=attendance`, 200],
    ] as const) {
      const response = await call<unknown>(page, path);
      expect(response.status, path).toBe(status);
      expect(JSON.stringify(response.body), path).not.toMatch(/RASCUNHO|"(average|unit)Cost|"margin"/);
    }
    expect((await call(page, `/vaccines/${ids.meningoB}`, "PATCH", { version: 1, name: "X Y" })).status).toBe(403);
  });

  test("alternar Gestão e Atendimento tira da tela e da resposta o que é da Gestão", async ({ page }) => {
    const ids = await start(page);
    await go(page, `/catalogo?ficha=${ids.meningoB}&secao=comercial`);
    await expect(page.getByRole("tabpanel")).toContainText("Custo médio por dose");
    await page.keyboard.press("Escape");
    const bodies: string[] = [];
    page.on("response", async (response) => {
      if (response.url().includes("/api/v1/catalog/")) bodies.push(await response.text().catch(() => ""));
    });
    await page.getByRole("radio", { name: "Atendimento", exact: true }).click();
    await expect(page.locator('[data-mode="attendance"]')).toBeVisible();
    await ready(page);
    await expect(page.getByRole("region", { name: "Indicadores do catálogo" })).toHaveCount(0);
    await page.getByRole("button", { name: "Meningocócica B", exact: true }).click();
    await page.getByRole("tab", { name: "Comercial" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("R$ 720,00");
    await expect(page.getByRole("tabpanel")).not.toContainText(/custo|margem/i);
    await expect(page.getByRole("tab", { name: "Histórico" })).toHaveCount(0);
    expect(bodies.length).toBeGreaterThan(1);
    expect(bodies.join()).not.toMatch(/"cost":\{|"management":\{|"margin"/);
  });

  test("Gerente de uma unidade não consulta outra, nem pelo endereço nem pela API", async ({ page }) => {
    await start(page);
    const { other } = await unitOf(page);
    await signIn(page.context(), "gerente");
    await go(page, `/catalogo?unidade=${other.id}`);
    await expect(page).not.toHaveURL(/unidade=/);
    await expect(page.locator("[data-catalog-workspace] header")).not.toContainText(other.name);
    expect((await call(page, `/catalog/vaccines?unitId=${other.id}`)).status).toBeGreaterThanOrEqual(400);
    await expect(page.getByRole("button", { name: "Nova vacina" })).toHaveCount(0);
  });

  test("a ficha clínica só aparece no Atendimento depois de publicada, com fonte e responsável", async ({ page }) => {
    const ids = await start(page);
    await go(page, `/catalogo?ficha=${ids.mab}&secao=clinica`);
    await page.getByRole("button", { name: "Escrever ficha" }).click();
    const form = page.getByRole("dialog", { name: /ficha clínica/i });
    await form.getByLabel(/^Indicações/).fill("Conteúdo sintético para teste da revisão");
    await form
      .getByLabel(/^Documento|^Fonte/)
      .first()
      .fill("Documento sintético de teste");
    await form.getByRole("button", { name: /^Salvar/ }).click();
    // Sem a data da fonte, a ficha não segue para revisão.
    await page.getByRole("tabpanel").getByRole("button", { name: "Enviar para revisão" }).click();
    const submit = page.getByRole("dialog", { name: "Enviar para revisão" });
    await submit.getByRole("button", { name: "Enviar para revisão" }).click();
    await expect(submit.getByRole("alert")).toContainText("data da fonte");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Editar rascunho" }).click();
    await page
      .getByRole("dialog", { name: /ficha clínica/i })
      .getByLabel("Data da fonte")
      .fill("2026-01-10");
    await page
      .getByRole("dialog", { name: /ficha clínica/i })
      .getByRole("button", { name: /^Salvar/ })
      .click();
    await expect(page.getByRole("tabpanel")).toContainText("de 10/01/2026");
    const body = page.getByRole("tabpanel");
    await body.getByRole("button", { name: "Enviar para revisão" }).click();
    await page
      .getByRole("dialog", { name: "Enviar para revisão" })
      .getByRole("button", { name: "Enviar para revisão" })
      .click();
    await expect(page.getByText("Ficha enviada para revisão.")).toBeVisible();
    await body.getByRole("button", { name: "Publicar" }).click();
    const publish = page.getByRole("dialog", { name: "Publicar a ficha clínica" });
    const confirm = publish.getByRole("checkbox");
    if (await confirm.count()) await confirm.check();
    await publish.getByRole("button", { name: "Publicar" }).click();
    await expect(page.getByText("Ficha clínica publicada.")).toBeVisible();
    await expect(body).toContainText("Publicada");
    await signIn(page.context(), "recepcao");
    await go(page, `/catalogo?ficha=${ids.mab}&secao=clinica`);
    await expect(body).toContainText("Conteúdo sintético para teste da revisão");
    await expect(body).toContainText("Documento sintético de teste");
    await expect(body).toContainText("COREN");
    await expect(body.getByRole("button", { name: "Nova revisão" })).toHaveCount(0);
  });
});

test("T07 · consultar, filtrar, comparar e abrir as abas não grava nem transmite", async ({ page }) => {
  const sent = writes(page);
  const ids = await start(page);
  sent.length = 0;
  await find(page, "pneumo");
  await page.getByRole("button", { name: "Limpar a busca" }).click();
  await go(page, `/catalogo?ficha=${ids.meningoB}`);
  for (const name of ["Clínica", "Estoque", "Comercial", "Integrações", "Histórico"]) {
    await page.getByRole("tab", { name }).click();
    await expect(page.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
    await ready(page);
  }
  await page.getByRole("tab", { name: "Integrações" }).click();
  await expect(page.getByRole("tabpanel")).toContainText("Código preenchido não prova envio aceito");
  await expect(page.getByRole("tabpanel")).toContainText("Meningo B");
  await go(page, `/catalogo?itens=v.${ids.meningoB},v.${ids.pneumo20}&comparar=1`);
  await expect(page.getByRole("dialog", { name: "Comparação" })).toContainText("Serve para consulta");
  // Um cadastro sem código é pendência do cadastro, não erro de envio.
  await go(page, `/catalogo?ficha=${ids.typhoid}&secao=integracoes`);
  await expect(page.getByRole("tabpanel")).toContainText(/SI-PNI/);
  expect(sent).toEqual([]);
});

test.describe("T08 · atalhos", () => {
  const menu = async (page: Page, vaccine: string) => {
    await page.getByRole("button", { name: `Ações: ${vaccine}`, exact: true }).click();
    return page.getByRole("menu");
  };
  test("os oito atalhos abrem a tela oficial com a vacina certa, sem gravar, e voltam ao mesmo ponto", async ({
    page,
  }) => {
    const sent = writes(page);
    const ids = await start(page);
    const { active } = await unitOf(page);
    sent.length = 0;
    await find(page, "meningo B");
    const place = new URL(page.url()).search;
    const back = async () => {
      await page.getByRole("link", { name: "Voltar ao catálogo" }).click();
      await expect(page.locator("[data-catalog-workspace]")).toBeVisible();
      expect(new URL(page.url()).search).toBe(place);
      await ready(page);
    };
    let list = await menu(page, "Meningocócica B");
    for (const label of [
      "Editar vacina",
      "Realizar venda",
      "Agendar aplicação",
      "Consultar estoque",
      "Cadastrar apresentação",
      "Atualizar preços",
      "Incluir em pacote",
      "Consultar bula",
      "Verificar pendências do DataSUS",
    ])
      await expect(list.getByRole("menuitem", { name: label })).toBeVisible();

    await list.getByRole("menuitem", { name: "Realizar venda" }).click();
    await expect(page).toHaveURL(new RegExp(`/vendas/nova\\?vacina=${ids.meningoB}&unidade=${active}`));
    await expect(page.getByLabel("Vacina ou serviço").first()).toHaveValue(ids.meningoB);
    await back();

    list = await menu(page, "Meningocócica B");
    await list.getByRole("menuitem", { name: "Agendar aplicação" }).click();
    await expect(page.getByText("Escolha o paciente: a vacina do catálogo entra na lista de doses.")).toBeVisible();
    await back();

    list = await menu(page, "Meningocócica B");
    await list.getByRole("menuitem", { name: "Consultar estoque" }).click();
    await expect(page).toHaveURL(/\/estoque\/lotes\?vacina=/);
    await expect(page.getByRole("heading", { name: "Lotes e vencimentos" })).toBeVisible();
    await back();

    list = await menu(page, "Meningocócica B");
    await list.getByRole("menuitem", { name: "Atualizar preços" }).click();
    const price = page.getByRole("dialog", { name: "Novo preço" });
    await expect(price.getByLabel("Item", { exact: true })).toHaveValue(ids.meningoB);
    await price.getByLabel("Novo preço").fill("750,00");
    await expect(price.getByText(/Hoje em .+: R\$\s720,00/)).toContainText("R$ 750,00");
    await price
      .getByRole("button", { name: /Cancelar|Fechar/ })
      .first()
      .click();
    await back();

    list = await menu(page, "Meningocócica B");
    await list.getByRole("menuitem", { name: "Incluir em pacote" }).click();
    await expect(page.getByLabel("Vacina 1", { exact: true })).toHaveValue(ids.meningoB);
    await back();

    // Os três que ficam na própria ficha.
    list = await menu(page, "Meningocócica B");
    await list.getByRole("menuitem", { name: "Cadastrar apresentação" }).click();
    const form = page.getByRole("dialog", { name: "Nova apresentação" });
    await expect(form.getByLabel("Vacina *")).toHaveValue(ids.meningoB);
    await form.getByLabel("Nome comercial *").fill("Rascunho que não vai ser salvo");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Descartar alterações" }).click();
    await expect(form).toHaveCount(0);
    list = await menu(page, "Meningocócica B");
    await list.getByRole("menuitem", { name: "Consultar bula" }).click();
    await expect(page.getByRole("tab", { name: "Clínica" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("Bula ainda não vinculada.").first()).toBeVisible();
    await page.keyboard.press("Escape");
    list = await menu(page, "Meningocócica B");
    await list.getByRole("menuitem", { name: "Verificar pendências do DataSUS" }).click();
    await expect(page.getByRole("tab", { name: "Integrações" })).toHaveAttribute("aria-selected", "true");
    expect(sent).toEqual([]);
  });

  test("o atalho impedido diz o motivo, e a apresentação escolhida segue para o estoque", async ({ page }) => {
    const ids = await start(page);
    await find(page, "tifoide");
    const list = await menu(page, "Febre tifoide");
    const sale = list.getByRole("menuitem", { name: /Realizar venda/ });
    await expect(sale).toContainText("Falta o preço desta vacina na unidade");
    await expect(sale).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    // Na ficha já se sabe que a vacina não tem linha do cartão, e o pacote precisa dela.
    await go(page, `/catalogo?ficha=${ids.typhoid}`);
    await page.getByRole("button", { name: "Mais ações: Febre tifoide" }).click();
    await expect(page.getByRole("menuitem", { name: /Incluir em pacote/ })).toContainText("linha do cartão");
    await page.keyboard.press("Escape");
    await go(page, `/catalogo?ficha=${ids.meningoB}`);
    const card = sheet(page, "Meningocócica B");
    await card.getByRole("combobox", { name: "Apresentação" }).selectOption({ index: 2 });
    const product = new URL(page.url()).searchParams.get("item");
    expect(product).toBeTruthy();
    await card.getByRole("link", { name: /^Consultar estoque/ }).click();
    await expect(page).toHaveURL(new RegExp(`apresentacao=${product}`));
    await expect(page.getByText("Mostrando só os lotes da apresentação escolhida no catálogo.")).toBeVisible();
  });

  test("a venda começa com a vacina e o agendamento com a dose, depois de escolher a pessoa", async ({ page }) => {
    const ids = await start(page, "recepcao");
    const { active } = await unitOf(page);
    await find(page, "meningo B");
    await page.getByRole("link", { name: "Realizar venda: Meningocócica B" }).click();
    await expect(page.getByLabel("Vacina ou serviço").first()).toHaveValue(ids.meningoB);
    // Com uma apresentação escolhida, a tela de destino lembra que a venda é da vacina.
    await go(page, `/catalogo?ficha=${ids.meningoB}`);
    const card = sheet(page, "Meningocócica B");
    await card.getByRole("combobox", { name: "Apresentação" }).selectOption({ index: 1 });
    await card.getByRole("link", { name: /^Realizar venda/ }).click();
    await expect(page.getByText("A marca aplicada é a do lote usado no dia", { exact: false })).toBeVisible();
    await page.goto(`/agendamentos/novo?vacina=${ids.meningoB}&unidade=${active}&de=catalogo`);
    await page.getByRole("searchbox").or(page.getByRole("combobox")).first().waitFor();
    await expect(page.getByRole("link", { name: "Voltar ao catálogo" })).toBeVisible();
  });
});

test.describe("T09 · larguras, temas, teclado e toque", () => {
  for (const [width, height] of [
    [360, 780],
    [768, 1024],
    [1366, 768],
    [1920, 1080],
  ] as const)
    for (const theme of ["light", "dark"] as const)
      test(`${width} px ${theme}`, async ({ page }) => {
        test.setTimeout(150_000);
        const label = `${width}-${theme === "light" ? "claro" : "escuro"}`;
        await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
        await page.setViewportSize({ width, height });
        const ids = await start(page);
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        // No celular, o padrão são os cartões; a lista também precisa caber.
        if (width === 360) await go(page, "/catalogo?exibir=lista");
        await shot(page, `gestao-${label}`);
        await check(page);
        if (width === 1366) {
          // A meta de densidade: ao menos seis vacinas inteiras sem rolar.
          const whole = await rows(page).evaluateAll(
            (list, h) =>
              list.filter((e) => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom <= h).length,
            height,
          );
          expect(whole).toBeGreaterThanOrEqual(6);
        }
        await go(page, "/catalogo?exibir=cartoes");
        await shot(page, `gestao-cartoes-${label}`);
        await check(page);
        await go(page, "/catalogo?modo=atendimento");
        await shot(page, `atendimento-${label}`);
        await check(page);
        await go(page, `/catalogo?ficha=${ids.meningoB}`);
        await shot(page, `ficha-${label}`);
        await check(page);
        await page.getByRole("tab", { name: "Estoque" }).click();
        await ready(page);
        await shot(page, `ficha-estoque-${label}`);
        await check(page);
        await go(page, `/catalogo?itens=v.${ids.meningoB},v.${ids.pneumo20},v.${ids.mab}&comparar=1`);
        await expect(page.getByRole("table")).toBeVisible();
        await shot(page, `comparacao-${label}`);
        await check(page);
        await go(page, "/catalogo");
        await page
          .getByRole("button", { name: /Mais filtros|Filtros/ })
          .first()
          .click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await shot(page, `filtros-${label}`);
        await check(page);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Nova vacina" }).click();
        await shot(page, `nova-vacina-${label}`);
        await check(page);
      });

  test("só com o teclado: busca, ficha, abas, retorno do foco e comparação", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await start(page);
    await search(page).focus();
    await page.keyboard.type("meningo");
    await expect(rows(page)).toHaveCount(3);
    const title = page.getByRole("button", { name: "Meningocócica B", exact: true });
    await title.focus();
    await page.keyboard.press("Enter");
    await expect(sheet(page, "Meningocócica B")).toBeVisible();
    await page.getByRole("tab", { name: "Geral" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Clínica" })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(title).toBeFocused();
    for (const name of ["Meningocócica ACWY", "Meningocócica B"]) {
      await page.getByRole("checkbox", { name: `Comparar ${name}` }).focus();
      await page.keyboard.press("Space");
    }
    await page.getByRole("region", { name: "Itens para comparar" }).getByRole("button", { name: "Comparar" }).focus();
    await page.keyboard.press("Enter");
    const compare = page.getByRole("dialog", { name: "Comparação" });
    await expect(compare.getByRole("columnheader")).toHaveCount(3);
    const before = await compare.getByRole("row").count();
    await compare.getByRole("checkbox", { name: "Mostrar só o que é diferente" }).focus();
    await page.keyboard.press("Space");
    await expect.poll(() => compare.getByRole("row").count()).toBeLessThan(before);
    await page.keyboard.press("Escape");
    // A seleção e a busca continuam.
    await expect(page.getByText("2 itens marcados")).toBeVisible();
    await expect(search(page)).toHaveValue("meningo");
  });

  test("o foco nunca fica atrás da barra da busca nem da barra de comparação", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const ids = await start(page);
    await go(page, `/catalogo?exibir=lista&itens=v.${ids.meningoB},v.${ids.mab}`);
    const boxes = page.getByRole("checkbox", { name: /^Comparar / });
    const covered = () =>
      page.evaluate(() => {
        const r = document.activeElement!.getBoundingClientRect();
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return !top?.closest("[data-catalog-row]");
      });
    await boxes.first().focus();
    const hidden: string[] = [];
    // Para baixo e de volta para cima: três controles por linha.
    for (const key of ["Tab", "Shift+Tab"])
      for (let i = 0; i < 36; i++) {
        await page.keyboard.press(key);
        if (await covered()) hidden.push(`${key} ${i}`);
      }
    expect(hidden).toEqual([]);
  });

  test("ao rolar, a caixa de marcar e as ações passam por baixo da barra da busca", async ({ page }) => {
    // Pedido do proprietário de 21/12/2026: os quadrados de marcar apareciam por cima da barra presa e atrapalhavam a leitura.
    await start(page);
    for (const [width, height, layout] of [
      [1366, 768, "lista"],
      [1366, 768, "cartoes"],
      [360, 780, "lista"],
      [360, 780, "cartoes"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await go(page, `/catalogo?exibir=${layout}`);
      await expect(rows(page).first()).toBeVisible();
      const over = await page.evaluate(() => {
        // Onde termina a barra presa mais baixa (no celular, só a busca fica presa): o topo dela mais a altura.
        const bottom = Math.max(
          ...[...document.querySelectorAll<HTMLElement>("body *")]
            .map((e) => getComputedStyle(e))
            .filter((c) => c.position === "sticky" && c.top !== "auto")
            .map((c) => parseFloat(c.top) + parseFloat(c.height))
            .filter(Number.isFinite),
        );
        const first = document.querySelector("[data-catalog-row]")!.getBoundingClientRect().top;
        // Os primeiros 120 px da lista ficam atrás da barra.
        window.scrollBy({ top: first - bottom + 120, behavior: "instant" });
        const under = [...document.querySelectorAll<HTMLElement>("[data-catalog-row] :is(input, button)")]
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.width > 0 && r.top + r.height / 2 > 0 && r.top + r.height / 2 < bottom - 2);
        const shown = under.filter((r) =>
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("[data-catalog-row]"),
        );
        return { under: under.length, shown: shown.length };
      });
      expect(over.under, `${width} px ${layout}: nenhum controle passou por baixo da barra`).toBeGreaterThan(0);
      expect(over.shown, `${width} px ${layout}`).toBe(0);
    }
  });

  test("ninguém perde o que digitou: fechar com alteração pede confirmação", async ({ page }) => {
    await start(page);
    await page.getByRole("button", { name: "Nova vacina" }).click();
    const form = page.getByRole("dialog", { name: "Nova vacina" });
    await form.getByLabel("Nome da vacina *").fill("Pneumocócica conjugada 20-valente");
    await expect(form.getByText("Já existe cadastro parecido. Confira antes de salvar.")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Continuar editando" }).click();
    await expect(form.getByLabel("Nome da vacina *")).toHaveValue("Pneumocócica conjugada 20-valente");
    await form.getByRole("button", { name: "Abrir este cadastro" }).first().click();
    await page.getByRole("button", { name: "Descartar alterações" }).click();
    await expect(sheet(page, "Pneumocócica conjugada 20-valente")).toBeVisible();
  });
});

test.describe("T09 · toque", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 780 } });
  test("com o dedo e com nome longo: cartão, ficha, abas, ações e comparação cabem em 360 px", async ({ page }) => {
    const ids = await start(page);
    const { body: before } = await call<{ version: number }>(page, `/vaccines/${ids.meningoB}`);
    const long = `Meningocócica B ${"recombinante adsorvida ".repeat(4)}Supercalifragilisticoespialidosamente`.slice(
      0,
      120,
    );
    await call(page, `/vaccines/${ids.meningoB}`, "PATCH", { version: before.version, name: long });
    for (const view of ["cartoes", "lista"]) {
      await go(page, `/catalogo?exibir=${view}&busca=MenB`);
      await expect(rows(page)).toHaveCount(1);
      await shot(page, `nome-longo-${view}-360-claro`);
      await check(page);
    }
    await page.getByRole("checkbox", { name: `Comparar ${long}` }).tap();
    await page.getByRole("button", { name: long, exact: true }).tap();
    const card = sheet(page, long);
    await expect(card).toBeVisible();
    await card.getByRole("tab", { name: "Estoque" }).tap();
    await expect(card.getByText("Tudo em doses, e não em frascos ou caixas", { exact: false })).toBeVisible();
    await shot(page, "nome-longo-ficha-360-claro");
    await check(page);
    await card.getByRole("button", { name: `Mais ações: ${long}` }).tap();
    await page.getByRole("menuitem", { name: "Consultar bula" }).tap();
    await expect(card.getByRole("tab", { name: "Clínica" })).toHaveAttribute("aria-selected", "true");
    await card.getByRole("button", { name: "Fechar" }).first().tap();
    await expect(card).toHaveCount(0);
    await go(page, `/catalogo?itens=v.${ids.meningoB},v.${ids.mab}&comparar=1`);
    await expect(page.getByRole("dialog", { name: "Comparação" })).toContainText(long);
    await shot(page, "nome-longo-comparacao-360-claro");
    await check(page);
  });
});

test("T10 · a lista não faz uma consulta por linha e pede pouco", async ({ page }, info) => {
  const measure = async (open: () => Promise<void>) => {
    const calls: number[] = [];
    const listen = async (response: import("@playwright/test").Response) => {
      if (/\/api\/v1\/(catalog|vaccines|vaccine-products|sale-prices)\b/.test(response.url()))
        calls.push((await response.body().catch(() => Buffer.alloc(0))).length);
    };
    page.on("response", listen);
    const began = Date.now();
    await open();
    const ms = Date.now() - began;
    await page.waitForLoadState("networkidle");
    page.off("response", listen);
    return { calls: calls.length, kB: Math.round(calls.reduce((a, b) => a + b, 0) / 102.4) / 10, ms };
  };
  await start(page);
  const fresh = await measure(async () => {
    await page.goto("/catalogo");
    await expect(rows(page).first()).toBeVisible();
  });
  const term = await measure(() => find(page, "varicela"));
  await openClassicCatalog(page);
  const classic = await measure(async () => {
    await page.goto("/catalogo");
    await expect(page.getByRole("heading", { name: "BCG", exact: true }).first()).toBeVisible();
  });
  const result = JSON.stringify({ novo: fresh, buscaNova: term, anterior: classic });
  info.annotations.push({ type: "medida", description: result });
  // Lista e indicadores, e na busca só a lista.
  // (No servidor de desenvolvimento, o React monta cada tela duas vezes.)
  expect(fresh.calls).toBeLessThanOrEqual(PRODUCTION_BUILD ? 2 : 4);
  expect(term.calls).toBeLessThanOrEqual(PRODUCTION_BUILD ? 1 : 2);
});

test("T11 · volta ao catálogo anterior com as gravações e retorna ao novo", async ({ page }) => {
  const ids = await start(page);
  await go(page, `/catalogo?ficha=${ids.pneumo20}`);
  await sheet(page, /20-valente/)
    .getByRole("button", { name: /^Editar vacina/ })
    .click();
  const form = page.getByRole("dialog", { name: "Editar vacina" });
  await form.getByLabel("Sigla", { exact: true }).fill("VPC20x");
  await form.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(page.getByText("Vacina atualizada.")).toBeVisible();
  const saved = (await call<Record<string, unknown>>(page, `/vaccines/${ids.pneumo20}`)).body;

  await openClassicCatalog(page);
  await expect(page.getByText("Os cadastros são os mesmos nas duas telas.")).toBeVisible();
  await page
    .getByLabel(/Buscar/)
    .first()
    .fill("20-valente");
  await expect(page.getByText("VPC20x").first()).toBeVisible();
  await shot(page, "anterior-1280-claro");
  // Uma gravação no anterior aparece no novo, e o cadastro continua o mesmo registro.
  await call(page, `/vaccines/${ids.pneumo20}`, "PATCH", { version: saved.version, abbreviation: "VPC20" });
  await page.getByRole("button", { name: "Usar o catálogo novo" }).click();
  await expect(page.locator("[data-catalog-workspace]")).toBeVisible();
  await find(page, "VPC20");
  await expect(rows(page).first()).toContainText("Pneumocócica conjugada 20-valente");
  const after = (await call<Record<string, unknown>>(page, `/vaccines/${ids.pneumo20}`)).body;
  expect({ ...after, abbreviation: 0, version: 0, updatedAt: 0 }).toEqual({
    ...saved,
    abbreviation: 0,
    version: 0,
    updatedAt: 0,
  });
});
