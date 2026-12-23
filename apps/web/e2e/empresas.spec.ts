// ADR-0067 (T-0104): Empresas e contratos novo, com a API fictícia e só dados sintéticos. As listas, as fichas e a
// importação em computador e celular: título, ação principal, sem rolagem lateral e sem falha de acessibilidade; o PDF ao
// lado dos campos, com o trecho marcado; as falhas de leitura; os perfis; e a volta à tela anterior.
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { agreementContract } from "./support/contract-documents";
import { useProfile, WEB_ORIGIN } from "./support/env";

test.skip(process.env.COMPANIES_REDESIGN_UNITS !== "*", "Ativar Empresas e contratos para as unidades de demonstração");
test.use({ reducedMotion: "reduce", timezoneId: "America/Maceio", actionTimeout: 15_000 });

// Cada teste numa base só dele: o mesmo PDF em dois testes seria reconhecido como repetido.
test.beforeEach(({ context }) => useProfile(context, "admin"));

const pdf = agreementContract({
  client: { name: "Convênio Modelo Fictício Ltda.", cnpj: "91734526000150" },
  clinic: { name: "Clínica de demonstração", cnpj: "11222333000181" },
  number: "EX-2027",
  starts: "01/01/2027",
  ends: "31/12/2027",
  prices: [
    ["Hepatite B adulto, dose avulsa", "R$ 250,00"],
    ["Pacote Hepatite B, 3 doses", "R$ 690,00"],
    // Uma tabela comprida: o contrato fica com três páginas.
    ...Array.from({ length: 60 }, (_, i) => [`Vacina Exemplo ${i + 1}`, `R$ ${100 + i},00`] as const),
  ],
});
const file = (name: string, extra = "") => ({
  name,
  mimeType: "application/pdf",
  buffer: Buffer.concat([pdf, Buffer.from(extra)]),
});
const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { level: 1, name });

async function settled(page: Page) {
  await expect(page.getByText(/^(Carregando|Abrindo o documento)/)).toHaveCount(0);
}
async function sound(page: Page) {
  await settled(page);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}
/** As capturas do relatório, só quando pedidas. */
async function evidence(page: Page, name: string) {
  if (!process.env.CCA_EVIDENCE) return;
  await settled(page);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${process.env.CCA_EVIDENCE}/${name}.png`, animations: "disabled" });
}
/** Um pacote de 3 doses, criado na sessão do navegador, para a tabela do contrato. */
async function createPackage(context: BrowserContext) {
  const vaccines = await context.request.get("/api/v1/vaccines?limit=20");
  const { items } = (await vaccines.json()) as { items: C.Vaccine[] };
  const made = await context.request.post("/api/v1/vaccine-packages", {
    headers: { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN, "Idempotency-Key": randomUUID() },
    data: {
      name: "Pacote Hepatite B, 3 doses",
      ageFromMonths: 0,
      ageToMonths: null,
      usageMonths: 12,
      items: [{ vaccineId: items.find((v) => v.status === "active")!.id, doses: 3, intervalDays: 30 }],
    },
  });
  expect(made.ok()).toBe(true);
}
async function start(page: Page, ...files: ReturnType<typeof file>[]) {
  await page.goto("/empresas/importar");
  await page.getByLabel("Arquivos do contrato").setInputFiles(files);
  await expect(page).toHaveURL(/\/empresas\/importar\/[0-9a-f-]{36}$/);
}

for (const width of [1440, 768, 390]) {
  test(`listas, ficha e importação cabem em ${width} px, sem falha de acessibilidade`, async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/empresas");
    await expect(heading(page, "Empresas e contratos")).toBeVisible();
    await expect(page.getByRole("link", { name: "Importar contrato em PDF" }).first()).toBeInViewport();
    await sound(page);
    await evidence(page, `empresas-${width}`);
    await page
      .getByRole("navigation", { name: "Empresas e contratos" })
      .getByRole("link", { name: "Contratos" })
      .click();
    await expect(page.getByRole("link", { name: "Importar contrato em PDF" }).first()).toBeInViewport();
    await sound(page);
    // No computador, a busca e os filtros cabem numa linha.
    if (width === 1440) expect((await page.locator("main").getByRole("search").boundingBox())!.height).toBeLessThan(60);
    await evidence(page, `contratos-${width}`);
    await page
      .locator("main")
      .getByRole("link", { name: /^Nº \d/ })
      .first()
      .click();
    await expect(heading(page, /^Contrato nº/)).toBeVisible();
    await sound(page);
    await start(page, file("contrato.pdf"));
    await expect(page.getByText(/campos preenchidos/)).toBeVisible();
    await sound(page);
    await evidence(page, `conferencia-${width}`);
    if (width < 900) {
      await page.getByRole("button", { name: "PDF", exact: true }).click();
      await expect(page.getByRole("region", { name: "Páginas de contrato.pdf" })).toBeVisible();
      await sound(page);
      await evidence(page, `conferencia-pdf-${width}`);
    }
  });
}

test("do PDF ao contrato: conferir com o trecho marcado, resolver as dúvidas e abrir a ficha", async ({
  page,
  context,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await createPackage(context);
  await start(page, file("contrato.pdf"));
  const paper = page.getByRole("region", { name: "Páginas de contrato.pdf" });
  await expect(paper.getByRole("img", { name: "Página 1 de contrato.pdf" })).toBeVisible();

  // Entrar no campo marca o trecho; a multa tem dois valores, e a pessoa escolhe.
  await page.getByLabel("Início", { exact: true }).focus();
  await expect(paper.locator("[data-highlight]")).toBeInViewport();
  await evidence(page, "revisao-lado-a-lado");
  await page.getByRole("button", { name: "Confirmar cadastro" }).click();
  const pending = page.getByRole("dialog");
  await expect(pending.getByRole("heading")).toHaveText("Falta resolver antes de confirmar");
  await pending.getByRole("button", { name: /^Multa por atraso/ }).click();
  await page
    .getByRole("list", { name: "Valores do PDF para Multa por atraso" })
    .getByRole("button", { name: /^2,00%/ })
    .click();
  await expect(page.getByLabel("Multa por atraso", { exact: true })).toHaveValue("2,00");

  // O item ambíguo pede a escolha, com os parecidos primeiro.
  await page.getByRole("combobox", { name: "Item de Vacina sem indicação de tipo" }).click();
  await page.getByRole("group", { name: "Parecidos com o PDF" }).getByRole("option").nth(1).click();
  await expect(page.getByText("Tudo salvo")).toBeVisible();

  await page.getByRole("button", { name: "Confirmar cadastro" }).click();
  const plan = page.getByRole("dialog");
  await expect(plan).toContainText("Cadastrar Convênio Modelo Fictício Ltda.");
  await expect(plan).toContainText("3 preços incluídos");
  await evidence(page, "resumo-antes-de-confirmar");
  await plan.getByRole("button", { name: "Confirmar cadastro" }).click();
  await expect(heading(page, /^Contrato nº/)).toBeVisible();
  await expect(page.getByText("Rascunho: os preços ainda não valem.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Dose avulsa e serviços" })).toContainText("R$ 250,00");
  await expect(page.getByRole("region", { name: "Pacotes, preço do pacote inteiro" })).toContainText("R$ 690,00");
  await evidence(page, "ficha-do-contrato");

  // O mesmo arquivo de novo não cria outro contrato.
  await page.goto("/empresas/importar");
  await page.getByLabel("Arquivos do contrato").setInputFiles(file("contrato.pdf"));
  await expect(page.getByText(/já foi importado no contrato nº/)).toBeVisible();
});

test("no tema escuro, sem falha de acessibilidade, e a importação anda só pelo teclado", async ({ page }) => {
  test.slow();
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/empresas");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await sound(page);
  await page.goto("/empresas/contratos");
  await sound(page);
  const link = page.locator("main").getByRole("link", { name: "Importar contrato em PDF" }).first();
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Importar contrato em PDF")).toBeVisible();
  await sound(page);

  // O botão que abre a escolha do arquivo responde ao teclado.
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Escolher PDF" }).focus();
  await page.keyboard.press("Enter");
  await (await chooser).setFiles(file("contrato.pdf"));
  await expect(page.getByText(/campos preenchidos/)).toBeVisible();
  await sound(page);
  await evidence(page, "conferencia-escuro");

  // De um campo ao próximo sem o mouse, com o trecho do PDF acompanhando.
  const name = page.getByLabel("Razão social", { exact: true });
  await name.focus();
  await expect(page.locator("[data-highlight]").first()).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(name).not.toBeFocused();
  await page.getByRole("button", { name: "Confirmar cadastro" }).focus();
  await page.keyboard.press("Enter");
  const pending = page.getByRole("dialog", { name: "Falta resolver antes de confirmar" });
  await expect(pending).toBeVisible();
  expect(await pending.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(pending).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Confirmar cadastro" })).toBeFocused();
});

test("o que não abre diz o motivo, aceita outro arquivo e guarda o que foi digitado", async ({ page }) => {
  await page.goto("/empresas/importar");
  await page.getByLabel("Arquivos do contrato").setInputFiles(file("corrompido.pdf"));
  await expect(page.locator("main").getByRole("alert").first()).toBeVisible();

  await start(page, file("com-senha.pdf"));
  await expect(page.getByText(/pede senha para abrir/)).toBeVisible();
  await page.getByLabel("Razão social", { exact: true }).fill("Digitada à mão Ltda.");
  await page.getByLabel("Razão social", { exact: true }).blur();
  await page.getByRole("button", { name: "Salvar rascunho" }).click();
  await expect(page.getByText("Tudo salvo")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Substituir arquivo" }).click();
  await (await chooser).setFiles(file("contrato.pdf", "\n"));
  await expect(page.getByText(/pede senha para abrir/)).toHaveCount(0);
  await expect(page.getByLabel("Razão social", { exact: true })).toHaveValue("Digitada à mão Ltda.");
  // Sair e voltar pela lista retoma no mesmo ponto.
  await page.goto("/empresas/importar");
  await page.getByRole("link", { name: "Digitada à mão Ltda." }).click();
  await expect(page.getByLabel("Razão social", { exact: true })).toHaveValue("Digitada à mão Ltda.");
});

test("os filtros ficam no endereço, limpam e guardam o lugar da lista", async ({ page }) => {
  await page.goto("/empresas/contratos");
  await page.getByRole("button", { name: /^Contratos vigentes/ }).click();
  await expect(page).toHaveURL(/vigencia=in_force/);
  await page.getByRole("searchbox", { name: "Buscar contrato ou convênio" }).fill("nada com este nome");
  await expect(page.getByText("Nada encontrado com esses filtros")).toBeVisible();
  await page.getByRole("button", { name: "Limpar filtros" }).last().click();
  await expect(page).not.toHaveURL(/vigencia/);
  await expect(
    page
      .locator("main")
      .getByRole("link", { name: /^Nº \d/ })
      .first(),
  ).toBeVisible();
});

test("quem não cuida das empresas consulta e não importa; a tela anterior continua à mão", async ({
  page,
  context,
}) => {
  await page.goto("/empresas");
  await page.getByRole("button", { name: "Usar a tela anterior de Empresas" }).click();
  await expect(page.getByRole("button", { name: "Usar a tela nova de Empresas" })).toBeVisible();
  await page.getByRole("button", { name: "Usar a tela nova de Empresas" }).click();
  await expect(page.getByRole("region", { name: "Resumo de empresas e contratos" })).toBeVisible();

  await useProfile(context, "caixa");
  await page.goto("/empresas/importar");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  await expect(page.getByLabel("Arquivos do contrato")).toHaveCount(0);
});
