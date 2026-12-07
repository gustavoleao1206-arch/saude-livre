// E2E de ponta a ponta de VENDAS E CAIXA (Etapa 4a) contra a API REAL (só com E2E_FULLSTACK=1; ver
// README, "Testes E2E"). Projeto `fullstack-commerce`: roda depois do supplies-real.spec.ts e continua
// com a conta do administrador do `bootstrap --demo` (support/fullstack-state.ts). Dados fictícios,
// com CPFs e nomes sorteados a cada execução.
//
// Fluxo (testes em série, sobre os mesmos navegadores), com o controle duplo do M05: quem pede não
// aprova, e quem opera o caixa nunca vê o esperado (contagem cega).
// 1. O administrador entra e prepara pela API: vacinas, serviço e preços; conta bancária, caixa e
//    cofre; conta de recebimento da unidade; maquininha com taxas; pagador e beneficiário. Cria um
//    Gerente (primeiro acesso com MFA) e um Caixa (primeiro acesso).
// 2. O Caixa abre o caixa com R$ 0,00.
// 3. Fluxo A: vacina para aplicar agora + serviço, 5 % de desconto (na alçada do Caixa): confirma e
//    recebe em dinheiro e no crédito parcelado; o recibo sai sem CPF.
// 4. Fluxo B: vacina para agendar com 10 % (acima da alçada): o Gerente aprova; o Caixa recebe por PIX,
//    que fica a confirmar pelo banco.
// 5. Troca: na venda B, uma dose sai e entra a outra vacina; a diferença é recebida em dinheiro.
// 6. Correção: um serviço recebido em dinheiro por engano; o Gerente aprova a correção e o Caixa recebe
//    de novo no débito.
// 7. Cancelamento com devolução: o serviço da venda A sai, com devolução em dinheiro e estorno no
//    cartão; o Gerente aprova e o Caixa executa as duas devoluções.
// 8. Fechamento cego com diferença: o Caixa conta R$ 5,00 a menos; o Gerente confere e fecha.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type CashSessionCurrent,
  type CreateUserResponse,
  type FinanceUnitSettings,
  isValidCpf,
  type RoleList,
  type Sale,
  type SalePage,
  type SessionContext,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IPs de documentação (RFC 5737), diferentes dos outros specs de ponta a ponta.
const ADMIN_IP = "192.0.2.50";
const MANAGER_IP = "192.0.2.51";
const CASHIER_IP = "192.0.2.52";

test.describe.configure({ mode: "serial" });

function fictitiousCpf(): string {
  const dv = (ds: number[]) => {
    const r = (ds.reduce((acc, d, i) => acc + d * (ds.length + 1 - i), 0) * 10) % 11;
    return r === 10 ? 0 : r;
  };
  for (;;) {
    const base = Array.from({ length: 9 }, () => randomInt(10));
    const d1 = dv(base);
    const cpf = `${base.join("")}${d1}${dv([...base, d1])}`;
    if (isValidCpf(cpf)) return cpf;
  }
}

const tag = randomUUID()
  .replace(/[^a-f]/g, "")
  .slice(0, 4)
  .padEnd(4, "x")
  .toUpperCase();
const data = {
  vaccine: `Vacina Balcão ${tag}`,
  vaccine2: `Vacina Troca ${tag}`,
  service: `Taxa Balcão ${tag}`,
  payer: `Pagadora Balcão ${tag}`,
  child: `Beneficiário Balcão ${tag}`,
  acquirer: `Maquininha ${tag}`,
  register: `Caixa Balcão ${tag}`,
  manager: { name: `Gerente Balcão ${tag}`, email: `gerente.balcao.${tag.toLowerCase()}@rede-demo.test` },
  cashier: { name: `Operadora Balcão ${tag}`, email: `caixa.balcao.${tag.toLowerCase()}@rede-demo.test` },
};
const MANAGER_PASSWORD = `Senha do gerente ${randomUUID()}`;
const CASHIER_PASSWORD = `Senha do caixa ${randomUUID()}`;
/** Código E2E do PIX fictício: E + 31 caracteres alfanuméricos. */
const PIX_E2E = `E${randomUUID().replace(/-/g, "").slice(0, 31).toUpperCase()}`;

let account: FullstackAdminState;
let adminContext: BrowserContext;
let managerContext: BrowserContext;
let cashierContext: BrowserContext;
let admin: Page;
let manager: Page;
let cashier: Page;
let managerSecret = "";
let managerTotpStep = 0;
let unitId = "";
let saleA = "";
let saleB = "";
let saleC = "";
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
  managerContext = await newBrowser(browser, MANAGER_IP);
  cashierContext = await newBrowser(browser, CASHIER_IP);
  admin = await adminContext.newPage();
  manager = await managerContext.newPage();
  cashier = await cashierContext.newPage();
});
test.afterAll(async () => {
  await adminContext?.close();
  await managerContext?.close();
  await cashierContext?.close();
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
// O passo do administrador é reservado no estado compartilhado (outros projetos entram com ele ao mesmo tempo).
const adminTotp = () => nextTotp(account.secret, reserveAdminTotpStep);
const managerTotp = () => nextTotp(managerSecret, () => (managerTotpStep = Math.max(managerTotpStep + 1, totpStep())));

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
    put: async <T>(path: string, body: object): Promise<T> => {
      const res = await ctx.request.put(`/api/v1${path}`, { headers: headers(), data: body });
      expect(res.status(), `PUT ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
  };
}

const settled = async (page: Page) => {
  await expect(page.getByText(/Carregando (dados|registros)…/)).toHaveCount(0);
};
async function confirm(scope: Page | Locator, label: string) {
  await scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await scope.getByRole("button", { name: label, exact: true }).click();
}
const sale = (id: string) => api(cashierContext).get<Sale>(`/sales/${id}`);

/** Escolhe a pessoa pela busca por nome (só o nome aparece na venda). */
async function pickPerson(scope: Locator | Page, label: "Pagador" | "Beneficiário", name: string) {
  await scope.getByLabel(`Buscar ${label.toLowerCase()} por nome`, { exact: true }).fill(name);
  await expect(scope.getByText("1 resultados encontrados.")).toBeVisible();
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await cashier.getByRole("option", { name, exact: true }).click();
}
async function fillItem(
  item: Locator,
  value: { kind: "vaccine" | "service"; name: string; quantity: string; intent?: "immediate" | "scheduled" },
) {
  await item.getByLabel("Tipo do item", { exact: true }).selectOption(value.kind);
  await item.getByLabel("Vacina ou serviço", { exact: true }).selectOption({ label: value.name });
  await item.getByLabel("Quantidade em doses / unidades", { exact: true }).fill(value.quantity);
  if (value.kind === "vaccine") {
    await pickPerson(item, "Beneficiário", data.child);
    await item.getByLabel("Quando aplicar", { exact: true }).selectOption(value.intent!);
  }
}
/** Rascunho salvo e confirmado pela tela; devolve o id da venda. */
async function newSale(
  items: Parameters<typeof fillItem>[1][],
  discountPercent: string,
  expected: "Confirmada" | "Aguardando aprovação",
): Promise<string> {
  await cashier.goto("/vendas/nova");
  await settled(cashier);
  await pickPerson(cashier, "Pagador", data.payer);
  for (const [i, value] of items.entries()) {
    if (i > 0) await cashier.getByRole("button", { name: "Adicionar item", exact: true }).click();
    await fillItem(cashier.getByRole("group", { name: `Item ${String(i + 1)}`, exact: true }), value);
  }
  await cashier.getByLabel("Desconto na venda", { exact: true }).fill(discountPercent);
  const created = cashier.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/sales",
  );
  await cashier.getByRole("button", { name: "Salvar rascunho", exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  const id = ((await response.json()) as Sale).id;
  await expect(cashier.getByText("Rascunho salvo. Confira os valores antes de confirmar a venda.")).toBeVisible();
  await cashier.getByRole("button", { name: "Confirmar venda", exact: true }).click();
  await confirm(cashier.getByRole("dialog"), "Confirmar operação");
  await expect
    .poll(async () => (await sale(id)).status)
    .toBe(expected === "Confirmada" ? "confirmed" : "awaiting_approval");
  return id;
}
async function openSale(page: Page, id: string) {
  await page.goto(`/vendas/${id}`);
  await settled(page);
  await expect(page.getByRole("heading", { name: "Detalhes da venda", exact: true }).first()).toBeVisible();
}
/** Abre o diálogo "Receber" e confirma; espera o recibo novo na seção Pagamentos. */
async function receive(id: string, fill: (dialog: Locator) => Promise<void>) {
  const before = (await sale(id)).payments.length;
  await cashier.getByRole("button", { name: "Receber", exact: true }).click();
  const d = cashier.getByRole("dialog");
  await fill(d);
  await confirm(d, "Confirmar recebimento");
  await expect(cashier.getByText("Pagamento registrado. O recibo está disponível na seção Pagamentos.")).toBeVisible();
  await expect.poll(async () => (await sale(id)).payments.length).toBe(before + 1);
  await settled(cashier);
}
async function approveInQueue(text: string) {
  await manager.goto("/vendas/aprovacoes");
  await settled(manager);
  const card = manager.locator("article").filter({ hasText: text });
  await card.getByRole("button", { name: "Aprovar pedido", exact: true }).click();
  await confirm(manager.getByRole("dialog"), "Confirmar decisão");
  await expect(manager.getByText("Decisão registrada com sucesso.")).toBeVisible();
}

test("o administrador prepara a unidade e cria o Gerente e o Caixa", async () => {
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

  // Catálogo e preços (a tabela da rede vale para a unidade).
  const vaccine = await a.create<{ id: string }>("/vaccines", { name: data.vaccine, route: "intramuscular" });
  const vaccine2 = await a.create<{ id: string }>("/vaccines", { name: data.vaccine2, route: "intramuscular" });
  const service = await a.create<{ id: string }>("/sale-services", { name: data.service });
  for (const [itemKind, itemId, price] of [
    ["vaccine", vaccine.id, "150.00"],
    ["vaccine", vaccine2.id, "150.00"],
    ["service", service.id, "50.00"],
  ] as const)
    await a.create("/sale-prices", { itemKind, itemId, unitId: null, price });

  // Financeiro da unidade: banco (recebimento do PIX e repasse da maquininha), caixa e cofre.
  const bank = await a.create<{ id: string }>("/finance/accounts", {
    kind: "bank",
    name: `Banco Balcão ${tag}`,
    legalEntityId,
    bankCode: "001",
    branch: "1234",
    accountNumber: `${String(randomInt(10_000, 99_999))}-0`,
  });
  await a.create("/finance/accounts", { kind: "cash_register", name: data.register, unitId });
  const accounts = await a.get<{ items: { kind: string; status: string }[] }>(`/finance/accounts?unitId=${unitId}`);
  if (!accounts.items.some((x) => x.kind === "safe" && x.status === "active"))
    await a.create("/finance/accounts", { kind: "safe", name: `Cofre Balcão ${tag}`, unitId });
  const settings = await a.get<FinanceUnitSettings>(`/finance/unit-settings/${unitId}`);
  await a.put(`/finance/unit-settings/${unitId}`, {
    receivingAccountId: bank.id,
    cashTolerance: "1.00",
    cashExpenseLimit: "200.00",
    version: settings.version,
  });
  const acquirer = await a.create<{ id: string }>("/finance/acquirers", {
    name: data.acquirer,
    settlementAccountId: bank.id,
  });
  for (const rule of [
    { mode: "debit", installmentsFrom: 1, installmentsTo: 1, feePercent: "1.50", firstSettlementDays: 1 },
    { mode: "credit", installmentsFrom: 1, installmentsTo: 1, feePercent: "3.00", firstSettlementDays: 30 },
    {
      mode: "installment_merchant",
      installmentsFrom: 2,
      installmentsTo: 12,
      feePercent: "4.00",
      firstSettlementDays: 30,
    },
  ])
    await a.create(`/finance/acquirers/${acquirer.id}/fee-rules`, { ...rule, intervalDays: 30 });

  // Pessoas fictícias, adultas: o pagador precisa de CPF e telefone; o beneficiário é paciente ativo
  // (um menor exigiria o responsável legal do M02).
  for (const fullName of [data.payer, data.child])
    await a.create("/patients", {
      fullName,
      birthDate: fullName === data.child ? "1996-03-10" : "1988-07-21",
      sex: fullName === data.child ? "male" : "female",
      cpf: fictitiousCpf(),
      motherUndeclared: true,
      phones: [{ number: `829${String(randomInt(10_000_000, 99_999_999))}` }],
      isPatient: true,
    });

  const roles = await a.get<RoleList>("/roles");
  const roleOf = (name: string) => roles.items.find((r) => r.isSystem && r.name === name)!.id;
  const newUser = (who: { name: string; email: string }, role: string) =>
    a.create<CreateUserResponse>("/users", {
      name: who.name,
      email: who.email,
      memberships: [{ roleId: roleOf(role), unitId }],
    });
  const managerUser = await newUser(data.manager, "Gerente de unidade");
  const cashierUser = await newUser(data.cashier, "Caixa");

  // Primeiro acesso do Gerente: troca de senha e MFA (o papel aprova vendas, permissão sensível).
  await manager.goto("/login");
  await manager.getByLabel("E-mail", { exact: true }).fill(data.manager.email);
  await manager.getByLabel("Senha", { exact: true }).fill(managerUser.credentials.temporaryPassword);
  await manager.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(manager).toHaveURL(/\/login\/nova-senha$/);
  await manager.getByLabel("Nova senha", { exact: true }).fill(MANAGER_PASSWORD);
  await manager.getByLabel("Confirme a nova senha").fill(MANAGER_PASSWORD);
  await manager.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(manager).toHaveURL(/\/login\/mfa\/cadastro$/);
  managerSecret = (await manager.locator("code").first().textContent())?.trim() ?? "";
  expect(managerSecret).toMatch(/^[A-Z2-7]{32}$/);
  await manager.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
  await manager.getByLabel("Código do autenticador").fill(await managerTotp());
  await manager.getByRole("button", { name: "Ativar autenticador" }).click();
  await manager.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
  await manager.getByRole("button", { name: "Continuar" }).click();
  await expect(manager).toHaveURL(/\/dashboard$/);

  // Primeiro acesso do Caixa: só a troca de senha (o papel não tem permissão sensível).
  await cashier.goto("/login");
  await cashier.getByLabel("E-mail", { exact: true }).fill(data.cashier.email);
  await cashier.getByLabel("Senha", { exact: true }).fill(cashierUser.credentials.temporaryPassword);
  await cashier.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(cashier).toHaveURL(/\/login\/nova-senha$/);
  await cashier.getByLabel("Nova senha", { exact: true }).fill(CASHIER_PASSWORD);
  await cashier.getByLabel("Confirme a nova senha").fill(CASHIER_PASSWORD);
  await cashier.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(cashier).toHaveURL(/\/dashboard$/);
});

test("o Caixa abre o caixa sem ver o saldo do caixa", async () => {
  await cashier.goto("/vendas/caixa");
  await settled(cashier);
  await cashier.getByLabel("Caixa da unidade", { exact: true }).selectOption({ label: data.register });
  await cashier.getByLabel("Dinheiro contado na abertura", { exact: true }).fill("0,00");
  await confirm(cashier, "Confirmar abertura");
  await expect(cashier.getByText("Caixa aberto. Você já pode receber vendas.")).toBeVisible();
  const current = await api(cashierContext).get<CashSessionCurrent>(`/cash/sessions/current?unitId=${unitId}`);
  expect(current.session?.status).toBe("open");
  // Contagem cega (S1): a sessão do operador não traz o esperado.
  expect(JSON.stringify(current)).not.toMatch(/expected|difference/i);
});

test("fluxo A: vacina para aplicar agora e serviço na alçada; dinheiro, crédito parcelado e recibo sem CPF", async () => {
  test.setTimeout(120_000);
  saleA = await newSale(
    [
      { kind: "vaccine", name: data.vaccine, quantity: "1", intent: "immediate" },
      { kind: "service", name: data.service, quantity: "1" },
    ],
    "5,00",
    "Confirmada",
  );
  expect(await sale(saleA)).toMatchObject({ grossTotal: "200.00", discountTotal: "10.00", total: "190.00" });

  await openSale(cashier, saleA);
  await receive(saleA, async (d) => {
    await d.getByLabel("Valor a receber", { exact: true }).fill("100,00");
    await d.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("100,00");
  });
  await receive(saleA, async (d) => {
    await d.getByLabel("Forma de pagamento", { exact: true }).selectOption("credit_card");
    await d.getByLabel("Valor a receber", { exact: true }).fill("90,00");
    await d.getByLabel("Maquininha", { exact: true }).selectOption({ label: data.acquirer });
    await d.getByLabel("NSU", { exact: true }).fill(`A${String(randomInt(100_000, 999_999))}`);
    await d.getByLabel("Modo do crédito", { exact: true }).selectOption("installment_merchant");
    await d.getByLabel("Parcelas", { exact: true }).fill("3");
  });
  expect(await sale(saleA)).toMatchObject({ paymentStatus: "paid", openBalance: "0.00" });

  const printed = cashier.waitForResponse((r) => /\/receipts\/[0-9a-f-]{36}\/print$/.test(new URL(r.url()).pathname));
  await cashier
    .getByRole("button", { name: /^Recibo \d+$/ })
    .first()
    .click();
  const receipt = await printed;
  expect(receipt.status()).toBe(200);
  expect(JSON.stringify(await receipt.json())).not.toMatch(/cpf/i);
  await expect(cashier.getByRole("dialog").getByText("Este documento não é nota fiscal.")).toBeVisible();
  await cashier.keyboard.press("Escape");
});

test("fluxo B: 10 % acima da alçada do Caixa vai para o Gerente; PIX fica a confirmar pelo banco", async () => {
  test.setTimeout(120_000);
  saleB = await newSale(
    [{ kind: "vaccine", name: data.vaccine, quantity: "2", intent: "scheduled" }],
    "10,00",
    "Aguardando aprovação",
  );
  // Quem vendeu não aprova o próprio desconto.
  const own = await api(cashierContext).get<{ items: unknown[] }>(
    `/sale-requests?unitId=${unitId}&awaitingMyApproval=true`,
  );
  expect(own.items).toEqual([]);
  await approveInQueue("Percentual efetivo: 10,00");
  await expect.poll(async () => (await sale(saleB)).status).toBe("confirmed");

  await openSale(cashier, saleB);
  await receive(saleB, async (d) => {
    await d.getByLabel("Forma de pagamento", { exact: true }).selectOption("pix");
    await d.getByLabel("Código E2E do PIX", { exact: true }).fill(PIX_E2E);
  });
  await expect(cashier.getByText("A confirmar pelo banco")).toBeVisible();
  expect((await sale(saleB)).payments[0]).toMatchObject({
    method: "pix",
    bankConfirmation: "pending",
    amount: "270.00",
  });
});

test("troca na venda B: uma dose sai, entra a outra vacina e a diferença é recebida", async () => {
  test.setTimeout(120_000);
  await openSale(cashier, saleB);
  // T-0051: a troca é o "Alterar" da venda; o pedido de cancelamento com devolução, o "Excluir".
  await cashier.locator("main").getByRole("button", { name: "Alterar", exact: true }).first().click();
  const d = cashier.getByRole("dialog");
  await d.getByLabel(`Retirar doses de ${data.vaccine}`, { exact: true }).fill("1");
  await fillItem(d.getByRole("group", { name: "Item 1", exact: true }), {
    kind: "vaccine",
    name: data.vaccine2,
    quantity: "1",
    intent: "scheduled",
  });
  await d.getByLabel("Motivo da troca", { exact: true }).fill("Cliente preferiu a outra vacina");
  await confirm(d, "Confirmar troca");
  await expect(cashier.getByText("Troca realizada e direitos de dose atualizados.")).toBeVisible();
  // 270 − 135 (a dose com 10 %) + 150 = 285; pago 270 → faltam 15.
  await expect.poll(async () => (await sale(saleB)).openBalance).toBe("15.00");
  await settled(cashier);
  await receive(saleB, async (d) => {
    await d.getByLabel("Valor a receber", { exact: true }).fill("15,00");
    await d.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("20,00");
    await expect(d.getByText("Troco: R$ 5,00")).toBeVisible();
  });
  expect(await sale(saleB)).toMatchObject({ total: "285.00", paymentStatus: "paid" });
});

test("correção: dinheiro lançado por engano é corrigido com a aprovação do Gerente e recebido no débito", async () => {
  test.setTimeout(120_000);
  saleC = await newSale([{ kind: "service", name: data.service, quantity: "1" }], "0,00", "Confirmada");
  await openSale(cashier, saleC);
  await receive(saleC, async (d) => {
    await d.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("50,00");
  });
  const receiptNumber = (await sale(saleC)).payments[0]!.receiptNumber;
  await cashier.getByRole("button", { name: `Pedir correção do recibo ${String(receiptNumber)}`, exact: true }).click();
  const d = cashier.getByRole("dialog");
  await d.getByLabel("Motivo da correção", { exact: true }).fill("Cliente pagou no débito, não em dinheiro");
  await confirm(d, "Pedir correção");
  await expect(cashier.getByText("Pedido de correção enviado para aprovação.")).toBeVisible();

  await approveInQueue("Cliente pagou no débito, não em dinheiro");
  await expect.poll(async () => (await sale(saleC)).openBalance).toBe("50.00");

  await openSale(cashier, saleC);
  await receive(saleC, async (d) => {
    await d.getByLabel("Forma de pagamento", { exact: true }).selectOption("debit_card");
    await d.getByLabel("Maquininha", { exact: true }).selectOption({ label: data.acquirer });
    await d.getByLabel("NSU", { exact: true }).fill(`C${String(randomInt(100_000, 999_999))}`);
  });
  const corrected = await sale(saleC);
  // A correção fica no pagamento original: quem aprovou e o motivo.
  expect(corrected.payments.map((p) => [p.method, p.corrected?.reason ?? null])).toEqual([
    ["cash", "Cliente pagou no débito, não em dinheiro"],
    ["debit_card", null],
  ]);
  expect(corrected).toMatchObject({ paymentStatus: "paid", openBalance: "0.00" });
});

test("cancelamento com devolução: o serviço da venda A sai em dinheiro e no estorno do cartão", async () => {
  test.setTimeout(150_000);
  await openSale(cashier, saleA);
  const before = await sale(saleA);
  const cash = before.payments.find((p) => p.method === "cash")!;
  const card = before.payments.find((p) => p.method === "credit_card")!;
  await cashier.locator("main").getByRole("button", { name: "Excluir", exact: true }).first().click();
  const d = cashier.getByRole("dialog");
  await d.getByLabel(`Doses a cancelar de ${data.service}`, { exact: true }).fill("1");
  // O serviço vale 47,50 (50 − a parte dele no desconto de 5 %).
  await expect(d.getByText("Valor a devolver: R$ 47,50")).toBeVisible();
  await d.getByLabel(`Devolver do recibo ${String(cash.receiptNumber)}`, { exact: true }).fill("20,00");
  await d.getByLabel(`Devolver do recibo ${String(card.receiptNumber)}`, { exact: true }).fill("27,50");
  await d.getByLabel("Motivo do cancelamento", { exact: true }).fill("Serviço não foi prestado");
  await confirm(d, "Enviar pedido de cancelamento");
  await expect(
    cashier.getByRole("heading", { name: "Cancelamento com devolução · Aguardando aprovação", exact: true }),
  ).toBeVisible();

  await approveInQueue("Serviço não foi prestado");
  await expect.poll(async () => (await sale(saleA)).refunds.length).toBe(2);

  await openSale(cashier, saleA);
  /** Executa a devolução do recibo e espera a resposta da API e a mensagem da forma (dinheiro ou cartão). */
  const execute = async (receiptNumber: number, message: string, fill?: (dialog: Locator) => Promise<void>) => {
    await settled(cashier);
    await cashier
      .getByRole("button", { name: new RegExp(`^Executar devolução do recibo ${String(receiptNumber)}`) })
      .click();
    const d = cashier.getByRole("dialog");
    if (fill) await fill(d);
    const executed = cashier.waitForResponse(
      (r) =>
        r.request().method() === "POST" && /\/sale-refunds\/[0-9a-f-]{36}\/execute$/.test(new URL(r.url()).pathname),
    );
    await confirm(d, "Confirmar devolução");
    expect((await executed).status()).toBe(200);
    await expect(d).toBeHidden();
    await expect(cashier.getByText(message)).toBeVisible();
  };
  await execute(cash.receiptNumber, "Devolução executada. Imprima o comprovante para assinatura do cliente.");
  await execute(
    card.receiptNumber,
    "Estorno no cartão registrado. Recebíveis e débito do adquirente atualizados.",
    (d) => d.getByLabel("NSU do estorno", { exact: true }).fill(`E${String(randomInt(100_000, 999_999))}`),
  );

  const after = await sale(saleA);
  expect(after).toMatchObject({ total: "142.50", refundedTotal: "47.50", refundPendingTotal: "0.00" });
  expect(after.refunds.map((r) => [r.method, r.status]).sort()).toEqual([
    ["card_reversal", "done"],
    ["cash", "done"],
  ]);
});

test("fechamento cego com R$ 5,00 a menos: o Caixa envia a contagem e o Gerente confere", async () => {
  test.setTimeout(120_000);
  // No caixa: 100 (A) + 15 (troca) + 50 − 50 (corrigido) − 20 (devolução) = 95. O Caixa conta 90.
  await cashier.goto("/vendas/caixa");
  await settled(cashier);
  expect(await cashier.locator("main").innerText()).not.toMatch(/95,00/);
  await cashier.getByRole("button", { name: "Fechar caixa", exact: true }).click();
  await cashier.getByLabel("Dinheiro contado após a sangria final", { exact: true }).fill("90,00");
  await confirm(cashier.getByRole("dialog"), "Enviar contagem");
  await expect(cashier.getByText("Contagem enviada: aguardando conferência.")).toBeVisible();
  expect(await cashier.locator("main").innerText()).not.toMatch(/95,00|5,00 a menos/);

  await manager.goto("/vendas/aprovacoes");
  await settled(manager);
  await manager.getByRole("button", { name: new RegExp(`^Conferir sessão de ${data.cashier.name} em`) }).click();
  const d = manager.getByRole("dialog");
  await expect(d.getByRole("table", { name: "Valores da conferência" })).toContainText("R$ 95,00");
  await expect(d.getByRole("table", { name: "Valores da conferência" })).toContainText("R$ 90,00");
  await d.getByRole("button", { name: "Conferir fechamento", exact: true }).click();
  await d.getByLabel("Justificativa da conferência", { exact: true }).fill("Diferença confirmada na recontagem");
  await confirm(d, "Confirmar decisão do caixa");
  await expect(manager.getByText("Decisão registrada e caixa atualizado.")).toBeVisible();

  const sessions = await api(managerContext).get<{ items: { status: string; difference: string | null }[] }>(
    `/cash/sessions?unitId=${unitId}&status=closed`,
  );
  expect(sessions.items[0]).toMatchObject({ status: "closed", difference: "-5.00" });
  const own = await api(cashierContext).get<SalePage>(`/sales?unitId=${unitId}`);
  expect(own.items.map((s) => s.id)).toEqual(expect.arrayContaining([saleA, saleB, saleC]));
});

test("nenhum dado pessoal nem chave PIX em URL", () => {
  // Os identificadores (UUID) saem antes da busca: um id sorteado pode conter "e2e" (ex.: …4fec20e2e384).
  const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const leaks = urls.filter((u) =>
    /cpf|pixKey|E2E|Pagadora|Beneficiário/i.test(
      decodeURIComponent(new URL(u).search + new URL(u).pathname).replace(UUIDS, ""),
    ),
  );
  expect(leaks).toEqual([]);
});
