// E2E de ponta a ponta da IMPORTAÇÃO DE PLANILHAS (ADR-0033, T-0057) contra a API REAL (só com E2E_FULLSTACK=1).
// Projeto `fullstack-imports`: roda depois do fluxo-real.spec.ts e continua com a conta do administrador do
// `bootstrap --demo`. Cobre:
// - o item do menu e a página, só com `admin.data.import` de rede;
// - a planilha de pacientes recusada fora da rede real (`data_import.real_data_not_ready`, ADR-0033): a API do E2E
//   roda em desenvolvimento, com dados fictícios;
// - a planilha de fornecedores (CSV do Excel, Windows-1252, `;`): a conferência, a prévia com a linha recusada (só o
//   número da linha e o motivo), a trava do outro cartão, o cadastro e o resultado, conferido pela API.
// Em cada situação nova: axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
import { randomInt, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  DATA_IMPORT_STATUS_LABELS,
  isValidCnpj,
  problemCodeInfo,
  type SupplierPage,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const IP = "192.0.2.97";

test.describe.configure({ mode: "serial" });
test.use({ reducedMotion: "reduce" });

function fictitiousCnpj(): string {
  const dv = (ds: number[]) => {
    const weights = ds.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const r = ds.reduce((acc, d, i) => acc + d * weights[i]!, 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  for (;;) {
    const base = Array.from({ length: 12 }, () => randomInt(10));
    const d1 = dv(base);
    const cnpj = [...base, d1, dv([...base, d1])].join("");
    if (isValidCnpj(cnpj)) return cnpj;
  }
}

const tag = randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase();
const supplier = { cnpj: fictitiousCnpj(), corporateName: `Distribuidora Importada ${tag} Ltda` };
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

test("pacientes recusados fora da rede real e fornecedores da prévia ao cadastro", async () => {
  test.setTimeout(300_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  await admin
    .getByRole("navigation", { name: "Navegação principal" })
    .getByRole("link", { name: "Importar planilhas" })
    .click();
  await expect(admin).toHaveURL(/\/importar-planilhas$/);
  await expect(admin.getByRole("heading", { name: "Importar planilhas", level: 1 })).toBeVisible();
  await settled(admin);
  const patients = admin.getByRole("region", { name: "Pacientes" });
  const suppliers = admin.getByRole("region", { name: "Fornecedores" });
  await expect(patients.getByText(/^Os cadastros ficam na unidade /)).toBeVisible();
  await visual(admin, "importar planilhas");

  // Pacientes: a API do E2E não é a rede real (ADR-0033), e a recusa aparece no cartão, sem perder a tela.
  await patients.getByLabel("Escolher o arquivo de pacientes").setInputFiles({
    name: "pacientes.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("CLICODIGO;CLINOME\r\n1;Pessoa Fictícia\r\n", "latin1"),
  });
  await patients.getByRole("button", { name: "Enviar" }).click();
  await expect(patients.getByRole("alert")).toContainText(problemCodeInfo("data_import.real_data_not_ready").message);
  await expect(patients.getByRole("button", { name: "Enviar" })).toBeVisible();

  // Fornecedores: o CSV do Excel em português, com uma linha nova e uma com o CNPJ inválido (linha 3).
  await suppliers.getByLabel("Escolher o arquivo de fornecedores").setInputFiles({
    name: "fornecedores.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "CNPJ;Razão social;Nome fantasia;Contato;Email;Telefone\r\n" +
        `${supplier.cnpj};${supplier.corporateName};Importada ${tag};Contato Fictício;contato@exemplo.test;(82) 3322-4455\r\n` +
        "11.222.333/0001-82;CNPJ Errado Ltda;;;;\r\n",
      "latin1",
    ),
  });
  await suppliers.getByRole("button", { name: "Enviar" }).click();
  await expect(suppliers.getByText(DATA_IMPORT_STATUS_LABELS.ready)).toBeVisible({ timeout: 60_000 });
  await expect(suppliers.locator('dt:text-is("Novos") + dd')).toHaveText("1");
  await expect(suppliers.locator('dt:text-is("Inválidos") + dd')).toHaveText("1");
  // As linhas com problema: só o número da linha e o motivo (nada da planilha).
  const issues = suppliers.getByRole("table");
  await expect(issues.getByRole("cell", { name: "3", exact: true })).toBeVisible();
  await expect(issues).not.toContainText("CNPJ Errado Ltda");
  // Uma importação aberta por vez na rede: o outro cartão fica travado, com a explicação.
  await expect(patients.getByText(/Há uma importação aberta na rede/)).toBeVisible();
  await expect(patients.getByLabel("Escolher o arquivo de pacientes")).toBeDisabled();
  await visual(admin, "prévia dos fornecedores");

  await suppliers.getByRole("button", { name: "Cadastrar" }).click();
  const dialog = admin.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Cadastrar pela planilha?" })).toBeVisible();
  await expect(dialog).toContainText("Cadastra 1 fornecedores novos");
  await dialog.getByRole("button", { name: "Confirmar cadastro" }).click();
  await expect(dialog).toBeHidden();
  await expect(suppliers.getByText(DATA_IMPORT_STATUS_LABELS.done, { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(suppliers.locator('dt:text-is("Novos") + dd')).toHaveText("1");
  // Concluída: os dois cartões voltam a aceitar planilha.
  await expect(patients.getByLabel("Escolher o arquivo de pacientes")).toBeEnabled();
  await visual(admin, "importação concluída");

  const res = await ctx.request.get(`/api/v1/suppliers?q=${encodeURIComponent(supplier.corporateName)}`, {
    headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN },
  });
  expect(res.status()).toBe(200);
  const found = (await res.json()) as SupplierPage;
  expect(found.items.map((s) => s.corporateName)).toEqual([supplier.corporateName]);
});
