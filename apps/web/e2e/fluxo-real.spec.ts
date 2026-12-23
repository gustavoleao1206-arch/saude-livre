// E2E de ponta a ponta contra a API REAL (só roda com E2E_FULLSTACK=1; ver README, "Testes E2E").
// Pré-requisito: banco com o `admin:bootstrap --demo` recém-executado e a senha provisória do
// administrador gravada em E2E_CREDENTIALS_FILE (--credentials-file). Dados fictícios. A API roda
// com TRUST_PROXY=loopback e o web com WEB_TRUSTED_PROXY_HOPS=1: cada navegador manda o X-Forwarded-For
// que a borda gravaria (o teste faz o papel do proxy de borda).
//
// Fluxo (testes em série, sobre os mesmos navegadores):
// 1. sem cookie, cookie forjado e senha errada não entram;
// 2. senha provisória → troca obrigatória → cadastro do MFA, com /dashboard voltando à tela do passo
//    pendente (403 da API) em cada etapa;
// 3. dashboard com o usuário real, troca de unidade (também com um pedido ainda no ar, que saiu com o token
//    antigo), Meu perfil com o IP de quem conectou;
// 4. segundo navegador: MFA com código errado, TOTP com "Lembrar" desmarcado (sem cookie de
//    dispositivo confiável) e código de recuperação;
// 5. Meu perfil: encerrar as outras sessões (o segundo navegador volta ao login), remover o
//    dispositivo confiável (o próximo login pede MFA) e trocar a senha (gira o token, encerra as
//    outras sessões e revoga os dispositivos).
// No fim, a conta (senha atual, segredo e último passo TOTP) segue para o admin-real.spec.ts
// (support/fullstack-state.ts).
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { problemCodeInfo } from "@sl/contracts";
import { WEB_ORIGIN, sessionCookie } from "./support/env";
import { writeAdminState } from "./support/fullstack-state";
import { holdNextGet, type HeldRequest } from "./support/held-request";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
const ADMIN_NAME = process.env.E2E_ADMIN_NAME ?? "Luis Thiago Leão Amorim";

// IPs de documentação (RFC 5737). O primeiro navegador também manda um valor forjado à esquerda,
// que a borda preservaria e o web precisa descartar.
const MAIN_IP = "203.0.113.7";
const MAIN_FORWARDED_FOR = `6.6.6.6, ${MAIN_IP}`;
const OTHER_IP = "198.51.100.23";
const hint = (ip: string) => `IP: ${ip.split(".").slice(0, 2).join(".")}.x.x`;

test.use({ extraHTTPHeaders: { "X-Forwarded-For": MAIN_FORWARDED_FOR } });
test.describe.configure({ mode: "serial" });

function temporaryPassword(): string {
  const file = process.env.E2E_CREDENTIALS_FILE;
  if (!file) throw new Error("Defina E2E_CREDENTIALS_FILE (arquivo do admin:bootstrap --demo --credentials-file).");
  const match = /^Senha provisória: (\S+)$/m.exec(readFileSync(file, "utf8"));
  if (!match) throw new Error(`Senha provisória não encontrada em ${file}.`);
  return match[1]!;
}

// Estado compartilhado entre os testes (em série).
const state = {
  // Geradas na hora (nada de senha fixa no repositório); longas e fora da lista de senhas comuns.
  password: `Frase E2E ${randomUUID()}`,
  secret: "",
  recoveryCodes: [] as string[],
  /** Último passo TOTP aceito pela API (ela recusa repetir um passo já usado). */
  lastTotpStep: -1,
};
let main: BrowserContext;
let page: Page;
let other: BrowserContext;
let otherPage: Page;

async function newBrowser(browser: Browser, forwardedFor: string) {
  const context = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    extraHTTPHeaders: { "X-Forwarded-For": forwardedFor },
  });
  return { context, page: await context.newPage() };
}

test.beforeAll(async ({ browser }) => {
  ({ context: main, page } = await newBrowser(browser, MAIN_FORWARDED_FOR));
  ({ context: other, page: otherPage } = await newBrowser(browser, OTHER_IP));
});
test.afterAll(async () => {
  await main?.close();
  await other?.close();
  // O projeto `fullstack-admin` (admin-real.spec.ts) continua com esta conta.
  if (state.secret)
    writeAdminState({ password: state.password, secret: state.secret, lastTotpStep: state.lastTotpStep });
});

// A resposta que abre a sessão (`authenticated`) é conferida pelo status e pelo /dashboard, sem ler o corpo: ao
// entrar, o web troca o documento (navegação completa) e o corpo some junto. Os passos do login (MFA, nova senha)
// e os erros não trocam o documento, e o corpo continua legível.
async function login(target: Page, password: string) {
  await target.goto("/login");
  await target.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await target.getByLabel("Senha", { exact: true }).fill(password);
  const response = target.waitForResponse((r) => r.url().endsWith("/api/v1/auth/login"));
  await target.getByRole("button", { name: "Entrar", exact: true }).click();
  return response;
}

async function openUserMenu(target: Page) {
  await target.getByRole("button", { name: "Menu do usuário" }).click();
  return target.getByRole("menu");
}

async function signOut(target: Page) {
  const menu = await openUserMenu(target);
  const logout = target.waitForResponse((r) => r.url().endsWith("/api/v1/auth/logout"));
  await menu.getByRole("menuitem", { name: "Sair" }).click();
  expect((await logout).status()).toBe(204);
  await expect(target).toHaveURL(/\/login$/);
}

const cookiesOf = async (context: BrowserContext, suffix: "sl_session" | "sl_mfa_trust") =>
  (await context.cookies()).filter((cookie) => cookie.name.endsWith(suffix));

/** Próximo código TOTP aceitável: passo atual ou seguinte, sempre depois do último usado. */
async function nextTotp(): Promise<string> {
  let current = totpStep();
  const step = Math.max(state.lastTotpStep + 1, current);
  while (step > current + 1) {
    await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
    current = totpStep();
  }
  state.lastTotpStep = step;
  return totpAtStep(state.secret, step);
}

/** Código de 6 dígitos que não vale em nenhum passo da janela da API (±1). */
function wrongTotp(): string {
  const current = totpStep();
  const valid = new Set([-1, 0, 1, 2].map((delta) => totpAtStep(state.secret, current + delta)));
  for (let delta = 10; ; delta += 1) {
    const code = totpAtStep(state.secret, current + delta);
    if (!valid.has(code)) return code;
  }
}

async function verifyMfa(target: Page, code: string) {
  const response = target.waitForResponse((r) => r.url().endsWith("/api/v1/auth/mfa/verify"));
  // Seis dígitos enviam sozinhos.
  await target.getByLabel("Código do autenticador").fill(code);
  return response;
}

async function verifyRecoveryCode(target: Page, code: string, remember: boolean) {
  await target.getByRole("button", { name: "Usar código de recuperação" }).click();
  const checkbox = target.getByRole("checkbox", { name: "Lembrar este dispositivo" });
  if ((await checkbox.isChecked()) !== remember) await checkbox.click();
  await target.getByLabel("Código de recuperação").fill(code);
  const response = target.waitForResponse((r) => r.url().endsWith("/api/v1/auth/mfa/verify"));
  await target.getByRole("button", { name: "Verificar código" }).click();
  expect((await response).status()).toBe(200);
  await expect(target).toHaveURL(/\/dashboard$/);
}

async function openProfile(target: Page) {
  await target.goto("/meu-perfil");
  await expect(target.getByRole("heading", { level: 1, name: "Meu perfil" })).toBeVisible();
  await expect(target.getByText(ADMIN_EMAIL, { exact: true })).toBeVisible();
}

/**
 * A API recusa o pedido que saiu com o token antigo (a revogação continua valendo), mas a sessão nova fica: o cookie
 * não muda, o web refaz a leitura com o token atual e a página segue aberta, sem passar pelo login.
 */
async function expectStaleRequestKeepsSession(held: HeldRequest, token: string) {
  const path = new URL(page.url()).pathname;
  expect((await held.release()).status()).toBe(401);
  await expect.poll(() => held.statuses).toEqual([401, 200]);
  expect((await cookiesOf(main, "sl_session")).map((cookie) => cookie.value)).toEqual([token]);
  await page.reload();
  await expect(page).toHaveURL((url) => url.pathname === path);
}

async function confirmAction(target: Page) {
  const dialog = target.getByRole("dialog");
  await dialog.getByRole("button", { name: "Confirmar" }).click();
  await expect(dialog).toBeHidden();
}

test("rota da área logada sem cookie de sessão vai para /login", async ({ page: fresh }) => {
  const response = await fresh.goto("/dashboard");
  await expect(fresh).toHaveURL(/\/login$/);
  expect(response?.request().redirectedFrom()?.url()).toMatch(/\/dashboard$/);
  await expect(fresh.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
});

test("cookie de sessão forjado não abre a área logada (a API recusa e a página leva ao login)", async ({
  page: fresh,
  context,
}) => {
  // Um no formato dos tokens da API (43 caracteres base64url) e um qualquer.
  for (const value of [randomBytes(32).toString("base64url"), "forjado"]) {
    await context.clearCookies();
    await context.addCookies([sessionCookie(value)]);
    for (const path of ["/dashboard", "/meu-perfil"]) {
      await fresh.goto(path);
      await expect(fresh).toHaveURL(/\/login$/);
    }
  }
});

test("senha errada mostra a mensagem do catálogo", async ({ page: fresh, context }) => {
  const response = await login(fresh, `errada-${randomUUID()}`);
  expect(response.status()).toBe(401);
  await expect(fresh.getByText(problemCodeInfo("auth.invalid_credentials").message)).toBeVisible();
  await expect(fresh).toHaveURL(/\/login$/);
  expect(await cookiesOf(context, "sl_session")).toEqual([]);
});

test("primeiro acesso: troca obrigatória e cadastro do MFA, com os passos pendentes protegidos", async () => {
  test.setTimeout(120_000);

  await test.step("senha provisória leva à troca obrigatória; a área logada volta ao passo", async () => {
    const response = await login(page, temporaryPassword());
    expect(await response.json()).toEqual({ status: "password_change_required" });
    await expect(page).toHaveURL(/\/login\/nova-senha$/);
    // Sessão pré-autenticação: a API responde 403 com o passo pendente e a página leva até ele.
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login\/nova-senha$/);
  });

  await test.step("nova senha leva ao cadastro do MFA; a área logada volta ao passo", async () => {
    await page.getByLabel("Nova senha", { exact: true }).fill(state.password);
    await page.getByLabel("Confirme a nova senha").fill(state.password);
    await page.getByRole("button", { name: "Salvar nova senha" }).click();
    await expect(page).toHaveURL(/\/login\/mfa\/cadastro$/);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login\/mfa\/cadastro$/);
  });

  await test.step("cadastro do MFA com o código calculado do segredo", async () => {
    await expect(page.getByRole("img", { name: /QR para cadastrar/ })).toBeVisible();
    state.secret = (await page.locator("code").first().textContent())?.trim() ?? "";
    expect(state.secret).toMatch(/^[A-Z2-7]{32}$/);
    await page.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
    await expect(page.getByRole("checkbox", { name: "Lembrar este dispositivo" })).toBeChecked();
    await page.getByLabel("Código do autenticador").fill(await nextTotp());
    await page.getByRole("button", { name: "Ativar autenticador" }).click();
    const codes = page.getByRole("list", { name: "Códigos de recuperação" }).getByRole("listitem");
    await expect(codes).toHaveCount(10);
    state.recoveryCodes = (await codes.allTextContents()).map((code) => code.trim());
    expect(state.recoveryCodes.every((code) => /^[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(code))).toBe(true);
    await page.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
    await page.getByRole("button", { name: "Continuar" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await cookiesOf(main, "sl_mfa_trust")).toHaveLength(1);
  });
});

test("dashboard com o usuário real, troca de unidade e o IP de quem conectou em Meu perfil", async () => {
  await test.step("dashboard com o usuário real da sessão", async () => {
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    const menu = await openUserMenu(page);
    await expect(menu.getByText(ADMIN_NAME, { exact: true })).toBeVisible();
    await expect(menu.getByText(ADMIN_EMAIL, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("troca de unidade gravada no servidor", async () => {
    const selector = page.getByRole("combobox", { name: /^Unidade ativa: / });
    const before = (await selector.getAttribute("aria-label"))!.replace("Unidade ativa: ", "");
    const target = before === "Demo Salvador - Pituba" ? "Demo Recife - Boa Viagem" : "Demo Salvador - Pituba";
    await selector.click();
    const change = page.waitForResponse((r) => r.url().endsWith("/api/v1/me/active-unit"));
    // O item do seletor da unidade ativa tem o nome e a cidade; o filtro "Unidade" do painel gerencial tem só o nome.
    await page.getByRole("option", { name: new RegExp(`^${target} `) }).click();
    expect((await change).status()).toBe(200);
    await expect(page.getByRole("combobox", { name: `Unidade ativa: ${target}` })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("combobox", { name: `Unidade ativa: ${target}` })).toBeVisible();
  });

  await test.step("um pedido que saiu antes da troca de unidade não derruba a sessão", async () => {
    // O sino lê os avisos ao abrir a página: esse pedido fica no ar, com o token antigo, durante a troca.
    const held = await holdNextGet(page, main, "/api/v1/notifications");
    await page.goto("/dashboard");
    await held.sent;
    const tokenBefore = (await cookiesOf(main, "sl_session"))[0]!.value;
    const selector = page.getByRole("combobox", { name: /^Unidade ativa: / });
    const before = (await selector.getAttribute("aria-label"))!.replace("Unidade ativa: ", "");
    const target = before === "Demo Salvador - Pituba" ? "Demo Recife - Boa Viagem" : "Demo Salvador - Pituba";
    await selector.click();
    const change = page.waitForResponse((r) => r.url().endsWith("/api/v1/me/active-unit"));
    await page.getByRole("option", { name: new RegExp(`^${target} `) }).click();
    expect((await change).status()).toBe(200);
    await expect(page.getByRole("combobox", { name: `Unidade ativa: ${target}` })).toBeVisible();
    const tokenAfter = (await cookiesOf(main, "sl_session"))[0]!.value;
    expect(tokenAfter).not.toBe(tokenBefore);

    await expectStaleRequestKeepsSession(held, tokenAfter);
    await expect(page.getByRole("combobox", { name: `Unidade ativa: ${target}` })).toBeVisible();
  });

  await test.step("Meu perfil: sessão atual com o IP do cliente (não o do web nem o forjado)", async () => {
    const menu = await openUserMenu(page);
    await menu.getByRole("menuitem", { name: "Meu perfil" }).click();
    await expect(page).toHaveURL(/\/meu-perfil$/);
    await expect(page.getByText("Autenticador ativo.", { exact: false })).toBeVisible();
    const current = page
      .getByRole("region", { name: "Sessões ativas" })
      .getByRole("listitem")
      .filter({ hasText: "· Esta sessão" });
    await expect(current.getByText(hint(MAIN_IP), { exact: true })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Dispositivos confiáveis" }).getByText(/· Este dispositivo/),
    ).toBeVisible();
  });
});

test("sair mantém o dispositivo confiável e o novo login não pede MFA", async () => {
  await signOut(page);
  expect(await cookiesOf(main, "sl_session")).toEqual([]);
  expect(await cookiesOf(main, "sl_mfa_trust")).toHaveLength(1);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);

  const response = await login(page, state.password);
  expect(response.status()).toBe(200);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
});

test("outro navegador: MFA com código errado, TOTP sem lembrar o dispositivo e código de recuperação", async () => {
  test.setTimeout(120_000);

  await test.step("login pede o MFA (dispositivo novo)", async () => {
    const response = await login(otherPage, state.password);
    expect(await response.json()).toEqual({ status: "mfa_required" });
    await expect(otherPage).toHaveURL(/\/login\/mfa$/);
  });

  await test.step("código errado mostra a mensagem do catálogo", async () => {
    const response = await verifyMfa(otherPage, wrongTotp());
    expect(response.status()).toBe(401);
    expect((await response.json()).code).toBe("auth.mfa_invalid");
    await expect(otherPage.getByText(problemCodeInfo("auth.mfa_invalid").message).first()).toBeVisible();
    await expect(otherPage).toHaveURL(/\/login\/mfa$/);
  });

  await test.step("TOTP com 'Lembrar este dispositivo' desmarcado não grava o cookie de confiança", async () => {
    await otherPage.getByRole("checkbox", { name: "Lembrar este dispositivo" }).uncheck();
    const response = await verifyMfa(otherPage, await nextTotp());
    expect(response.status()).toBe(200);
    await expect(otherPage).toHaveURL(/\/dashboard$/);
    expect(await cookiesOf(other, "sl_mfa_trust")).toEqual([]);
    expect(await cookiesOf(other, "sl_session")).toHaveLength(1);
  });

  await test.step("sair e entrar de novo: MFA outra vez, agora com código de recuperação", async () => {
    await signOut(otherPage);
    const response = await login(otherPage, state.password);
    expect(await response.json()).toEqual({ status: "mfa_required" });
    await expect(otherPage).toHaveURL(/\/login\/mfa$/);
    await verifyRecoveryCode(otherPage, state.recoveryCodes[0]!, false);
    expect(await cookiesOf(other, "sl_mfa_trust")).toEqual([]);
  });
});

test("Meu perfil: IP de cada navegador e 'Encerrar todas as outras' devolve o outro navegador ao login", async () => {
  await openProfile(page);
  const sessions = page.getByRole("region", { name: "Sessões ativas" });
  await expect(sessions.getByRole("listitem")).toHaveCount(2);
  await expect(
    sessions.getByRole("listitem").filter({ hasText: "· Esta sessão" }).getByText(hint(MAIN_IP)),
  ).toBeVisible();
  await expect(
    sessions.getByRole("listitem").filter({ hasNotText: "· Esta sessão" }).getByText(hint(OTHER_IP)),
  ).toBeVisible();

  const revoke = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/me/sessions") && r.request().method() === "DELETE",
  );
  await sessions.getByRole("button", { name: "Encerrar todas as outras" }).click();
  await confirmAction(page);
  expect((await revoke).status()).toBe(204);
  await expect(sessions.getByRole("listitem")).toHaveCount(1);

  // O outro navegador: a sessão foi encerrada na API; a próxima página volta ao login.
  await otherPage.goto("/dashboard");
  await expect(otherPage).toHaveURL(/\/login$/);
});

test("remover o dispositivo confiável faz o próximo login pedir MFA", async () => {
  await openProfile(page);
  const devices = page.getByRole("region", { name: "Dispositivos confiáveis" });
  const remove = page.waitForResponse(
    (r) => /\/api\/v1\/me\/trusted-devices\/[0-9a-f-]{36}$/.test(r.url()) && r.request().method() === "DELETE",
  );
  await devices
    .getByRole("listitem")
    .filter({ hasText: "· Este dispositivo" })
    .getByRole("button", { name: /^Ações: Dispositivo/ })
    .click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" }).click();
  expect((await remove).status()).toBe(204);
  await expect(devices.getByText("Nenhum dispositivo confiável.")).toBeVisible();

  await signOut(page);
  const response = await login(page, state.password);
  expect(await response.json()).toEqual({ status: "mfa_required" });
  await expect(page).toHaveURL(/\/login\/mfa$/);
  // Lembrando de novo: o próximo passo confere que a troca de senha revoga o dispositivo.
  await verifyRecoveryCode(page, state.recoveryCodes[1]!, true);
  expect(await cookiesOf(main, "sl_mfa_trust")).toHaveLength(1);
});

test("trocar a senha em Meu perfil gira o token, encerra as outras sessões e revoga os dispositivos", async () => {
  test.setTimeout(120_000);
  const newPassword = `Frase E2E ${randomUUID()}`;

  await test.step("outro navegador com sessão aberta", async () => {
    await login(otherPage, state.password);
    await expect(otherPage).toHaveURL(/\/login\/mfa$/);
    await verifyRecoveryCode(otherPage, state.recoveryCodes[2]!, false);
  });

  await test.step("troca de senha, com um pedido ainda no ar que saiu com o token antigo", async () => {
    const held = await holdNextGet(page, main, "/api/v1/notifications");
    await openProfile(page);
    await held.sent;
    const tokenBefore = (await cookiesOf(main, "sl_session"))[0]!.value;
    const form = page.getByRole("region", { name: "Trocar senha" });
    await form.getByLabel("Senha atual").fill(state.password);
    await form.getByLabel("Nova senha", { exact: true }).fill(newPassword);
    await form.getByLabel("Confirme a nova senha").fill(newPassword);
    const change = page.waitForResponse((r) => r.url().endsWith("/api/v1/me/password"));
    await form.getByRole("button", { name: "Alterar senha" }).click();
    expect((await change).status()).toBe(204);
    await expect(page.getByText(/^Senha alterada\./)).toBeVisible();
    state.password = newPassword;

    // Token novo (Set-Cookie repassado pelo /api/*) e o cookie de confiança apagado.
    await expect.poll(async () => (await cookiesOf(main, "sl_session"))[0]?.value).not.toBe(tokenBefore);
    expect(await cookiesOf(main, "sl_mfa_trust")).toEqual([]);
    await expect(page.getByRole("region", { name: "Sessões ativas" }).getByRole("listitem")).toHaveCount(1);
    await expect(
      page.getByRole("region", { name: "Dispositivos confiáveis" }).getByText("Nenhum dispositivo confiável."),
    ).toBeVisible();
    await expectStaleRequestKeepsSession(held, (await cookiesOf(main, "sl_session"))[0]!.value);
    // A sessão atual continua valendo com o token novo.
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  });

  await test.step("o outro navegador voltou ao login", async () => {
    await otherPage.goto("/meu-perfil");
    await expect(otherPage).toHaveURL(/\/login$/);
  });

  await test.step("novo login com a senha nova pede MFA (dispositivo revogado) e entra com TOTP", async () => {
    await signOut(page);
    const response = await login(page, state.password);
    expect(await response.json()).toEqual({ status: "mfa_required" });
    await expect(page).toHaveURL(/\/login\/mfa$/);
    const verify = await verifyMfa(page, await nextTotp());
    expect(verify.status()).toBe(200);
    await expect(page).toHaveURL(/\/dashboard$/);
    await signOut(page);
  });
});
