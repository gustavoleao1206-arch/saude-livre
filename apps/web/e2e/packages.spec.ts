// M09 (T-0027): E2E com mocks das telas de PACOTES DE VACINAÇÃO, pela API fictícia (e2e/support/fake-commerce-api.ts),
// com os mocks da T-0027 por trás do HTTP (`src/mocks/packages` e `src/mocks/commerce`). O mundo nasce sem pacote e sem
// termo: o Administrador monta o pacote e publica o termo pela tela, e a venda usa o pagador sintético do mock.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { getMockSession } from "../src/mocks/session";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

// Este arquivo preserva a regressão clássica inclusive quando a nova central está disponível.
test.beforeEach(async ({ page }) => {
  if (process.env.PACKAGE_WORKSPACE_UNITS !== "*" && process.env.SALES_DESK_UNITS !== "*") return;
  const keys = (["admin", "recepcao"] as const).map((profile) => {
    const s = getMockSession(profile);
    return [s.tenant.id, s.user.id, s.activeUnitId].join(".");
  });
  await page.addInitScript((keys) => {
    for (const key of keys) {
      sessionStorage.setItem("sales-view." + key, "classic");
      if (location.pathname === "/pacotes/vendidos") sessionStorage.removeItem("package-view." + key);
      else sessionStorage.setItem("package-view." + key, "classic");
    }
  }, keys);
});

async function settled(page: Page) {
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
}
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
async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
async function confirmIfAsked(scope: Page | Locator) {
  const check = scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
}

/** Monta o pacote pela tela (gripe, 2 doses com 30 dias de intervalo) e devolve a URL do detalhe. */
async function createPackage(page: Page, name: string): Promise<string> {
  await page.goto("/pacotes/novo");
  await settled(page);
  await page.getByLabel("Nome do pacote", { exact: true }).fill(name);
  const vaccine = page.getByLabel("Vacina 1", { exact: true });
  const option = vaccine.locator("option", { hasText: /Influenza|Gripe/i }).first();
  await vaccine.selectOption((await option.getAttribute("value"))!);
  await page.getByLabel("Número de doses da vacina 1", { exact: true }).fill("2");
  await page.getByLabel("Intervalo sugerido em dias da vacina 1", { exact: true }).fill("30");
  await confirmIfAsked(page);
  await page.getByRole("button", { name: "Salvar pacote", exact: true }).click();
  await page.getByRole("link", { name: `Abrir ${name}`, exact: true }).click();
  await expect(page).toHaveURL(/\/pacotes\/[0-9a-f-]{36}$/);
  await settled(page);
  await expect(page.locator("main").getByRole("heading", { level: 1, name: "Detalhes do pacote" })).toBeVisible();
  await expect(page.locator("main").getByRole("heading", { name })).toBeVisible();
  return page.url();
}

/** Rascunho e publicação do termo pela tela. */
async function publishTerm(page: Page) {
  await page.goto("/pacotes/termo");
  await settled(page);
  await page.getByRole("button", { name: "Novo rascunho", exact: true }).click();
  const draft = page.getByRole("dialog");
  await draft
    .getByLabel("Texto do termo", { exact: true })
    .fill("Termo de adesão ao pacote de vacinação (texto de teste).");
  await confirmIfAsked(draft);
  await draft.getByRole("button", { name: "Salvar rascunho", exact: true }).click();
  await page.getByRole("button", { name: "Publicar versão 1", exact: true }).click();
  const publish = page.getByRole("dialog");
  await expect(publish.getByText(/o texto não muda/i)).toBeVisible();
  await confirmIfAsked(publish);
  await publish.getByRole("button", { name: "Confirmar publicação", exact: true }).click();
  await expect(page.getByText(/Versão 1 · Publicado · Atual/)).toBeVisible();
}

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1440])
    test(`pacotes: axe e largura ${theme} ${width}`, async ({ page, context }) => {
      test.setTimeout(180_000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      const detail = await createPackage(page, "Pacote gripe E2E");
      await publishTerm(page);
      for (const url of ["/pacotes", "/pacotes/novo", "/pacotes/termo", new URL(detail).pathname]) {
        await page.goto(url);
        await settled(page);
        await expect(page.locator("main").getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await fits(page);
        await axe(page);
      }
    });

test("a Recepção consulta o catálogo e o termo, sem as ações de gestão", async ({ page, context }) => {
  await useProfile(context, "admin");
  await createPackage(page, "Pacote da recepção");
  await publishTerm(page);
  // Mesmo mundo, outro perfil (os mocks guardam o estado por mundo).
  await useProfile(context, "recepcao");
  await page.goto("/pacotes");
  await settled(page);
  await expect(page.getByText("Pacote da recepção")).toBeVisible();
  await expect(page.getByRole("link", { name: "Novo pacote" })).toHaveCount(0);
  await page.goto("/pacotes/termo");
  await settled(page);
  await expect(page.getByText(/Versão 1 · Publicado · Atual/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Novo rascunho" })).toHaveCount(0);
});

async function pickPerson(scope: Locator, page: Page, label: "Pagador" | "Beneficiário", name: string) {
  await scope.getByLabel(`Buscar ${label.toLowerCase()} por nome`, { exact: true }).fill("Ana Família");
  await expect(scope.getByText("1 resultados encontrados.")).toBeVisible();
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

test("vende o pacote: preço, rascunho com a composição, doses com a previsão e o termo para assinatura", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await createPackage(page, "Pacote venda E2E");
  await publishTerm(page);

  // Preço do pacote na rede.
  await page.goto("/vendas/precos");
  await settled(page);
  await page.getByRole("button", { name: "Novo preço", exact: true }).click();
  const price = page.getByRole("dialog");
  await price.getByLabel("Tipo do item", { exact: true }).selectOption("package");
  await expect(
    price.getByLabel("Item", { exact: true }).locator("option", { hasText: "Pacote venda E2E" }),
  ).toHaveCount(1);
  await price.getByLabel("Item", { exact: true }).selectOption({ label: "Pacote venda E2E" });
  await price.getByLabel("Origem do preço", { exact: true }).selectOption("network");
  await price.getByLabel("Novo preço", { exact: true }).fill("180,00");
  await confirmIfAsked(price);
  await price.getByRole("button", { name: "Cadastrar preço", exact: true }).click();
  await expect(page.locator("main").getByText("Pacote venda E2E", { exact: true }).first()).toBeVisible();

  // Venda a pessoa com o pacote.
  await page.goto("/vendas/nova");
  await settled(page);
  const main = page.locator("main");
  await pickPerson(main, page, "Pagador", "Ana Família Exemplo");
  await main.getByLabel("Tipo do item", { exact: true }).selectOption("package");
  await main.getByLabel("Pacote", { exact: true }).selectOption({ label: "Pacote venda E2E" });
  await expect(main.getByText(/Influenza sintética × 2/)).toBeVisible();
  await expect(main.getByLabel("Quando aplicar", { exact: true })).toHaveCount(0);
  await pickPerson(main, page, "Beneficiário", "Ana Família Exemplo");
  await main.getByRole("button", { name: "Salvar rascunho", exact: true }).click();
  await expect(page.getByText("Rascunho salvo. Confira os valores antes de confirmar a venda.")).toBeVisible();
  await page.getByRole("button", { name: "Confirmar venda", exact: true }).click();
  await confirmIfAsked(page.getByRole("dialog"));
  await page.getByRole("dialog").getByRole("button", { name: "Confirmar operação", exact: true }).click();
  await page.getByRole("link", { name: "Abrir detalhes da venda" }).click();
  await settled(page);

  // Doses do pacote: "dose N de M", a previsão e o aviso antes de pago.
  await expect(main.getByText(/dose 1 de 2/i).first()).toBeVisible();
  await expect(main.getByText(/dose 2 de 2/i).first()).toBeVisible();
  await expect(main.getByText("A primeira dose só é aplicada com o pacote pago")).toBeVisible();
  const saleUrl = page.url();

  // Termo para assinatura, com o texto da versão gravada.
  await page
    // Com a ficha nova (ADR-0065), o mesmo endereço abre "Contratação e termo".
    .getByRole("link", { name: /Imprimir termo do pacote|Contratação e termo/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/vendas\/[0-9a-f-]{36}\/pacote\/[0-9a-f-]{36}$/);
  await settled(page);
  await expect(page.getByText("Termo de adesão ao pacote de vacinação (texto de teste).")).toBeVisible();
  await expect(page.getByText(/Este documento não é nota fiscal/)).toBeVisible();
  const termUrl = page.url();

  // A mesma venda alimenta Pacotes vendidos. O filtro e o foco sobrevivem à ficha.
  if (process.env.PACKAGE_WORKSPACE_UNITS === "*")
    for (const theme of ["light", "dark"] as const)
      for (const width of [390, 768, 1280]) {
        await page.evaluate((t) => localStorage.setItem("theme", t), theme);
        await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1280 ? 800 : 1024 });
        await page.goto("/pacotes/vendidos");
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        const search = page.getByRole("searchbox", { name: /Buscar por paciente/ });
        await page.getByRole("button", { name: "Localizar paciente" }).click();
        await expect(search).toBeFocused();
        await search.fill("ana familia");
        const open = page.getByRole("button", { name: /Abrir ficha de Ana Família Exemplo/ });
        await expect(open).toBeVisible();
        const capture = async (name: string) => {
          await fits(page);
          await axe(page);
          if (process.env.CCA_EVIDENCE)
            await page.screenshot({
              path: process.env.CCA_EVIDENCE + "/pacotes-" + name + "-" + theme + "-" + width + ".png",
              fullPage: false,
              animations: "disabled",
            });
        };
        await capture("vendidos");
        await open.focus();
        await page.keyboard.press("Enter");
        const detail = page.getByRole("dialog");
        await expect(detail.getByText(/0 de 2 doses aplicadas · 2 a agendar/)).toBeVisible();
        await expect(detail.getByText(/A definir pela equipe clínica/)).toHaveCount(2);
        await expect(detail.getByRole("link", { name: "Usar dose do pacote" })).toHaveCount(0);
        await capture("ficha");
        await detail.getByRole("button", { name: "Agendar próxima dose" }).click();
        await expect(detail.getByRole("region", { name: "Linha do tempo por dose" })).toBeFocused();
        await expect(detail.getByRole("link", { name: "Agendar dose" })).toHaveCount(2);
        await capture("linha-do-tempo");
        await page.keyboard.press("Escape");
        await expect(open).toBeFocused();
        await expect(search).toHaveValue("ana familia");
        await page.getByRole("link", { name: "Retornos no CRM" }).click();
        await expect(page.getByLabel("Somente doses de pacotes")).toBeChecked();
        await page
          .getByText(/Prévia do contato/)
          .first()
          .click();
        await expect(page.getByText(/Nenhuma mensagem foi enviada/).first()).toBeVisible();
        await capture("retornos-crm");
      }

  // A venda com as doses e o termo, nos dois temas e nas três larguras.
  for (const theme of ["light", "dark"] as const)
    for (const width of [375, 768, 1440]) {
      await page.evaluate((t) => localStorage.setItem("theme", t), theme);
      await page.setViewportSize({ width, height: 1000 });
      for (const url of [saleUrl, termUrl]) {
        await page.goto(url);
        await settled(page);
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await fits(page);
        await axe(page);
      }
    }
});
