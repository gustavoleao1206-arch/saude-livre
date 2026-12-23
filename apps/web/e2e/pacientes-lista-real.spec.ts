// ADR-0073 (T-0110): a lista nova de Pacientes com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados
// sintéticos: as pessoas vêm de support/patients-people.ts. As medidas da tela e os estados de erro estão no
// pacientes-lista.spec.ts, com a API fictícia.
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { generatedCpf } from "../src/mocks/patients/store";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { BABY, HOMONYM, LIST_PEOPLE, registerListPeople, SIBLING } from "./support/patients-people";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(process.env.PATIENTS_LIST_REDESIGN_UNITS !== "*", "Ative a lista nova nas unidades da rede de teste.");
test.use({
  reducedMotion: "reduce",
  viewport: { width: 1073, height: 818 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.203" },
});

test("a lista, a busca pela mãe e pelo CPF, os filtros e a volta da ficha batem com o banco", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);

  const state = readAdminState();
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test");
  await page.getByLabel("Senha", { exact: true }).fill(state.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/mfa$/);
  const step = reserveAdminTotpStep();
  while (step > totpStep() + 1) await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
  await page.getByLabel("Código do autenticador").fill(totpAtStep(state.secret, step));
  await expect(page).toHaveURL(/\/dashboard$/);

  const mother: C.PatientCreateRequest = {
    fullName: "Olívia Lista Exemplo",
    birthDate: "1984-05-20",
    sex: "female",
    cpf: generatedCpf(560),
    phones: [{ number: "82980000560", whatsapp: true }],
  };
  const [motherId] = await registerListPeople(context, [mother]);
  await registerListPeople(
    context,
    LIST_PEOPLE.map((person) => ({
      ...person,
      ...(person.guardians && { guardians: [{ ...person.guardians[0]!, guardianId: motherId! }] }),
    })),
  );
  const listed = async (query: string) => {
    const response = await context.request.get(`/api/v1/patients?${query}`, {
      headers: { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN, "X-Request-Id": randomUUID() },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()) as C.PatientPage;
  };

  const urls: string[] = [];
  page.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  const rows = page.locator("tr[data-patient]");
  const total = page.locator("main header").getByRole("status");
  const search = page.getByRole("textbox", { name: "Buscar paciente" });
  const names = () => rows.getByRole("link").allTextContents();

  // A lista e a contagem são as da rota de antes, com os mesmos filtros.
  await page.goto("/pacientes?tamanho=25");
  const first = await listed("page=1&pageSize=25&status=active");
  await expect(total).toHaveText(`${first.total} pacientes`);
  expect(first.total).toBeGreaterThan(25);
  expect(await names()).toEqual(first.items.map((p) => p.displayName));

  await page.getByRole("button", { name: "Inicial · Todas" }).click();
  await page.getByRole("button", { name: "A", exact: true }).click();
  const withA = await listed("page=1&pageSize=25&status=active&initial=A");
  await expect(total).toHaveText(`${withA.total} pacientes`);
  await expect(rows).toHaveCount(withA.items.length);
  await page.getByRole("button", { name: "Limpar filtros" }).click();

  // Pela mãe: ela e os dois filhos, com o vínculo; pelo CPF e pelo telefone, a pessoa certa entre os homônimos.
  await search.fill("olivia lista");
  await expect(total).toHaveText("3 pacientes encontrados");
  expect(await names()).toEqual([mother.fullName, BABY, SIBLING]);
  for (const name of [BABY, SIBLING])
    await expect(rows.filter({ hasText: name })).toContainText(`Encontrado pelo responsável: ${mother.fullName} (mãe)`);
  const cpf = C.formatCpf(generatedCpf(501));
  for (const term of [cpf, "(82) 98000-0501"]) {
    await search.fill(term);
    await search.press("Enter");
    await expect(total).toHaveText("1 paciente encontrado");
    await expect(rows.first()).toContainText(HOMONYM);
    await expect(rows.first()).toContainText("12/03/1958");
  }

  // Da 2ª página à ficha e de volta.
  await search.fill("exemplo");
  await expect(total).toHaveText(/^(?!1 )\d+ pacientes encontrados$/);
  await page.getByLabel("Por página").selectOption("25");
  await page.getByRole("button", { name: "Próxima página" }).click();
  await expect(page.getByText(/^26–/)).toBeVisible();
  const last = rows.last();
  const id = await last.getAttribute("data-patient");
  await last.getByRole("link").scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => scrollY);
  await last.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${id}$`));
  await page.getByRole("navigation", { name: "Caminho de navegação" }).getByRole("link", { name: "Pacientes" }).click();
  await expect(search).toHaveValue("exemplo");
  await expect(page.getByText(/^26–/)).toBeVisible();
  await expect(page.locator(`tr[data-patient="${id}"]`).getByRole("link")).toBeFocused();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);

  for (const secret of ["olivia", "exemplo", cpf, "98000-0501"]) expect(urls.join("\n")).not.toContain(secret);
});
