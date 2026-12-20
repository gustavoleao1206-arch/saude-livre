// E2E de ponta a ponta da EXPORTAÇÃO CONTÁBIL (C-35, ADR-0032, T-0055) contra a API REAL (só com E2E_FULLSTACK=1).
// Projeto `fullstack-fiscal-export`: roda depois do fluxo-real.spec.ts e continua com a conta do administrador do
// `bootstrap --demo`, que tem `fiscal.export` de rede. Cobre:
// - o link na tela fiscal, a tela Exportação contábil com os CNPJs da rede e o mês anterior sugerido (ADR-0052);
// - o download do pacote de verdade: o nome da API e um ZIP (a API monta mesmo com o mês sem notas);
// - o diário em débito e crédito e as telas do Contábil (ADR-0056) com a API de verdade;
// - axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const IP = "192.0.2.101";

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
    acceptDownloads: true,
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

test("Exportação contábil: o CNPJ, o mês sugerido e o pacote .zip da API", async () => {
  test.setTimeout(240_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  await admin.goto("/fiscal");
  await admin.getByRole("main").getByRole("link", { name: "Exportação contábil" }).click();
  await expect(admin).toHaveURL(/\/contabil\/exportacao$/);
  const screen = admin.getByRole("main");
  await expect(screen.getByRole("heading", { level: 1, name: "Exportação contábil" })).toBeVisible();
  await expect(screen.getByText("Carregando CNPJs…")).toHaveCount(0);
  const pack = screen.locator("form").filter({ has: admin.getByRole("button", { name: "Baixar pacote (.zip)" }) });
  const cnpj = pack.getByLabel("CNPJ");
  if (!(await cnpj.inputValue())) {
    const first = await cnpj.locator("option:not([value=''])").first().getAttribute("value");
    await cnpj.selectOption(first!);
  }
  // O mês anterior sugerido pela API (o formato do campo é aaaa-mm).
  const month = pack.getByLabel("Mês");
  await expect(month).toHaveValue(/^\d{4}-\d{2}$/);
  await expect(screen.getByRole("region", { name: "O que vai no pacote" })).toContainText("notas-fiscais.csv");
  await visual(admin, "exportação contábil");

  const download = admin.waitForEvent("download");
  await screen.getByRole("button", { name: "Baixar pacote (.zip)" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(
    new RegExp(`^exportacao-contabil_[0-9A-Z]{14}_${await month.inputValue()}\\.zip$`),
  );
  const bytes = await readFile((await file.path())!);
  // Um ZIP de verdade (PK\x03\x04), montado pela API.
  expect(bytes.subarray(0, 4).toString("hex")).toBe("504b0304");
  await expect(screen.getByRole("status").filter({ hasText: "Pacote baixado." })).toBeVisible();
});

test("Contábil: as telas abrem com a API real e o diário sai em CSV e em Excel", async () => {
  test.setTimeout(240_000);
  const main = admin.getByRole("main");
  for (const [path, title, section] of [
    ["/contabil/dre", "DRE", /^Resultado de /],
    ["/contabil/lancamentos", "Lançamentos", /^Lançamentos de /],
    ["/contabil/balancete", "Balancete", /^Balancete de /],
    ["/contabil/perdas", "Perdas de vacina", "Perdas a resolver"],
    ["/contabil/imobilizado", "Imobilizado", /^Bens em /],
    ["/contabil/fechamento", "Fechamento do mês", /^Mês a fechar: /],
    ["/contabil/plano-de-contas", "Plano de contas", "Contas"],
    ["/contabil/plano-de-contas?aba=vinculos", "Plano de contas", "Categorias do Financeiro"],
  ] as const) {
    await admin.goto(path);
    await expect(main.getByRole("heading", { level: 1, name: title, exact: true }), path).toBeVisible();
    await expect(main.getByRole("heading", { level: 2, name: section }).first(), path).toBeVisible();
    await expect(main.getByRole("alert"), path).toHaveCount(0);
    await visual(admin, path);
  }
  // O plano de contas nasce preenchido com a rede.
  await admin.goto("/contabil/plano-de-contas");
  await expect(main.getByText("4.1.01 Vacinas aplicadas")).toBeVisible();

  await admin.goto("/contabil/exportacao");
  const journal = main.locator("form").filter({ has: admin.getByRole("button", { name: "Baixar diário" }) });
  for (const [format, start] of [
    ["csv", "efbbbf"],
    ["xlsx", "504b0304"],
  ] as const) {
    await journal.getByLabel("Formato").selectOption(format);
    const download = admin.waitForEvent("download");
    await journal.getByRole("button", { name: "Baixar diário" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      new RegExp(`^diario-contabil_[0-9A-Z]{8,14}_\\d{4}-\\d{2}(_provisorio)?\\.${format}$`),
    );
    const bytes = await readFile((await file.path())!);
    expect(bytes.toString("hex").startsWith(start)).toBe(true);
  }
});
