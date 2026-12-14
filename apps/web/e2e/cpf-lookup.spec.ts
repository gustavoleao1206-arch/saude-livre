// ADR-0046 (T-0086): E2E com mocks da consulta do CPF no cadastro novo de paciente, pela API fictícia
// (`src/mocks/patients/data.ts` atrás de e2e/support/fake-api.ts): só o CPF vai no corpo do POST (nunca a data nem a
// URL); o nome e a data de nascimento vêm preenchidos; o diálogo quando a pessoa já digitou outra coisa; CPF não
// encontrado e consulta fora do ar sem travar o cadastro; acessibilidade (axe) e sem rolagem horizontal a 375 px.
// CPFs sintéticos com dígitos válidos, sem relação com pessoas.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

/** A API fictícia devolve, para este CPF, "Heitor Exemplo Souza" nascido em 20/11/1988 (a mesma regra da API). */
const CPF = "52998224725";
const NAME = "Heitor Exemplo Souza";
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
const searchButton = (page: Page) => page.getByRole("button", { name: "Buscar dados do CPF" });

async function openNew(page: Page) {
  await page.goto("/pacientes/novo");
  await expect(page.getByRole("heading", { name: "Novo cadastro", exact: true })).toBeVisible();
}

for (const width of [375, 1440])
  test(`cadastro novo (${String(width)}px): só o CPF busca e preenche o nome e a data; o CPF vai só no corpo`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "recepcao");
    const urls: string[] = [];
    page.on("request", (request) => urls.push(decodeURIComponent(request.url())));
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
    await expect(
      page.getByText("Nome e data de nascimento preenchidos pela consulta. Confira com o documento da pessoa."),
    ).toBeVisible();
    await expect(page.getByText("Consulta simulada (ambiente de testes, dados fictícios).")).toBeVisible();

    // A pessoa confere e pode corrigir; mudar a data não apaga o resultado.
    await birthField(page).fill("1988-11-21");
    await expect(birthField(page)).toHaveValue("1988-11-21");
    await expect(
      page.getByText("Nome e data de nascimento preenchidos pela consulta. Confira com o documento da pessoa."),
    ).toBeVisible();

    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await axe(page);
    // Nenhum CPF, nome ou data em URL (nem do web, nem da API).
    expect(urls.filter((url) => /52998224725|529\.982|Heitor|1988-11/.test(url))).toEqual([]);
  });

test("cadastro novo: o que a pessoa já digitou só muda com a escolha dela", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await openNew(page);
  await nameField(page).fill("Nome Digitado Diferente");
  await birthField(page).fill("1990-01-15");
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
  await axe(page);

  await dialog.getByRole("button", { name: "Manter o que digitei" }).click();
  await expect(dialog).toBeHidden();
  await expect(nameField(page)).toHaveValue("Nome Digitado Diferente");
  await expect(birthField(page)).toHaveValue("1990-01-15");
  await expect(page.getByText("Você manteve o que digitou. Confira com o documento da pessoa.")).toBeVisible();
  await expect(searchButton(page)).toBeFocused();

  await searchButton(page).click();
  await page
    .getByRole("dialog", { name: "Usar os dados da consulta?" })
    .getByRole("button", { name: "Usar os dados da consulta" })
    .click();
  await expect(nameField(page)).toHaveValue(NAME);
  await expect(birthField(page)).toHaveValue("1988-11-20");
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
