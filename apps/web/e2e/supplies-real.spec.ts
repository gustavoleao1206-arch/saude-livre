// E2E de ponta a ponta de SUPRIMENTOS E ESTOQUE contra a API REAL (só com E2E_FULLSTACK=1; ver README,
// "Testes E2E"). Projeto `fullstack-supplies`: roda depois do patients-real.spec.ts e continua com a
// conta do administrador do `bootstrap --demo` (support/fullstack-state.ts). Dados fictícios, com
// CNPJ, GTIN e lotes sorteados a cada execução.
//
// Fluxo (testes em série, sobre os mesmos navegadores), com o controle duplo do M03/M04: quem pede
// não aprova.
// 1. O administrador entra. Ele cadastra pela API a vacina, a apresentação e o fornecedor, e um
//    Gerente de unidade, que faz o primeiro acesso (troca de senha e MFA).
// 2. Pedido: o administrador cria e submete; o Gerente aprova (dentro da alçada); o administrador
//    marca como enviado.
// 3. Recebimento: o administrador importa o XML da NF-e. O fornecedor e o item do pedido vêm de
//    `GET /stock/receipts/options`. A nota entra com dois lotes e o pedido vira "recebido". O
//    Idempotency-Key vai no POST, e o XML não aparece em URL, storage nem no corpo.
// 4. Perda acima do limite do dia: vira pedido com as doses bloqueadas; o Gerente aprova.
// 5. Inventário cego: o administrador conta sem ver o esperado e submete; o Gerente aprova e o ajuste
//    entra no razão.
// 6. Conferência do dia (ADR-0038): os lotes do dia primeiro; sem contar todos, a API recusa; com diferença, o Gerente
//    vê as aplicações do dia e as pistas da falta e aprova.
// 7. Recolhimento: o administrador bloqueia o lote em toda a rede, e liberar o bloqueio é recusado
//    (`stock.lot_recalled`). Ao encerrar, as doses voltam.
// 8. Recebimento pela DANFE (ADR-0037, etapa 2): o PDF sintético vai como os próprios bytes; a chave vem do texto e o
//    item e o lote, da leitura por IA SIMULADA da API. A nota entra pelo recebimento de sempre.
// 9. Automação do estoque (ADR-0045, etapa 2): o código do produto no fornecedor (`cProd` do XML) ficou vinculado no
//    recebimento; a nota seguinte é casada por ele; a leitura do código do frasco acha o lote; as saídas mostram a perda
//    aprovada com o custo; e a central de reservas não acha reservado sem dono.
// 10. Gestão sanitária (ADR-0045, etapa 4): a quarentena pela tela, a liberação simples recusada, o descarte pela
//    avaliação técnica com o laudo, o registro do descarte com o manifesto, o rastreio do lote, o relatório do
//    recolhimento e a central de perdas, conferidos pela API (o arquivo sai como anexo).
// 11. Inteligência gerencial (ADR-0045, etapa 5): a regra do alerta muda e volta (a travada e a do Gerente recusadas),
//    a rotina roda pelo botão uma vez por período, o relatório semanal sai em CSV, o histórico do lote B fecha o saldo
//    antes e depois com o razão, e os gráficos e o assistente batem com o saldo, sem mexer no estoque.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type CreateUserResponse,
  isValidCnpj,
  nfeAccessKeyCheckDigit,
  type RoleList,
  type SessionContext,
  type StockBalancePage,
  type StockAttachmentList,
  type StockBlockPage,
  type StockDisposalPage,
  type StockLossSummary,
  type StockLotTrace,
  type StockOutflowPage,
  type StockReceipt,
  type StockReceiptMatch,
  type StockReservationList,
  type StockScanResult,
  type StockSupplierCodeList,
  STOCK_ASSISTANT_CATALOG,
  STOCK_ASSISTANT_QUESTIONS,
  type StockAlertRuleList,
  type StockAssistantAnswer,
  type StockAuditMovementPage,
  type StockInsights,
  type StockRoutineRun,
  type StockRoutineRunPage,
  type StockScheduledReportPage,
} from "@sl/contracts";
import { syntheticPdf } from "./support/documents";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IPs de documentação (RFC 5737), diferentes dos outros specs de ponta a ponta.
const ADMIN_IP = "192.0.2.40";
const MANAGER_IP = "192.0.2.41";

test.describe.configure({ mode: "serial" });

/** CNPJ numérico fictício com os dígitos verificadores calculados. */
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
/** GTIN-13 fictício (prefixo 789) com o dígito verificador calculado. */
function fictitiousGtin(): string {
  const base = [7, 8, 9, ...Array.from({ length: 9 }, () => randomInt(10))];
  const sum = base.reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 1 : 3), 0);
  return [...base, (10 - (sum % 10)) % 10].join("");
}

const tag = randomUUID()
  .replace(/[^a-f]/g, "")
  .slice(0, 4)
  .padEnd(4, "x")
  .toUpperCase();
const data = {
  vaccine: `Vacina Ponta a Ponta ${tag}`,
  manufacturer: `Laboratório Ponta a Ponta ${tag}`,
  product: `Apresentação Ponta a Ponta ${tag}`,
  supplier: `Distribuidora Ponta a Ponta ${tag}`,
  supplierCnpj: fictitiousCnpj(),
  gtin: fictitiousGtin(),
  supplierCode: `PP-${tag}`,
  lotA: `PP${tag}A`,
  lotB: `PP${tag}B`,
  manager: { name: `Gerente Ponta a Ponta ${tag}`, email: `gerente.pp.${tag.toLowerCase()}@rede-demo.test` },
};
const MANAGER_PASSWORD = `Senha do gerente ${randomUUID()}`;

let account: FullstackAdminState;
let adminContext: BrowserContext;
let managerContext: BrowserContext;
let admin: Page;
let manager: Page;
let managerSecret = "";
let managerTotpStep = 0;
let unitId = "";
let supplierId = "";
let recipientCnpj = "";
let orderNumber = 0;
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
  admin = await adminContext.newPage();
  manager = await managerContext.newPage();
});
test.afterAll(async () => {
  await adminContext?.close();
  await managerContext?.close();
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
      expect(res.status(), `GET ${path}`).toBe(200);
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
    post: (path: string, body: object, extra: Record<string, string> = {}) =>
      ctx.request.post(`/api/v1${path}`, { headers: headers(extra), data: body }),
  };
}

const settled = async (page: Page) => {
  await expect(page.getByText(/Carregando (dados|registros|pedido|fornecedor|alçadas)…/)).toHaveCount(0);
};
async function confirm(page: Page, label = "Confirmar", scope: Page | Locator = page.getByRole("dialog")) {
  await scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await scope.getByRole("button", { name: label, exact: true }).click();
}
async function lotBalance(lotNumber: string) {
  const page = await api(adminContext).get<StockBalancePage>(`/stock/balances?unitId=${unitId}&includeEmpty=true`);
  const balance = page.items.find((b) => b.lot.lotNumber === lotNumber);
  expect(balance, `saldo do lote ${lotNumber}`).toBeDefined();
  return balance!;
}

async function orderIdOf(number: number): Promise<string | undefined> {
  const page = await api(adminContext).get<{ items: { id: string; number: number }[] }>(
    `/purchase-orders?unitId=${unitId}&limit=100`,
  );
  return page.items.find((o) => o.number === number)?.id;
}

function nfeXml(): string {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  // cUF 27 (AL) + AAMM da emissão + CNPJ do emitente + modelo 55, série 001, número, tpEmis 1 e código.
  const first43 = `27${yesterday.slice(2, 4)}${yesterday.slice(5, 7)}${data.supplierCnpj}55001${String(4321).padStart(9, "0")}187654321`;
  const key = first43 + String(nfeAccessKeyCheckDigit(first43));
  return [
    `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe>`,
    `<infNFe Id="NFe${key}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>4321</nNF>`,
    `<dhEmi>${yesterday}T09:00:00-03:00</dhEmi></ide>`,
    `<emit><CNPJ>${data.supplierCnpj}</CNPJ></emit><dest><CNPJ>${recipientCnpj}</CNPJ></dest>`,
    `<det nItem="1"><prod><cProd>${data.supplierCode}</cProd><cEAN>${data.gtin}</cEAN><xProd>${data.product}</xProd>`,
    `<NCM>30022029</NCM><CFOP>5102</CFOP><uCom>CX</uCom>`,
    `<qCom>4.0000</qCom><vProd>600.00</vProd>`,
    `<rastro><nLote>${data.lotA}</nLote><qLote>2.000</qLote><dVal>2099-06-30</dVal></rastro>`,
    `<rastro><nLote>${data.lotB}</nLote><qLote>2.000</qLote><dVal>2099-08-31</dVal></rastro>`,
    `</prod></det><total><ICMSTot><vNF>600.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`,
  ].join("");
}

test("o administrador entra e cadastra a vacina, a apresentação, o fornecedor e um Gerente", async () => {
  test.setTimeout(120_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  const me = await api(adminContext).get<SessionContext>("/me");
  unitId = me.activeUnitId;
  recipientCnpj = me.units.find((u) => u.id === unitId)!.legalEntityCnpj;

  const a = api(adminContext);
  const vaccine = await a.create<{ id: string }>("/vaccines", { name: data.vaccine, route: "intramuscular" });
  await a.create("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: data.manufacturer,
    tradeName: data.product,
    anvisaRegistration: "1234567890123",
    gtin: data.gtin,
    dosesPerVial: 10,
    vialsPerPack: 1,
    openVialHours: 6,
  });
  const supplier = await a.create<{ id: string }>("/suppliers", {
    cnpj: data.supplierCnpj,
    corporateName: data.supplier,
  });
  supplierId = supplier.id;
  const roles = await a.get<RoleList>("/roles");
  const role = roles.items.find((r) => r.isSystem && r.name === "Gerente de unidade")!;
  const created = await a.create<CreateUserResponse>("/users", {
    name: data.manager.name,
    email: data.manager.email,
    memberships: [{ roleId: role.id, unitId }],
  });

  // Primeiro acesso do Gerente: troca de senha e cadastro do MFA (o papel tem permissão sensível).
  await manager.goto("/login");
  await manager.getByLabel("E-mail", { exact: true }).fill(data.manager.email);
  await manager.getByLabel("Senha", { exact: true }).fill(created.credentials.temporaryPassword);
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
});

test("pedido: o administrador cria e submete, o Gerente aprova e o administrador marca como enviado", async () => {
  test.setTimeout(120_000);
  await admin.goto("/compras/novo");
  await settled(admin);
  await admin.getByLabel("Fornecedor", { exact: true }).selectOption({ label: data.supplier });
  await admin
    .getByLabel("Apresentação do item 1", { exact: true })
    .selectOption({ label: `${data.product} · ${data.manufacturer}` });
  await admin.getByLabel("Embalagens do item 1", { exact: true }).fill("4");
  await admin.getByLabel("Preço por embalagem do item 1", { exact: true }).fill("150,00");
  await expect(admin.getByText("Total do pedido: R$ 600,00")).toBeVisible();
  const created = admin.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/purchase-orders",
  );
  await admin.getByRole("button", { name: "Criar pedido" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  orderNumber = ((await response.json()) as { number: number }).number;
  await admin.getByRole("button", { name: "Submeter para aprovação" }).click();
  await admin.getByRole("button", { name: "Confirmar" }).click();
  // Quem criou não aprova (controle duplo).
  await expect(admin.getByRole("button", { name: "Aprovar", exact: true })).toBeDisabled();
  const orderUrl = admin.url();

  await manager.goto("/compras");
  await settled(manager);
  await manager.getByRole("button", { name: "Aguardando minha aprovação", exact: true }).click();
  await manager.getByRole("link", { name: `Pedido ${String(orderNumber)}`, exact: true }).click();
  await manager.getByRole("button", { name: "Aprovar", exact: true }).click();
  await manager.getByRole("button", { name: "Confirmar" }).click();
  await expect(manager.getByText("Aprovado", { exact: true }).first()).toBeVisible();

  await admin.goto(orderUrl);
  await settled(admin);
  await admin.getByRole("button", { name: "Marcar como enviado", exact: true }).click();
  await admin.getByRole("button", { name: "Confirmar" }).click();
  await expect(admin.getByText("Enviado ao fornecedor", { exact: true }).first()).toBeVisible();
});

test("recebimento pelo XML da NF-e: fornecedor e item do pedido pelas opções, dois lotes, nada do XML guardado", async () => {
  test.setTimeout(120_000);
  await admin.goto("/estoque/recebimentos/novo");
  await settled(admin);
  const options = admin.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/stock/receipts/options");
  await admin
    .getByLabel("Enviar a nota (XML, PDF ou foto)", { exact: true })
    .setInputFiles({ name: "nota-sintetica.xml", mimeType: "text/xml", buffer: Buffer.from(nfeXml()) });
  await expect(admin.getByText(/Dados importados/)).toBeVisible();
  expect((await options).status()).toBe(200);
  await expect(admin.getByLabel("Fornecedor identificado pelo CNPJ", { exact: true })).toHaveValue(/.+/);
  const orderItem = admin.getByLabel("Item do pedido (opcional)", { exact: true });
  const option = orderItem.locator("option").filter({ hasText: `Pedido ${String(orderNumber)}` });
  await expect(option).toHaveCount(1);
  await orderItem.selectOption((await option.getAttribute("value"))!);
  await admin.getByLabel("Temperatura de chegada (°C)", { exact: true }).fill("5");
  await expect(admin.getByLabel("Doses do lote 1", { exact: true })).toHaveValue("20");
  await expect(admin.getByLabel("Doses do lote 2", { exact: true })).toHaveValue("20");

  const sent = admin.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/v1/stock/receipts",
  );
  const answered = admin.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/stock/receipts",
  );
  await confirm(admin, "Confirmar recebimento", admin);
  const request = await sent;
  expect(request.headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(request.postData()).not.toContain("nfeProc");
  // (ADR-0045, etapa 2) Do XML vão o código do produto no fornecedor, o GTIN, o NCM e o CFOP do item.
  expect((request.postDataJSON() as { items: object[] }).items[0]).toMatchObject({
    supplierCode: data.supplierCode,
    ncm: "30022029",
    cfop: "5102",
  });
  const response = await answered;
  expect(response.status(), await response.text()).toBe(201);
  const receipt = (await response.json()) as StockReceipt;
  expect(receipt.withoutOrder).toBe(false);
  expect(receipt.items[0]).toMatchObject({ orderNumber, priceVariancePercent: 0 });
  await expect(admin.getByRole("heading", { name: "Detalhes do recebimento", exact: true })).toBeVisible();
  await expect(admin.getByRole("cell", { name: data.lotA, exact: true })).toBeVisible();

  expect(await lotBalance(data.lotA)).toMatchObject({ onHand: 20, available: 20 });
  expect(await lotBalance(data.lotB)).toMatchObject({ onHand: 20, available: 20 });
  if (process.env.STOCK_CENTRAL_UNITS === "*") {
    // I. Os movimentos já confirmados devem sobreviver à troca de interface, inclusive por lote.
    await admin.goto("/estoque");
    const search = admin.getByRole("searchbox", { name: "Pesquisar no estoque" });
    await search.fill(data.supplierCode);
    const detail = admin.locator("tbody button[data-details]").filter({ hasText: data.vaccine });
    await expect(detail).toHaveCount(1);
    await detail.click();
    await expect(admin.getByRole("dialog")).toContainText(data.lotA);
    await expect(admin.getByRole("dialog")).toContainText(data.lotB);
    await admin.keyboard.press("Escape");
    await admin.getByRole("button", { name: "Mais ações", exact: true }).click();
    await admin.getByText("Usar visão clássica", { exact: true }).click();
    await expect(admin.getByRole("heading", { name: "Central do estoque", exact: true })).toBeVisible();
    expect(await lotBalance(data.lotA)).toMatchObject({ onHand: 20, available: 20 });
    await admin.getByRole("button", { name: "Usar nova central" }).click();
    await expect(detail).toBeVisible();
    expect(await lotBalance(data.lotB)).toMatchObject({ onHand: 20, available: 20 });
  }
  const orderId = await orderIdOf(orderNumber);
  expect(orderId).toBeDefined();
  const order = await api(adminContext).get<{ status: string }>(`/purchase-orders/${orderId!}`);
  expect(order.status).toBe("received");
  expect(await admin.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("nfeProc");
  // O XML e a chave da nota nunca vão para a URL. O CNPJ do fornecedor (empresa, dado público) entra
  // como filtro em `suppliers?q=` e `receipts/options?issuerCnpj=`, e o log da API não grava a query.
  expect(urls.filter((u) => u.includes("nfeProc") || u.includes(receipt.invoice.accessKey))).toEqual([]);
});

test("perda acima do limite do dia: as doses ficam bloqueadas até o Gerente aprovar", async () => {
  test.setTimeout(120_000);
  await admin.goto("/estoque/lotes");
  await settled(admin);
  const lot = admin
    .locator("article")
    .filter({ has: admin.getByRole("heading", { name: new RegExp(`· ${data.lotA}$`) }) });
  await lot.getByRole("button", { name: new RegExp(`^Ações: Lote ${data.lotA}`) }).click();
  await admin.getByRole("menuitem", { name: "Excluir" }).click();
  await admin.getByLabel("Quantidade de doses", { exact: true }).fill("11");
  await confirm(admin);
  await expect(admin.getByText(/Acima do limite de 10 doses no dia/)).toBeVisible();
  expect(await lotBalance(data.lotA)).toMatchObject({ onHand: 20, blocked: 11, available: 9 });

  await manager.goto("/estoque/aprovacoes");
  await settled(manager);
  const request = manager.locator("article").filter({ hasText: data.lotA }).filter({ hasText: "11 doses" });
  await request.getByRole("button", { name: /^Aprovar pedido / }).click();
  await confirm(manager);
  await expect(manager.getByText("Pedido aprovado e estoque atualizado", { exact: true })).toBeVisible();
  expect(await lotBalance(data.lotA)).toMatchObject({ onHand: 9, blocked: 0, available: 9 });
});

test("inventário cego: o administrador conta sem ver o esperado e o Gerente aprova o ajuste", async () => {
  test.setTimeout(120_000);
  await admin.goto("/estoque/inventarios");
  await settled(admin);
  await admin.getByRole("button", { name: "Abrir inventário", exact: true }).click();
  await confirm(admin);
  await expect(admin.getByText(/Contagem cega:/)).toBeVisible();
  await settled(admin);
  await expect(admin.getByRole("columnheader", { name: /Esperado|Diferença/ })).toHaveCount(0);
  // Conta só os lotes desta execução (os demais ficam sem contagem e sem ajuste).
  await admin.getByRole("spinbutton", { name: new RegExp(`^Lote ${data.lotA} — .* — doses contadas$`) }).fill("9");
  await admin.getByRole("spinbutton", { name: new RegExp(`^Lote ${data.lotB} — .* — doses contadas$`) }).fill("19");
  await confirm(admin, "Salvar contagem parcial", admin);
  await expect(admin.getByText("Contagem parcial salva", { exact: true })).toBeVisible();
  await admin.getByRole("button", { name: "Submeter contagem", exact: true }).click();
  await confirm(admin);
  await expect(admin.getByText("Inventário submetido para aprovação", { exact: true })).toBeVisible();
  await expect(admin.getByRole("columnheader", { name: "Esperado", exact: true })).toHaveCount(0);
  const inventoryUrl = admin.url();

  await manager.goto(inventoryUrl);
  await settled(manager);
  await expect(manager.getByRole("columnheader", { name: "Esperado", exact: true })).toBeVisible();
  await manager.getByRole("button", { name: "Aprovar inventário", exact: true }).click();
  await confirm(manager);
  await expect(manager.getByText("Inventário aprovado e ajustes registrados", { exact: true })).toBeVisible();
  expect(await lotBalance(data.lotA)).toMatchObject({ onHand: 9 });
  expect(await lotBalance(data.lotB)).toMatchObject({ onHand: 19, available: 19 });
});

test("conferência do dia: os lotes do dia primeiro e, com diferença, o Gerente vê as aplicações do dia e aprova", async () => {
  test.setTimeout(180_000);
  const before = (await lotBalance(data.lotA)).onHand;
  await admin.goto("/estoque/inventarios");
  await settled(admin);
  await admin.getByRole("button", { name: "Conferir o dia", exact: true }).click();
  await expect(admin).toHaveURL(/\/estoque\/inventarios\/[0-9a-f-]{36}#contagem$/);
  await settled(admin);
  const dayLots = admin.getByRole("region", { name: "Lotes do dia" });
  await expect(dayLots.getByText("Conte todos os lotes do dia", { exact: true })).toBeVisible();
  await expect(dayLots.getByRole("spinbutton", { name: new RegExp(`^Lote ${data.lotA} — `) })).toBeVisible();
  await expect(dayLots.getByRole("spinbutton", { name: new RegExp(`^Lote ${data.lotB} — `) })).toBeVisible();
  await expect(admin.getByRole("columnheader", { name: /Esperado|Diferença/ })).toHaveCount(0);

  // Enviar sem contar: a API diz quantos lotes do dia faltam.
  const missing = admin.getByRole("alert").filter({ hasText: /^Falta contar \d+ lotes? do dia\.$/ });
  await admin.getByRole("button", { name: "Submeter contagem", exact: true }).click();
  await confirm(admin);
  await expect(missing).toBeVisible();

  // Conta os lotes do dia pelo saldo da API, com uma dose a menos no lote A. Outro projeto pode movimentar a unidade
  // ao mesmo tempo: se a API pedir mais um lote, ele aparece na lista e é contado na volta seguinte.
  const sent = admin.getByText("Conferência enviada: há diferença, e quem aprova foi avisado", { exact: true });
  for (let round = 1; ; round++) {
    for (const field of await dayLots.getByRole("spinbutton").all()) {
      if ((await field.inputValue()) !== "") continue;
      const label = await field.evaluate((el: HTMLInputElement) => el.labels?.[0]?.textContent ?? "");
      const lotNumber = /^Lote (\S+) — /.exec(label)?.[1];
      expect(lotNumber, label).toBeDefined();
      const onHand = (await lotBalance(lotNumber!)).onHand;
      await field.fill(String(lotNumber === data.lotA ? onHand - 1 : onHand));
    }
    await confirm(admin, "Salvar contagem parcial", admin);
    await expect(admin.getByText("Contagem parcial salva", { exact: true })).toBeVisible();
    await expect(missing).toHaveCount(0);
    await admin.getByRole("button", { name: "Submeter contagem", exact: true }).click();
    await confirm(admin);
    await expect(sent.or(missing)).toBeVisible();
    if (await sent.isVisible()) break;
    expect(round, "a lista dos lotes do dia não estabilizou").toBeLessThan(3);
    await settled(admin);
  }
  // Quem contou não vê o esperado nem cancela a contagem enviada.
  await expect(admin.getByRole("columnheader", { name: "Esperado", exact: true })).toHaveCount(0);
  await expect(admin.getByText("Só quem aprova pode cancelar a contagem enviada", { exact: true })).toBeVisible();
  const inventoryUrl = admin.url().replace(/#.*$/, "");

  await manager.goto(inventoryUrl);
  await settled(manager);
  await expect(manager.getByRole("columnheader", { name: "Aplicações no dia", exact: true })).toBeVisible();
  const row = manager.getByRole("row").filter({ hasText: data.lotA });
  await expect(row.getByText("Confira as doses aplicadas e não registradas", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: "Pessoas vacinadas com este lote", exact: true })).toHaveAttribute(
    "href",
    `/estoque?lote=${(await lotBalance(data.lotA)).lot.id}`,
  );
  await expect(row.getByRole("link", { name: "Fila de aplicação", exact: true })).toHaveAttribute(
    "href",
    "/aplicacoes",
  );
  await manager.getByRole("button", { name: "Aprovar inventário", exact: true }).click();
  await confirm(manager);
  await expect(manager.getByText("Inventário aprovado e ajustes registrados", { exact: true })).toBeVisible();
  expect(await lotBalance(data.lotA)).toMatchObject({ onHand: before - 1 });
  expect(await lotBalance(data.lotB)).toMatchObject({ onHand: 19, available: 19 });

  await manager.goto("/estoque/inventarios");
  await settled(manager);
  await expect(manager.getByText(/^Conferência do dia · \d{2}\/\d{2}\/\d{4}$/).first()).toBeVisible();
});

test("recolhimento: bloqueia o lote, recusa liberar bloqueio do lote e devolve as doses ao encerrar", async () => {
  test.setTimeout(120_000);
  // Um bloqueio manual no lote antes do recolhimento (liberar depois tem de ser recusado).
  const block = await api(adminContext).create<{ id: string }>("/stock/blocks", {
    unitId,
    lotId: (await lotBalance(data.lotB)).lot.id,
    doses: 2,
    origin: "manual",
    reason: "Embalagem a conferir",
  });

  await admin.goto("/estoque/recolhimentos");
  await settled(admin);
  await admin.getByRole("button", { name: "Registrar recolhimento", exact: true }).click();
  const dialog = admin.getByRole("dialog");
  await dialog.getByLabel("Fabricante (alternativa à vacina)", { exact: true }).fill(data.manufacturer.toLowerCase());
  await dialog.getByLabel("Número do lote", { exact: true }).fill(data.lotB);
  await dialog.getByLabel("Motivo", { exact: true }).fill("Alerta sintético do fabricante");
  await confirm(admin);
  await expect(admin.getByText("Recolhimento registrado e lotes bloqueados", { exact: true })).toBeVisible();
  expect(await lotBalance(data.lotB)).toMatchObject({ onHand: 19, blocked: 19, available: 0, recallActive: true });

  const refused = await api(adminContext).post(
    `/stock/blocks/${block.id}/release`,
    { doses: 2, note: "Conferida" },
    { "Idempotency-Key": randomUUID() },
  );
  expect(refused.status()).toBe(409);
  expect(((await refused.json()) as { code: string }).code).toBe("stock.lot_recalled");

  const recall = admin.locator("article").filter({ hasText: data.lotB });
  await recall.getByRole("button", { name: /^Ações: Recolhimento/ }).click();
  await admin.getByRole("menuitem", { name: "Excluir" }).click();
  await admin
    .getByRole("dialog")
    .getByLabel("Motivo do encerramento", { exact: true })
    .fill("Fabricante liberou o lote");
  await confirm(admin);
  await expect(admin.getByText(/Recolhimento encerrado/)).toBeVisible();
  expect(await lotBalance(data.lotB)).toMatchObject({ onHand: 19, blocked: 2, available: 17, recallActive: false });

  const blocks = await api(adminContext).get<StockBlockPage>(`/stock/blocks?unitId=${unitId}&active=true`);
  expect(blocks.items.filter((b) => b.lot.lotNumber === data.lotB).map((b) => b.origin)).toEqual(["manual"]);
});

// (ADR-0037, etapa 2) Com CI=1 a API roda em produção: a IA simulada é recusada e a leitura fica desligada, como no
// ccasaude.com até a chave da Anthropic. Este é o caminho de hoje: a chave vem de graça do texto do PDF, e o operador
// digita o que ela não traz. A leitura dos itens pela IA (simulada) está nos testes da API e no E2E com a API fictícia.
test("recebimento pela foto ou PDF da DANFE sem a IA: a chave e os dados dela pelo texto do PDF, os itens digitados, nada do arquivo guardado", async () => {
  test.setTimeout(120_000);
  const lotC = `PP${tag}C`;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const first43 = `27${yesterday.slice(2, 4)}${yesterday.slice(5, 7)}${data.supplierCnpj}55001${String(4322).padStart(9, "0")}187654321`;
  const key = first43 + String(nfeAccessKeyCheckDigit(first43));
  const pdf = syntheticPdf([
    "DANFE - Documento Auxiliar da Nota Fiscal Eletronica",
    "CHAVE DE ACESSO",
    key.replace(/(\d{4})(?=\d)/g, "$1 "),
  ]);
  await admin.goto("/estoque/recebimentos/novo");
  await settled(admin);
  await expect(admin.getByText(/A leitura dos itens por IA está desligada/)).toBeVisible();
  const read = admin.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/stock/receipts/read-document",
  );
  await admin
    .getByLabel("Enviar a nota (XML, PDF ou foto)", { exact: true })
    .setInputFiles({ name: "danfe-sintetica.pdf", mimeType: "application/pdf", buffer: pdf });
  const answer = await read;
  expect(answer.status(), await answer.text()).toBe(200);
  expect(answer.request().headers()["content-type"]).toBe("application/pdf");
  await expect(admin.getByText("Lemos só os dados da nota. Informe os itens, os lotes e as validades.")).toBeVisible();
  await expect(admin.getByText("Arquivo: danfe-sintetica.pdf")).toBeVisible();
  await expect(admin.getByLabel("Chave de acesso", { exact: true })).toHaveValue(key);
  await expect(admin.getByLabel("Número da nota", { exact: true })).toHaveValue("4322");
  await expect(admin.getByLabel("Série", { exact: true })).toHaveValue("1");
  await expect(admin.getByLabel("CNPJ do emitente", { exact: true })).toHaveValue(data.supplierCnpj);
  await expect(admin.getByLabel("Fornecedor identificado pelo CNPJ", { exact: true })).toHaveValue(/.+/);

  // O que a leitura grátis não traz: a emissão, o total e os itens.
  await admin.getByLabel("Emissão", { exact: true }).fill(yesterday);
  await admin.getByLabel("Total da nota", { exact: true }).fill("150,00");
  await admin.getByRole("button", { name: "Adicionar item", exact: true }).click();
  await admin.getByLabel("Apresentação", { exact: true }).selectOption({ label: data.product });
  await admin.getByLabel("Unidade comercial", { exact: true }).selectOption({ label: "Embalagem" });
  await admin.getByLabel("Quantidade comercial", { exact: true }).fill("1");
  await admin.getByLabel("Produto", { exact: true }).fill("150,00");
  await admin.getByLabel("Número do lote 1", { exact: true }).fill(lotC);
  await admin.getByLabel("Validade do lote 1", { exact: true }).fill("12/2099");
  await admin.getByLabel("Doses do lote 1", { exact: true }).fill("10");
  await admin.getByLabel("Temperatura de chegada (°C)", { exact: true }).fill("5");
  // O pedido já foi recebido inteiro: esta nota entra sem pedido, com a justificativa.
  await admin
    .getByLabel("Justificativa do recebimento sem pedido", { exact: true })
    .fill("Nota sintética lida pela DANFE no E2E");

  const answered = admin.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/stock/receipts",
  );
  await confirm(admin, "Confirmar recebimento", admin);
  const response = await answered;
  expect(response.status(), await response.text()).toBe(201);
  const receipt = (await response.json()) as StockReceipt;
  expect(receipt.invoice).toMatchObject({ accessKey: key, number: 4322, series: 1, issuedOn: yesterday });
  expect(receipt.withoutOrder).toBe(true);
  await expect(admin.getByRole("heading", { name: "Detalhes do recebimento", exact: true })).toBeVisible();
  expect(await lotBalance(lotC)).toMatchObject({ onHand: 10, available: 10 });
  // A chave e o arquivo nunca vão para a URL nem para o storage.
  expect(urls.filter((u) => u.includes(key) || u.includes("SL-DOCUMENTO"))).toEqual([]);
  expect(await admin.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(key);
});

test("automação do estoque: o código do fornecedor aprendido, a leitura do frasco, as saídas e as reservas", async () => {
  const a = api(adminContext);
  // O recebimento pelo XML vinculou o código do produto no fornecedor (`cProd`) à apresentação, com quem confirmou.
  const codes = await a.get<StockSupplierCodeList>(`/stock/supplier-codes?supplierId=${supplierId}`);
  expect(codes.items.map((c) => [c.code, c.product.tradeName, c.commercialUnit])).toEqual([
    [data.supplierCode, data.product, "pack"],
  ]);
  expect(codes.items[0]!.confirmed.name).toBeTruthy();

  // A próxima nota do fornecedor é casada pelo código; outro fornecedor não usa o vínculo.
  const match = async (body: object) => {
    const res = await a.post("/stock/receipts/match", body);
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as StockReceiptMatch;
  };
  const items = [{ supplierCode: data.supplierCode, gtin: null, anvisaCode: null, description: "Item da nota" }];
  expect((await match({ unitId, supplierId, items })).items[0]).toMatchObject({
    matchedBy: "supplier_code",
    commercialUnit: "pack",
    conflict: false,
  });

  // A leitura do código do frasco (GS1 com parênteses; o código vai no corpo, nunca na URL).
  const code = `(01)0${data.gtin}(10)${data.lotA.toLowerCase()}`;
  const scanned = await a.post("/stock/scan", { unitId, code });
  expect(scanned.status(), await scanned.text()).toBe(200);
  const scan = (await scanned.json()) as StockScanResult;
  expect(scan.products.map((p) => p.tradeName)).toEqual([data.product]);
  expect(scan.lots.map((l) => l.lot.lotNumber)).toEqual([data.lotA]);
  expect(scan.warnings).toEqual([]);
  expect(urls.filter((u) => u.includes(data.lotA.toLowerCase()))).toEqual([]);

  // As saídas: a perda aprovada do lote A, com o custo (o administrador vê os valores).
  const outflows = await a.get<StockOutflowPage>(`/stock/outflows?unitId=${unitId}&class=loss`);
  expect(outflows.financial).toBe(true);
  const loss = outflows.items.find((o) => o.lot.lotNumber === data.lotA && o.doses === 11);
  expect(loss, "a perda de 11 doses do lote A").toBeDefined();
  expect(loss!.cost).not.toBeNull();
  expect(outflows.totals.find((t) => t.class === "loss")!.doses).toBeGreaterThanOrEqual(11);

  // A central de reservas lê a agenda real: nenhum reservado sem dono.
  const reservations = await a.get<StockReservationList>(`/stock/reservations?unitId=${unitId}`);
  expect(reservations.mismatches).toEqual([]);
});

test("gestão sanitária: quarentena, avaliação técnica com o laudo, descarte com o manifesto, rastreio e recolhimento", async () => {
  test.setTimeout(180_000);
  const a = api(adminContext);
  const before = await lotBalance(data.lotB);

  // A quarentena pela tela, com o motivo (quem está no estoque bloqueia na hora).
  await admin.goto("/estoque/bloqueios");
  await settled(admin);
  await admin.getByRole("button", { name: "Pôr em quarentena", exact: true }).click();
  const dialog = admin.getByRole("dialog");
  const lot = dialog.getByLabel("Lote", { exact: true });
  await lot.selectOption(
    (await lot
      .locator("option")
      .filter({ hasText: new RegExp(`^${data.lotB} · `) })
      .getAttribute("value"))!,
  );
  await dialog.getByLabel("Quantidade de doses", { exact: true }).fill("3");
  await dialog.getByLabel("Motivo da quarentena", { exact: true }).selectOption("damage");
  await confirm(admin, "Pôr em quarentena");
  await expect(admin.getByText("Quarentena registrada. Aguardando avaliação técnica.", { exact: true })).toBeVisible();
  expect(await lotBalance(data.lotB)).toMatchObject({ onHand: before.onHand, blocked: before.blocked + 3 });
  const blocks = await a.get<StockBlockPage>(`/stock/blocks?unitId=${unitId}&active=true`);
  const quarantine = blocks.items.find((b) => b.lot.lotNumber === data.lotB && b.origin === "quarantine")!;
  expect(quarantine).toMatchObject({ quarantineReason: "damage", awaitingEvaluation: true, dosesRemaining: 3 });

  // A liberação simples não termina a quarentena (seção 38).
  const refused = await a.post(
    `/stock/blocks/${quarantine.id}/release`,
    { doses: 1, note: "Tentativa simples" },
    { "Idempotency-Key": randomUUID() },
  );
  expect(refused.status()).toBe(409);
  expect(((await refused.json()) as { code: string }).code).toBe("stock.evaluation_required");

  // A avaliação técnica: descartar as 3 doses, com a justificativa e o documento, e o laudo em arquivo.
  await admin
    .locator("article")
    .filter({ hasText: data.lotB })
    .filter({ hasText: "Aguardando avaliação técnica" })
    .getByRole("link", { name: "Avaliar", exact: true })
    .click();
  await expect(admin.getByRole("heading", { name: "Detalhe do bloqueio", level: 1 })).toBeVisible();
  await settled(admin);
  await admin.getByRole("button", { name: "Avaliar", exact: true }).click();
  await expect(dialog.getByLabel("Decisão técnica", { exact: true })).toHaveValue("");
  await dialog.getByLabel("Decisão técnica", { exact: true }).selectOption("discard");
  await dialog.getByLabel("Doses avaliadas", { exact: true }).fill("3");
  await dialog
    .getByLabel("Justificativa técnica", { exact: true })
    .fill("Caixa amassada com frascos trincados; sem condição de uso.");
  await dialog.getByLabel("Documento que sustenta a decisão", { exact: true }).fill("Laudo sintético de avaria 7");
  await dialog.getByLabel("Motivo da perda", { exact: true }).selectOption("damage");
  await confirm(admin, "Registrar avaliação");
  await expect(admin.getByText("Avaliação técnica registrada", { exact: true })).toBeVisible();
  expect(await lotBalance(data.lotB)).toMatchObject({ onHand: before.onHand - 3, blocked: before.blocked });
  const evaluation = admin.locator("article").filter({ hasText: "Laudo sintético de avaria 7" });
  await evaluation.getByRole("button", { name: /^Arquivos/ }).click();
  await evaluation.getByLabel("Escolher comprovante ou documento", { exact: true }).setInputFiles({
    name: "laudo-avaria.pdf",
    mimeType: "application/pdf",
    buffer: syntheticPdf(["Laudo sintético de avaria"]),
  });
  await evaluation.getByRole("button", { name: "Enviar arquivo", exact: true }).click();
  await expect(evaluation.getByText("Arquivo enviado.", { exact: true })).toBeVisible();

  // O descarte formal das 3 doses, com o manifesto em arquivo (seção 36); nada é descartado sozinho.
  await admin.goto("/estoque/descartes");
  await settled(admin);
  await admin.getByLabel(`Selecionar perda do lote ${data.lotB}`, { exact: true }).check();
  await admin.getByRole("button", { name: "Registrar descarte", exact: true }).click();
  await dialog.getByLabel("Destino", { exact: true }).selectOption("healthcare_waste_collection");
  await dialog.getByLabel("Empresa", { exact: true }).fill(`Coleta Sintética ${tag} Ltda`);
  await dialog.getByLabel("Número do manifesto ou certificado", { exact: true }).fill(`MTR-${tag}`);
  await confirm(admin, "Confirmar descarte");
  await expect(
    admin.getByText("Descarte registrado. Anexe o comprovante nos arquivos do detalhe.", { exact: true }),
  ).toBeVisible();
  await dialog.getByLabel("Escolher comprovante ou documento", { exact: true }).setInputFiles({
    name: "manifesto.pdf",
    mimeType: "application/pdf",
    buffer: syntheticPdf([`Manifesto MTR-${tag}`]),
  });
  await dialog.getByLabel("O que este arquivo comprova", { exact: true }).selectOption("destruction_proof");
  await dialog.getByRole("button", { name: "Enviar arquivo", exact: true }).click();
  await expect(dialog.getByText("Arquivo enviado.", { exact: true })).toBeVisible();
  const disposals = await a.get<StockDisposalPage>(`/stock/disposals?unitId=${unitId}`);
  const disposal = disposals.items.find((d) => d.manifestNumber === `MTR-${tag}`)!;
  expect(disposal).toMatchObject({ destination: "healthcare_waste_collection", doses: 3, cancelled: null });
  expect(disposal.attachments.map((f) => [f.fileName, f.contentType, f.document])).toEqual([
    ["manifesto.pdf", "application/pdf", "destruction_proof"],
  ]);

  // O arquivo sai como anexo, nunca exibido pelo navegador.
  const file = await adminContext.request.get(`/api/v1/stock/attachments/${disposal.attachments[0]!.id}/file`, {
    headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN, "X-Unit-Id": unitId },
  });
  expect(file.status()).toBe(200);
  expect(file.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect(file.headers()["x-content-type-options"]).toBe("nosniff");
  const evaluationFiles = await a.get<StockAttachmentList>(
    `/stock/attachments?ownerType=block_evaluation&ownerId=${
      (await a.get<{ evaluations: { id: string }[] }>(`/stock/blocks/${quarantine.id}`)).evaluations[0]!.id
    }`,
  );
  expect(evaluationFiles.items.map((f) => f.fileName)).toEqual(["laudo-avaria.pdf"]);

  // O rastreio do lote: da compra ao destino, pela tela e pela API.
  await admin.goto("/estoque/lotes");
  await settled(admin);
  await admin.getByRole("link", { name: `Rastrear lote ${data.lotB}`, exact: true }).click();
  await expect(admin.getByRole("heading", { name: `Lote ${data.lotB} · ${data.vaccine}` })).toBeVisible();
  await expect(admin.getByText("Esta consulta fica registrada na auditoria.", { exact: true })).toBeVisible();
  const trace = await a.get<StockLotTrace>(`/stock/lots/${before.lot.id}/trace`);
  expect(trace.disposals.map((d) => [d.destination, d.doses])).toContainEqual(["healthcare_waste_collection", 3]);
  expect(trace.blocks.find((b) => b.id === quarantine.id)?.evaluations.map((e) => [e.decision, e.doses])).toEqual([
    ["discard", 3],
  ]);
  expect(trace.recalls.map((r) => r.active)).toEqual([false]);

  // O relatório do recolhimento (o do item 7): o aviso aos pacientes é da equipe.
  await admin.goto("/estoque/recolhimentos");
  await settled(admin);
  await admin
    .locator("article")
    .filter({ hasText: data.lotB })
    .getByRole("link", { name: "Relatório", exact: true })
    .click();
  await expect(admin.getByRole("heading", { name: "Relatório do recolhimento", level: 1 })).toBeVisible();
  await expect(
    admin.getByText("O aviso aos pacientes é feito pela equipe. O sistema não envia mensagens.", { exact: true }),
  ).toBeVisible();

  // A central de perdas: a avaria das 3 doses e a perda aprovada do lote A, por motivo.
  await admin.goto("/estoque/perdas");
  await settled(admin);
  await expect(admin.getByRole("heading", { name: "Resumo das perdas" })).toBeVisible();
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Recife" });
  const summary = await a.get<StockLossSummary>(`/stock/losses/summary?unitId=${unitId}&from=${today}&to=${today}`);
  expect(summary.totals.doses).toBeGreaterThanOrEqual(14);
  expect(summary.byReason.map((r) => r.key)).toContain("damage");
});

test("inteligência gerencial: regras dos alertas, rotinas, relatório programado, histórico, gráficos e assistente", async () => {
  test.setTimeout(180_000);
  const a = api(adminContext);
  const headers = (extra: Record<string, string> = {}) => ({
    [CSRF_HEADER]: CSRF_HEADER_VALUE,
    Origin: WEB_ORIGIN,
    "X-Unit-Id": unitId,
    ...extra,
  });
  const lotB = await lotBalance(data.lotB);
  const vaccineId = lotB.lot.product.vaccineId;

  // Regras dos alertas: o gestor da rede muda a prioridade e o limite e volta ao padrão; a travada e o Gerente, não.
  const put = (ctx: BrowserContext, kind: string, body: object) =>
    ctx.request.put(`/api/v1/stock/alert-rules/${kind}`, { headers: headers(), data: body });
  let res = await put(adminContext, "rupture_forecast", { enabled: true, priority: "critical", threshold: 10 });
  expect(res.status(), await res.text()).toBe(200);
  let rules = await a.get<StockAlertRuleList>("/stock/alert-rules");
  expect(rules.items.find((r) => r.kind === "rupture_forecast")).toMatchObject({
    priority: "critical",
    customPriority: true,
    threshold: 10,
  });
  res = await put(adminContext, "rupture_forecast", { enabled: true, priority: null, threshold: null });
  expect(res.status()).toBe(200);
  rules = await a.get<StockAlertRuleList>("/stock/alert-rules");
  expect(rules.items.find((r) => r.kind === "rupture_forecast")).toMatchObject({ customPriority: false, threshold: 7 });
  res = await put(adminContext, "ledger_divergence", { enabled: false, priority: null, threshold: null });
  expect(res.status()).toBe(409);
  expect(((await res.json()) as { code: string }).code).toBe("stock.alert_rule_locked");
  res = await put(managerContext, "lot_expiring", { enabled: false, priority: null, threshold: null });
  expect(res.status()).toBe(403);

  // Rotinas: uma execução por período; a segunda é recusada. Rodar não envia nada nem movimenta o estoque.
  const ledgerBefore = await a.get<StockAuditMovementPage>(`/stock/audit/movements?unitId=${unitId}&limit=100`);
  const run = async (routine: string) => {
    const r = await adminContext.request.post(`/api/v1/stock/routines/${routine}/run`, { headers: headers() });
    if (r.status() === 200) return { ok: true as const, run: (await r.json()) as StockRoutineRun };
    expect(r.status(), await r.text()).toBe(409);
    const code = ((await r.json()) as { code: string }).code;
    // Fora do horário (antes das 6h) ou já rodada pelo agendador do próprio sistema (a cada 15 minutos).
    expect(["stock.routine_not_due", "stock.routine_done", "stock.routine_running"]).toContain(code);
    return { ok: false as const, code };
  };
  const expiry = await run("daily_expiry");
  if (expiry.ok) {
    expect(expiry.run).toMatchObject({ routine: "daily_expiry", status: "succeeded" });
    expect((await run("daily_expiry")).ok).toBe(false);
  }
  const runs = await a.get<StockRoutineRunPage>("/stock/routines/runs?routine=daily_expiry&limit=10");
  if (expiry.ok || (!expiry.ok && expiry.code === "stock.routine_done"))
    expect(runs.items.some((r) => r.status === "succeeded")).toBe(true);

  // Relatório semanal: sai da rotina e baixa em CSV (anexo, com o BOM e o separador do Excel brasileiro).
  const weekly = await run("weekly_stock_report");
  if (weekly.ok || (!weekly.ok && weekly.code === "stock.routine_done")) {
    const reports = await a.get<StockScheduledReportPage>("/stock/scheduled-reports?kind=weekly_stock&limit=5");
    expect(reports.items.length).toBeGreaterThan(0);
    const csv = await adminContext.request.get(`/api/v1/stock/scheduled-reports/${reports.items[0]!.id}/export`, {
      headers: headers(),
    });
    expect(csv.status()).toBe(200);
    expect(csv.headers()["content-type"]).toMatch(/^text\/csv/);
    expect(csv.headers()["content-disposition"]).toMatch(/^attachment;/);
  }
  const ledgerAfter = await a.get<StockAuditMovementPage>(`/stock/audit/movements?unitId=${unitId}&limit=100`);
  expect(ledgerAfter.items.length).toBe(ledgerBefore.items.length);

  // Histórico do lote B: cada movimento fecha o saldo antes e depois, em cadeia, até o saldo atual.
  const history = await a.get<StockAuditMovementPage>(
    `/stock/audit/movements?unitId=${unitId}&lotId=${lotB.lot.id}&limit=100`,
  );
  expect(history.items.length).toBeGreaterThan(1);
  expect(history.items[0]!.after.onHand).toBe((await lotBalance(data.lotB)).onHand);
  history.items.forEach((m, i) => {
    expect(m.after.onHand - m.before.onHand, `movimento ${m.id}`).toBe(m.onHandDelta);
    expect(m.after.blocked - m.before.blocked).toBe(m.blockedDelta);
    const older = history.items[i + 1];
    if (older) expect(older.after).toEqual(m.before);
  });
  expect(history.items.at(-1)!.before).toMatchObject({ onHand: 0, reserved: 0, blocked: 0 });
  await admin.goto(`/estoque/historico?unitId=${unitId}&lotId=${lotB.lot.id}`);
  await settled(admin);
  await expect(admin.getByRole("heading", { name: "Histórico das movimentações", level: 1 })).toBeVisible();
  await expect(admin.getByText(new RegExp(data.lotB)).filter({ visible: true }).first()).toBeVisible();

  // Gráficos: o físico do fim do mês atual é o saldo de hoje da vacina; a previsão vem como estimativa.
  const balances = await a.get<StockBalancePage>(`/stock/balances?unitId=${unitId}&includeEmpty=true`);
  const onHand = balances.items
    .filter((b) => b.lot.product.vaccineId === vaccineId)
    .reduce((sum, b) => sum + b.onHand, 0);
  const insights = await a.get<StockInsights>(`/stock/insights?unitId=${unitId}&months=6&vaccineId=${vaccineId}`);
  expect(insights).toMatchObject({ financial: true, consolidated: false, vaccine: { id: vaccineId } });
  expect(insights.stock.at(-1)!.doses).toBe(onHand);
  expect(insights.stock.at(-1)!.value).not.toBeNull();
  expect(insights.flows.at(-1)!.entries).toBeGreaterThan(0);
  expect(insights.forecast.method).toMatch(/^Estimativa, não número certo\./);

  // Assistente: as 14 perguntas respondem com a fonte e a tela de origem; nenhuma movimenta o estoque.
  for (const q of STOCK_ASSISTANT_QUESTIONS) {
    const answer = await a.get<StockAssistantAnswer>(`/stock/assistant/${q}?unitId=${unitId}`);
    expect(answer).toMatchObject({
      question: q,
      source: STOCK_ASSISTANT_CATALOG[q].source,
      href: STOCK_ASSISTANT_CATALOG[q].href,
      units: [{ id: unitId }],
    });
  }
  const invested = await a.get<StockAssistantAnswer>(`/stock/assistant/stock_investment?unitId=${unitId}`);
  expect(invested.answer).toMatch(/^Há R\$ [\d.,]+ investidos em estoque, em [\d.]+ doses? no físico\.$/);
  expect((await a.get<StockAuditMovementPage>(`/stock/audit/movements?unitId=${unitId}&limit=100`)).items.length).toBe(
    ledgerBefore.items.length,
  );
});
