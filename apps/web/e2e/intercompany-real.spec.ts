// E2E de ponta a ponta do ACERTO ENTRE CNPJs (M10c, ADR-0030, T-0056) contra a API REAL (só com E2E_FULLSTACK=1).
// Projeto `fullstack-intercompany`: roda depois do fluxo-real.spec.ts e continua com a conta do administrador do
// `bootstrap --demo`, que tem `finance.read` de rede. Só leituras: a chave da rede e a taxa ficam como estão, porque
// os outros specs de ponta a ponta (a transferência do M10) usam a mesma rede. Cobre:
// - o link no menu do Financeiro e a página, com as abas Prévia do mês, Extrato e Fechamentos;
// - o cartão da chave da rede e da taxa nas configurações do Financeiro;
// - axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro, em cada aba.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const IP = "192.0.2.103";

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

test("o acerto entre CNPJs: o menu, as três abas da API real e o cartão da chave da rede", async () => {
  test.setTimeout(300_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  // As configurações do Financeiro: o cartão da chave da rede e da taxa, lidos da API.
  await admin.goto("/financeiro/configuracoes");
  await settled(admin);
  await expect(admin.getByText("Doses e transferências entre CNPJs").first()).toBeVisible();
  await expect(admin.getByLabel("Taxa por dose (R$)")).toBeVisible();
  await expect(admin.getByRole("main").getByRole("alert")).toHaveCount(0);

  await admin.goto("/financeiro");
  await admin.getByRole("link", { name: "Acerto entre CNPJs", exact: true }).first().click();
  await expect(admin).toHaveURL(/\/financeiro\/acerto-entre-cnpjs$/);
  await expect(admin.getByRole("heading", { name: "Acerto entre CNPJs", level: 1 })).toBeVisible();
  await settled(admin);
  for (const [tab, heading] of [
    ["Prévia do mês", "Prévia do mês"],
    ["Extrato", "Extrato"],
    ["Fechamentos", "Fechamentos"],
  ] as const) {
    await admin.getByRole("tab", { name: tab, exact: true }).click();
    const panel = admin.getByRole("tabpanel");
    await expect(panel.getByRole("heading", { name: heading }).first()).toBeVisible();
    await settled(admin);
    // A API real respondeu: nada de erro na aba.
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await visual(admin, `acerto entre CNPJs · ${tab}`);
  }
});
