import { defineConfig, devices } from "@playwright/test";
import {
  API_URL,
  FULLSTACK,
  PRODUCTION_BUILD,
  TRUSTED_PROXY_HOPS,
  WEB_ORIGIN,
  WEB_PORT,
  profileCookie,
} from "./e2e/support/env";

// WEB_PORT permite rodar os testes de uma worktree (ex.: em 3200) sem colidir com o dev principal.
// Modos (e2e/support/env.ts): com mocks (padrão, API fictícia) ou E2E_FULLSTACK=1 (API real).
const isCI = PRODUCTION_BUILD;
// Specs de ponta a ponta, sobre a mesma rede semeada: o fluxo-real faz o primeiro acesso do
// administrador e entrega a conta ao admin-real (e2e/support/fullstack-state.ts), que só roda depois.
const FLUXO_REAL_SPEC = /fluxo-real\.spec\.ts$/;
const ADMIN_REAL_SPEC = /admin-real\.spec\.ts$/;
// (M02) Pacientes contra a API real: continua com a conta do administrador depois do admin-real.
const PATIENTS_REAL_SPEC = /patients-real\.spec\.ts$/;
// (M03/M04) Suprimentos e estoque contra a API real: continua com a conta do administrador.
const SUPPLIES_REAL_SPEC = /supplies-real\.spec\.ts$/;
// (M05/M06, Etapa 4a) Vendas e caixa contra a API real: continua com a conta do administrador.
const COMMERCE_REAL_SPEC = /commerce-real\.spec\.ts$/;
const PACKAGES_REAL_SPEC = /pacotes-real\.spec\.ts$/;
// ADR-0060 (T-0097): o catálogo novo, com a conta do administrador. Roda no job do balcão, com o banco próprio.
const CATALOG_REAL_SPEC = /catalogo-real\.spec\.ts$/;
// ADR-0061 (T-0098): a entrada da nota na tela nova do estoque. Também no job do balcão.
const STOCK_REDESIGN_REAL_SPEC = /stock-redesign-real\.spec\.ts$/;
const DESK_REAL_SPEC = /vendas-balcao-real\.spec\.ts$/;
// ADR-0062 (T-0099): a tela nova de preços com a API real. Também no job do balcão.
const PRICES_REAL_SPEC = /precos-real\.spec\.ts$/;
// ADR-0063 (T-0100): Vendas e Caixa (PDV), da venda à sala, com a API real. No job do balcão, num passo próprio.
const PDV_REAL_SPEC = /pdv-real\.spec\.ts$/;
// ADR-0064 (T-0101): o Financeiro novo, da nota ao acerto, com a API real. No job do balcão, num passo próprio.
const FINANCE_REDESIGN_REAL_SPEC = /financeiro-real\.spec\.ts$/;
// ADR-0071 (T-0108): do PDF dos boletos às parcelas da nota, com a API real. No job das telas novas, num passo próprio.
const BOLETOS_REAL_SPEC = /boletos-real\.spec\.ts$/;
// ADR-0065 (T-0102): da ficha nova ao termo do pacote, com a API real. No job do balcão, num passo próprio.
// ADR-0066 (T-0103): a dose aplicada até a fila do Envio ao DATASUS, com a conta do administrador.
const DATASUS_REAL_SPEC = /envio-datasus-real\.spec\.ts$/;
const TERM_REAL_SPEC = /cadastro-termo-real\.spec\.ts$/;
const PATIENTS_LIST_REAL_SPEC = /pacientes-lista-real\.spec\.ts$/;
// ADR-0067 (T-0104): do contrato em PDF ao preço na venda, com a API real. No job das telas novas, num passo próprio.
const COMPANIES_REDESIGN_REAL_SPEC = /empresas-real\.spec\.ts$/;
// ADR-0068 (T-0105): a Central de Vacinação, da venda à reação, com a API real. No job das telas novas, num passo próprio.
const CENTER_REAL_SPEC = /central-vacinacao-real\.spec\.ts$/;
// ADR-0074 (T-0111): a sala por atendimento, com duas pessoas e a API real. No job das telas novas, num passo próprio.
const ROOM_REAL_SPEC = /sala-vacinacao-real\.spec\.ts$/;
// ADR-0070 (T-0107): o recebimento de vacinas novo, da nota ao estoque, com a API real. No job das telas novas.
const RECEIVING_REAL_SPEC = /recebimento-real\.spec\.ts$/;
// O seed de evidências usa o mesmo nome sintético nas verificações de primeiro acesso.
if (FULLSTACK && process.env.SALES_DESK_UNITS === "*" && process.env.CCA_EVIDENCE)
  process.env.E2E_ADMIN_NAME = "Marina Exemplo";
// (M05/M06, Etapa 4b) Empresas e financeiro contra a API real: continua com a conta do administrador.
const FINANCE_REAL_SPEC = /finance-real\.spec\.ts$/;
const APPLICATIONS_REAL_SPEC = /applications-real\.spec\.ts$/;
const APPOINTMENTS_REAL_SPEC = /appointments-real\.spec\.ts$/;
// M12 (T-0040): os relatórios, com a conta do administrador e a massa dos specs anteriores.
const REPORTS_REAL_SPEC = /reports-real\.spec\.ts$/;
const MULTIUNIT_REAL_SPEC = /multiunit-real\.spec\.ts$/;
const NOTIFICATIONS_REAL_SPEC = /notifications-real\.spec\.ts$/;
// M07 (T-0058): a agenda no calendário e os links .ics, com a conta do administrador.
const CALENDAR_REAL_SPEC = /calendar-real\.spec\.ts$/;
// M14b (T-0054): a sugestão de compra, na unidade de Fortaleza, com a conta do administrador.
const PURCHASE_SUGGESTIONS_REAL_SPEC = /purchase-suggestions-real\.spec\.ts$/;
// M10c (T-0056): o acerto entre CNPJs, só leituras, com a conta do administrador.
const INTERCOMPANY_REAL_SPEC = /intercompany-real\.spec\.ts$/;
// C-35 (T-0055): a exportação contábil, com a conta do administrador.
const FISCAL_EXPORT_REAL_SPEC = /fiscal-export-real\.spec\.ts$/;
// C-24 (T-0053): o painel gerencial, com a conta do administrador.
const DASHBOARD_REAL_SPEC = /dashboard-real\.spec\.ts$/;
// ADR-0033 (T-0057): a importação das planilhas, com a conta do administrador.
const IMPORTS_REAL_SPEC = /imports-real\.spec\.ts$/;
// M15 (T-0059): a marca da rede, a exportação e os limites, com a conta do administrador.
const SAAS_REAL_SPEC = /saas-real\.spec\.ts$/;
// ADR-0035 (T-0061): a redefinição de senha por e-mail, com o envio simulado (só fora de produção).
const PASSWORD_RESET_REAL_SPEC = /password-reset-real\.spec\.ts$/;
// No Firefox (com a API fictícia): o login, a sessão e a navegação básica.
const FIREFOX_SPECS = [/auth\.spec\.ts$/, /sessao\.spec\.ts$/, /credenciais\.spec\.ts$/, /smoke\.spec\.ts$/];
if (process.env.STOCK_CENTRAL_UNITS === "*") FIREFOX_SPECS.push(/stock-workspace\.spec\.ts$/);
if (process.env.STOCK_REDESIGN_UNITS === "*") FIREFOX_SPECS.push(/stock-redesign\.spec\.ts$/);
if (process.env.STOCK_REDESIGN_UNITS === "*" && process.env.RECEIVING_REDESIGN_UNITS === "*")
  FIREFOX_SPECS.push(/recebimento\.spec\.ts$/);
if (process.env.CATALOG_WORKSPACE_UNITS === "*") FIREFOX_SPECS.push(/catalog-workspace\.spec\.ts$/);
if (process.env.PRICES_REDESIGN_UNITS === "*") FIREFOX_SPECS.push(/precos\.spec\.ts$/);
if (process.env.SALES_PDV_UNITS === "*") FIREFOX_SPECS.push(/pdv\.spec\.ts$/);
if (process.env.FINANCE_REDESIGN_UNITS === "*") FIREFOX_SPECS.push(/financeiro\.spec\.ts$/);
if (process.env.BOLETO_LINKING_UNITS === "*") FIREFOX_SPECS.push(/boletos\.spec\.ts$/);
if (process.env.PATIENTS_REDESIGN_UNITS === "*") FIREFOX_SPECS.push(/cadastro-termo\.spec\.ts$/);
if (process.env.PATIENTS_LIST_REDESIGN_UNITS === "*") FIREFOX_SPECS.push(/pacientes-lista\.spec\.ts$/);
if (process.env.OFFICIAL_RECORDS_REDESIGN_UNITS === "*") FIREFOX_SPECS.push(/envio-datasus\.spec\.ts$/);
if (process.env.OFFICIAL_RECORDS_MATRIX_UNITS === "*") FIREFOX_SPECS.push(/envio-matriz\.spec\.ts$/);
if (process.env.COMPANIES_REDESIGN_UNITS === "*") FIREFOX_SPECS.push(/empresas\.spec\.ts$/);
if (process.env.VACCINATION_CENTER_UNITS === "*") FIREFOX_SPECS.push(/central-vacinacao\.spec\.ts$/);
if (process.env.VACCINATION_ROOM_REDESIGN_UNITS === "*") FIREFOX_SPECS.push(/sala-vacinacao\.spec\.ts$/);

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  // A API fictícia só existe no modo com mocks.
  globalSetup: FULLSTACK ? undefined : "./e2e/support/global-setup.ts",
  use: {
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: FULLSTACK
    ? [
        { name: "fullstack", testMatch: FLUXO_REAL_SPEC, use: { ...devices["Desktop Chrome"] } },
        {
          name: "fullstack-admin",
          testMatch: ADMIN_REAL_SPEC,
          dependencies: ["fullstack"],
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "fullstack-patients",
          testMatch: PATIENTS_REAL_SPEC,
          dependencies: ["fullstack-admin"],
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "fullstack-supplies",
          testMatch: SUPPLIES_REAL_SPEC,
          dependencies: ["fullstack-patients"],
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "fullstack-commerce",
          testMatch: COMMERCE_REAL_SPEC,
          dependencies: ["fullstack-supplies"],
          use: { ...devices["Desktop Chrome"] },
        },
        ...(process.env.PACKAGE_WORKSPACE_UNITS === "*" && process.env.SALES_DESK_UNITS === "*"
          ? [
              {
                name: "fullstack-packages",
                testMatch: PACKAGES_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.SALES_DESK_UNITS === "*"
          ? [
              {
                name: "fullstack-desk",
                testMatch: DESK_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.CATALOG_WORKSPACE_UNITS === "*" && process.env.SALES_DESK_UNITS === "*"
          ? [
              {
                name: "fullstack-catalog",
                testMatch: CATALOG_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.PRICES_REDESIGN_UNITS === "*" && process.env.SALES_DESK_UNITS === "*"
          ? [
              {
                name: "fullstack-prices",
                testMatch: PRICES_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.STOCK_REDESIGN_UNITS === "*" && process.env.SALES_DESK_UNITS === "*"
          ? [
              {
                name: "fullstack-stock-redesign",
                testMatch: STOCK_REDESIGN_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.SALES_PDV_UNITS === "*" && process.env.SALES_DESK_UNITS === "*"
          ? [
              {
                name: "fullstack-pdv",
                testMatch: PDV_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.FINANCE_REDESIGN_UNITS === "*"
          ? [
              {
                name: "fullstack-finance-redesign",
                testMatch: FINANCE_REDESIGN_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.BOLETO_LINKING_UNITS === "*"
          ? [
              {
                name: "fullstack-boletos",
                testMatch: BOLETOS_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.PATIENTS_REDESIGN_UNITS === "*" && process.env.SALES_DESK_UNITS === "*"
          ? [
              {
                name: "fullstack-term",
                testMatch: TERM_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.PATIENTS_LIST_REDESIGN_UNITS === "*"
          ? [
              {
                name: "fullstack-patients-list",
                testMatch: PATIENTS_LIST_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.OFFICIAL_RECORDS_REDESIGN_UNITS === "*"
          ? [
              {
                name: "fullstack-datasus",
                testMatch: DATASUS_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.COMPANIES_REDESIGN_UNITS === "*" && process.env.SALES_DESK_UNITS === "*"
          ? [
              {
                name: "fullstack-companies",
                testMatch: COMPANIES_REDESIGN_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.VACCINATION_CENTER_UNITS === "*"
          ? [
              {
                name: "fullstack-center",
                testMatch: CENTER_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.VACCINATION_CENTER_UNITS === "*" && process.env.VACCINATION_ROOM_REDESIGN_UNITS === "*"
          ? [
              {
                name: "fullstack-room",
                testMatch: ROOM_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        ...(process.env.STOCK_REDESIGN_UNITS === "*" && process.env.RECEIVING_REDESIGN_UNITS === "*"
          ? [
              {
                name: "fullstack-receiving",
                testMatch: RECEIVING_REAL_SPEC,
                dependencies: ["fullstack-admin"],
                retries: 0,
                use: { ...devices["Desktop Chrome"] },
              },
            ]
          : []),
        {
          name: "fullstack-finance",
          testMatch: FINANCE_REAL_SPEC,
          dependencies: ["fullstack-commerce"],
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "fullstack-applications",
          testMatch: APPLICATIONS_REAL_SPEC,
          dependencies: ["fullstack-finance"],
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "fullstack-appointments",
          testMatch: APPOINTMENTS_REAL_SPEC,
          dependencies: ["fullstack-applications"],
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "fullstack-reports",
          testMatch: REPORTS_REAL_SPEC,
          dependencies: ["fullstack-appointments"],
          use: { ...devices["Desktop Chrome"] },
        },
        // M10 (ADR-0024): só precisa do primeiro acesso do administrador (fluxo-real).
        {
          name: "fullstack-multiunit",
          testMatch: MULTIUNIT_REAL_SPEC,
          dependencies: ["fullstack"],
          use: { ...devices["Desktop Chrome"] },
        },
        // M14 (ADR-0025): só precisa do primeiro acesso do administrador (fluxo-real).
        {
          name: "fullstack-notifications",
          testMatch: NOTIFICATIONS_REAL_SPEC,
          dependencies: ["fullstack"],
          use: { ...devices["Desktop Chrome"] },
        },
        // M07: na fila das telas de 02/12 (ver abaixo).
        {
          name: "fullstack-calendar",
          testMatch: CALENDAR_REAL_SPEC,
          dependencies: ["fullstack-purchase-suggestions"],
          use: { ...devices["Desktop Chrome"] },
        },
        // ADR-0035: depois da agenda (a conta do administrador cria a pessoa; cada login gasta um passo TOTP).
        {
          name: "fullstack-password-reset",
          testMatch: PASSWORD_RESET_REAL_SPEC,
          dependencies: ["fullstack-calendar"],
          use: { ...devices["Desktop Chrome"] },
        },
        // M14b: na fila das telas de 02/12 (ver abaixo).
        {
          name: "fullstack-purchase-suggestions",
          testMatch: PURCHASE_SUGGESTIONS_REAL_SPEC,
          dependencies: ["fullstack-intercompany"],
          use: { ...devices["Desktop Chrome"] },
        },
        // ADR-0030: na fila das telas de 02/12 (ver abaixo).
        {
          name: "fullstack-intercompany",
          testMatch: INTERCOMPANY_REAL_SPEC,
          dependencies: ["fullstack-fiscal-export"],
          use: { ...devices["Desktop Chrome"] },
        },
        // ADR-0032: na fila das telas de 02/12 (ver abaixo).
        {
          name: "fullstack-fiscal-export",
          testMatch: FISCAL_EXPORT_REAL_SPEC,
          dependencies: ["fullstack-dashboard"],
          use: { ...devices["Desktop Chrome"] },
        },
        // C-24: na fila das telas de 02/12 (ver abaixo).
        {
          name: "fullstack-dashboard",
          testMatch: DASHBOARD_REAL_SPEC,
          dependencies: ["fullstack-imports"],
          use: { ...devices["Desktop Chrome"] },
        },
        // ADR-0033: na fila das telas de 02/12 (ver abaixo).
        {
          name: "fullstack-imports",
          testMatch: IMPORTS_REAL_SPEC,
          dependencies: ["fullstack-saas"],
          use: { ...devices["Desktop Chrome"] },
        },
        // As telas de 02/12 (T-0059, T-0057, T-0053, T-0055, T-0056, T-0054 e T-0058) numa FILA, depois do
        // multiunit e do notifications: todos entram como o administrador, e cada login gasta um passo TOTP diferente
        // (30 s). Em paralelo, a fila de passos passava dos 180 s do multiunit.
        // M15 (ADR-0027, ADR-0029 e ADR-0031): na fila das telas de 02/12 (ver abaixo).
        {
          name: "fullstack-saas",
          testMatch: SAAS_REAL_SPEC,
          dependencies: ["fullstack-multiunit", "fullstack-notifications"],
          use: { ...devices["Desktop Chrome"] },
        },
      ]
    : [
        {
          name: "chromium",
          testIgnore: [
            FLUXO_REAL_SPEC,
            ADMIN_REAL_SPEC,
            PATIENTS_REAL_SPEC,
            SUPPLIES_REAL_SPEC,
            COMMERCE_REAL_SPEC,
            DESK_REAL_SPEC,
            PACKAGES_REAL_SPEC,
            CATALOG_REAL_SPEC,
            STOCK_REDESIGN_REAL_SPEC,
            PRICES_REAL_SPEC,
            PDV_REAL_SPEC,
            TERM_REAL_SPEC,
            PATIENTS_LIST_REAL_SPEC,
            DATASUS_REAL_SPEC,
            COMPANIES_REDESIGN_REAL_SPEC,
            CENTER_REAL_SPEC,
            ROOM_REAL_SPEC,
            RECEIVING_REAL_SPEC,
            FINANCE_REAL_SPEC,
            FINANCE_REDESIGN_REAL_SPEC,
            BOLETOS_REAL_SPEC,
            APPLICATIONS_REAL_SPEC,
            APPOINTMENTS_REAL_SPEC,
            REPORTS_REAL_SPEC,
            MULTIUNIT_REAL_SPEC,
            NOTIFICATIONS_REAL_SPEC,
            CALENDAR_REAL_SPEC,
            PASSWORD_RESET_REAL_SPEC,
            PURCHASE_SUGGESTIONS_REAL_SPEC,
            INTERCOMPANY_REAL_SPEC,
            FISCAL_EXPORT_REAL_SPEC,
            DASHBOARD_REAL_SPEC,
            IMPORTS_REAL_SPEC,
            SAAS_REAL_SPEC,
          ],
          // Sessão de administrador já aberta na API fictícia; specs de login começam sem cookies.
          use: { ...devices["Desktop Chrome"], storageState: { cookies: [profileCookie("admin")], origins: [] } },
        },
        {
          // O login e a navegação básica também no Firefox (o proprietário entra pelo Firefox).
          name: "firefox",
          testMatch: FIREFOX_SPECS,
          use: { ...devices["Desktop Firefox"], storageState: { cookies: [profileCookie("admin")], origins: [] } },
        },
      ],
  webServer: {
    // No CI testa o build de produção (CSP real); localmente reaproveita o `pnpm dev`.
    // API_INTERNAL_URL e WEB_TRUSTED_PROXY_HOPS são lidos em execução (o /api/* é um route handler).
    command: isCI ? `pnpm build && pnpm exec next start --port ${WEB_PORT}` : `pnpm exec next dev --port ${WEB_PORT}`,
    env: { API_INTERNAL_URL: API_URL, WEB_TRUSTED_PROXY_HOPS: TRUSTED_PROXY_HOPS },
    // /login não depende da API nem de sessão.
    url: `${WEB_ORIGIN}/login`,
    reuseExistingServer: !isCI,
    timeout: 180_000,
  },
});
