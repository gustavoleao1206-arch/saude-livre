// ADR-0067 (T-0104): do contrato em PDF ao preço na venda, com a API e o banco de verdade, sobre a rede do bootstrap
// --demo. Só dados sintéticos, com PDFs gerados aqui. O caminho do pedido, pela tela e com duas pessoas:
// 1. o PDF de uma empresa nova vira empresa, contrato e preços num fluxo só, com o trecho de cada campo marcado;
// 2. antes da vigência, o convênio não aparece no caixa; durante, a dose avulsa (R$ 250,00) e o pacote (R$ 690,00) têm
//    preços próprios; depois do fim, some de novo;
// 3. o aditivo que muda só o pacote espera outra pessoa, preserva a avulsa e não mexe na venda já feita;
// 4. o mesmo PDF de novo não cria nada.
// Os outros cenários (escaneado, item ambíguo, tabela ausente, sem permissão) estão nos testes da API
// (apps/api/test/commerce/company-imports.e2e.test.ts e company-agreements.e2e.test.ts).
import { randomInt, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { agreementContract, amendmentContract } from "./support/contract-documents";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(
  process.env.COMPANIES_REDESIGN_UNITS !== "*",
  "Ativar Empresas e contratos para as unidades da rede de teste",
);
test.describe.configure({ mode: "serial" });
// O campo de data segue o idioma do navegador, não o do contexto.
test.use({ launchOptions: { args: ["--lang=pt-BR"] } });

const digits = (n: number) => Array.from({ length: n }, () => randomInt(10));
function cpfFicticio() {
  const digit = (values: number[]) => {
    const n = (values.reduce((sum, d, i) => sum + d * (values.length + 1 - i), 0) * 10) % 11;
    return n === 10 ? 0 : n;
  };
  const values = digits(9);
  if (new Set(values).size === 1) values[0] = (values[0]! + 1) % 10;
  values.push(digit(values));
  values.push(digit(values));
  return values.join("");
}
function cnpjFicticio() {
  const digit = (values: number[]) => {
    const rest = values.reduce((sum, d, i) => sum + d * (((values.length - 1 - i) % 8) + 2), 0) % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  const values = [...digits(8), 0, 0, 0, 1];
  values.push(digit(values));
  values.push(digit(values));
  return values.join("");
}
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Maceio" }).format(new Date());
const day = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const br = (on: string) => on.split("-").reverse().join("/");
const tag = Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join("");
const data = {
  vaccine: `Imunizante Convênio ${tag}`,
  pack: `Pacote Proteção Completa ${tag}`,
  client: { name: `Metalúrgica Fictícia ${tag} Ltda.`, cnpj: cnpjFicticio() },
  later: { name: `Escola Fictícia ${tag} Ltda.`, cnpj: cnpjFicticio() },
  gone: { name: `Hotel Fictício ${tag} Ltda.`, cnpj: cnpjFicticio() },
  payer: `Paula Exemplo ${tag}`,
  second: { name: `Segunda Pessoa ${tag}`, email: `segunda.${tag.toLowerCase()}@rede-demo.test` },
};
const SECOND_PASSWORD = `Senha da segunda pessoa ${randomUUID()}`;

let account: FullstackAdminState;
let ctx: BrowserContext;
let secondCtx: BrowserContext;
let page: Page;
let second: Page;
let clinic: { name: string; cnpj: string };
let unitId = "";
let vaccineId = "";
let packId = "";
let registerId = "";
let contractId = "";
let soldId = "";
const urls: string[] = [];

async function newBrowser(browser: Browser, forwardedFor: string) {
  const context = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Maceio",
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders: { "X-Forwarded-For": forwardedFor },
  });
  context.setDefaultTimeout(15_000);
  context.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  return context;
}
test.beforeAll(async ({ browser }) => {
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);
  account = readAdminState();
  ctx = await newBrowser(browser, "192.0.2.220");
  secondCtx = await newBrowser(browser, "192.0.2.221");
  page = await ctx.newPage();
  second = await secondCtx.newPage();
});
test.afterAll(async () => {
  await ctx?.close();
  await secondCtx?.close();
});

async function api<T>(path: string, body?: object, method = body ? "POST" : "GET", as = ctx): Promise<T> {
  const result = await as.request.fetch(`/api/v1${path}`, {
    method,
    headers: {
      [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE,
      Origin: WEB_ORIGIN,
      ...(unitId && { "X-Unit-Id": unitId }),
      ...(body && { "Idempotency-Key": randomUUID() }),
    },
    ...(body && { data: body }),
  });
  expect(result.ok(), `${method} ${path} · HTTP ${String(result.status())}: ${await result.text()}`).toBe(true);
  return result.json() as Promise<T>;
}
const agreements = async () => (await api<{ items: C.SaleAgreement[] }>(`/sales/agreements?unitId=${unitId}`)).items;
const contractOf = (id: string) => api<C.CompanyContract>(`/company-contracts/${id}`);
const settled = (p: Page) => expect(p.getByText(/^(Carregando|Abrindo o documento)/)).toHaveCount(0);
async function evidence(p: Page, name: string) {
  if (!process.env.CCA_EVIDENCE) return;
  await settled(p);
  await p.screenshot({ path: `${process.env.CCA_EVIDENCE}/real-${name}.png`, animations: "disabled" });
}
async function accessible(p: Page) {
  await settled(p);
  const { violations } = await new AxeBuilder({ page: p })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}
const pdf = (name: string, buffer: Buffer) => ({ name, mimeType: "application/pdf", buffer });
const h1 = (name: string | RegExp) => page.getByRole("heading", { level: 1, name });
/** Envia e espera a leitura do servidor terminar. */
async function upload(name: string, buffer: Buffer) {
  await page.getByLabel("Arquivos do contrato").setInputFiles(pdf(name, buffer));
  await expect(page).toHaveURL(/\/empresas\/importar\/[0-9a-f-]{36}/, { timeout: 30_000 });
  await expect(page.getByText(/campos preenchidos/)).toBeVisible({ timeout: 60_000 });
}
/** Confirma pela tela e devolve o id do contrato. */
async function confirm(message: string) {
  await expect(page.getByText("Tudo salvo")).toBeVisible();
  await page.getByRole("button", { name: "Confirmar cadastro" }).click();
  const plan = page.getByRole("dialog", { name: "Confirmar cadastro" });
  await expect(plan).toContainText("Nada é lançado no caixa, no estoque, nas contas a receber nem nas notas.");
  await evidence(page, "resumo");
  await plan.getByRole("button", { name: "Confirmar cadastro" }).click();
  await expect(page.getByText(message)).toBeVisible();
  await expect(h1(/^Contrato nº \d+/)).toBeVisible();
  return C.UuidSchema.parse(new URL(page.url()).pathname.split("/").at(-1));
}
/** Quem lançou não ativa: a segunda pessoa ativa, e a ficha de quem lançou muda. */
async function activate(id: string) {
  await expect(page.getByText(/Quem lançou ou alterou não ativa/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Ativar contrato" })).toHaveCount(0);
  await second.goto(`/empresas/contratos/${id}`);
  await second.getByRole("button", { name: "Ativar contrato" }).click();
  await second.getByRole("dialog").getByRole("button", { name: "Ativar contrato" }).click();
  await expect(second.getByText("Contrato ativado.")).toBeVisible();
  await page.reload();
  await settled(page);
}
const priceOf = (c: C.CompanyContract, itemId: string) =>
  c.priceTables.find((t) => t.current)?.items.find((i) => i.itemId === itemId)?.price;

test("a rede de teste: vacina, pacote, preços da clínica, caixa e a segunda pessoa", async () => {
  test.setTimeout(150_000);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test");
  await page.getByLabel("Senha", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/mfa$/);
  const step = reserveAdminTotpStep();
  while (step > totpStep() + 1) await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
  await page.getByLabel("Código do autenticador").fill(totpAtStep(account.secret, step));
  await expect(page).toHaveURL(/\/dashboard$/);

  const me = await api<C.SessionContext>("/me");
  unitId = me.activeUnitId;
  const unit = me.units.find((u) => u.id === unitId)!;
  clinic = { name: "Clínica Modelo de Vacinas Ltda.", cnpj: unit.legalEntityCnpj };
  vaccineId = (
    await api<C.Vaccine>("/vaccines", { name: data.vaccine, route: "intramuscular", cardGroup: "hepatitis_b" })
  ).id;
  packId = (
    await api<C.VaccinePackage>("/vaccine-packages", {
      name: data.pack,
      ageFromMonths: 0,
      ageToMonths: null,
      usageMonths: 12,
      items: [{ vaccineId, doses: 3, intervalDays: 30 }],
    })
  ).id;
  // Sem termo publicado, nenhum pacote pode ser vendido.
  const term = await api<{ id: string }>("/package-terms", { body: "Termo fictício do pacote, só para os testes." });
  await api(`/package-terms/${term.id}/publish`, {});
  await api("/sale-prices", { itemKind: "vaccine", itemId: vaccineId, unitId, price: "310.00" });
  await api("/sale-prices", { itemKind: "package", itemId: packId, unitId: null, price: "880.00" });
  registerId = (await api<{ id: string }>("/finance/accounts", { kind: "cash_register", name: `Caixa ${tag}`, unitId }))
    .id;
  await api("/patients", {
    fullName: data.payer,
    birthDate: "1990-05-12",
    sex: "female",
    cpf: cpfFicticio(),
    motherUndeclared: true,
    phones: [{ number: `829${String(randomInt(10000000, 99999999))}` }],
    isPatient: true,
  });

  // Quem ativa o contrato e aprova o aditivo é outra pessoa, com o próprio login.
  const roles = await api<C.RoleList>("/roles");
  const user = await api<C.CreateUserResponse>("/users", {
    name: data.second.name,
    email: data.second.email,
    memberships: [
      { roleId: roles.items.find((r) => r.isSystem && r.name === "Administrador da rede")!.id, unitId: null },
    ],
  });
  await second.goto("/login");
  await second.getByLabel("E-mail", { exact: true }).fill(data.second.email);
  await second.getByLabel("Senha", { exact: true }).fill(user.credentials.temporaryPassword);
  await second.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(second).toHaveURL(/\/login\/nova-senha$/);
  await second.getByLabel("Nova senha", { exact: true }).fill(SECOND_PASSWORD);
  await second.getByLabel("Confirme a nova senha").fill(SECOND_PASSWORD);
  await second.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(second).toHaveURL(/\/login\/mfa\/cadastro$/);
  const secret = (await second.locator("code").first().textContent())?.trim() ?? "";
  await second.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
  await second.getByLabel("Código do autenticador").fill(totpAtStep(secret, totpStep()));
  await second.getByRole("button", { name: "Ativar autenticador" }).click();
  await second.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
  await second.getByRole("button", { name: "Continuar" }).click();
  await expect(second).toHaveURL(/\/dashboard$/);
});

test("o PDF de uma empresa nova vira empresa, contrato e preços, com o trecho de cada campo marcado", async () => {
  test.setTimeout(150_000);
  await page.goto("/empresas/contratos");
  await expect(h1("Empresas e contratos")).toBeVisible();
  await settled(page);
  await evidence(page, "lista-vazia");
  await page
    .getByRole("link", { name: /^Importar (primeiro contrato|contrato em PDF)$/ })
    .first()
    .click();
  await expect(h1("Importar contrato em PDF")).toBeVisible();
  const contract = agreementContract({
    client: data.client,
    clinic,
    number: `CV-${tag}`,
    starts: br(day(-30)),
    ends: br(day(335)),
    prices: [
      [`${data.vaccine} (dose avulsa)`, "R$ 250,00"],
      [data.pack, "R$ 690,00"],
      // Itens que a clínica não tem no catálogo ficam para a pessoa decidir.
      ["Item sem cadastro na clínica", "R$ 99,00"],
    ],
  });
  await upload("contrato-convenio.pdf", contract);

  // As partes pelo papel: a clínica vem antes no texto, e a conveniada é a outra.
  await expect(h1(data.client.name)).toBeVisible();
  await expect(page.getByLabel("CNPJ", { exact: true })).toHaveValue(C.formatCnpj(data.client.cnpj));
  await expect(page.getByLabel("Início", { exact: true })).toHaveValue(day(-30));
  await expect(page.getByLabel("Fim", { exact: true })).toHaveValue(day(335));
  const paper = page.getByRole("region", { name: "Páginas de contrato-convenio.pdf" });
  await expect(paper.getByRole("img").first()).toBeVisible();
  await page.getByLabel("Início", { exact: true }).focus();
  await expect(paper.locator("[data-highlight]").first()).toBeInViewport();
  await evidence(page, "revisao-lado-a-lado");
  await accessible(page);

  // O item sem cadastro segura a confirmação até alguém decidir.
  await page.getByRole("button", { name: "Confirmar cadastro" }).click();
  const pending = page.getByRole("dialog", { name: "Falta resolver antes de confirmar" });
  await pending.getByRole("button", { name: /Item sem cadastro na clínica/ }).click();
  await page.getByRole("button", { name: "Deixar Item sem cadastro na clínica de fora" }).click();
  await expect(page.getByLabel(`Preço de ${data.vaccine}`, { exact: true })).toHaveValue("250,00");
  await expect(page.getByLabel(`Preço de ${data.pack}`, { exact: true })).toHaveValue("690,00");
  contractId = await confirm("Contrato criado como rascunho.");
  const made = await contractOf(contractId);
  expect(made).toMatchObject({
    status: "draft",
    company: { corporateName: data.client.name, cnpj: data.client.cnpj },
    startsOn: day(-30),
    endsOn: day(335),
  });
  await expect(page.getByRole("region", { name: "Dose avulsa e serviços" })).toContainText("R$ 250,00");
  await expect(page.getByRole("region", { name: "Pacotes, preço do pacote inteiro" })).toContainText("R$ 690,00");
  await expect(page.getByText("contrato-convenio.pdf").first()).toBeVisible();

  // Rascunho não vale no caixa; ativado, vale.
  expect(await agreements()).toEqual([]);
  await activate(contractId);
  expect((await agreements()).map((a) => a.contractId)).toEqual([contractId]);
  await accessible(page);
  await evidence(page, "ficha-do-contrato");

  // O mesmo PDF de novo devolve o que já existe.
  await page.goto("/empresas/importar");
  await page.getByLabel("Arquivos do contrato").setInputFiles(pdf("contrato-convenio.pdf", contract));
  await expect(page.getByText(/já foi importado no contrato nº/)).toBeVisible();
});

test("antes do início e depois do fim, o convênio não aparece no caixa", async () => {
  test.setTimeout(150_000);
  // Antes: um PDF de quase 15 MB, o tamanho máximo, chega inteiro à API.
  await page.goto("/empresas/importar");
  await upload(
    "contrato-escola.pdf",
    agreementContract({
      client: data.later,
      clinic,
      number: `ES-${tag}`,
      starts: br(day(10)),
      ends: br(day(375)),
      prices: [[data.vaccine, "R$ 200,00"]],
      padding: 14 * 1024 * 1024,
    }),
  );
  const later = await confirm("Contrato criado como rascunho.");
  await activate(later);
  await expect(page.getByText(`Começa em ${br(day(10))}`).first()).toBeVisible();

  // Depois: o contrato que terminou ontem, cadastrado à mão.
  const company = await api<C.ClientCompany>("/client-companies", {
    cnpj: data.gone.cnpj,
    corporateName: data.gone.name,
  });
  const base = await contractOf(contractId);
  const gone = await api<C.CompanyContract>("/company-contracts", {
    companyId: company.id,
    unitId,
    startsOn: day(-60),
    endsOn: day(-1),
    paymentTermDays: base.paymentTermDays,
    installments: base.installments,
    terms: { kind: "agreement", payer: "beneficiary" },
    prices: [{ itemKind: "vaccine", itemId: vaccineId, price: "210.00" }],
  });
  await api(`/company-contracts/${gone.id}/activate`, { version: gone.version }, "POST", secondCtx);
  await page.goto(`/empresas/contratos/${gone.id}`);
  await expect(page.getByText(`Terminou em ${br(day(-1))}`).first()).toBeVisible();

  await page.goto("/empresas/contratos");
  await settled(page);
  await expect(page.locator("main")).toContainText(`Começa em ${br(day(10))}`);
  await evidence(page, "contratos");
  await page.goto("/empresas");
  const row = page.locator("main").getByRole("row").filter({ hasText: data.client.name });
  await expect(row).toContainText(br(day(335)));
  await evidence(page, "empresas");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: "Importar contrato em PDF" }).first()).toBeInViewport();
  await accessible(page);
  await evidence(page, "empresas-celular");
  await page.setViewportSize({ width: 1440, height: 900 });
  expect((await contractOf(later)).validity).toBe("starts_later");
  expect((await agreements()).map((a) => a.contractId)).toEqual([contractId]);
});

test("na venda, a dose avulsa e o pacote saem pelo preço do convênio, com a origem à vista", async () => {
  test.setTimeout(150_000);
  await page.goto("/vendas");
  await page.getByRole("link", { name: "Nova venda" }).click();
  await page.getByRole("combobox", { name: "Paciente para novos itens" }).fill(data.payer);
  await page.getByRole("option", { name: new RegExp(`^${data.payer}`) }).click();
  await page.getByRole("button", { name: "O pagador é o paciente" }).click();
  const agreement = page.getByLabel("Convênio", { exact: true });
  await expect(agreement.getByRole("option")).toHaveCount(2);
  await agreement.selectOption(contractId);
  await expect(page.getByText(/sem outro desconto/)).toBeVisible();
  await page.getByLabel("Conferi que a pessoa tem direito a este convênio").check();
  for (const name of [data.vaccine, data.pack]) {
    await page.getByRole("combobox", { name: /Buscar vacina/ }).fill(name);
    await page.getByRole("option", { name: new RegExp(name) }).click();
  }
  await expect(page.getByText("Rascunho salvo", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel(/^Desconto do item/)).toHaveCount(0);
  await evidence(page, "venda-com-convenio");
  soldId = C.UuidSchema.parse(new URL(page.url()).searchParams.get("rascunho"));
  const draft = await api<C.Sale>(`/sales/${soldId}`);
  expect(draft).toMatchObject({ total: "940.00", agreement: { contractId } });
  expect(draft.items.map((i) => [i.itemKind, i.total, i.priceSource?.contractId])).toEqual([
    ["vaccine", "250.00", contractId],
    ["package", "690.00", contractId],
  ]);

  // Só a dose avulsa segue para o caixa: o pacote pede o termo assinado.
  await page.getByRole("button", { name: "Remover item 2" }).click();
  await expect.poll(async () => (await api<C.Sale>(`/sales/${soldId}`)).total, { timeout: 15_000 }).toBe("250.00");
  await page.getByRole("button", { name: "Confirmar e receber", exact: true }).first().click();
  const review = page.getByRole("dialog");
  await expect(review).toContainText(data.client.name);
  await review.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await review.getByRole("button", { name: "Confirmar e receber" }).click();
  await expect(page).toHaveURL(new RegExp(`/vendas/${soldId}\\?acao=receber$`));
  await page.getByRole("button", { name: "Abrir caixa", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Abrir caixa" });
  await panel.getByLabel("Caixa da unidade", { exact: true }).selectOption(registerId);
  await panel.getByLabel("Dinheiro contado na abertura", { exact: true }).fill("0,00");
  await panel.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await panel.getByRole("button", { name: "Confirmar abertura", exact: true }).click();
  await expect(page.getByLabel("Valor a receber", { exact: true })).toHaveValue("250,00");
  await page.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("250,00");
  await page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await page.getByRole("button", { name: "Confirmar recebimento", exact: true }).click();
  await expect(page.getByText("Recebimento registrado. Venda quitada.")).toBeVisible();
  expect(await api<C.Sale>(`/sales/${soldId}`)).toMatchObject({ status: "confirmed", total: "250.00" });
});

test("o aditivo muda só o pacote, espera outra pessoa e não mexe no que já foi vendido", async () => {
  test.setTimeout(150_000);
  const sold = await api<C.Sale>(`/sales/${soldId}`);
  await page.goto(`/empresas/contratos/${contractId}`);
  await page.getByRole("link", { name: "Importar aditivo" }).click();
  await upload(
    "primeiro-aditivo.pdf",
    amendmentContract({
      client: data.client,
      clinic,
      number: `CV-${tag}`,
      effectiveOn: br(today),
      prices: [[data.pack, "R$ 650,00"]],
    }),
  );
  // O vínculo do aditivo é sempre confirmado por quem confere.
  await page.getByRole("button", { name: "Confirmar que é este" }).click();
  await expect(page.getByLabel(`Preço de ${data.pack}`, { exact: true })).toHaveValue("650,00");
  const prices = page.getByRole("region", { name: "Pacotes, preço do pacote inteiro" });
  await expect(prices).toContainText("Atual");
  await expect(prices).toContainText("R$ 690,00");
  await expect(prices).toContainText("40,00");
  await expect(page.getByText("Tudo salvo")).toBeVisible();
  await prices.scrollIntoViewIfNeeded();
  await evidence(page, "aditivo");
  await accessible(page);
  await confirm("Aditivo lançado, esperando aprovação.");
  await expect(page.getByText(/Quem lançou não aprova/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Aprovar aditivo" })).toHaveCount(0);
  expect(priceOf(await contractOf(contractId), packId)).toBe("690.00");

  await second.goto(`/empresas/contratos/${contractId}`);
  await second.getByRole("button", { name: "Aprovar aditivo" }).click();
  await second.getByRole("dialog").getByRole("button", { name: "Aprovar aditivo" }).click();
  await expect(second.getByText("Aditivo aprovado. A tabela nova já conta a partir da vigência dele.")).toBeVisible();
  const now = await contractOf(contractId);
  expect(now.priceTables).toHaveLength(2);
  expect(priceOf(now, packId)).toBe("650.00");
  expect(priceOf(now, vaccineId)).toBe("250.00");
  expect(await api<C.Sale>(`/sales/${soldId}`)).toEqual(sold);
  await page.reload();
  await settled(page);
  await evidence(page, "ficha-com-aditivo");

  // Encerrado, some do caixa; a venda continua como estava.
  await page
    .getByRole("button", { name: /^Ações/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Encerrar contrato" }).click();
  const close = page.getByRole("dialog", { name: "Encerrar contrato" });
  await close.getByLabel("Motivo").fill("Fim do teste sintético");
  await close.getByRole("button", { name: "Encerrar contrato" }).click();
  await expect(page.getByText("Contrato encerrado.")).toBeVisible();
  expect(await agreements()).toEqual([]);
  expect(await api<C.Sale>(`/sales/${soldId}`)).toEqual(sold);

  // Nome, CNPJ e texto do contrato nunca vão no endereço.
  const secrets = [data.client.name, data.client.cnpj, C.formatCnpj(data.client.cnpj), data.payer, `CV-${tag}`];
  expect(urls.filter((url) => secrets.some((s) => url.includes(s)))).toEqual([]);
});
