// M12 (T-0040, ADR-0021): E2E DE PONTA A PONTA dos relatórios, com a API real e o banco de teste (ver README, "Testes
// E2E"). Projeto `fullstack-reports`: roda depois do appointments-real.spec.ts e continua com a conta do administrador
// do `bootstrap --demo` (support/fullstack-state.ts), sobre a massa dos specs anteriores (estoque, vendas, aplicações e
// agenda). Dados fictícios.
//
// 1. O catálogo e o relatório de doses aplicadas pela tela, com as mesmas linhas da API.
// 2. O CSV baixado pela tela: o nome da API, o BOM e o separador `;`.
// 3. A impressão numa aba nova: a rota auditada chamada uma vez e o `window.print` uma vez.
// 4. A auditoria: as duas exportações gravadas como `report.exported`, só com os filtros.
// 5. Só filtros nas URLs dos relatórios (nenhum dado pessoal).
import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { addDays, CSRF_HEADER, CSRF_HEADER_VALUE, localDateTimeOf, type SessionContext } from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { readAdminState, writeAdminState, type FullstackAdminState } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const ADMIN_IP = "192.0.2.73";
const FILTER_KEYS = new Set(["unitIds", "from", "to", "groupBy", "compare", "vaccineId", "packageId", "lossReason"]);

test.describe.configure({ mode: "serial" });

let account: FullstackAdminState;
let ctx: BrowserContext;
let page: Page;
let unitId = "";
const urls: string[] = [];

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    acceptDownloads: true,
    extraHTTPHeaders: { "X-Forwarded-For": ADMIN_IP },
  });
  // A impressão do navegador não abre na automação: conta as chamadas.
  await ctx.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed += 1;
    };
  });
  ctx.on("request", (request) => urls.push(request.url()));
  page = await ctx.newPage();
});
test.afterAll(async () => {
  await ctx?.close();
});

/** Próximo código TOTP aceitável (a API recusa repetir um passo); o passo usado fica gravado. */
async function adminTotp(): Promise<string> {
  let current = totpStep();
  const step = Math.max(account.lastTotpStep + 1, current);
  while (step > current + 1) {
    await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
    current = totpStep();
  }
  account.lastTotpStep = step;
  writeAdminState(account);
  return totpAtStep(account.secret, step);
}

/** Leitura direta da API pela origem do web (cookies da sessão + cabeçalho anti-CSRF). */
async function apiGet<T>(path: string): Promise<T> {
  const res = await ctx.request.get(`/api/v1${path}`, {
    headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN, ...(unitId ? { "X-Unit-Id": unitId } : {}) },
  });
  expect(res.status(), `GET ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

let period = "";

test("o administrador entra e abre o relatório de doses aplicadas, com as linhas da API", async () => {
  test.setTimeout(120_000);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await page.getByLabel("Senha", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/mfa$/);
  await page.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(page).toHaveURL(/\/dashboard$/);
  const me = await apiGet<SessionContext>("/me");
  unitId = me.activeUnitId!;
  const tz = me.units.find((u) => u.id === unitId)!.timezone;
  const today = localDateTimeOf(new Date(), tz).date;
  period = `from=${addDays(today, -29)}&to=${today}`;

  await page.getByRole("link", { name: "Relatórios", exact: true }).first().click();
  await expect(page).toHaveURL(/\/relatorios$/);
  await page.getByRole("link", { name: "Doses aplicadas" }).click();
  await expect(page).toHaveURL(/\/relatorios\/doses-aplicadas/);
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
  await expect(page.getByRole("table")).toBeVisible();

  const api = await apiGet<{ rows: unknown[] }>(`/reports/applied-doses?unitIds=${unitId}&${period}`);
  if (api.rows.length > 0) await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(api.rows.length);
  else await expect(page.getByText("Nenhum dado no período e nos filtros escolhidos.")).toBeVisible();
});

test("o CSV sai com o nome da API e abre no Excel; a impressão chama a rota uma vez", async () => {
  test.setTimeout(120_000);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Baixar CSV (Excel)", exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^doses-aplicadas_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync((await download.path())!, "utf8");
  expect(csv.startsWith("﻿Relatório;Doses aplicadas\r\n")).toBe(true);
  await expect(page.getByText("Arquivo gerado. A exportação fica registrada na auditoria.")).toBeVisible();

  const before = urls.filter((u) => u.includes("/api/v1/reports/applied-doses/print")).length;
  const [popup] = await Promise.all([
    ctx.waitForEvent("page"),
    page.getByRole("link", { name: /Imprimir ou salvar em PDF/ }).click(),
  ]);
  await popup.waitForLoadState();
  await expect(popup.getByText(/uso interno/)).toBeVisible();
  await expect.poll(() => popup.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  expect(urls.filter((u) => u.includes("/api/v1/reports/applied-doses/print")).length - before).toBe(1);
  await popup.close();
});

test("a auditoria guarda as duas exportações, e as URLs só levam filtros", async () => {
  const audit = await apiGet<{ items: { action: string; entityId: string | null }[] }>(
    "/audit-events?action=report.exported&entityType=report",
  );
  expect(audit.items.filter((e) => e.entityId === "applied-doses").length).toBeGreaterThanOrEqual(2);

  // As rotas do M12 (a tela e a API); o `_rsc` é o parâmetro interno do Next nas pré-cargas, sem dado.
  const reportUrls = urls
    .map((u) => new URL(u))
    .filter((u) => /^\/(relatorios|api\/v1\/reports)(\/|$)/.test(u.pathname));
  expect(reportUrls.length).toBeGreaterThan(0);
  for (const url of reportUrls) {
    const raw = url.toString();
    for (const key of url.searchParams.keys()) {
      if (key !== "_rsc") expect(FILTER_KEYS.has(key), `${key} em ${url.pathname}`).toBe(true);
    }
    // Nenhum CPF (11 dígitos seguidos) em URL, fora os ids (o fim de um UUID pode ter 12 dígitos).
    expect(raw.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "")).not.toMatch(/\d{11}/);
  }
});
