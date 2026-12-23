// E2E de ponta a ponta de EMPRESAS E FINANCEIRO (Etapa 4b, C-15b) contra a API REAL (só com
// E2E_FULLSTACK=1; ver README, "Testes E2E"). Projeto `fullstack-finance`: roda depois do
// commerce-real.spec.ts e continua com a conta do administrador do `bootstrap --demo`
// (support/fullstack-state.ts). Dados fictícios, com CNPJ e nomes sorteados a cada execução.
//
// Fluxo (testes em série), com o controle duplo do M06: quem lança, confere ou registra não aprova,
// não autoriza nem estorna.
// 1. O administrador prepara pela API: serviço, conta bancária, categoria de despesa e saldo inicial
//    do cofre. Cria a pessoa do Financeiro (papel de rede, primeiro acesso com MFA), que aprova o
//    saldo inicial.
// 2. O Financeiro cadastra a empresa e o contrato (2 parcelas em 30 dias) pela tela e o ativa.
// 3. O administrador vende à empresa pelo contrato: a fatura sai em 2 parcelas, sem "Receber".
// 4. O Financeiro baixa as duas parcelas juntas no banco; o administrador estorna a 2ª.
// 5. Conta a pagar manual em 3 parcelas: o administrador aprova a 1ª; o teto de juros recusa a baixa
//    (decisão 29) até o administrador autorizar; o Financeiro baixa em parte e o administrador abate
//    o saldo (decisão 31).
// 5b. (ADR-0037) Conta a pagar pelo documento: o PDF do boleto preenche valor, vencimento e código; o título guarda
//     o código e o detalhe o mostra com "Copiar código".
// 5c. (ADR-0064) A nota do estoque sem vencimento recebe o boleto e continua uma conta só; o mesmo arquivo de novo não
//     lança nada; o boleto de metade divide a conta em duas parcelas com a mesma soma.
// 6. Depósito do cofre no banco: quem registrou não confirma com diferença (decisão 30); o
//    administrador confirma e o extrato do banco mostra a entrada.
// 7. O fluxo de caixa e os alertas aparecem; nenhum CNPJ nem razão social em URL.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type CreateUserResponse,
  type FinanceTitle,
  formatCnpj,
  formatDigitableLine,
  isValidCnpj,
  nfeAccessKeyCheckDigit,
  parsePaymentCode,
  type RoleList,
  type Sale,
  type SessionContext,
} from "@sl/contracts";
import { boletoBarcode, syntheticPdf } from "./support/documents";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IPs de documentação (RFC 5737), diferentes dos outros specs de ponta a ponta.
const ADMIN_IP = "192.0.2.60";
const FINANCE_IP = "192.0.2.61";

test.describe.configure({ mode: "serial" });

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

const tag = randomUUID()
  .replace(/[^a-f]/g, "")
  .slice(0, 4)
  .padEnd(4, "x")
  .toUpperCase();
const data = {
  cnpj: fictitiousCnpj(),
  company: `Empresa Fictícia ${tag} Ltda`,
  service: `Exame Empresa ${tag}`,
  bank: `Banco Financeiro ${tag}`,
  category: `Energia ${tag}`,
  payable: `Energia elétrica ${tag}`,
  boleto: `Água pelo boleto ${tag}`,
  supplier: `Distribuidora Fictícia ${tag} Ltda`,
  depositNote: `Depósito do cofre ${tag}`,
  finance: { name: `Financeiro ${tag}`, email: `financeiro.${tag.toLowerCase()}@rede-demo.test` },
};
const FINANCE_PASSWORD = `Senha do financeiro ${randomUUID()}`;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Recife" }).format(new Date());

let account: FullstackAdminState;
let adminContext: BrowserContext;
let financeContext: BrowserContext;
let admin: Page;
let fin: Page;
let financeSecret = "";
let financeTotpStep = 0;
let unitId = "";
let bankId = "";
let safeId = "";
let contractId = "";
let saleId = "";
const urls: string[] = [];

async function newBrowser(browser: Browser, forwardedFor: string) {
  const ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    extraHTTPHeaders: { "X-Forwarded-For": forwardedFor },
  });
  ctx.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  return ctx;
}

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  adminContext = await newBrowser(browser, ADMIN_IP);
  financeContext = await newBrowser(browser, FINANCE_IP);
  admin = await adminContext.newPage();
  fin = await financeContext.newPage();
});
test.afterAll(async () => {
  await adminContext?.close();
  await financeContext?.close();
});

/** Abre "Ler documento", envia o PDF (com texto, lido de graça) e espera a conferência. */
async function readDocument(name: string, lines: readonly string[]): Promise<Locator> {
  await fin.getByRole("button", { name: "Ler documento", exact: true }).click();
  const dialog = fin.getByRole("dialog");
  await dialog
    .getByLabel("Arquivo do documento", { exact: true })
    .setInputFiles({ name, mimeType: "application/pdf", buffer: syntheticPdf(lines) });
  await expect(dialog).toHaveAccessibleName(/^Conferir/);
  return dialog;
}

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
// O passo do administrador é reservado no estado compartilhado (outros projetos entram com ele ao mesmo tempo).
const adminTotp = () => nextTotp(account.secret, reserveAdminTotpStep);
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

const settled = async (page: Page) => {
  await expect(page.getByText(/Carregando (dados|registros)…/)).toHaveCount(0);
};
async function confirm(scope: Page | Locator, label = "Confirmar") {
  await scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await scope.getByRole("button", { name: label, exact: true }).click();
}
const saleOf = (id: string) => api(adminContext).get<Sale>(`/sales/${id}`);
const titleOf = (id: string) => api(adminContext).get<FinanceTitle>(`/finance/titles/${id}`);
async function openTitle(page: Page, id: string) {
  await page.goto(`/financeiro/titulos/${id}`);
  await settled(page);
}

test("o administrador prepara o financeiro e cria a pessoa do Financeiro", async () => {
  test.setTimeout(150_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  const me = await api(adminContext).get<SessionContext>("/me");
  unitId = me.activeUnitId;
  const legalEntityId = me.units.find((u) => u.id === unitId)!.legalEntityId;
  const a = api(adminContext);

  await a.create("/sale-services", { name: data.service });
  bankId = (
    await a.create<{ id: string }>("/finance/accounts", {
      kind: "bank",
      name: data.bank,
      legalEntityId,
      bankCode: "237",
      branch: "4321",
      accountNumber: `${String(randomInt(10_000, 99_999))}-1`,
    })
  ).id;
  await a.create("/finance/categories", { direction: "expense", name: data.category });
  // O cofre da unidade (criado no commerce-real) recebe um saldo inicial, aprovado por outra pessoa.
  const accounts = await a.get<{ items: { id: string; kind: string; status: string }[] }>(
    `/finance/accounts?unitId=${unitId}`,
  );
  safeId = accounts.items.find((x) => x.kind === "safe" && x.status === "active")!.id;
  const opening = await a.create<{ id: string }>("/finance/openings", {
    accountId: safeId,
    amount: "100.00",
    note: "Saldo inicial fictício do cofre",
  });

  const roles = await a.get<RoleList>("/roles");
  const financeRole = roles.items.find((r) => r.isSystem && r.name === "Financeiro")!.id;
  const user = await a.create<CreateUserResponse>("/users", {
    name: data.finance.name,
    email: data.finance.email,
    memberships: [{ roleId: financeRole, unitId: null }],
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

  await api(financeContext).act(`/finance/openings/${opening.id}/approve`);
});

test("o Financeiro cadastra a empresa e o contrato pela tela, e o administrador ativa", async () => {
  test.setTimeout(120_000);
  await fin.goto("/empresas");
  await settled(fin);
  await fin.getByRole("button", { name: "Nova empresa", exact: true }).click();
  let d = fin.getByRole("dialog");
  await d.getByLabel("CNPJ", { exact: true }).fill(data.cnpj);
  await d.getByLabel("Razão social", { exact: true }).fill(data.company);
  await d.getByLabel("Nome do contato", { exact: true }).fill("Contato Fictício");
  await confirm(d, "Salvar empresa");
  await expect(fin.getByText("Empresa cadastrada.", { exact: true })).toBeVisible();

  await fin.getByRole("link", { name: data.company, exact: true }).click();
  await settled(fin);
  await fin.getByRole("button", { name: "Novo contrato", exact: true }).click();
  d = fin.getByRole("dialog");
  await d.getByLabel("Unidade responsável", { exact: true }).selectOption(unitId);
  await d.getByLabel("Início", { exact: true }).fill(today);
  await d.getByLabel("Prazo em dias (0 a 180)", { exact: true }).fill("30");
  await d.getByLabel("Parcelas (1 a 12)", { exact: true }).fill("2");
  await d.getByRole("button", { name: "Adicionar preço", exact: true }).click();
  await d.getByLabel("Tipo do item 1", { exact: true }).selectOption("service");
  await d.getByLabel("Item 1", { exact: true }).selectOption({ label: data.service });
  await d.getByLabel("Preço do item 1", { exact: true }).fill("120,00");
  await confirm(d, "Salvar contrato");
  await expect(d).toHaveCount(0);

  await fin.getByRole("table", { name: "Contratos", exact: true }).getByRole("link").first().click();
  await expect(fin).toHaveURL(/\/empresas\/contratos\/[^/]+$/);
  contractId = new URL(fin.url()).pathname.split("/").at(-1)!;
  await settled(fin);
  await expect(fin.getByText(/^Quem lançou ou alterou não ativa/)).toBeVisible();
  await expect(fin.getByRole("button", { name: "Ativar contrato", exact: true })).toHaveCount(0);
  await admin.goto(`/empresas/contratos/${contractId}`);
  await settled(admin);
  await admin.getByRole("button", { name: "Ativar contrato", exact: true }).click();
  await confirm(admin.getByRole("dialog"));
  await expect(admin.getByRole("button", { name: "Excluir", exact: true })).toBeEnabled();
});

test("o administrador vende à empresa pelo contrato e a fatura sai em 2 parcelas", async () => {
  test.setTimeout(120_000);
  await admin.goto("/vendas/nova");
  await settled(admin);
  await admin.getByLabel("Cliente da venda", { exact: true }).selectOption("company");
  await admin.getByLabel("Contrato ativo da unidade", { exact: true }).selectOption(contractId);
  await admin.getByLabel("Tipo do item", { exact: true }).selectOption("service");
  await admin.getByLabel("Vacina ou serviço", { exact: true }).selectOption({ label: data.service });
  await admin.getByLabel("Quantidade em doses / unidades", { exact: true }).fill("3");
  const created = admin.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/sales",
  );
  await admin.getByRole("button", { name: "Salvar rascunho", exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  saleId = ((await response.json()) as Sale).id;
  await expect(admin.getByText("Rascunho salvo. Confira os valores antes de confirmar a venda.")).toBeVisible();
  await admin.getByRole("button", { name: "Confirmar venda", exact: true }).click();
  await confirm(admin.getByRole("dialog"), "Confirmar operação");
  await expect.poll(async () => (await saleOf(saleId)).status).toBe("confirmed");

  const sale = await saleOf(saleId);
  expect(sale).toMatchObject({ customerKind: "company", billing: "invoice", total: "360.00" });
  expect(sale.invoice.map((p) => [p.installment, p.amount, p.status])).toEqual([
    [1, "180.00", "open"],
    [2, "180.00", "open"],
  ]);
  await admin.goto(`/vendas/${saleId}`);
  await settled(admin);
  await expect(admin.getByRole("table", { name: "Fatura da empresa" })).toContainText("R$ 180,00");
  await expect(admin.getByRole("button", { name: "Receber", exact: true })).toHaveCount(0);
});

test("o Financeiro baixa as duas parcelas juntas no banco e o administrador estorna a 2ª", async () => {
  test.setTimeout(120_000);
  const number = (await saleOf(saleId)).number!;
  await fin.goto("/financeiro/receber");
  await settled(fin);
  await fin.getByLabel("Origem", { exact: true }).selectOption("sale_invoice");
  await settled(fin);
  for (const i of [1, 2])
    await fin
      .getByRole("checkbox", { name: `Selecionar Fatura da venda nº ${String(number)} · parcela ${String(i)}/2` })
      .check();
  await fin.getByRole("button", { name: "Baixar selecionados (2)", exact: true }).click();
  const d = fin.getByRole("dialog");
  await d.getByLabel("Conta da baixa", { exact: true }).selectOption(bankId);
  const recorded = fin.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/finance/settlement-batches",
  );
  await confirm(d, "Confirmar baixa");
  const response = await recorded;
  expect(response.status()).toBe(201);
  const batchId = ((await response.json()) as { id: string }).id;
  // O lote aparece no lugar, sem trocar de página.
  const lines = fin.getByRole("table", { name: "Linhas do lote" });
  await expect(lines).toContainText("R$ 180,00");
  // Quem registrou a baixa não a estorna.
  await lines
    .getByRole("button", { name: /^Ações: / })
    .first()
    .click();
  await expect(fin.getByRole("menuitem", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
  await fin.keyboard.press("Escape");
  await expect.poll(async () => (await saleOf(saleId)).paymentStatus).toBe("paid");

  await admin.goto(`/financeiro/baixas/${batchId}`);
  await settled(admin);
  await admin
    .getByRole("table", { name: "Linhas do lote" })
    .getByRole("row")
    .filter({ hasText: "parcela 2/2" })
    .getByRole("button", { name: /^Ações: / })
    .click();
  await admin.getByRole("menuitem", { name: "Excluir" }).click();
  const r = admin.getByRole("dialog");
  await r.getByLabel("Motivo", { exact: true }).fill("Crédito não apareceu no extrato fictício");
  await r.getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(admin.getByText("Linha estornada por um novo movimento. Título atualizado.")).toBeVisible();
  await expect.poll(async () => (await saleOf(saleId)).openBalance).toBe("180.00");
});

test("conta a pagar manual: aprovação, teto de juros, baixa em parte e abatimento", async () => {
  test.setTimeout(180_000);
  await fin.goto("/financeiro/pagar");
  await settled(fin);
  await fin.getByRole("button", { name: "Lançamento manual", exact: true }).click();
  const d = fin.getByRole("dialog");
  await d.getByLabel("Unidade do título", { exact: true }).selectOption(unitId);
  await d.getByLabel("Nome da contraparte", { exact: true }).fill("Concessionária Fictícia de Energia");
  await d.getByLabel("Descrição", { exact: true }).fill(data.payable);
  await d.getByLabel("Categoria", { exact: true }).selectOption({ label: data.category });
  await d.getByLabel("Vencimento", { exact: true }).fill(today);
  await d.getByLabel("Valor", { exact: true }).fill("300,00");
  await d.getByLabel("Parcelas (1 a 60)", { exact: true }).fill("3");
  await confirm(d, "Lançar títulos");
  await expect(d).toHaveCount(0);

  const payables = await api(financeContext).get<{ items: FinanceTitle[] }>(
    `/finance/titles?direction=payable&origin=manual&unitId=${unitId}`,
  );
  const first = payables.items.find((t) => t.description === `${data.payable} · parcela 1/3`)!;
  expect(first).toMatchObject({ amount: "100.00", approvalRequired: true });

  // Quem lançou não aprova; o administrador aprova.
  await openTitle(fin, first.id);
  await expect(fin.getByRole("button", { name: "Aprovar pagamento", exact: true })).toHaveCount(0);
  await openTitle(admin, first.id);
  await admin.getByRole("button", { name: "Aprovar pagamento", exact: true }).click();
  await confirm(admin.getByRole("dialog"));
  await expect.poll(async () => (await titleOf(first.id)).status).toBe("approved");

  /** Baixa de R$ 60,00 do principal com R$ 1,00 de juros pelo detalhe do título. */
  const settle = async () => {
    await openTitle(fin, first.id);
    await fin.getByRole("button", { name: "Baixar título", exact: true }).click();
    const s = fin.getByRole("dialog");
    await s.getByLabel("Conta da baixa", { exact: true }).selectOption(bankId);
    await s.getByLabel("Principal · linha 1", { exact: true }).fill("60,00");
    await s.getByLabel("Juros · linha 1", { exact: true }).fill("1,00");
    const sent = fin.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/finance/settlement-batches",
    );
    await confirm(s, "Confirmar baixa");
    return { dialog: s, response: await sent };
  };
  // Decisão 29: sem autorização, a conta a pagar não leva juros. A tela avisa e a API recusa.
  const refused = await settle();
  await expect(refused.dialog.getByText(/Este valor passa do limite livre ou autorizado/)).toBeVisible();
  expect(refused.response.status()).toBe(422);
  expect(JSON.stringify(await refused.response.json())).toContain("charges_not_authorized");
  expect((await titleOf(first.id)).status).toBe("approved");

  await openTitle(admin, first.id);
  await admin.getByRole("button", { name: "Autorizar encargos/descontos", exact: true }).click();
  const c = admin.getByRole("dialog");
  await c.getByLabel("Valor máximo autorizado", { exact: true }).fill("5,00");
  await c.getByLabel("Motivo da autorização", { exact: true }).fill("Juros do atraso combinados com a concessionária");
  await confirm(c, "Confirmar autorização");
  await expect.poll(async () => (await titleOf(first.id)).chargesAuthorization?.amount).toBe("5.00");

  expect((await settle()).response.status()).toBe(201);
  await expect(fin.getByRole("table", { name: "Linhas do lote" })).toContainText("R$ 60,00");
  await expect.poll(async () => (await titleOf(first.id)).status).toBe("partially_settled");

  // Decisão 31: outra pessoa abate os R$ 40,00 restantes, sem dinheiro.
  await openTitle(fin, first.id);
  await expect(fin.getByRole("button", { name: "Abater saldo", exact: true })).toHaveCount(0);
  await openTitle(admin, first.id);
  await admin.getByRole("button", { name: "Abater saldo", exact: true }).click();
  const w = admin.getByRole("dialog");
  await expect(w).toContainText("R$ 40,00");
  await w.getByLabel("Motivo do abatimento", { exact: true }).fill("Saldo perdoado pela concessionária");
  await confirm(w, "Confirmar abatimento");
  await expect.poll(async () => (await titleOf(first.id)).status).toBe("settled");
  expect((await titleOf(first.id)).writtenOff).toMatchObject({ amount: "40.00" });
});

test("conta a pagar pelo documento: o PDF do boleto preenche o lançamento e o código fica no título", async () => {
  test.setTimeout(120_000);
  const dueOn = new Date(Date.parse(`${today}T12:00:00Z`) + 20 * 86_400_000).toISOString().slice(0, 10);
  const code = parsePaymentCode(boletoBarcode(dueOn, 15_990), today);
  if (!code.ok) throw new Error("boleto fictício inválido");
  await fin.goto("/financeiro/pagar");
  await settled(fin);
  // O PDF tem texto: a API o lê de graça, sem IA (no E2E a IA fica desligada).
  const d = await readDocument("boleto.pdf", ["Boleto de água (fictício)", formatDigitableLine(code.digitableLine)]);
  await expect(d).toHaveAccessibleName("Conferir lançamento");
  await expect(d.getByText("Boleto: confira os campos lidos antes de salvar.")).toBeVisible();
  await expect(d.getByLabel(/^Valor/)).toHaveValue("159,90");
  await expect(d.getByLabel(/^Vencimento/)).toHaveValue(dueOn);
  await expect(d.getByLabel(/^Código de pagamento/)).toHaveValue(formatDigitableLine(code.digitableLine));
  await expect(d.getByText("lido do documento")).toHaveCount(3);

  // O operador completa só o que o boleto não diz.
  await d.getByLabel("Unidade do título", { exact: true }).selectOption(unitId);
  await d.getByLabel(/^Nome da contraparte/).fill("Companhia Fictícia de Águas");
  await d.getByLabel(/^Descrição/).fill(data.boleto);
  await d.getByLabel(/^Categoria/).selectOption({ label: data.category });
  await confirm(d, "Lançar títulos");
  await expect(d).toHaveCount(0);

  const payables = await api(financeContext).get<{ items: FinanceTitle[] }>(
    `/finance/titles?direction=payable&origin=manual&unitId=${unitId}`,
  );
  const title = payables.items.find((t) => t.description === data.boleto)!;
  // A lista não traz o código; o detalhe, sim.
  expect(await titleOf(title.id)).toMatchObject({ amount: "159.90", dueOn, paymentCode: code.digitableLine });

  await openTitle(fin, title.id);
  await expect(fin.getByRole("heading", { name: "Código de pagamento" })).toBeVisible();
  await expect(fin.getByText(formatDigitableLine(code.digitableLine), { exact: true })).toBeVisible();
  await expect(fin.getByRole("button", { name: "Copiar código", exact: true })).toBeVisible();
  // O arquivo original ficou guardado na conta e abre na própria tela.
  await fin.getByRole("button", { name: "Ver boleto.pdf" }).click();
  await expect(fin.getByRole("dialog", { name: "Documento da conta" }).getByTitle("Arquivo boleto.pdf")).toBeVisible();
  await fin.keyboard.press("Escape");
});

test("nota do estoque sem vencimento: o boleto completa a mesma conta, sem lançar outra, e as parcelas dividem a conta", async () => {
  test.setTimeout(180_000);
  const a = api(adminContext);
  const me = await a.get<SessionContext>("/me");
  const unit = me.units.find((u) => u.id === unitId)!;
  const supplierCnpj = fictitiousCnpj();
  const supplier = await a.create<{ id: string }>("/suppliers", { cnpj: supplierCnpj, corporateName: data.supplier });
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
      supplierId: supplier.id,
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
  const ofNote = async (number: number) =>
    (
      await api(financeContext).get<{ items: FinanceTitle[] }>(
        `/finance/titles?direction=payable&unitId=${unitId}&limit=100`,
      )
    ).items.filter((t) => t.documentNumber === String(number) && t.counterparty.name === data.supplier);
  const day = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const boleto = (number: number, dueOn: string, cents: number) => {
    const code = parsePaymentCode(boletoBarcode(dueOn, cents), today);
    if (!code.ok) throw new Error("boleto fictício inválido");
    return [
      "Boleto (fictício)",
      `Beneficiário: ${data.supplier} - CNPJ ${formatCnpj(supplierCnpj)}`,
      `Número do documento: ${String(number)}`,
      formatDigitableLine(code.digitableLine),
    ];
  };

  // Uma conta de R$ 1.200,00 sem vencimento recebe o boleto e continua uma só.
  await receive(4521);
  expect(await ofNote(4521)).toMatchObject([{ amount: "1200.00", dueOn: null, status: "to_review" }]);
  await fin.goto("/financeiro/pagar");
  await settled(fin);
  const lines = boleto(4521, day(30), 120_000);
  let d = await readDocument("boleto-4521.pdf", lines);
  await expect(d.getByRole("heading", { name: "Encontramos a conta deste documento" })).toBeVisible();
  await d.getByRole("button", { name: "Vincular ao título existente", exact: true }).click();
  await expect(fin.getByText(/Documento vinculado à conta que já existia/)).toBeVisible();
  const linked = await ofNote(4521);
  expect(linked).toMatchObject([{ amount: "1200.00", dueOn: day(30), origin: "stock_receipt" }]);

  // O mesmo arquivo de novo: a tela avisa que já está lá e não oferece lançar outra.
  d = await readDocument("boleto-4521.pdf", lines);
  await expect(d.getByRole("heading", { name: "Este documento já está no sistema" })).toBeVisible();
  await expect(d.getByRole("button", { name: /lançar conta nova/ })).toHaveCount(0);
  await fin.keyboard.press("Escape");
  expect(await ofNote(4521)).toHaveLength(1);

  // Um boleto de R$ 600,00 da nota de R$ 1.200,00: duas parcelas, a segunda à espera do outro boleto.
  await receive(4522);
  d = await readDocument("boleto-4522.pdf", boleto(4522, day(31), 60_000));
  await d
    .getByRole("button", { name: "Ver a divisão em parcelas" })
    .or(d.getByRole("button", { name: "Fechar", exact: true }))
    .first()
    .waitFor();
  const toggle = d.getByRole("button", { name: "Ver a divisão em parcelas" });
  if (await toggle.count()) await toggle.click();
  await d.getByRole("button", { name: "Dividir em 2 parcelas", exact: true }).click();
  await expect(fin.getByText(/Conta dividida em 2 parcelas, sem lançar outra/)).toBeVisible();
  const parts = (await ofNote(4522)).sort((x, y) => x.installment - y.installment);
  expect(parts).toMatchObject([
    { amount: "600.00", dueOn: day(31) },
    { amount: "600.00", dueOn: null },
  ]);
});

test("depósito do cofre no banco: quem registrou não confirma com diferença; o administrador confirma", async () => {
  test.setTimeout(120_000);
  await fin.goto("/financeiro/transferencias");
  await settled(fin);
  await fin.getByRole("button", { name: "Nova transferência ou depósito", exact: true }).click();
  const d = fin.getByRole("dialog");
  await d.getByLabel("Tipo da movimentação", { exact: true }).selectOption("deposit");
  await d.getByLabel("Conta de origem", { exact: true }).selectOption(safeId);
  await d.getByLabel("Conta de destino", { exact: true }).selectOption(bankId);
  await d.getByLabel("Valor a transferir", { exact: true }).fill("50,00");
  await d.getByLabel("Nota", { exact: true }).fill(data.depositNote);
  await confirm(d, "Confirmar movimentação");
  await expect(d).toHaveCount(0);

  // Decisão 30: com diferença, o botão some para quem registrou o depósito.
  const row = (page: Page) => page.getByRole("row").filter({ hasText: data.depositNote });
  await expect(row(fin)).toContainText("Em trânsito");
  await row(fin).getByRole("button", { name: "Confirmar depósito", exact: true }).click();
  const own = fin.getByRole("dialog");
  await own.getByLabel("Valor recebido", { exact: true }).fill("49,90");
  await expect(own.getByText("Outra pessoa confirma o depósito com diferença.")).toBeVisible();
  await expect(own.getByRole("button", { name: "Confirmar recebimento no banco" })).toHaveCount(0);
  await fin.keyboard.press("Escape");

  await admin.goto("/financeiro/transferencias");
  await settled(admin);
  await row(admin).getByRole("button", { name: "Confirmar depósito", exact: true }).click();
  const c = admin.getByRole("dialog");
  await c.getByLabel("Valor recebido", { exact: true }).fill("49,90");
  await c.getByLabel("Nota da confirmação", { exact: true }).fill("Dez centavos de tarifa no extrato fictício");
  await confirm(c, "Confirmar recebimento no banco");
  await expect(admin.getByText("Depósito confirmado no extrato.")).toBeVisible();

  await admin.goto(`/financeiro/contas/${bankId}`);
  await settled(admin);
  await expect(admin.getByRole("table", { name: "Extrato financeiro" })).toContainText("R$ 49,90");
});

test("o fluxo de caixa e os alertas aparecem para o Financeiro", async () => {
  await fin.goto("/financeiro");
  await settled(fin);
  await expect(fin.getByRole("heading", { name: "Fluxo de caixa", level: 1 })).toBeVisible();
  await expect(fin.getByRole("heading", { name: "Realizado e previsto" })).toBeVisible();
  // A 2ª e a 3ª parcelas da energia esperam aprovação.
  await expect(fin.getByText(`${data.payable} · parcela 2/3: esperando a aprovação`)).toBeVisible();
});

test("nenhum CNPJ, razão social nem contato em URL", () => {
  const leaks = urls.filter((u) =>
    new RegExp(`${data.cnpj}|Fictícia|Contato|cnpj`, "i").test(new URL(u).search + new URL(u).pathname),
  );
  expect(leaks).toEqual([]);
});
