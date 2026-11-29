// M11 modo A (T-0026): E2E com mocks das telas do CRM, pela API fictícia (e2e/support/fake-commerce-api.ts), com o mock
// da T-0026 por trás do HTTP (`src/mocks/crm`). O mundo nasce com três pessoas sintéticas nas doses compradas; a lista
// de oportunidades depende do termo de "Ofertas pelo histórico vacinal" (o jurídico ainda vai aprovar), e a tela avisa.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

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
// No mock de pacientes, o termo de "Ofertas pelo histórico vacinal" nasce publicado (dados fictícios): a tela mostra o
// lembrete de uso. O aviso sem termo (o caso real até o jurídico aprovar) está nos testes de componente da T-0026.
const OFFERS_NOTICE = /Ofertas só para quem autorizou, pelo canal autorizado/;

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1440])
    test(`crm: axe e largura ${theme} ${width}`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await useProfile(context, "recepcao");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await page.goto("/crm");
      await settled(page);
      await expect(page.locator("main").getByRole("heading", { level: 1, name: "Lista de contatos" })).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(page.getByText("Ana Exemplo CRM").first()).toBeVisible();
      await fits(page);
      await axe(page);
      await page.getByRole("tab", { name: "Oportunidades" }).click();
      await settled(page);
      await expect(page.getByText(OFFERS_NOTICE)).toBeVisible();
      await fits(page);
      await axe(page);
      await page.getByRole("tab", { name: "Doses compradas" }).click();
      await settled(page);
      await page.getByRole("button", { name: "Registrar contato" }).first().click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await fits(page);
      await axe(page);
      await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
      await page.goto("/crm/historico");
      await settled(page);
      await expect(page.locator("main").getByRole("heading", { level: 1 })).toBeVisible();
      await fits(page);
      await axe(page);
    });

test("a Recepção registra o contato sem texto livre: não atendeu fica, vai à unidade sai, e o histórico mostra", async ({
  page,
  context,
}) => {
  await useProfile(context, "recepcao");
  await page.goto("/crm");
  await settled(page);
  const card = (name: string) =>
    page.locator("main").locator("article, li, tr, section").filter({ hasText: name }).first();

  // Não atendeu: a pessoa fica na lista, com o último contato.
  await card("Ana Exemplo CRM").getByRole("button", { name: "Registrar contato" }).click();
  let dialog = page.getByRole("dialog");
  await expect(dialog.locator("textarea")).toHaveCount(0);
  await expect(dialog.getByText("A conversa não fica no sistema.")).toBeVisible();
  await dialog.getByLabel("Canal").selectOption("whatsapp");
  await dialog.getByLabel("Resultado").selectOption("no_answer");
  await dialog.getByRole("button", { name: "Salvar contato" }).click();
  await expect(dialog).toHaveCount(0);
  await settled(page);
  await expect(card("Ana Exemplo CRM")).toContainText("Não atendeu");

  // O menor: quem atende é o responsável legal, só pelo WhatsApp; "vai à unidade" tira a pessoa da lista.
  await expect(card("Bia Menor Exemplo")).toContainText("Daniela Responsável Exemplo");
  await card("Bia Menor Exemplo").getByRole("button", { name: "Registrar contato" }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Canal").locator("option")).toHaveCount(1);
  await dialog.getByLabel("Resultado").selectOption("will_come");
  await dialog.getByRole("button", { name: "Salvar contato" }).click();
  await expect(page.getByText(/Sai das listas por 30 dias/)).toBeVisible();
  await settled(page);
  await expect(page.locator("main").getByText("Bia Menor Exemplo")).toHaveCount(0);

  // "Não quer mais receber" pede a confirmação antes de gravar.
  await card("Caio WhatsApp Exemplo").getByRole("button", { name: "Registrar contato" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Resultado").selectOption("opted_out");
  await expect(dialog.getByRole("button", { name: "Salvar contato" })).toBeDisabled();
  await dialog.getByText("Confirmo a retirada da autorização").click();
  await dialog.getByRole("button", { name: "Salvar contato" }).click();
  await settled(page);
  await expect(page.locator("main").getByText("Caio WhatsApp Exemplo")).toHaveCount(0);

  // Histórico do mais novo para o mais antigo, com o selo da autorização retirada.
  await page.goto("/crm/historico");
  await settled(page);
  const main = page.locator("main");
  await expect(main.getByText("Autorização retirada").first()).toBeVisible();
  await expect(main.getByText("Caio WhatsApp Exemplo").first()).toBeVisible();
  await expect(main.getByText("Daniela Responsável Exemplo").first()).toBeVisible();
});
