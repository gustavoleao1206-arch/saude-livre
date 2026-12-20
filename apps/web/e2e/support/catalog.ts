import { expect, type Page } from "@playwright/test";

/** O catálogo novo está ligado nas unidades de demonstração desta execução (ADR-0060)? */
export const NEW_CATALOG = process.env.CATALOG_WORKSPACE_UNITS === "*";

/**
 * Leva ao catálogo anterior, que continua no ar como retorno. Com o novo ligado, troca pela própria tela, como faz
 * quem usa; a escolha fica no navegador e as próximas visitas já abrem o anterior.
 */
export async function openClassicCatalog(page: Page) {
  await page.goto("/catalogo");
  if (!NEW_CATALOG) return;
  const workspace = page.locator("[data-catalog-workspace]");
  const back = page.getByRole("button", { name: "Usar o catálogo novo" });
  await expect(workspace.or(back)).toBeVisible();
  if (await back.isVisible()) return;
  await page.getByRole("button", { name: "Opções do catálogo" }).click();
  await page.getByRole("menuitem", { name: "Usar o catálogo anterior" }).click();
  await expect(back).toBeVisible();
}
