// M07a (T-0028): E2E com mocks das telas da AGENDA, pela API fictícia (e2e/support/fake-appointments-api.ts), com o
// mock da T-0028 por trás do HTTP. O mundo nasce com a grade aberta o dia inteiro e um agendamento de hoje da pessoa
// do mock ("Ana Exemplo", dose comprada e reservada). O fluxo que cruza os módulos (agendar a dose vendida, chegada,
// venda e aplicação no lote reservado) está no E2E de ponta a ponta (appointments-real.spec.ts).
import AxeBuilder from "@axe-core/playwright";
import { addDays, localDateTimeOf } from "@sl/contracts";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

const PERSON = /· Ana Exemplo$/;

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
async function openSeeded(page: Page) {
  await page.goto("/agendamentos");
  await settled(page);
  await page.getByRole("link", { name: PERSON }).click();
  await expect(page).toHaveURL(/\/agendamentos\/[0-9a-f-]{36}$/);
  await expect(page.locator("main").getByRole("heading", { level: 1, name: "Detalhe do agendamento" })).toBeVisible();
  await settled(page);
}

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1440])
    test(`agenda: axe ${theme} ${width}`, async ({ page, context }) => {
      test.setTimeout(180_000);
      await useProfile(context, "gerente");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      for (const url of ["/agendamentos", "/agendamentos/novo", "/agendamentos/pendencias", "/agendamentos/grade"]) {
        await page.goto(url);
        await settled(page);
        await expect(page.locator("main").getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await axe(page);
      }
      await openSeeded(page);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await axe(page);
    });

test("a Recepção vê o agendamento de hoje com a dose reservada e registra a chegada", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await page.goto("/agendamentos");
  await settled(page);
  await expect(page.getByRole("link", { name: "Novo agendamento" })).toBeVisible();
  await expect(page.getByRole("link", { name: PERSON })).toBeVisible();
  await expect(page.getByText(/Dose reservada no lote L-DEMO-01/).first()).toBeVisible();
  await openSeeded(page);
  await page.getByRole("button", { name: "Registrar chegada" }).click();
  await expect(page.getByText("Chegou").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Registrar chegada" })).toHaveCount(0);
  // Na agenda, a pessoa fica como "Chegou"; o link "Aplicar" é de quem aplica (a Recepção não tem `applications.write`).
  await page.goto("/agendamentos");
  await settled(page);
  await expect(page.getByText("Chegou").first()).toBeVisible();
  await expect(page.getByRole("link", { name: /^Aplicar ·/ })).toHaveCount(0);
});

test("a lista de pendências avisa que o envio é simulado", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await page.goto("/agendamentos/pendencias");
  await settled(page);
  await expect(page.getByRole("heading", { level: 1, name: "Pendências da recepção" })).toBeVisible();
  await expect(page.getByText("Envio simulado: nenhuma mensagem sai de verdade")).toBeVisible();
});

test("o Gerente muda as vagas da grade e cria e remove uma exceção", async ({ page, context }) => {
  await useProfile(context, "gerente");
  await page.goto("/agendamentos/grade");
  await settled(page);
  await page.getByLabel("Vagas por horário").fill("4");
  await page.getByRole("button", { name: "Salvar grade" }).click();
  await expect(page.getByText("Grade salva.")).toBeVisible();
  await page.reload();
  await settled(page);
  await expect(page.getByLabel("Vagas por horário")).toHaveValue("4");

  const day = addDays(localDateTimeOf(new Date(), "America/Maceio").date, 10);
  await page.getByRole("button", { name: "Nova exceção" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Data").fill(day);
  await dialog.getByLabel("Motivo").fill("Feriado de teste");
  await dialog.getByRole("button", { name: "Criar exceção" }).click();
  await expect(page.getByText("Exceção criada.")).toBeVisible();
  const [y, m, d] = day.split("-");
  await page.getByRole("button", { name: `Ações: Exceção de ${d}/${m}/${y}` }).click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(page.getByText("Exceção removida.")).toBeVisible();
});

test("o Aplicador só vê a agenda: sem agendar e sem a grade", async ({ page, context }) => {
  await useProfile(context, "aplicador");
  await page.goto("/agendamentos");
  await settled(page);
  await expect(page.getByRole("link", { name: PERSON })).toBeVisible();
  await expect(page.getByRole("link", { name: "Novo agendamento" })).toHaveCount(0);
  await openSeeded(page);
  await expect(page.getByRole("button", { name: "Registrar chegada" })).toHaveCount(0);
  await page.goto("/agendamentos/grade");
  await expect(page.getByText(/Você não tem acesso a esta área/)).toBeVisible();
});
