// Etapa 5 (C-17): E2E DE PONTA A PONTA do Registro de aplicações (M08, ADR-0013), com a API real e o
// banco `sl_test` (ver README, "Testes E2E"). Projeto `fullstack-applications`: roda depois do
// finance-real.spec.ts e continua com a conta do administrador do `bootstrap --demo`
// (support/fullstack-state.ts). Dados fictícios.
//
// 1. Pela API, o administrador acha uma vacina com saldo na unidade (estoque do supplies-real), cria o
//    preço, uma pessoa adulta e uma venda confirmada com a vacina para aplicar agora; cria a pessoa
//    Aplicadora (papel do sistema, na unidade) e cadastra o COREN dela (ninguém cadastra o próprio).
// 2. A Aplicadora faz o primeiro acesso e, pela tela, aplica: a dose aparece na fila; os passos
//    (triagem sem risco, lote do FEFO, dose e local) terminam no comprovante com o registro dela.
// 3. A Aplicadora não abre a ficha do paciente (o papel não tem `patients.read`). Na aba "Cartão de
//    vacinas" (T-0022), o administrador vê a dose no espaço da linha da vacina (Influenza, marcada no
//    catálogo), com o CPF mascarado, e estorna pela tela: o espaço fica vazio. Quem aplicou não estorna:
//    testes de componente e da API.
//    ADR-0014: uma dose de febre amarela de outro local (lançada pela API) aparece no espaço dela com o selo
//    "Outro local", e a situação vacinal mostra a gripe nas próximas doses.
//    T-0070: a pessoa tem 35 anos, então a aba abre na carteira do adulto (o modelo impresso de 05/12/2026): a
//    capa com o nome e o nascimento (sem CPF), a gripe no 1º espaço da Influenza com o lote, a unidade e quem
//    aplicou, e a febre amarela de outro local. Em "Infantil", o cartão de sempre. A impressão do adulto sai em
//    duas folhas.
// 4. Nenhum nome nem CPF da pessoa em URL.
import { randomInt, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type CreateUserResponse,
  formatCpf,
  maskCpf,
  type RoleList,
  type SessionContext,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const ADMIN_IP = "192.0.2.70";
const VACCINATOR_IP = "192.0.2.71";
const VACCINATOR_PASSWORD = `Senha da aplicadora ${randomUUID()}`;

test.describe.configure({ mode: "serial" });

const tag = randomUUID()
  .replace(/[^a-f]/g, "")
  .slice(0, 4)
  .padEnd(4, "x")
  .toUpperCase();
const PERSON = `Pessoa Vacinada ${tag}`;

/** CPF fictício com os dígitos verificadores certos. */
function fictitiousCpf(): string {
  for (;;) {
    const base = Array.from({ length: 9 }, () => randomInt(10));
    const dv = (ds: number[]) => {
      const r = (ds.reduce((acc, d, i) => acc + d * (ds.length + 1 - i), 0) * 10) % 11;
      return r === 10 ? 0 : r;
    };
    const d1 = dv(base);
    const cpf = `${base.join("")}${d1}${dv([...base, d1])}`;
    if (!/^(\d)\1+$/.test(cpf)) return cpf;
  }
}
const CPF = fictitiousCpf();

let account: FullstackAdminState;
let ctx: BrowserContext;
let page: Page;
let vacCtx: BrowserContext;
let vac: Page;
let vaccinatorEmail = "";
let vaccinatorTemporary = "";
let unitId = "";
let unitName = "";
let patientId = "";
let vaccineName = "";
let lotNumber = "";
const urls: string[] = [];

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    extraHTTPHeaders: { "X-Forwarded-For": ADMIN_IP },
  });
  ctx.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  page = await ctx.newPage();
  vacCtx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    extraHTTPHeaders: { "X-Forwarded-For": VACCINATOR_IP },
  });
  vacCtx.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  vac = await vacCtx.newPage();
});
test.afterAll(async () => {
  await ctx?.close();
  await vacCtx?.close();
});

/** Próximo código TOTP aceitável (a API recusa repetir um passo); o passo usado fica gravado. */
async function adminTotp(): Promise<string> {
  let current = totpStep();
  const step = reserveAdminTotpStep();
  while (step > current + 1) {
    await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
    current = totpStep();
  }
  account.lastTotpStep = step;
  return totpAtStep(account.secret, step);
}

/** Chamada direta à API pela origem do web (cookies da sessão + cabeçalho anti-CSRF). */
function api() {
  const headers = (extra: Record<string, string> = {}) => ({
    [CSRF_HEADER]: CSRF_HEADER_VALUE,
    Origin: WEB_ORIGIN,
    ...(unitId ? { "X-Unit-Id": unitId } : {}),
    ...extra,
  });
  const send = async <T>(method: "post" | "put" | "patch", path: string, body: object, status: number): Promise<T> => {
    const res = await ctx.request[method](`/api/v1${path}`, {
      headers: headers({ "Idempotency-Key": randomUUID() }),
      data: body,
    });
    expect(res.status(), `${method.toUpperCase()} ${path}: ${await res.text()}`).toBe(status);
    return (await res.json()) as T;
  };
  return {
    get: async <T>(path: string): Promise<T> => {
      const res = await ctx.request.get(`/api/v1${path}`, { headers: headers() });
      expect(res.status(), `GET ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
    create: <T>(path: string, body: object) => send<T>("post", path, body, 201),
    act: <T>(path: string, body: object = {}) => send<T>("post", path, body, 200),
    put: <T>(path: string, body: object) => send<T>("put", path, body, 200),
    patch: <T>(path: string, body: object) => send<T>("patch", path, body, 200),
  };
}

test("o administrador prepara a venda com a vacina para aplicar agora", async () => {
  test.setTimeout(120_000);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await page.getByLabel("Senha", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/mfa$/);
  await page.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(page).toHaveURL(/\/dashboard$/);

  const me = await api().get<SessionContext>("/me");
  unitId = me.activeUnitId!;
  unitName = me.units.find((u) => u.id === unitId)!.name;
  const a = api();
  const summary = await a.get<{ items: { vaccineId: string; vaccineName: string; available: number }[] }>(
    `/stock/summary?unitId=${unitId}`,
  );
  const vaccine = summary.items.find((v) => v.available > 0);
  expect(vaccine, "uma vacina com saldo na unidade (estoque do supplies-real)").toBeDefined();
  vaccineName = vaccine!.vaccineName;
  // A linha do cartão de vacinas é do catálogo (0.9.0): a vacina do teste entra na linha da gripe.
  const current = await a.get<{ version: number }>(`/vaccines/${vaccine!.vaccineId}`);
  await a.patch(`/vaccines/${vaccine!.vaccineId}`, { version: current.version, cardGroup: "influenza" });
  await a.create("/sale-prices", { itemKind: "vaccine", itemId: vaccine!.vaccineId, unitId, price: "120.00" });
  const born = new Date();
  born.setFullYear(born.getFullYear() - 35);
  patientId = (
    await a.create<{ id: string }>("/patients", {
      fullName: PERSON,
      birthDate: born.toISOString().slice(0, 10),
      sex: "female",
      cpf: CPF,
      phones: [{ number: "82 98877-1122", whatsapp: true }],
    })
  ).id;
  const sale = await a.create<{ id: string; version: number }>("/sales", {
    unitId,
    payerPersonId: patientId,
    items: [
      {
        itemKind: "vaccine",
        itemId: vaccine!.vaccineId,
        beneficiaryPersonId: patientId,
        quantity: 1,
        intent: "immediate",
      },
    ],
  });
  await a.act(`/sales/${sale.id}/confirm`, { version: sale.version });
  // A pessoa Aplicadora, na unidade; o administrador cadastra o COREN dela.
  const roles = await a.get<RoleList>("/roles");
  const vaccinatorRole = roles.items.find((r) => r.isSystem && r.name === "Aplicador (enfermagem)")!.id;
  vaccinatorEmail = `aplicadora.${tag.toLowerCase()}@rede-demo.test`;
  const user = await a.create<CreateUserResponse>("/users", {
    name: `Aplicadora ${tag}`,
    email: vaccinatorEmail,
    memberships: [{ roleId: vaccinatorRole, unitId }],
  });
  vaccinatorTemporary = user.credentials.temporaryPassword;
  await a.put(`/users/${user.user.id}/professional-registry`, {
    registry: { council: "COREN", number: "123456", uf: "AL" },
  });
  // Dose tomada fora da rede, do cartão antigo (ADR-0014).
  await a.create(`/patients/${patientId}/external-doses`, {
    vaccineName: "Febre amarela",
    cardGroup: "yellow_fever",
    dose: "D1",
    appliedOn: "2020-05-10",
    place: "public_network",
    placeName: "UBS Centro",
    source: "vaccination_card",
  });
});

test("a Aplicadora faz o primeiro acesso", async () => {
  await vac.goto("/login");
  await vac.getByLabel("E-mail", { exact: true }).fill(vaccinatorEmail);
  await vac.getByLabel("Senha", { exact: true }).fill(vaccinatorTemporary);
  await vac.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(vac).toHaveURL(/\/login\/nova-senha$/);
  await vac.getByLabel("Nova senha", { exact: true }).fill(VACCINATOR_PASSWORD);
  await vac.getByLabel("Confirme a nova senha").fill(VACCINATOR_PASSWORD);
  await vac.getByRole("button", { name: "Salvar nova senha" }).click();
  // O papel não exige MFA (sem permissão sensível), salvo se a rede exigir de todos.
  await expect(vac).toHaveURL(/\/(dashboard|login\/mfa\/cadastro)$/);
  if (vac.url().endsWith("/login/mfa/cadastro")) {
    const secret = (await vac.locator("code").first().textContent())?.trim() ?? "";
    await vac.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
    await vac.getByLabel("Código do autenticador").fill(totpAtStep(secret, totpStep()));
    await vac.getByRole("button", { name: "Ativar autenticador" }).click();
    await vac.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
    await vac.getByRole("button", { name: "Continuar" }).click();
  }
  await expect(vac).toHaveURL(/\/dashboard$/);
});

test("a dose aparece na fila e a aplicação passa pelos passos até o comprovante", async () => {
  test.setTimeout(90_000);
  await vac.goto("/aplicacoes");
  await vac.getByRole("button", { name: `Aplicar ${vaccineName} em ${PERSON}` }).click();
  await expect(vac.getByText(PERSON).first()).toBeVisible();
  await vac.getByRole("button", { name: "Continuar" }).click();
  // Triagem: nenhuma resposta de risco (todas as perguntas iniciais têm o risco no "Sim").
  for (const radio of await vac.getByRole("radio", { name: "Não" }).all()) await radio.check();
  await vac.getByRole("button", { name: "Continuar" }).click();
  // Lote: o primeiro do FEFO já vem escolhido.
  await expect(vac.getByText("O primeiro lote é sugerido por vencer antes (FEFO).")).toBeVisible();
  await vac.getByRole("checkbox", { name: /Conferi o lote/ }).check();
  await vac.getByRole("button", { name: "Continuar" }).click();
  await vac.getByLabel("Dose").selectOption("D1");
  await vac.getByLabel("Local da aplicação").selectOption("left_deltoid");
  await vac.getByRole("button", { name: "Continuar" }).click();
  const saved = vac.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/applications",
  );
  await vac.getByRole("button", { name: "Registrar aplicação" }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  lotNumber = ((await response.json()) as { lot: { number: string } }).lot.number;
  await expect(vac.getByText("Comprovante de aplicação")).toBeVisible();
  await expect(vac.getByText(/COREN/).first()).toBeVisible();
});

test("a Aplicadora não abre a ficha; no cartão de vacinas, o administrador vê a dose e estorna com motivo", async () => {
  await vac.goto(`/pacientes/${patientId}`);
  await expect(vac.getByText("Você não tem acesso a esta área")).toBeVisible();
  await expect(vac.getByRole("tab", { name: "Cartão de vacinas" })).toHaveCount(0);

  await page.goto(`/pacientes/${patientId}`);
  await expect(page.getByRole("tab", { name: "Cadastro" })).toHaveAttribute("aria-selected", "true");
  const history = page.waitForResponse(
    (r) => new URL(r.url()).pathname === `/api/v1/patients/${patientId}/vaccination-record`,
  );
  await page.getByRole("tab", { name: "Cartão de vacinas" }).click();
  expect((await history).status()).toBe(200);

  // T-0070: maior de idade, a aba abre na carteira do adulto.
  await expect(page.getByRole("button", { name: "Adulto", exact: true })).toHaveAttribute("aria-pressed", "true");
  const adultCover = page.getByRole("region", { name: "Capa do cartão" });
  await expect(adultCover).toContainText(PERSON);
  await expect(adultCover).not.toContainText(maskCpf(CPF));
  await expect(adultCover).not.toContainText(formatCpf(CPF));
  const adultGripe = page.getByRole("group", { name: "Influenza (Gripe) · espaço 1" });
  await expect(adultGripe).toContainText(lotNumber);
  await expect(adultGripe).toContainText(unitName);
  await expect(adultGripe).toContainText(`Aplicadora ${tag}`);
  await expect(adultGripe).toContainText("COREN 123456/AL");
  const adultFebre = page.getByRole("group", { name: "Febre Amarela · espaço 1" });
  await expect(adultFebre).toContainText("10/05/2020");
  await expect(adultFebre).toContainText("Outro local · UBS Centro");
  await expect(page.getByRole("table", { name: "dTpa/dT" })).toBeVisible();
  await expect(page.getByRole("table", { name: "HPV" })).toBeVisible();
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const axe = await new AxeBuilder({ page })
      .include("main")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`carteira-adulto-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  // A impressão do adulto: a frente e o verso, duas folhas A4 (sem "Outras vacinas").
  await page.getByRole("button", { name: "Imprimir cartão" }).click();
  const printDialog = page.getByRole("dialog", { name: "Imprimir cartão" });
  await expect(printDialog).toContainText("duas folhas (frente e verso)");
  await page.emulateMedia({ media: "print" });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  await page.emulateMedia({ media: "screen" });
  await test.info().attach("carteira-adulto.pdf", { body: pdf, contentType: "application/pdf" });
  expect(pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g)).toHaveLength(2);
  await printDialog.getByRole("button", { name: "Fechar" }).click();
  await expect(printDialog).toHaveCount(0);

  // O cartão infantil continua igual.
  await page.getByRole("button", { name: "Infantil", exact: true }).click();
  await expect(page.getByRole("button", { name: "Infantil", exact: true })).toHaveAttribute("aria-pressed", "true");
  const gripe = page.getByRole("group", { name: "Influenza (gripe)" }).first();
  await expect(gripe).toContainText(lotNumber);
  await expect(gripe).toContainText(`Aplicadora ${tag}`);
  await expect(gripe).toContainText("COREN 123456/AL");
  const cover = page.getByRole("region", { name: "Capa do cartão" });
  await expect(cover).toContainText(PERSON);
  await expect(cover).toContainText(maskCpf(CPF));
  await expect(cover).not.toContainText(formatCpf(CPF));
  const febre = page.getByRole("group", { name: "Febre Amarela · 1ª dose" });
  await expect(febre).toContainText("Outro local");
  await expect(febre).toContainText("10/05/2020");
  await expect(febre).toContainText("UBS Centro");
  // A gripe de hoje: a próxima dose anual entra nas próximas doses.
  await expect(page.getByRole("region", { name: "Próximas doses" })).toContainText("Influenza (gripe)");
  await page.screenshot({ path: test.info().outputPath("cartao-de-vacinas.png"), fullPage: true });
  // T-0051: o estorno é o "Excluir" do menu da aplicação de hoje (a dose de outro local tem o próprio menu).
  await page
    .getByRole("button", { name: new RegExp(`^Ações: ${vaccineName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  await page.getByLabel("Motivo do estorno").fill("Registro feito na pessoa errada");
  const reversed = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && /\/api\/v1\/applications\/[^/]+\/reversal$/.test(new URL(r.url()).pathname),
  );
  await page.getByRole("button", { name: "Confirmar estorno" }).click();
  expect((await reversed).status()).toBe(200);
  await expect(page.getByText("Aplicação estornada").first()).toBeVisible();
  // A dose estornada sai do cartão.
  await expect(gripe).not.toContainText(lotNumber);
});

// T-0064: clicar no espaço vazio do cartão e adicionar a dose de outro local digitando só a data. O espaço já
// traz a linha, a dose e o local; a dose aparece no espaço e não vai para o DataSUS (L9).
test("no cartão, o administrador clica em Adicionar no espaço vazio e registra a dose digitando só a data", async () => {
  await page.setViewportSize({ width: 375, height: 900 });
  // O modelo infantil, escolhido no teste anterior, continua na tela.
  await expect(page.getByRole("button", { name: "Infantil", exact: true })).toHaveAttribute("aria-pressed", "true");
  const slot = page.getByRole("group", { name: "Febre Amarela · 2ª dose" });
  await expect(slot).not.toContainText("Outro local");
  await expect(page.getByRole("group", { name: "Febre Amarela · 1ª dose" }).getByRole("button")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("cartao-adicionar-375.png"), fullPage: true });
  await slot.getByRole("button", { name: "Adicionar dose: Febre Amarela · 2ª dose" }).click();
  const dialog = page.getByRole("dialog", { name: "Adicionar dose ao cartão" });
  await expect(dialog).toContainText("Febre Amarela · 2ª dose");
  const vaccine = dialog.getByLabel("Vacina", { exact: true });
  await expect(vaccine).toBeEnabled();
  // Uma vacina da linha no catálogo já vem escolhida; várias, a pessoa escolhe; nenhuma, "fora do catálogo".
  if (!(await vaccine.inputValue())) await vaccine.selectOption({ index: 2 });
  await expect(dialog.getByLabel("Dose")).toHaveValue("D2");
  await expect(dialog.getByLabel("Data da aplicação")).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("cartao-adicionar-dialogo-375.png") });
  await dialog.getByLabel("Data da aplicação").fill("2021-06-15");
  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && /\/api\/v1\/patients\/[^/]+\/external-doses$/.test(new URL(r.url()).pathname),
  );
  await dialog.getByRole("button", { name: "Registrar dose" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({
    dose: "D2",
    appliedOn: "2021-06-15",
    place: "public_network",
    source: "vaccination_card",
  });
  await expect(dialog).toHaveCount(0);
  await expect(slot).toContainText("Outro local");
  await expect(slot).toContainText("15/06/2021");
  await expect(slot.getByRole("button", { name: /^Adicionar dose/ })).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 720 });
});

// Envio ao DataSUS (T-0045): o painel dos envios com a API real, nas três larguras e nos dois temas.
test("painel dos envios ao DataSUS: o envio da aplicação aparece, com axe e sem rolagem em 375, 768 e 1440 px", async () => {
  test.setTimeout(240_000);
  for (const theme of ["light", "dark"] as const)
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate((t) => localStorage.setItem("theme", t), theme);
      const listed = page.waitForResponse(
        (r) => r.request().method() === "GET" && new URL(r.url()).pathname === "/api/v1/official-records",
      );
      await page.goto("/aplicacoes/envios");
      expect((await listed).status()).toBe(200);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(page.getByRole("heading", { level: 1, name: "Envios ao DataSUS (RNDS)" })).toBeVisible();
      await expect(page.getByText("Carregando envios…")).toHaveCount(0);
      // Tabela nas telas largas, cartões nas estreitas: a pessoa aparece em uma das duas.
      await expect(page.getByText(PERSON).filter({ visible: true }).first()).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.mouse.move(0, 0);
      await expect(async () => {
        await page.waitForFunction(() =>
          document.getAnimations().every((a) => a.playState !== "running" && !a.pending),
        );
        const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
      }).toPass({ timeout: 8000, intervals: [200, 500, 1000] });
      if (width === 1440)
        await page.screenshot({ path: test.info().outputPath(`envios-${theme}.png`), fullPage: true });
    }
  await page.evaluate(() => localStorage.removeItem("theme"));
});

test("nenhum nome nem CPF da pessoa em URL", () => {
  for (const url of urls) {
    expect(url).not.toContain(PERSON);
    expect(url).not.toContain(CPF);
  }
});
