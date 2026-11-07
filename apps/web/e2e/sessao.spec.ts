// Sessão do shell com a API fictícia: proteção de rota no proxy, troca de unidade persistida no
// servidor (PUT /me/active-unit + GET /me) e "Sair" pela API. O mesmo fluxo contra a API real está
// em fluxo-real.spec.ts.
import { expect, test } from "@playwright/test";
import { useProfile } from "./support/env";

test.describe("sem sessão", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  for (const path of ["/", "/dashboard", "/usuarios/10000000-0000-4000-8000-000000000004", "/meu-perfil"])
    test(`${path} leva ao login`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
    });
});

test("troca de unidade vale no servidor e sair encerra a sessão", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/dashboard");
  await page.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" }).click();
  await page.getByRole("option", { name: /Boa Viagem/ }).click();
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();
  await expect(page.getByText("Unidade alterada para Boa Viagem")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();

  await page.getByRole("button", { name: "Menu do usuário" }).click();
  await page.getByRole("menuitem", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await context.cookies()).filter((cookie) => /sl_session$/.test(cookie.name))).toEqual([]);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
});
