// E2E de ponta a ponta da AGENDA NO CALENDÁRIO (M07, decisões CE1 a CE5, T-0058) contra a API REAL (só com
// E2E_FULLSTACK=1). Projeto `fullstack-calendar`: roda depois do fluxo-real.spec.ts e continua com a conta do
// administrador do `bootstrap --demo`. Cobre:
// - a "Visão" em Agendamentos (abas; o mês pela URL do painel) e o cartão "Agenda do mês" no Dashboard;
// - Meu perfil > Calendários: o aviso de LGPD antes de gerar, o endereço uma vez só, o .ics buscado de verdade (sem
//   nome de paciente), o painel fechado sem o endereço na tela e a revogação, depois da qual o .ics não responde;
// - "Calendários assinados" do administrador;
// - (T-0060) uma Recepção de duas unidades gera o link da outra sem trocar a unidade ativa;
// - axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type CreateUserResponse,
  type RoleList,
  type SessionContext,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const IP = "192.0.2.107";
const RECEPTION_IP = "192.0.2.108";
const RECEPTION_PASSWORD = `Senha calendário ${randomUUID()}`;
// Os rótulos da situação (CALENDAR_FEED_STATE_LABELS, em features/profile/calendar-feeds-data.ts).
const STATE = { active: "Em vigor", revoked: "Revogado" } as const;

test.describe.configure({ mode: "serial" });
test.use({ reducedMotion: "reduce" });

let account: FullstackAdminState;
let ctx: BrowserContext;
let admin: Page;

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
    extraHTTPHeaders: { "X-Forwarded-For": IP },
  });
  admin = await ctx.newPage();
});
test.afterAll(async () => {
  await ctx?.close();
});

async function adminTotp(): Promise<string> {
  let current = totpStep();
  const step = reserveAdminTotpStep();
  while (step > current + 1) {
    await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
    current = totpStep();
  }
  account.lastTotpStep = step;
  return totpAtStep(account.secret, step);
}

const settled = async (p: Page) => {
  await expect(p.getByText(/Carregando/)).toHaveCount(0);
};
/** axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro. */
async function visual(p: Page, what: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await p.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const width of [375, 768, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      await p.mouse.move(0, 0);
      // 30 s: na CI, o axe leva cerca de 10 s na grade da semana inteira (7 dias × todos os horários); com
      // 10 s o prazo vencia antes do fim da primeira análise, sem nenhuma violação (CI 49326953551, 14/12).
      await expect(async () => {
        await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const results = await new AxeBuilder({ page: p })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(
          results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
          `${what} · ${colorScheme} · ${width}px`,
        ).toEqual([]);
      }).toPass({ intervals: [250, 500, 1000], timeout: 30_000 });
      await expect
        .poll(() => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), {
          message: `${what}: rolagem horizontal em ${width}px (${colorScheme})`,
        })
        .toBe(true);
    }
  }
  await p.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await p.setViewportSize({ width: 1440, height: 900 });
}

test("a visão de mês e de semana, o mês no Dashboard e a grade só com contagens", async () => {
  test.setTimeout(300_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  // Dashboard: o cartão "Agenda do mês", com o link para a agenda.
  const card = admin.getByText("Agenda do mês", { exact: true }).first();
  await expect(card).toBeVisible();
  await admin.getByRole("link", { name: "Abrir a agenda" }).click();
  await expect(admin).toHaveURL(/\/agendamentos\?visao=mes$/);
  await settled(admin);

  // M07c (ADR-0044, T-0074): a visão é uma aba (Dia, Semana, Mês, Lista e Fila); o link do painel abre direto no mês.
  const tabs = admin.getByRole("tablist", { name: "Visão da agenda" });
  await expect(tabs.getByRole("tab", { name: "Mês", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(admin.getByRole("region", { name: "Calendário do mês" })).toBeVisible();
  await visual(admin, "agenda · mês");

  await tabs.getByRole("tab", { name: "Semana", exact: true }).click();
  await expect(tabs.getByRole("tab", { name: "Semana", exact: true })).toHaveAttribute("aria-selected", "true");
  await settled(admin);
  await expect(admin.getByRole("region", { name: "Grade da semana" })).toBeVisible();
  await visual(admin, "agenda · semana");

  // A URL da visão não leva nada além da visão e da data.
  const keys = [...new URL(admin.url()).searchParams.keys()];
  expect(
    keys.every((k) => ["visao", "data"].includes(k)),
    keys.join(","),
  ).toBe(true);
});

test("Meu perfil > Calendários: o aviso, o endereço uma vez só, o .ics e a revogação", async () => {
  test.setTimeout(300_000);
  await admin.goto("/meu-perfil");
  const section = admin.getByRole("region", { name: "Calendários", exact: true }).first();
  await expect(section).toBeVisible();
  await settled(admin);
  await section.getByRole("button", { name: "Gerar link de assinatura" }).click();
  let dialog = admin.getByRole("dialog");
  // LGPD (CE2): o aviso antes de gerar.
  await expect(dialog).toContainText("sem o nome do paciente");
  await dialog.getByRole("button", { name: "Confirmar" }).click();
  await expect(dialog.getByRole("heading", { name: "Seu link de assinatura" })).toBeVisible();
  const field = dialog.getByRole("textbox");
  const address = await field.inputValue();
  expect(address).toMatch(/^https?:\/\/.+\.ics$/);
  await dialog.getByRole("button", { name: "Copiar" }).click();
  await visual(admin, "o endereço do calendário");

  // O .ics de verdade: um iCalendar, sem dado pessoal (CE2).
  const ics = await ctx.request.get(address);
  expect(ics.status()).toBe(200);
  expect(ics.headers()["content-type"]).toMatch(/text\/calendar/);
  const body = await ics.text();
  expect(body).toContain("BEGIN:VCALENDAR");
  expect(body).not.toMatch(/CPF|\d{3}\.\d{3}\.\d{3}-\d{2}/);

  // Fechado o painel, o endereço sai da tela e não volta.
  await dialog.getByRole("button", { name: "Fechar painel" }).click();
  await expect(dialog).toBeHidden();
  expect(await admin.content()).not.toContain(address);
  await expect(section.getByText(STATE.active).first()).toBeVisible();
  await visual(admin, "Meu perfil · Calendários");

  // "Calendários assinados" do administrador mostra o link em vigor.
  await admin.goto("/agendamentos/calendarios-assinados");
  await settled(admin);
  await expect(admin.getByRole("heading", { name: "Calendários assinados", level: 1 })).toBeVisible();
  await expect(admin.getByText("Nenhum link em vigor")).toHaveCount(0);
  await visual(admin, "calendários assinados");

  // Revogar no próprio perfil: o calendário assinado para de receber.
  await admin.goto("/meu-perfil");
  await settled(admin);
  await section.getByRole("button", { name: "Revogar" }).first().click();
  dialog = admin.getByRole("dialog");
  await expect(dialog).toContainText("O calendário assinado para de receber os horários.");
  await dialog.getByRole("button", { name: "Confirmar" }).click();
  await expect(dialog).toBeHidden();
  await expect(section.getByText(STATE.revoked).first()).toBeVisible();
  const after = await ctx.request.get(address);
  expect(after.status()).toBeGreaterThanOrEqual(400);
});

// T-0060 (0.35.0): as permissões de cada unidade na sessão. Uma Recepção de MCZ e REC (Caixa na SSA, sem
// `appointments.read`) vê as duas unidades no seletor do link, gera o da REC sem trocar a unidade ativa e não vê a SSA.
test("a Recepção de duas unidades gera o link da outra unidade sem trocar a ativa", async ({ browser }) => {
  test.setTimeout(300_000);
  const me = (await (await admin.request.get("/api/v1/me")).json()) as SessionContext;
  const unit = (code: string) => me.units.find((u) => u.code === code)!;
  const [mcz, rec, ssa] = [unit("MCZ-01"), unit("REC-01"), unit("SSA-01")];
  const headers = { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN, "X-Unit-Id": me.activeUnitId };
  const roles = (await (await admin.request.get("/api/v1/roles", { headers })).json()) as RoleList;
  const roleOf = (name: string) => roles.items.find((r) => r.isSystem && r.name === name)!.id;
  const tag = randomUUID().slice(0, 8);
  const email = `recepcao.calendario.${tag}@rede-demo.test`;
  const created = await admin.request.post("/api/v1/users", {
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    data: {
      name: `Recepção Calendário ${tag}`,
      email,
      memberships: [
        { roleId: roleOf("Recepção"), unitId: mcz.id },
        { roleId: roleOf("Recepção"), unitId: rec.id },
        { roleId: roleOf("Caixa"), unitId: ssa.id },
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { credentials } = (await created.json()) as CreateUserResponse;

  const rctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    reducedMotion: "reduce",
    extraHTTPHeaders: { "X-Forwarded-For": RECEPTION_IP },
  });
  try {
    const p = await rctx.newPage();
    await p.goto("/login");
    await p.getByLabel("E-mail", { exact: true }).fill(email);
    await p.getByLabel("Senha", { exact: true }).fill(credentials.temporaryPassword);
    await p.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(p).toHaveURL(/\/login\/nova-senha$/);
    await p.getByLabel("Nova senha", { exact: true }).fill(RECEPTION_PASSWORD);
    await p.getByLabel("Confirme a nova senha").fill(RECEPTION_PASSWORD);
    await p.getByRole("button", { name: "Salvar nova senha" }).click();
    await expect(p).toHaveURL(/\/dashboard$/);

    const before = (await (await p.request.get("/api/v1/me")).json()) as SessionContext;
    expect(before.networkPermissions).not.toContain("appointments.read");
    const active = before.activeUnitId;
    expect([mcz.id, rec.id]).toContain(active);
    const other = active === mcz.id ? rec : mcz;

    await p.goto("/meu-perfil");
    const section = p.getByRole("region", { name: "Calendários", exact: true }).first();
    await expect(section).toBeVisible();
    await settled(p);
    const select = section.getByRole("combobox", { name: "Unidade", exact: true });
    const options = await select.locator("option").allTextContents();
    expect(options.sort()).toEqual([mcz.name, rec.name].sort());
    await expect(section.getByText("selecione-a no seletor de unidade do sistema")).toHaveCount(0);
    await visual(p, "Calendários · duas unidades");

    await select.selectOption(other.id);
    await section.getByRole("button", { name: "Gerar link de assinatura" }).click();
    const dialog = p.getByRole("dialog");
    await expect(dialog).toContainText("sem o nome do paciente");
    await dialog.getByRole("button", { name: "Confirmar" }).click();
    await expect(dialog.getByRole("heading", { name: "Seu link de assinatura" })).toBeVisible();
    const address = await dialog.getByRole("textbox").inputValue();
    expect((await rctx.request.get(address)).status()).toBe(200);
    await dialog.getByRole("button", { name: "Fechar painel" }).click();
    await expect(dialog).toBeHidden();

    // O link é da outra unidade, e a unidade ativa não mudou.
    const after = (await (await p.request.get("/api/v1/me")).json()) as SessionContext;
    expect(after.activeUnitId).toBe(active);
    const feeds = await p.request.get("/api/v1/calendar-feeds", { headers: { "X-Unit-Id": active } });
    expect(feeds.status()).toBe(200);
    const mine = ((await feeds.json()) as { items: { unitId: string; revokedAt: string | null }[] }).items;
    expect(mine.filter((f) => f.revokedAt === null).map((f) => f.unitId)).toEqual([other.id]);

    // Revogar: o calendário assinado para de receber.
    await section.getByRole("button", { name: "Revogar" }).first().click();
    await p.getByRole("dialog").getByRole("button", { name: "Confirmar" }).click();
    await expect(p.getByRole("dialog")).toBeHidden();
    expect((await rctx.request.get(address)).status()).toBeGreaterThanOrEqual(400);
  } finally {
    await rctx.close();
  }
});
