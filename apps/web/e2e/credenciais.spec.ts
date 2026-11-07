// Formulários de credencial ANTES da hidratação (JavaScript desligado, lento ou com erro):
// o envio nativo nunca pode gerar GET com a senha/código na URL (histórico, logs da borda, Referer).
// Defesas: method="post", botão de envio desabilitado até hidratar e o proxy limpando a query.
import { expect, test, type Page } from "@playwright/test";
import { WEB_ORIGIN } from "./support/env";

const SECRET = "SegredoDeTeste123";

test.use({ storageState: { cookies: [], origins: [] } });

const FORMS: ReadonlyArray<{ path: string; fill: (page: Page) => Promise<void>; last: string }> = [
  {
    path: "/login",
    fill: async (page) => {
      await page.getByLabel("E-mail", { exact: true }).fill("a@b.test");
      await page.getByLabel("Senha", { exact: true }).fill(SECRET);
    },
    last: "Senha",
  },
  {
    path: "/login/nova-senha",
    fill: async (page) => {
      await page.getByLabel("Nova senha", { exact: true }).fill(SECRET);
      await page.getByLabel("Confirme a nova senha").fill(SECRET);
    },
    last: "Confirme a nova senha",
  },
  {
    path: "/login/mfa",
    fill: async (page) => {
      await page.getByLabel("Código do autenticador").fill("123456");
    },
    last: "Código do autenticador",
  },
];

test.describe("sem JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  for (const form of FORMS)
    test(`${form.path}: envio nativo não põe credenciais na URL`, async ({ page }) => {
      await page.goto(form.path);
      await expect(page.getByRole("button", { name: /Entrar|Salvar nova senha|Verificar código/ })).toBeDisabled();
      await expect(page.locator("form").first()).toHaveAttribute("method", "post");

      // Enter no último campo: o botão padrão desabilitado impede o envio implícito.
      await form.fill(page);
      await page.getByLabel(form.last, { exact: true }).press("Enter");
      await page.waitForLoadState("load");
      expect(page.url()).toBe(`${WEB_ORIGIN}${form.path}`);

      // Envio forçado (como o de um gerenciador de senhas): vai por POST, sem query na URL.
      await form.fill(page);
      const navigation = page.waitForEvent("framenavigated");
      await page
        .locator("form")
        .first()
        .evaluate((element: HTMLFormElement) => element.submit());
      await navigation;
      await page.waitForLoadState("load");
      expect(new URL(page.url()).search).toBe("");
      expect(page.url()).not.toContain(SECRET);
      expect(await page.content()).not.toContain(SECRET);
    });
});

for (const [path, query] of [
  ["/login", `email=a%40b.test&password=${SECRET}`],
  ["/login/nova-senha", `newPassword=${SECRET}&confirmation=${SECRET}`],
  ["/login/mfa", "code=123456&rememberDevice=on"],
  ["/login/mfa", `recoveryCode=${SECRET}`],
  ["/meu-perfil", `currentPassword=${SECRET}&newPassword=${SECRET}`],
] as const)
  test(`${path}?${query.split("=")[0]}=… volta sem a query`, async ({ page }) => {
    const response = await page.goto(`${path}?${query}`);
    // /meu-perfil sem sessão termina no /login (a query some antes disso).
    expect(new URL(page.url()).search).toBe("");
    expect(page.url()).not.toContain(SECRET);
    expect(await response!.text()).not.toContain(SECRET);
    // Só a primeira requisição (a digitada) tinha a query: o primeiro redirecionamento a descarta.
    const chain = [];
    for (let request = response!.request(); request; request = request.redirectedFrom()!) chain.unshift(request.url());
    expect(chain[0]).toBe(`${WEB_ORIGIN}${path}?${query}`);
    for (const url of chain.slice(1)) expect(url).not.toContain(SECRET);
  });
