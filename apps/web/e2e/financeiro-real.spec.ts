// ADR-0064 (T-0101): o Financeiro novo com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados
// sintéticos. Os cenários do pedido, pela tela e com duas pessoas (quem lança não aprova):
// 1. o PDF do boleto preenche uma prévia editável; o ilegível deixa preencher à mão; cancelar não lança nada;
// 2. a nota de R$ 1.200,00 sem vencimento recebe o boleto e continua uma conta só; o mesmo arquivo de novo não muda o
//    total; um boleto de metade deixa duas parcelas de R$ 600,00;
// 3. a baixa de R$ 400,00 num título de R$ 1.200,00 deixa R$ 800,00 previstos;
// 4. a transferência com tarifa liga os dois lados sem criar receita; o mesmo OFX de novo e a conciliação repetida não
//    duplicam nada.
// O adiantamento (R$ 150,00 de R$ 500,00), a despesa fixa e o acerto entre CNPJs estão nos testes da API
// (apps/api/test/commerce/finance-workspace.e2e.test.ts e intercompany.e2e.test.ts).
import { randomInt, randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  type BankStatementLinePage,
  type CashFlow,
  type CreateUserResponse,
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type FinanceAccount,
  type FinanceTitle,
  formatCnpj,
  formatDigitableLine,
  isValidCnpj,
  nfeAccessKeyCheckDigit,
  parsePaymentCode,
  type RoleList,
  type SessionContext,
} from "@sl/contracts";
import { ofx } from "../tests/support/ofx";
import { boletoBarcode, syntheticPdf } from "./support/documents";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(process.env.FINANCE_REDESIGN_UNITS !== "*", "Ativar o Financeiro novo para as unidades da rede de teste");
test.describe.configure({ mode: "serial" });

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";

/** CNPJ numérico fictício com os dígitos verificadores certos. */
function fictitiousCnpj(): string {
  const dv = (ds: number[]) => {
    const weights = ds.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const r = ds.reduce((acc, d, i) => acc + d * weights[i]!, 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  for (;;) {
    const base = [...Array.from({ length: 8 }, () => randomInt(10)), 0, 0, 0, 1];
    const d1 = dv(base);
    const cnpj = `${base.join("")}${d1}${dv([...base, d1])}`;
    if (isValidCnpj(cnpj)) return cnpj;
  }
}

const tag = Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join("");
const data = {
  supplier: `Distribuidora Fictícia ${tag} Ltda`,
  bank: `Banco Financeiro ${tag}`,
  savings: `Banco Reserva ${tag}`,
  category: `Tarifas ${tag}`,
  payable: `Manutenção ${tag}`,
  finance: { name: `Financeiro ${tag}`, email: `financeiro.${tag.toLowerCase()}@rede-demo.test` },
};
const FINANCE_PASSWORD = `Senha do financeiro ${randomUUID()}`;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Maceio" }).format(new Date());
const day = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const br = (on: string) => on.split("-").reverse().join("/");

let account: FullstackAdminState;
let adminContext: BrowserContext;
let financeContext: BrowserContext;
let admin: Page;
let fin: Page;
let financeSecret = "";
let financeTotpStep = 0;
let unitId = "";
let bankId = "";
let savingsId = "";
let payableId = "";
let before = { in: 0, out: 0 };
const bank = { code: "237", branch: "4321", number: `${String(randomInt(10_000, 99_999))}-1` };
const supplierCnpj = fictitiousCnpj();
/** Duas notas de R$ 1.200,00: uma recebe o boleto inteiro; a outra, um boleto de metade. Sorteadas a cada execução. */
const WHOLE = randomInt(100_000, 500_000);
const SPLIT = WHOLE + 1;
const dueWhole = day(randomInt(30, 300));
const dueSplit = day(randomInt(30, 300));
const urls: string[] = [];

async function newBrowser(browser: Browser, forwardedFor: string) {
  const ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Maceio",
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders: { "X-Forwarded-For": forwardedFor },
  });
  ctx.setDefaultTimeout(15_000);
  ctx.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  return ctx;
}
test.beforeAll(async ({ browser }) => {
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);
  account = readAdminState();
  // IPs de documentação (RFC 5737), diferentes dos outros specs de ponta a ponta.
  adminContext = await newBrowser(browser, "192.0.2.210");
  financeContext = await newBrowser(browser, "192.0.2.211");
  admin = await adminContext.newPage();
  fin = await financeContext.newPage();
});
test.afterAll(async () => {
  await adminContext?.close();
  await financeContext?.close();
});

/** Próximo código TOTP aceitável (a API recusa repetir um passo); o passo usado fica gravado. */
async function nextTotp(secret: string, reserve: () => number): Promise<string> {
  let current = totpStep();
  const step = reserve();
  while (step > current + 1) {
    await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
    current = totpStep();
  }
  return totpAtStep(secret, step);
}
const financeTotp = () => nextTotp(financeSecret, () => (financeTotpStep = Math.max(financeTotpStep + 1, totpStep())));

/** Chamada direta à API pela origem do web (cookies da sessão do contexto + cabeçalho anti-CSRF). */
function api(ctx: BrowserContext) {
  const headers = (extra: Record<string, string> = {}) => ({
    [CSRF_HEADER]: CSRF_HEADER_VALUE,
    Origin: WEB_ORIGIN,
    ...(unitId ? { "X-Unit-Id": unitId } : {}),
    ...extra,
  });
  return {
    get: async <T>(path: string): Promise<T> => {
      const res = await ctx.request.get(`/api/v1${path}`, { headers: headers() });
      expect(res.status(), `GET ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
    create: async <T>(path: string, body: object): Promise<T> => {
      const res = await ctx.request.post(`/api/v1${path}`, {
        headers: headers({ "Idempotency-Key": randomUUID() }),
        data: body,
      });
      expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(201);
      return (await res.json()) as T;
    },
    /** Transição (POST com `Idempotency-Key` que responde 200). */
    act: async <T>(path: string, body: object = {}): Promise<T> => {
      const res = await ctx.request.post(`/api/v1${path}`, {
        headers: headers({ "Idempotency-Key": randomUUID() }),
        data: body,
      });
      expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
  };
}

const settled = (page: Page) => expect(page.getByText(/^Carregando/)).toHaveCount(0);
async function open(page: Page, path: string, title: string) {
  await page.goto(`/financeiro${path}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await settled(page);
}
async function confirm(scope: Page | Locator, label: string) {
  const check = scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  await expect(scope.getByRole("button", { name: label, exact: true })).toBeVisible();
  if (await check.count()) await check.check();
  await scope.getByRole("button", { name: label, exact: true }).click();
}
async function readDocument(name: string, buffer: Buffer): Promise<Locator> {
  await fin.getByRole("button", { name: "Ler documento", exact: true }).click();
  const dialog = fin.getByRole("dialog");
  await dialog
    .getByLabel("Arquivo do documento", { exact: true })
    .setInputFiles({ name, mimeType: "application/pdf", buffer });
  return dialog;
}
const ofNote = async (number: number) =>
  (
    await api(financeContext).get<{ items: FinanceTitle[] }>(
      `/finance/titles?direction=payable&unitId=${unitId}&limit=100`,
    )
  ).items.filter((t) => t.documentNumber === String(number) && t.counterparty.name === data.supplier);
const payables = async () =>
  (await api(financeContext).get<{ items: unknown[] }>(`/finance/titles?direction=payable&unitId=${unitId}&limit=100`))
    .items.length;
async function todayTotals() {
  const { totals } = await api(adminContext).get<CashFlow>(
    `/finance/cash-flow?unitId=${unitId}&from=${today}&to=${today}`,
  );
  return { in: Number(totals.realizedIn), out: Number(totals.realizedOut) };
}
const accountOf = (id: string) => api(adminContext).get<FinanceAccount>(`/finance/accounts/${id}`);
function boleto(number: number, dueOn: string, cents: number) {
  const code = parsePaymentCode(boletoBarcode(dueOn, cents), today);
  if (!code.ok) throw new Error("boleto fictício inválido");
  return [
    "Boleto (fictício)",
    `Beneficiário: ${data.supplier} - CNPJ ${formatCnpj(supplierCnpj)}`,
    `Número do documento: ${String(number)}`,
    formatDigitableLine(code.digitableLine),
  ];
}

test("a rede de teste: duas contas bancárias, a categoria e a pessoa do Financeiro", async () => {
  test.setTimeout(150_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await nextTotp(account.secret, reserveAdminTotpStep));
  await expect(admin).toHaveURL(/\/dashboard$/);
  const a = api(adminContext);
  const me = await a.get<SessionContext>("/me");
  unitId = me.activeUnitId;
  const legalEntityId = me.units.find((u) => u.id === unitId)!.legalEntityId;
  const newBank = async (name: string, accountNumber: string) =>
    (
      await a.create<{ id: string }>("/finance/accounts", {
        kind: "bank",
        name,
        legalEntityId,
        bankCode: bank.code,
        branch: bank.branch,
        accountNumber,
      })
    ).id;
  before = await todayTotals();
  bankId = await newBank(data.bank, bank.number);
  savingsId = await newBank(data.savings, `${String(randomInt(10_000, 99_999))}-2`);
  await a.create("/finance/categories", { direction: "expense", name: data.category });
  await a.create("/suppliers", { cnpj: supplierCnpj, corporateName: data.supplier });
  const roles = await a.get<RoleList>("/roles");
  const user = await a.create<CreateUserResponse>("/users", {
    name: data.finance.name,
    email: data.finance.email,
    memberships: [{ roleId: roles.items.find((r) => r.isSystem && r.name === "Financeiro")!.id, unitId: null }],
  });

  // Primeiro acesso do Financeiro: troca de senha e MFA (o papel aprova, permissão sensível).
  await fin.goto("/login");
  await fin.getByLabel("E-mail", { exact: true }).fill(data.finance.email);
  await fin.getByLabel("Senha", { exact: true }).fill(user.credentials.temporaryPassword);
  await fin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(fin).toHaveURL(/\/login\/nova-senha$/);
  await fin.getByLabel("Nova senha", { exact: true }).fill(FINANCE_PASSWORD);
  await fin.getByLabel("Confirme a nova senha").fill(FINANCE_PASSWORD);
  await fin.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(fin).toHaveURL(/\/login\/mfa\/cadastro$/);
  financeSecret = (await fin.locator("code").first().textContent())?.trim() ?? "";
  expect(financeSecret).toMatch(/^[A-Z2-7]{32}$/);
  await fin.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
  await fin.getByLabel("Código do autenticador").fill(await financeTotp());
  await fin.getByRole("button", { name: "Ativar autenticador" }).click();
  await fin.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
  await fin.getByRole("button", { name: "Continuar" }).click();
  await expect(fin).toHaveURL(/\/dashboard$/);
});

test("leitura: o PDF preenche a prévia editável, o ilegível deixa preencher à mão e cancelar não lança nada", async () => {
  test.setTimeout(120_000);
  const count = await payables();
  await open(fin, "/pagar", "Contas a pagar");
  let d = await readDocument("boleto-avulso.pdf", syntheticPdf(boleto(7001, day(12), 34_567)));
  await expect(d).toHaveAccessibleName(/^Conferir/);
  await expect(d.getByLabel(/^Vencimento/)).toHaveValue(day(12));
  await expect(d.getByLabel(/^Valor/)).toHaveValue("345,67");
  await expect(d.getByLabel(/^Número do documento/)).toHaveValue("7001");
  // A prévia é editável: o que a pessoa muda fica.
  await d.getByLabel(/^Número do documento/).fill("7001-A");
  await expect(d.getByLabel(/^Número do documento/)).toHaveValue("7001-A");
  await fin.keyboard.press("Escape");
  const discard = fin.getByRole("button", { name: "Sair sem salvar" });
  if (await discard.count()) await discard.click();
  await expect(fin.getByRole("dialog")).toHaveCount(0);
  expect(await payables()).toBe(count);

  d = await readDocument("digitalizado.pdf", syntheticPdf([]));
  await expect(d.getByRole("heading", { name: "Não foi possível ler o documento" })).toBeVisible();
  await expect(d.getByRole("alert")).not.toBeEmpty();
  await d.getByRole("button", { name: "Preencher manualmente" }).click();
  await expect(d.getByLabel(/^Valor/)).toBeEditable();
  await fin.keyboard.press("Escape");
  if (await discard.count()) await discard.click();
  await expect(fin.getByRole("dialog")).toHaveCount(0);
  expect(await payables()).toBe(count);
});

test("nota de R$ 1.200,00: o boleto completa a mesma conta, o arquivo repetido não muda o total e a metade vira parcela", async () => {
  test.setTimeout(150_000);
  const a = api(adminContext);
  const me = await a.get<SessionContext>("/me");
  const unit = me.units.find((u) => u.id === unitId)!;
  const suppliers = await a.get<{ items: { id: string; corporateName: string }[] }>("/suppliers?limit=100");
  const vaccine = await a.create<{ id: string }>("/vaccines", { name: `Imunizante ${tag}`, route: "intramuscular" });
  const product = await a.create<{ id: string }>("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: "Laboratório Fictício",
    tradeName: `Imunizante ${tag}`,
    anvisaRegistration: String(randomInt(1e12, 9e12)),
    dosesPerVial: 1,
    vialsPerPack: 1,
  });
  const receive = async (number: number) => {
    const first43 = `27${today.slice(2, 4)}${today.slice(5, 7)}${supplierCnpj}55001${String(number).padStart(9, "0")}112345678`;
    await a.create("/stock/receipts", {
      unitId,
      supplierId: suppliers.items.find((s) => s.corporateName === data.supplier)!.id,
      invoice: {
        accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
        number,
        series: 1,
        issuedOn: today,
        issuerCnpj: supplierCnpj,
        recipientCnpj: unit.legalEntityCnpj,
        total: "1200.00",
      },
      arrivalTemperatureC: 5,
      withoutOrderReason: "Entrada fictícia do teste",
      items: [
        {
          productId: product.id,
          commercialUnit: "dose",
          quantity: 10,
          costs: { product: "1200.00" },
          lots: [{ lotNumber: `L${tag}${String(number)}`, expiresOn: "2028-12-31", doses: 10 }],
        },
      ],
    });
  };
  await receive(WHOLE);
  await receive(SPLIT);
  await open(fin, "/pagar", "Contas a pagar");
  const list = fin.getByRole("table", { name: "Contas a pagar" });
  const note = (number: number) =>
    list
      .locator("tbody tr")
      .filter({ hasText: `Doc. ${String(number)}` })
      .filter({ hasText: data.supplier });
  await expect(note(WHOLE)).toHaveCount(1);
  await expect(note(WHOLE)).toContainText("Sem vencimento");

  const file = syntheticPdf(boleto(WHOLE, dueWhole, 120_000));
  let d = await readDocument("boleto-inteiro.pdf", file);
  await expect(d.getByRole("heading", { name: "Encontramos a conta deste documento" })).toBeVisible();
  await d.getByRole("button", { name: "Vincular ao título existente", exact: true }).click();
  // A lista se atualiza sozinha: a mesma linha, agora com vencimento.
  await expect(note(WHOLE)).toContainText(br(dueWhole));
  await expect(note(WHOLE)).toContainText("R$ 1.200,00");
  await expect(note(WHOLE)).toHaveCount(1);

  d = await readDocument("boleto-inteiro.pdf", file);
  await expect(d.getByRole("heading", { name: "Este documento já está no sistema" })).toBeVisible();
  await expect(d.getByRole("button", { name: /lançar conta nova/ })).toHaveCount(0);
  await fin.keyboard.press("Escape");
  expect(await ofNote(WHOLE)).toMatchObject([{ amount: "1200.00", dueOn: dueWhole }]);

  d = await readDocument("boleto-metade.pdf", syntheticPdf(boleto(SPLIT, dueSplit, 60_000)));
  const divide = d.getByRole("button", { name: "Dividir em 2 parcelas", exact: true });
  const toggle = d.getByRole("button", { name: "Ver a divisão em parcelas" });
  await expect(divide.or(toggle).first()).toBeVisible();
  if (await toggle.count()) await toggle.click();
  await divide.click();
  await expect(note(SPLIT)).toHaveCount(2);
  const parts = (await ofNote(SPLIT)).sort((x, y) => x.installment - y.installment);
  expect(parts.map((p) => [p.amount, p.dueOn])).toEqual([
    ["600.00", dueSplit],
    ["600.00", null],
  ]);
});

test("pagamento em parte: R$ 400,00 de R$ 1.200,00 deixa R$ 800,00 previstos, depois da aprovação de outra pessoa", async () => {
  test.setTimeout(150_000);
  const forecast = async () => {
    const flow = await api(adminContext).get<CashFlow>(
      `/finance/cash-flow?unitId=${unitId}&from=${today}&to=${day(2)}`,
    );
    return flow.totals.forecastOut;
  };
  const start = Number(await forecast());
  await open(fin, "/pagar", "Contas a pagar");
  await fin.getByRole("button", { name: "Nova despesa", exact: true }).click();
  await fin.getByRole("menuitem", { name: /^Preencher manualmente/ }).click();
  const d = fin.getByRole("dialog", { name: "Nova despesa" });
  await d.getByLabel("Unidade do título", { exact: true }).selectOption(unitId);
  await d.getByLabel("Nome da contraparte", { exact: true }).fill(data.supplier);
  await d.getByLabel("Categoria", { exact: true }).selectOption({ label: data.category });
  await d.getByLabel("Descrição", { exact: true }).fill(data.payable);
  await d.getByLabel("Vencimento", { exact: true }).fill(day(1));
  await d.getByLabel("Valor", { exact: true }).fill("1.200,00");
  const check = d.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
  await d.locator('button[type="submit"]').click();
  // (ADR-0071) A nota dividida acima é do mesmo fornecedor, tem o mesmo valor e uma parcela sem vencimento: a tela avisa.
  const similar = d.getByRole("region", { name: "Conta parecida" });
  await expect(similar.getByRole("link", { name: "Ver a conta que já existe" })).toBeVisible();
  await similar.getByRole("button", { name: "É outra compra: lançar mesmo assim" }).click();
  await expect(d).toHaveCount(0);
  const row = (page: Page) =>
    page.getByRole("table", { name: "Contas a pagar" }).locator("tbody tr").filter({ hasText: data.payable });
  await expect(row(fin)).toContainText("A aprovar");
  // Quem lançou não aprova: a lista já diz, e o detalhe explica.
  await expect(row(fin)).toContainText("por outra pessoa");
  await expect(row(fin).getByRole("button", { name: /^Aprovar: / })).toHaveCount(0);
  await row(fin).getByRole("button", { name: /abrir/ }).click();
  await expect(fin.getByRole("dialog").getByRole("button", { name: "Aprovar pagamento" })).toHaveCount(0);
  await fin.keyboard.press("Escape");
  expect(Number(await forecast()) - start).toBe(1200);

  await open(admin, "/pagar", "Contas a pagar");
  await row(admin)
    .getByRole("button", { name: /^Aprovar: / })
    .click();
  const approval = admin.getByRole("dialog").last();
  await confirm(approval, "Confirmar");
  // A gaveta continua aberta, com o próximo passo à mão.
  await expect(admin.getByRole("dialog").getByRole("button", { name: "Registrar pagamento" })).toBeVisible();
  await admin.keyboard.press("Escape");
  await expect(row(admin)).toContainText("Aprovada");

  await open(fin, "/pagar", "Contas a pagar");
  await row(fin)
    .getByRole("button", { name: /^Pagar: / })
    .click();
  const pay = fin.getByRole("dialog", { name: "Registrar pagamento" });
  await pay.getByLabel("Sai de qual conta", { exact: true }).selectOption(bankId);
  await pay.getByLabel("Valor pago agora", { exact: true }).fill("400,00");
  await confirm(pay, "Confirmar baixa");
  const receipt = fin.getByRole("dialog", { name: "Baixa registrada" });
  await expect(receipt).toBeVisible();
  await fin.keyboard.press("Escape");
  await expect(receipt).toHaveCount(0);
  // O foco volta para a gaveta da conta, não para a página atrás dela.
  await expect(fin.locator('[role="dialog"]:focus, [role="dialog"] :focus')).toHaveCount(1);
  await fin.keyboard.press("Escape");
  await expect(row(fin)).toContainText("R$ 800,00");
  await expect(row(fin)).toContainText(/Paga em parte/i);
  expect(Number(await forecast()) - start).toBe(800);
  expect((await accountOf(bankId)).balance).toBe("-400.00");
  payableId = (
    await api(adminContext).get<{ items: FinanceTitle[] }>(
      `/finance/titles?direction=payable&unitId=${unitId}&limit=100`,
    )
  ).items.find((t) => t.description === data.payable)!.id;
});

test("transferência com tarifa: sai de um banco, entra no outro e só a tarifa é despesa", async () => {
  test.setTimeout(90_000);
  await open(fin, "/transferencias", "Transferências");
  await fin.getByRole("button", { name: "Nova transferência", exact: true }).click();
  const d = fin.getByRole("dialog", { name: "Nova transferência" });
  await d.getByLabel("Conta de origem", { exact: true }).selectOption(bankId);
  await d.getByLabel("Conta de destino", { exact: true }).selectOption(savingsId);
  await d.getByLabel("Valor", { exact: true }).fill("150,00");
  await d.getByLabel("O banco cobrou tarifa", { exact: true }).check();
  await d.getByLabel("Valor da tarifa", { exact: true }).fill("8,50");
  await d.getByLabel("Categoria da tarifa", { exact: true }).selectOption({ label: data.category });
  // O efeito nas duas contas aparece antes de confirmar.
  await expect(d.getByRole("region", { name: "Antes e depois" })).toContainText("R$ 558,50");
  await confirm(d, "Registrar transferência");
  const row = fin.getByRole("table", { name: "Transferências" }).locator("tbody tr").filter({ hasText: data.savings });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("R$ 150,00");
  await expect(row).toContainText("R$ 8,50");
  expect((await accountOf(bankId)).balance).toBe("-558.50");
  expect((await accountOf(savingsId)).balance).toBe("150.00");
});

test("extrato OFX: o mesmo arquivo de novo não duplica, e o par conciliado sai da lista uma vez só", async () => {
  test.setTimeout(120_000);
  await fin.goto(`/financeiro/contas/${bankId}`);
  await expect(fin.getByRole("heading", { level: 2, name: data.bank })).toBeVisible();
  await settled(fin);
  const upload = async () => {
    await fin.getByLabel("Arquivo do extrato", { exact: true }).setInputFiles({
      name: "extrato.ofx",
      mimeType: "application/x-ofx",
      buffer: Buffer.from(
        ofx({
          from: day(-1),
          to: today,
          bank: bank.code,
          branch: bank.branch,
          account: bank.number,
          balance: "-558.50",
          lines: [
            { on: today, amount: "-400.00", memo: "PAGAMENTO DE BOLETO" },
            { on: today, amount: "-150.00", memo: "TRANSFERENCIA ENVIADA" },
          ],
        }),
        "latin1",
      ),
    });
    return fin.getByRole("dialog", { name: "Enviar extrato" });
  };
  const lines = async () =>
    (
      await api(adminContext).get<BankStatementLinePage>(
        `/finance/bank-reconciliation/lines?accountId=${bankId}&limit=100`,
      )
    ).items;
  let d = await upload();
  await expect(d.getByText("Nenhum lançamento repetido: todos são novos.")).toBeVisible();
  await d.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(d).toHaveCount(0);
  await expect.poll(async () => (await lines()).length).toBe(2);
  d = await upload();
  await expect(d.getByText("Todos os lançamentos já estão aqui. Enviar de novo não muda nada.")).toBeVisible();
  await d.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(d).toHaveCount(0);
  expect(await lines()).toHaveLength(2);

  await fin.getByRole("link", { name: /^Conciliar 2 lançamentos$/ }).click();
  await expect(fin.getByRole("heading", { level: 1, name: "Conciliação" })).toBeVisible();
  await settled(fin);
  await fin.getByRole("button", { name: /^Confirmar PAGAMENTO DE BOLETO/ }).click();
  await expect(fin.getByRole("button", { name: /^Confirmar PAGAMENTO DE BOLETO/ })).toHaveCount(0);
  await expect(fin.getByRole("button", { name: /^Confirmar TRANSFERENCIA ENVIADA/ })).toBeVisible();
  await expect
    .poll(async () => (await lines()).filter((l) => l.status === "reconciled").map((l) => l.amount))
    .toEqual(["-400.00"]);
  // Conciliar liga o que já existe: nem o saldo nem a conta a pagar mudam.
  expect((await accountOf(bankId)).balance).toBe("-558.50");
  expect((await api(adminContext).get<FinanceTitle>(`/finance/titles/${payableId}`)).openAmount).toBe("800.00");
});

test("o fluxo de caixa mostra o saldo sem contar a transferência como receita ou despesa", async () => {
  await open(fin, "", "Fluxo de caixa");
  const after = await todayTotals();
  // R$ 400,00 pagos e R$ 8,50 de tarifa; os R$ 150,00 só mudaram de conta.
  expect(after.out - before.out).toBeCloseTo(408.5, 2);
  expect(after.in - before.in).toBe(0);
  const outflow = after.out.toLocaleString("pt-BR", { minimumFractionDigits: 2 });
  await expect(fin.getByRole("button", { name: /^Saídas/ }).first()).toContainText(`${outflow} realizado`);
});

test("nenhum CNPJ, nome ou conta bancária no endereço", () => {
  const leaks = urls.filter((u) => {
    const { pathname, search } = new URL(u);
    return new RegExp(`${supplierCnpj}|${tag}|${bank.number}|Fict[ií]cia|cnpj=`, "i").test(pathname + search);
  });
  expect(leaks).toEqual([]);
});
