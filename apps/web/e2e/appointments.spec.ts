// M07a (T-0028) e M07c (T-0074, ADR-0044): E2E com mocks das telas da AGENDA, pela API fictícia
// (e2e/support/fake-appointments-api.ts), com o mock por trás do HTTP. O mundo nasce aberto todos os dias
// (`openEveryDay`, das 00:00 às 23:30) e com um agendamento de hoje da pessoa do mock ("Ana Exemplo", dose comprada e
// reservada). O encaixe e o fluxo que cruza os módulos (agendar a dose vendida, chegada, venda e aplicação no lote
// reservado) estão no E2E de ponta a ponta (appointments-real.spec.ts): o encaixe escolhe a pessoa pelo cadastro, que
// no mundo fictício é outro mock.
import AxeBuilder from "@axe-core/playwright";
import { addDays, localDateTimeOf } from "@sl/contracts";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

/** O cartão do agendamento semeado na grade (dia, semana e fila): "Ana Exemplo · HH:MM · situação". */
const ENTRY = /^Ana Exemplo · \d{2}:\d{2} · /;
const VIEWS = ["Dia", "Semana", "Mês", "Lista", "Fila"] as const;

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
const noHorizontalScroll = (page: Page) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
async function openAgenda(page: Page) {
  await page.goto("/agendamentos");
  await settled(page);
  await expect(page.getByText(/^Atualizado às /)).toBeVisible();
}
async function view(page: Page, name: (typeof VIEWS)[number]) {
  await page.getByRole("tab", { name, exact: true }).click();
  await expect(page.getByRole("tab", { name, exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText(/^Atualizado às /)).toBeVisible();
}
/** Abre o painel de ações do agendamento semeado, a partir da grade do dia. */
async function openPanel(page: Page) {
  await openAgenda(page);
  await view(page, "Dia");
  await page.getByRole("button", { name: ENTRY }).click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByRole("heading", { name: "Ana Exemplo" })).toBeVisible();
  return panel;
}
async function openSeeded(page: Page) {
  const panel = await openPanel(page);
  await panel.getByRole("link", { name: "Ver agendamento" }).click();
  await expect(page).toHaveURL(/\/agendamentos\/[0-9a-f-]{36}$/);
  await expect(page.locator("main").getByRole("heading", { level: 1, name: "Detalhe do agendamento" })).toBeVisible();
  await settled(page);
}

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 768, 1440])
    test(`agenda: axe ${theme} ${width}`, async ({ page, context }) => {
      test.setTimeout(240_000);
      await useProfile(context, "gerente");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      for (const url of ["/agendamentos/novo", "/agendamentos/pendencias", "/agendamentos/grade"]) {
        await page.goto(url);
        await settled(page);
        await expect(page.locator("main").getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await noHorizontalScroll(page);
        await axe(page);
      }
      await openAgenda(page);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      for (const name of VIEWS) {
        await view(page, name);
        await noHorizontalScroll(page);
        await axe(page);
      }
      await openSeeded(page);
      await noHorizontalScroll(page);
      await axe(page);
    });

test("a agenda abre na semana no computador e no dia no celular, e guarda a visão escolhida", async ({
  page,
  context,
}) => {
  await useProfile(context, "gerente");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openAgenda(page);
  await expect(page.getByRole("tab", { name: "Semana" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Grade da semana" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Indicadores do dia" })).toBeVisible();
  await expect(page.getByRole("button", { name: ENTRY })).toBeVisible();

  await view(page, "Dia");
  await expect(page.getByRole("region", { name: "Grade do dia" })).toBeVisible();
  // Depois das 23h já passou o último início da grade. Confira as vagas de amanhã
  // e volte a hoje para validar o agendamento semeado nas demais visões.
  await expect(page.getByRole("button", { name: ENTRY })).toBeVisible();
  await page.getByRole("button", { name: "Próximo período", exact: true }).click();
  await expect(page.getByRole("button", { name: ENTRY })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Livre · / }).first()).toBeVisible();
  await page.getByRole("button", { name: "Hoje", exact: true }).click();
  await expect(page.getByRole("button", { name: ENTRY })).toBeVisible();
  await view(page, "Mês");
  await expect(page.getByRole("region", { name: "Calendário do mês" })).toBeVisible();
  await view(page, "Lista");
  await expect(page.getByRole("button", { name: /^Abrir ações · Ana Exemplo · / })).toBeVisible();
  await view(page, "Fila");
  await expect(page.getByRole("heading", { name: /^Fila de hoje · / })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ainda não chegaram · 1" })).toBeVisible();

  // A visão escolhida fica guardada no navegador (só a preferência; nada da pessoa).
  await page.reload();
  await settled(page);
  await expect(page.getByRole("tab", { name: "Fila" })).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => localStorage.getItem("sl:agenda:view"))).toBe("queue");

  // No celular, sem preferência guardada, a agenda abre no dia.
  await page.evaluate(() => localStorage.removeItem("sl:agenda:view"));
  await page.setViewportSize({ width: 375, height: 800 });
  await openAgenda(page);
  await expect(page.getByRole("tab", { name: "Dia" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Calendário e filtros" })).toBeVisible();
});

test("a Recepção registra a chegada, inicia e conclui o atendimento pela agenda", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await openAgenda(page);
  await expect(page.getByRole("link", { name: "+ Novo agendamento" })).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Encaixe" })).toBeVisible();
  await openSeeded(page);
  await expect(page.getByText(/Dose reservada no lote L-DEMO-01/).first()).toBeVisible();

  const panel = await openPanel(page);
  await panel.getByRole("button", { name: "Registrar chegada" }).click();
  // Na agenda, quem chegou aparece como "Aguardando atendimento" (o nome da situação na fila).
  await expect(panel.getByText("Aguardando atendimento", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Registrar chegada" })).toHaveCount(0);
  await panel.getByRole("button", { name: /^Iniciar atendimento · Ana Exemplo · / }).click();
  // Exato: "Saiu sem atendimento" também contém "em atendimento".
  await expect(panel.getByText("Em atendimento", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: /^Concluir · Ana Exemplo · / }).click();
  await expect(panel.getByText("Atendimento concluído", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  await view(page, "Fila");
  await expect(page.getByRole("heading", { name: "Concluídos e saídas · 1" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ainda não chegaram · 0" })).toBeVisible();
  // O link "Aplicar" é de quem aplica (a Recepção não tem `applications.write`).
  await expect(page.getByRole("link", { name: /^Aplicar ·/ })).toHaveCount(0);
});

test("o Próximo horário disponível leva ao novo agendamento com o horário escolhido", async ({ page, context }) => {
  await useProfile(context, "gerente");
  await openAgenda(page);
  await page.getByRole("button", { name: "Próximo horário disponível" }).click();
  const dialog = page.getByRole("dialog", { name: "Próximo horário disponível" });
  await expect(dialog.getByRole("heading", { name: "Primeiro horário livre" })).toBeVisible();
  await dialog
    .getByRole("link", { name: /^Agendar neste horário/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/agendamentos\/novo\?startsAt=/);
  await expect(page.locator("main").getByRole("heading", { level: 1, name: "Novo agendamento" })).toBeVisible();
  // O horário vai na URL só como data e hora; a pessoa é escolhida na tela.
  expect(new URL(page.url()).searchParams.get("startsAt")).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  await expect(page.getByLabel("Buscar pessoa por nome")).toBeVisible();
});

// T-0080: a Recepção cadastra a pessoa na própria tela do agendamento. O cadastro inteiro, com a pessoa escolhida e o
// agendamento em seguida, está no E2E de ponta a ponta (appointments-real.spec.ts); aqui, o formulário embutido abre
// sem navegar, passa no axe e cabe em 375 px.
test("a Recepção abre o cadastro de pessoa sem sair do novo agendamento", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await page.goto("/agendamentos/novo");
  await settled(page);
  const term = "Pessoa Sem Cadastro";
  await page.getByLabel("Buscar pessoa por nome").fill(term);
  await expect(page.getByText(`Nenhuma pessoa ativa encontrada para "${term}".`)).toBeVisible();
  await page.getByRole("button", { name: "Cadastrar nova pessoa" }).click();
  await expect(page.getByRole("heading", { level: 3, name: "Cadastro novo" })).toBeFocused();
  await expect(page.getByLabel(/^Nome civil/)).toHaveValue(term);
  await expect(page).toHaveURL(/\/agendamentos\/novo$/);
  await axe(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("button", { name: "Cadastrar nova pessoa" })).toBeFocused();
  await expect(page.getByLabel("Buscar pessoa por nome")).toHaveValue(term);
});

test("a lista de pendências avisa que o envio é simulado", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await page.goto("/agendamentos/pendencias");
  await settled(page);
  await expect(page.getByRole("heading", { level: 1, name: "Pendências da recepção" })).toBeVisible();
  await expect(page.getByText("Envio simulado: nenhuma mensagem sai de verdade")).toBeVisible();
});

test("o Gerente muda as vagas da grade, cria e remove uma exceção e volta ao padrão da rede", async ({
  page,
  context,
}) => {
  await useProfile(context, "gerente");
  await page.goto("/agendamentos/grade");
  await settled(page);
  await expect(page.getByRole("heading", { name: "Horário próprio da unidade" })).toBeVisible();
  await page.getByRole("button", { name: "Editar horário próprio" }).click();
  await page.getByLabel("Vagas por horário").fill("4");
  await page.getByRole("button", { name: "Salvar grade" }).click();
  await expect(page.getByText("Grade salva.").first()).toBeVisible();
  await page.reload();
  await settled(page);
  await page.getByRole("button", { name: "Editar horário próprio" }).click();
  await expect(page.getByLabel("Vagas por horário")).toHaveValue("4");
  await page.getByRole("button", { name: "Editar horário próprio" }).click();

  const day = addDays(localDateTimeOf(new Date(), "America/Maceio").date, 10);
  await page.getByRole("button", { name: "Nova exceção" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Data").fill(day);
  await dialog.getByLabel("Motivo").fill("Fechamento de teste");
  await dialog.getByRole("button", { name: "Criar exceção" }).click();
  await expect(page.getByText("Exceção criada.")).toBeVisible();
  const [y, m, d] = day.split("-");
  await page.getByRole("button", { name: `Ações: Exceção de ${d}/${m}/${y}` }).click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(page.getByText("Exceção removida.")).toBeVisible();

  // ADR-0044: a unidade pode voltar ao horário padrão da rede (seg–sex 08–18, sáb 08–12, 1 vaga por horário).
  await page.getByRole("button", { name: "Voltar ao padrão da rede" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmar padrão da rede" }).click();
  await expect(page.getByRole("heading", { name: "Horário padrão da rede" })).toBeVisible();
  await expect(page.getByText(/Horários de 30 minutos, 1 vaga por horário/)).toBeVisible();
  await page.getByRole("button", { name: "Usar horário próprio" }).click();
  await expect(page.getByLabel("Vagas por horário")).toHaveValue("1");
});

test("o Aplicador só vê a agenda: sem agendar, sem encaixe, sem chegada e sem a grade", async ({ page, context }) => {
  await useProfile(context, "aplicador");
  await openAgenda(page);
  await expect(page.getByRole("button", { name: ENTRY }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "+ Novo agendamento" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "+ Encaixe" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Configurações da agenda" })).toHaveCount(0);
  const panel = await openPanel(page);
  await expect(panel.getByRole("link", { name: "Ver agendamento" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Registrar chegada" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /^Remarcar/ })).toHaveCount(0);
  await page.goto("/agendamentos/grade");
  await expect(page.getByText(/Você não tem acesso a esta área/)).toBeVisible();
});
