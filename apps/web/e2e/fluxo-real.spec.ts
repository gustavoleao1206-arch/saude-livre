// E2E de ponta a ponta contra a API REAL (só roda com E2E_FULLSTACK=1; ver README, "Testes E2E").
// Pré-requisito: banco com o `admin:bootstrap --demo` recém-executado e a senha provisória do
// administrador gravada em E2E_CREDENTIALS_FILE (--credentials-file). Dados fictícios.
//
// Fluxo: senha provisória → troca obrigatória → cadastro do MFA (TOTP calculado do segredo, RFC
// 6238) → dashboard com o usuário real → troca de unidade → Meu perfil (sessão atual e dispositivo
// confiável) → sair → novo login SEM MFA (dispositivo confiável) → sair.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { problemCodeInfo } from "@sl/contracts";
import { secondsLeftInStep, totp } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
const ADMIN_NAME = process.env.E2E_ADMIN_NAME ?? "Luis Thiago Leão Amorim";

function temporaryPassword(): string {
  const file = process.env.E2E_CREDENTIALS_FILE;
  if (!file) throw new Error("Defina E2E_CREDENTIALS_FILE (arquivo do admin:bootstrap --demo --credentials-file).");
  const match = /^Senha provisória: (\S+)$/m.exec(readFileSync(file, "utf8"));
  if (!match) throw new Error(`Senha provisória não encontrada em ${file}.`);
  return match[1]!;
}

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  const response = page.waitForResponse((r) => r.url().endsWith("/api/v1/auth/login"));
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  return response;
}

async function openUserMenu(page: Page) {
  await page.getByRole("button", { name: "Menu do usuário" }).click();
  return page.getByRole("menu");
}

async function signOut(page: Page) {
  const menu = await openUserMenu(page);
  const logout = page.waitForResponse((r) => r.url().endsWith("/api/v1/auth/logout"));
  await menu.getByRole("menuitem", { name: "Sair" }).click();
  expect((await logout).status()).toBe(204);
  await expect(page).toHaveURL(/\/login$/);
}

const sessionCookies = async (page: Page) =>
  (await page.context().cookies()).filter((cookie) => /sl_session$/.test(cookie.name));

test.describe.configure({ mode: "serial" });

test("rota da área logada sem cookie de sessão vai para /login", async ({ page }) => {
  const response = await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
  expect(response?.request().redirectedFrom()?.url()).toMatch(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
});

test("senha errada mostra a mensagem do catálogo", async ({ page }) => {
  const response = await login(page, ADMIN_EMAIL, `errada-${randomUUID()}`);
  expect(response.status()).toBe(401);
  await expect(page.getByText(problemCodeInfo("auth.invalid_credentials").message)).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect(await sessionCookies(page)).toEqual([]);
});

test("primeiro acesso completo, troca de unidade, perfil e novo login com dispositivo confiável", async ({ page }) => {
  test.setTimeout(120_000);
  // Gerada na hora (nada de senha fixa no repositório); longa e fora da lista de senhas comuns.
  const newPassword = `Frase E2E ${randomUUID()}`;

  await test.step("senha provisória leva à troca obrigatória", async () => {
    const response = await login(page, ADMIN_EMAIL, temporaryPassword());
    expect(await response.json()).toEqual({ status: "password_change_required" });
    await expect(page).toHaveURL(/\/login\/nova-senha$/);
    await page.getByLabel("Nova senha", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirme a nova senha").fill(newPassword);
    await page.getByRole("button", { name: "Salvar nova senha" }).click();
    await expect(page).toHaveURL(/\/login\/mfa\/cadastro$/);
  });

  await test.step("cadastro do MFA com o código calculado do segredo", async () => {
    await expect(page.getByRole("img", { name: /QR para cadastrar/ })).toBeVisible();
    const secret = (await page.locator("code").first().textContent())?.trim() ?? "";
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    await page.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
    await expect(page.getByRole("checkbox", { name: "Lembrar este dispositivo" })).toBeChecked();
    // Não envia um código a menos de 3 s de vencer.
    if (secondsLeftInStep() < 3) await page.waitForTimeout(secondsLeftInStep() * 1000 + 200);
    await page.getByLabel("Código do autenticador").fill(totp(secret));
    await page.getByRole("button", { name: "Ativar autenticador" }).click();
    await expect(page.getByRole("list", { name: "Códigos de recuperação" }).getByRole("listitem")).toHaveCount(10);
    await page.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
    await page.getByRole("button", { name: "Continuar" }).click();
  });

  await test.step("dashboard com o usuário real da sessão", async () => {
    await expect(page).toHaveURL(/\/dashboard$/);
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
    await page.getByRole("option", { name: new RegExp(target) }).click();
    expect((await change).status()).toBe(200);
    await expect(page.getByRole("combobox", { name: `Unidade ativa: ${target}` })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("combobox", { name: `Unidade ativa: ${target}` })).toBeVisible();
  });

  await test.step("Meu perfil lista a sessão atual e o dispositivo confiável", async () => {
    const menu = await openUserMenu(page);
    await menu.getByRole("menuitem", { name: "Meu perfil" }).click();
    await expect(page).toHaveURL(/\/meu-perfil$/);
    await expect(page.getByText(ADMIN_EMAIL, { exact: true })).toBeVisible();
    await expect(page.getByText("Autenticador ativo.", { exact: false })).toBeVisible();
    await expect(page.getByRole("region", { name: "Sessões ativas" }).getByText(/· Esta sessão/)).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Dispositivos confiáveis" }).getByText(/· Este dispositivo/),
    ).toBeVisible();
  });

  await test.step("sair encerra a sessão e mantém o dispositivo confiável", async () => {
    await signOut(page);
    expect(await sessionCookies(page)).toEqual([]);
    expect((await page.context().cookies()).some((cookie) => /sl_mfa_trust$/.test(cookie.name))).toBe(true);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login$/);
  });

  await test.step("novo login com a senha nova não pede MFA (dispositivo confiável)", async () => {
    const response = await login(page, ADMIN_EMAIL, newPassword);
    expect(await response.json()).toEqual({ status: "authenticated" });
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    await signOut(page);
  });
});
