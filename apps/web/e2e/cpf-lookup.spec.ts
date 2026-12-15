// ADR-0046 (T-0086), ADR-0047 (T-0088) e ADR-0048 (T-0089): E2E com mocks da consulta do CPF no cadastro novo de
// paciente, pela API fictícia (`src/mocks/patients/data.ts` atrás de e2e/support/fake-api.ts): só o CPF vai no corpo do
// POST (nunca a data nem a URL); o nome, a data de nascimento, o sexo, a mãe, o telefone, o WhatsApp, o e-mail e o
// endereço vêm preenchidos, sem disparar a consulta do CEP; o diálogo quando a pessoa já digitou outra coisa; CPF não encontrado e consulta fora do
// ar sem travar o cadastro; acessibilidade (axe) e sem rolagem horizontal a 375 px.
// CPFs sintéticos com dígitos válidos, sem relação com pessoas.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

/**
 * A API fictícia devolve, para este CPF, "Heitor Exemplo Souza" (masculino) nascido em 20/11/1988, a mãe "Lúcia Teste
 * Simulado", o telefone (82) 3333-4725, o WhatsApp (82) 99999-4725, o e-mail pessoa.4725@exemplo.test e um endereço em
 * Maceió (a mesma regra da API).
 */
const CPF = "52998224725";
const NAME = "Heitor Exemplo Souza";
const MOTHER = "Lúcia Teste Simulado";
const EMAIL = "pessoa.4725@exemplo.test";
const FILLED =
  "Preenchidos pela consulta: nome, data de nascimento, sexo, nome da mãe, telefone, WhatsApp, e-mail e endereço. " +
  "Confira com a pessoa, principalmente o telefone, o e-mail e o endereço, que podem estar desatualizados.";
const NOT_FOUND = "00000000191";
const DOWN = "99900000188";

async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map(
        (v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }),
      ),
    ).toEqual([]);
  }).toPass({ timeout: 8000, intervals: [200, 500, 1000] });
}

const lookupRequest = (page: Page) =>
  page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/v1/patients/cpf-lookup");
const section = (page: Page) => page.getByRole("region", { name: "Comece pelo CPF" });
const cpfField = (page: Page) => section(page).getByLabel(/^CPF/);
const birthField = (page: Page) => section(page).getByLabel(/^Data de nascimento/);
const nameField = (page: Page) => page.getByLabel(/^Nome civil/);
const motherField = (page: Page) => page.getByLabel("Nome da mãe", { exact: true });
const sexField = (page: Page) => page.getByLabel(/^Sexo/);
const emailField = (page: Page) => page.getByLabel("E-mail", { exact: true });
const phoneField = (page: Page, name: "Telefone" | "WhatsApp") => page.getByLabel(name, { exact: true });
const addressField = (page: Page, name: string) => page.getByLabel(name, { exact: true });
/** O endereço fictício da consulta, campo a campo. */
const ADDRESS = {
  CEP: "57000-000",
  Logradouro: "Rua Fictícia do Teste",
  Número: "30",
  Complemento: "",
  Bairro: "Bairro Simulado",
  Cidade: "Maceió",
  UF: "AL",
};
const searchButton = (page: Page) => page.getByRole("button", { name: "Buscar dados do CPF" });

async function openNew(page: Page) {
  await page.goto("/pacientes/novo");
  await expect(page.getByRole("heading", { name: "Novo cadastro", exact: true })).toBeVisible();
}

for (const width of [375, 1440])
  test(`cadastro novo (${String(width)}px): só o CPF busca e preenche nome, data, sexo, mãe, contatos e endereço`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "recepcao");
    const urls: string[] = [];
    page.on("request", (request) => urls.push(decodeURIComponent(request.url())));
    const cepLookups: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/v1/addresses/cep-lookup") cepLookups.push(request.url());
    });
    await page.setViewportSize({ width, height: 1000 });
    await openNew(page);

    await expect(searchButton(page)).toBeDisabled();
    await cpfField(page).fill("529.982.247-2");
    await expect(searchButton(page)).toBeDisabled();
    await cpfField(page).fill("529.982.247-25");
    await expect(birthField(page)).toHaveValue("");
    // Só o CPF habilita a busca: a data não é mais exigida.
    await expect(searchButton(page)).toBeEnabled();

    const sent = lookupRequest(page);
    await searchButton(page).click();
    expect((await sent).postDataJSON()).toEqual({ cpf: CPF });
    await expect(nameField(page)).toHaveValue(NAME);
    await expect(birthField(page)).toHaveValue("1988-11-20");
    await expect(sexField(page)).toHaveValue("male");
    await expect(motherField(page)).toHaveValue(MOTHER);
    await expect(phoneField(page, "Telefone")).toHaveValue("(82) 3333-4725");
    await expect(phoneField(page, "WhatsApp")).toHaveValue("(82) 99999-4725");
    await expect(emailField(page)).toHaveValue(EMAIL);
    for (const [label, value] of Object.entries(ADDRESS)) await expect(addressField(page, label)).toHaveValue(value);
    await expect(page.getByText(FILLED)).toBeVisible();
    await expect(page.getByText("Consulta simulada (ambiente de testes, dados fictícios).")).toBeVisible();

    // A pessoa confere e pode corrigir; mudar a data não apaga o resultado.
    await birthField(page).fill("1988-11-21");
    await expect(birthField(page)).toHaveValue("1988-11-21");
    await expect(page.getByText(FILLED)).toBeVisible();
    // O CEP preenchido pela consulta não dispara a consulta do CEP.
    expect(cepLookups).toEqual([]);

    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await axe(page);
    // Nenhum CPF, nome, data, telefone, e-mail ou endereço em URL (nem do web, nem da API).
    expect(
      urls.filter((url) => /52998224725|529\.982|Heitor|Lúcia|1988-11|4725|57000|Fictícia|exemplo\.test/.test(url)),
    ).toEqual([]);
  });

test("cadastro novo: o que a pessoa já digitou só muda com a escolha dela", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await openNew(page);
  await nameField(page).fill("Nome Digitado Diferente");
  await birthField(page).fill("1990-01-15");
  await sexField(page).selectOption("female");
  await motherField(page).fill("Mãe Digitada");
  await phoneField(page, "WhatsApp").fill("82988887777");
  await emailField(page).fill("outro@exemplo.test");
  await addressField(page, "Logradouro").fill("Rua Digitada");
  await addressField(page, "Número").fill("5");
  await cpfField(page).fill(CPF);

  const sent = lookupRequest(page);
  await searchButton(page).click();
  // A data digitada não vai na consulta.
  expect((await sent).postDataJSON()).toEqual({ cpf: CPF });
  const dialog = page.getByRole("dialog", { name: "Usar os dados da consulta?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Nome civil digitado: Nome Digitado Diferente")).toBeVisible();
  await expect(dialog.getByText(`Nome civil da consulta: ${NAME}`)).toBeVisible();
  await expect(dialog.getByText("Data de nascimento digitada: 15/01/1990")).toBeVisible();
  await expect(dialog.getByText("Data de nascimento da consulta: 20/11/1988")).toBeVisible();
  await expect(dialog.getByText("Sexo digitado: Feminino")).toBeVisible();
  await expect(dialog.getByText("Sexo da consulta: Masculino")).toBeVisible();
  await expect(dialog.getByText("Nome da mãe digitado: Mãe Digitada")).toBeVisible();
  await expect(dialog.getByText(`Nome da mãe da consulta: ${MOTHER}`)).toBeVisible();
  await expect(dialog.getByText("WhatsApp digitado: (82) 98888-7777")).toBeVisible();
  await expect(dialog.getByText("WhatsApp da consulta: (82) 99999-4725")).toBeVisible();
  await expect(dialog.getByText("E-mail digitado: outro@exemplo.test")).toBeVisible();
  await expect(dialog.getByText(`E-mail da consulta: ${EMAIL}`)).toBeVisible();
  await expect(dialog.getByText("Endereço digitado: Rua Digitada, 5")).toBeVisible();
  await expect(dialog.getByText(/^Endereço da consulta: Rua Fictícia do Teste, 30 .*CEP 57000-000/)).toBeVisible();
  // O telefone estava vazio: já preenchido, fora do diálogo.
  await expect(phoneField(page, "Telefone")).toHaveValue("(82) 3333-4725");
  await expect(dialog.getByText(/^Telefone /)).toHaveCount(0);
  await axe(page);

  await dialog.getByRole("button", { name: "Manter o que digitei" }).click();
  await expect(dialog).toBeHidden();
  await expect(nameField(page)).toHaveValue("Nome Digitado Diferente");
  await expect(birthField(page)).toHaveValue("1990-01-15");
  await expect(sexField(page)).toHaveValue("female");
  await expect(motherField(page)).toHaveValue("Mãe Digitada");
  await expect(phoneField(page, "WhatsApp")).toHaveValue("(82) 98888-7777");
  await expect(emailField(page)).toHaveValue("outro@exemplo.test");
  // O endereço é um bloco: nada da consulta entra quando a pessoa mantém o que digitou.
  await expect(addressField(page, "Logradouro")).toHaveValue("Rua Digitada");
  await expect(addressField(page, "Número")).toHaveValue("5");
  await expect(addressField(page, "CEP")).toHaveValue("");
  await expect(addressField(page, "Bairro")).toHaveValue("");
  await expect(page.getByText("Você manteve o que digitou. Confira com o documento da pessoa.")).toBeVisible();
  await expect(searchButton(page)).toBeFocused();

  await searchButton(page).click();
  await page
    .getByRole("dialog", { name: "Usar os dados da consulta?" })
    .getByRole("button", { name: "Usar os dados da consulta" })
    .click();
  await expect(nameField(page)).toHaveValue(NAME);
  await expect(birthField(page)).toHaveValue("1988-11-20");
  await expect(sexField(page)).toHaveValue("male");
  await expect(motherField(page)).toHaveValue(MOTHER);
  await expect(phoneField(page, "WhatsApp")).toHaveValue("(82) 99999-4725");
  await expect(emailField(page)).toHaveValue(EMAIL);
  for (const [label, value] of Object.entries(ADDRESS)) await expect(addressField(page, label)).toHaveValue(value);
  await expect(page.getByText(FILLED)).toBeVisible();
});

test("cadastro novo: CPF não encontrado e consulta fora do ar avisam e não travam o cadastro", async ({
  page,
  context,
}) => {
  await useProfile(context, "recepcao");
  await openNew(page);

  await cpfField(page).fill(NOT_FOUND);
  await searchButton(page).click();
  await expect(page.getByText("CPF não encontrado na consulta. Confira o número ou preencha à mão.")).toBeVisible();
  await expect(nameField(page)).toHaveValue("");
  await expect(birthField(page)).toHaveValue("");

  await cpfField(page).fill(DOWN);
  await searchButton(page).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Você pode continuar preenchendo o cadastro à mão." }),
  ).toBeVisible();
  await nameField(page).fill("Pessoa Digitada à Mão");
  await birthField(page).fill("1975-06-30");
  await expect(nameField(page)).toHaveValue("Pessoa Digitada à Mão");
  await expect(birthField(page)).toHaveValue("1975-06-30");
});
