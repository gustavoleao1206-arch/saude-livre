import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { PRODUCTION_BUILD } from "./support/env";
// Login de verdade (pela API fictícia): começa sem a sessão padrão dos outros specs.
test.use({ storageState: { cookies: [], origins: [] } });
async function audit(page: Page) {
  // Espera transições/animações terminarem: o axe não deve amostrar cores intermediárias
  // (ex.: botão voltando do estado "enviando"), o que tornava o teste instável sob carga.
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.filter((item) => item.impact === "serious" || item.impact === "critical")).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}
async function login(page: Page, email: string, password: string) {
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}
for (const width of [375, 768, 1440])
  for (const theme of ["light", "dark"]) {
    test.describe(`${width}px · ${theme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: theme === "dark" ? "dark" : "light" });
      test("primeiro acesso, nova senha, MFA, códigos e perfil acessíveis", async ({ page }) => {
        await page.goto("/login");
        await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
        await audit(page);
        await login(page, "novo@example.test", "Provisoria123!");
        await expect(page).toHaveURL(/\/login\/nova-senha$/);
        await audit(page);
        await page.getByLabel("Nova senha", { exact: true }).fill("Minha frase nova 2026!");
        await page.getByLabel("Confirme a nova senha").fill("Minha frase nova 2026!");
        await page.getByRole("button", { name: "Salvar nova senha" }).click();
        await expect(page).toHaveURL(/\/login\/mfa\/cadastro$/);
        await expect(page.getByRole("img", { name: /QR para cadastrar/ })).toBeVisible();
        await audit(page);
        await page.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
        await audit(page);
        await expect(page.getByRole("checkbox", { name: "Lembrar este dispositivo" })).toBeChecked();
        await page.getByLabel("Código do autenticador").fill("123 456");
        await page.getByRole("button", { name: "Ativar autenticador" }).click();
        await expect(page.getByRole("list", { name: "Códigos de recuperação" }).getByRole("listitem")).toHaveCount(10);
        await audit(page);
        await expect(page.getByRole("button", { name: "Continuar" })).toBeDisabled();
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: "Baixar .txt" }).click();
        expect((await download).suggestedFilename()).toBe("saude-livre-codigos-recuperacao.txt");
        await page.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
        await page.getByRole("button", { name: "Continuar" }).click();
        await expect(page).toHaveURL(/\/dashboard$/);
        // Acesso direto: o layout busca GET /me no servidor com o cookie emitido no login.
        await page.goto("/meu-perfil");
        await expect(page.getByText("novo@example.test", { exact: true })).toBeVisible();
        await audit(page);
      });
      test("login com MFA, autoenvio, erro e dispositivo compartilhado", async ({ page }) => {
        await page.goto("/login");
        await login(page, "mfa@example.test", "AcessoDemo123!");
        await expect(page).toHaveURL(/\/login\/mfa$/);
        await audit(page);
        await expect(page.getByRole("checkbox", { name: "Lembrar este dispositivo" })).toBeChecked();
        await page.getByLabel("Código do autenticador").fill("000000");
        await expect(page.getByLabel("Código do autenticador")).toHaveAttribute("aria-invalid", "true");
        await audit(page);
        await page.getByRole("checkbox", { name: "Lembrar este dispositivo" }).uncheck();
        await page.getByLabel("Código do autenticador").fill("123 456");
        await expect(page).toHaveURL(/\/dashboard$/);
      });
    });
  }

// T-0044: o build de produção (CI=1) não mostra o aviso de demonstração, nem no login nem na área logada. Desde a
// T-0059, o aviso vem da API (`demonstration` da marca pública e da sessão), e a API fictícia do build de produção
// responde como uma rede de dados reais.
test("build de produção sem o aviso de demonstração", async ({ page }) => {
  test.skip(!PRODUCTION_BUILD, "o aviso só some no build de produção");
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
  await expect(page.getByText(/Ambiente de demonstração|dados fictícios/i)).toHaveCount(0);
  await login(page, "opcional@example.test", "AcessoDemo123!");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("contentinfo")).toHaveText("SAÚDE LIVRE CRM");
  await expect(page.getByText(/Ambiente de demonstração|dados fictícios/i)).toHaveCount(0);
});

test("Meu perfil: ativar o MFA opcional pede a senha atual antes do QR (S2)", async ({ page }) => {
  await page.goto("/login");
  await login(page, "opcional@example.test", "AcessoDemo123!");
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto("/meu-perfil");
  const mfa = page.getByRole("region", { name: "Autenticação em duas etapas (MFA)" });
  await mfa.getByRole("button", { name: "Ativar MFA" }).click();
  await expect(mfa.getByText(/confirme sua senha atual antes de cadastrar/)).toBeVisible();
  await expect(mfa.getByRole("img", { name: /QR para cadastrar/ })).toHaveCount(0);
  await mfa.getByLabel("Senha atual").fill("senha errada");
  await mfa.getByRole("button", { name: "Confirmar senha" }).click();
  await expect(mfa.getByLabel("Senha atual")).toHaveAttribute("aria-invalid", "true");
  await mfa.getByLabel("Senha atual").fill("AcessoDemo123!");
  await mfa.getByRole("button", { name: "Confirmar senha" }).click();
  await expect(mfa.getByRole("img", { name: /QR para cadastrar/ })).toBeVisible();
  await audit(page);
});
