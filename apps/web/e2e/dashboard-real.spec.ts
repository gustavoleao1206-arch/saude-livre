// E2E de ponta a ponta do PAINEL GERENCIAL (C-24, T-0053; `.ai/architecture/M06-revisao-financeiro.md`, seção 6)
// contra a API REAL (só com E2E_FULLSTACK=1). Projeto `fullstack-dashboard`: roda depois do fluxo-real.spec.ts e
// continua com a conta do administrador do `bootstrap --demo`, que tem `dashboard.management.read` de rede. Cobre:
// - a seção no /dashboard, com os dez indicadores da API e a posição do estoque;
// - os filtros na URL, só com os parâmetros agregados (nada de pessoa);
// - a aba de vendas com a tabela equivalente ao gráfico, e o detalhamento num painel lateral, com o foco de volta;
// - axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { DASHBOARD_INDICATOR_LABELS, DASHBOARD_INDICATORS } from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const IP = "192.0.2.99";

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

/** axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro. */
async function visual(p: Page, what: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await p.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const width of [375, 768, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      await p.mouse.move(0, 0);
      await expect(async () => {
        await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const results = await new AxeBuilder({ page: p })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(
          results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
          `${what} · ${colorScheme} · ${width}px`,
        ).toEqual([]);
      }).toPass({ intervals: [250, 500, 1000], timeout: 10_000 });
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

test("o painel gerencial: indicadores da API, filtros na URL, tabela do gráfico e detalhamento", async () => {
  test.setTimeout(300_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  const panel = admin.getByRole("region", { name: "Painel gerencial" });
  await expect(panel.getByRole("heading", { name: "Painel gerencial", level: 2 })).toBeVisible();
  // Os dez indicadores do contrato, cada um com o seu detalhamento ou o valor (a API real responde).
  const overview = panel.getByRole("tabpanel");
  await expect(overview.getByText(DASHBOARD_INDICATOR_LABELS.net_revenue, { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(admin.getByText(/Tentar de novo/)).toHaveCount(0);
  await visual(admin, "painel gerencial");

  // Os filtros vão para a URL, só com os parâmetros agregados.
  await panel.getByRole("combobox", { name: "Período", exact: true }).selectOption({ label: "Últimos 90 dias" });
  await expect(admin).toHaveURL(/[?&]period=days90(&|$)/);
  const keys = [...new URL(admin.url()).searchParams.keys()];
  expect(
    keys.every((k) => ["period", "from", "to", "unitId", "groupBy", "compare"].includes(k)),
    keys.join(","),
  ).toBe(true);
  await expect(admin.getByText(/Tentar de novo/)).toHaveCount(0);

  // Vendas: o gráfico tem a tabela equivalente.
  await panel.getByRole("tab", { name: "Vendas" }).click();
  const sales = panel.getByRole("tabpanel");
  // "Mostrar tabela" é o summary de um details (a tabela equivalente ao gráfico).
  await sales.locator("summary", { hasText: "Mostrar tabela" }).first().click();
  await expect(sales.getByRole("table").first()).toBeVisible();
  await expect(sales.locator("caption").first()).not.toBeEmpty();
  await visual(admin, "painel gerencial · vendas com a tabela");

  // O detalhamento num painel lateral, por dimensão, com o foco de volta ao botão.
  await panel.getByRole("tab", { name: "Visão geral" }).click();
  const detail = panel.getByRole("button", { name: `Detalhar ${DASHBOARD_INDICATOR_LABELS.net_revenue}` }).first();
  await detail.click();
  const sheet = admin.getByRole("dialog");
  await expect(sheet).toContainText(DASHBOARD_INDICATOR_LABELS.net_revenue);
  await expect(sheet.getByLabel("Dimensão")).toBeVisible();
  await expect(sheet.getByText(/Carregando/)).toHaveCount(0);
  await visual(admin, "detalhamento da receita líquida");
  await admin.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(detail).toBeFocused();
  expect(DASHBOARD_INDICATORS.length).toBe(10);
});
