// ADR-0071 (T-0108): os boletos vinculados à nota, com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados
// sintéticos, pela tela e com duas pessoas: quem recebeu a nota vincula os boletos, e a outra aprova e paga.
// 1. o PDF com três boletos acha a nota de R$ 3.164,80: uma compra, três parcelas, o mesmo total e as outras notas intactas;
// 2. o mesmo arquivo de novo não lança nem vincula nada;
// 3. as páginas escaneadas são lidas no navegador; o que falta se preenche à mão, e a conferência espera na volta;
// 4. com R$ 300,00 já pagos de R$ 1.000,00, dois boletos de R$ 350,00 dividem só o saldo, e a baixa continua;
// 5. as parcelas criadas antes recebem os boletos em etapas; trocar, tirar e desfazer não mudam o total;
// 6. o arquivo com boletos de duas notas se separa, e o sem nota fica guardado;
// 7. duas abas com a mesma conferência vinculam uma vez só.
// Com `BOLETOS_EVIDENCE=<pasta>`, guarda as capturas da tela, sem o papel do boleto.
import { randomInt, randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  type CashFlow,
  centsToMoney,
  type CreateUserResponse,
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type FinanceObligation,
  type FinanceTitle,
  type FinanceTitleSummary,
  formatCnpj,
  isValidCnpj,
  moneyToCents,
  nfeAccessKeyCheckDigit,
  parsePaymentCode,
  type RoleList,
  type SessionContext,
} from "@sl/contracts";
import { contractPdf } from "./support/contract-documents";
import { barcodeSvg, boletoBarcode, boletoLine, scannedPdf } from "./support/documents";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(process.env.BOLETO_LINKING_UNITS !== "*", "Ativar os boletos nas notas para as unidades da rede de teste");
test.describe.configure({ mode: "serial" });

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
const EVIDENCE = process.env.BOLETOS_EVIDENCE;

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
const supplier = { name: `Distribuidora Fictícia ${tag} Ltda`, cnpj: fictitiousCnpj() };
const finance = { name: `Financeiro ${tag}`, email: `financeiro.${tag.toLowerCase()}@rede-demo.test` };
const FINANCE_PASSWORD = `Senha do financeiro ${randomUUID()}`;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Maceio" }).format(new Date());
const day = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const br = (on: string) => on.split("-").reverse().join("/");
const brl = (value: string) =>
  new RegExp(
    `R\\$\\s${Number(value).toLocaleString("pt-BR", { minimumFractionDigits: 2 }).replaceAll(".", "\\.")}(?!\\d)`,
  );

/** As notas da rede de teste, sorteadas a cada execução. As três primeiras têm os valores simulados do pedido. */
const FIRST = randomInt(100_000, 500_000);
const NOTES = {
  three: { number: FIRST, total: "3164.80" },
  second: { number: FIRST + 1, total: "14169.46" },
  third: { number: FIRST + 2, total: "19919.07" },
  scanned: { number: FIRST + 3, total: "400.00" },
  partial: { number: FIRST + 4, total: "1000.00" },
  staged: { number: FIRST + 5, total: "900.00" },
  mixedA: { number: FIRST + 6, total: "510.00" },
  mixedB: { number: FIRST + 7, total: "720.00" },
  tabs: { number: FIRST + 8, total: "640.00" },
} as const;
type NoteName = keyof typeof NOTES;
let serial = randomInt(1_000_000, 9_000_000);
/** Linha digitável de um boleto novo, que nenhuma execução repete. */
const line = (dueOn: string, cents: number) => boletoLine(dueOn, cents, (serial += 1));

let account: FullstackAdminState;
let adminContext: BrowserContext;
let financeContext: BrowserContext;
let admin: Page;
let fin: Page;
let financeSecret = "";
let financeTotpStep = 0;
let unitId = "";
let unitCnpj = "";
let bankId = "";
const ids = {} as Record<NoteName, string>;
const urls: string[] = [];
const codes: string[] = [];

async function newBrowser(browser: Browser, forwardedFor: string) {
  const ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Maceio",
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 1000 },
    extraHTTPHeaders: { "X-Forwarded-For": forwardedFor },
  });
  ctx.setDefaultTimeout(20_000);
  ctx.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  return ctx;
}
test.beforeAll(async ({ browser }) => {
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);
  account = readAdminState();
  // IPs de documentação (RFC 5737), diferentes dos outros specs de ponta a ponta.
  adminContext = await newBrowser(browser, "192.0.2.220");
  financeContext = await newBrowser(browser, "192.0.2.221");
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
  const write = async <T>(method: "POST" | "PATCH", path: string, body: object, status: number): Promise<T> => {
    const res = await ctx.request.fetch(`/api/v1${path}`, {
      method,
      headers: headers({ "Idempotency-Key": randomUUID() }),
      data: body,
    });
    expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(status);
    return (await res.json()) as T;
  };
  return {
    get: async <T>(path: string): Promise<T> => {
      const res = await ctx.request.get(`/api/v1${path}`, { headers: headers() });
      expect(res.status(), `GET ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
    create: <T>(path: string, body: object) => write<T>("POST", path, body, 201),
    act: <T>(path: string, body: object = {}) => write<T>("POST", path, body, 200),
    change: <T>(path: string, body: object) => write<T>("PATCH", path, body, 200),
  };
}
const summary = () =>
  api(adminContext).get<FinanceTitleSummary>(`/finance/titles/summary?direction=payable&unitId=${unitId}`);
const obligation = (name: NoteName) =>
  api(adminContext).get<FinanceObligation>(`/finance/titles/${ids[name]}/obligation`);
/** O que não pode mudar quando um boleto é vinculado: saldos, contas, caixa. */
async function position() {
  const s = await summary();
  const flow = await api(adminContext).get<CashFlow>(`/finance/cash-flow?unitId=${unitId}&from=${today}&to=${today}`);
  return { open: s.open.amount, accounts: s.accounts, paid: flow.totals.realizedOut };
}

const settled = (page: Page) => expect(page.getByText(/^Carregando/)).toHaveCount(0);
async function open(page: Page, path: string, title: string | RegExp) {
  await page.goto(`/financeiro${path}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await settled(page);
}
const saved = (d: Locator) => expect(d.getByText("Tudo guardado. Nenhuma conta mudou ainda.")).toBeVisible();
const section = (page: Page) => page.getByRole("region", { name: "Parcelas e boletos" });
async function openAccount(page: Page, name: NoteName) {
  await page.goto(`/financeiro/titulos/${ids[name]}`);
  await expect(section(page).getByText(/^Uma compra,/)).toBeVisible();
  return section(page);
}
async function linkFrom(page: Page, name: NoteName): Promise<Locator> {
  await (await openAccount(page, name)).getByRole("button", { name: "Vincular boletos" }).click();
  return page.getByRole("dialog");
}
async function typeCodes(d: Locator, lines: readonly string[]) {
  codes.push(...lines);
  const before = await d.getByRole("heading", { name: /^Boleto \d+ de/ }).count();
  await d.getByLabel("Digitar ou colar a linha digitável").fill(lines.join("\n"));
  await d.getByRole("button", { name: "Adicionar", exact: true }).click();
  await expect(d.getByRole("heading", { name: /^Boleto \d+ de/ })).toHaveCount(before + lines.length);
  await saved(d);
}
const done = async (page: Page) => {
  await page.getByRole("dialog").getByRole("button", { name: "Fechar", exact: true }).last().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
};
/** A captura da tela para a entrega: sem o papel, que mostra o código inteiro. */
async function evidence(page: Page, name: string) {
  if (!EVIDENCE) return;
  await page.screenshot({
    path: join(EVIDENCE, `${name}.png`),
    mask: [
      page.locator("iframe, object, embed"),
      page.getByRole("dialog").locator("canvas, img"),
      page.getByText(/\d{5}\.\d{5}/),
    ],
    maskColor: "#d9dee3",
  });
}

/** Uma página com um boleto, com os rótulos de um papel de verdade. */
function boletoPage(input: { note?: number; parcel?: string; dueOn: string; cents: number; beneficiary?: boolean }) {
  const code = line(input.dueOn, input.cents);
  codes.push(code);
  const text = (y: number, value: string) => ({ x: 40, y, text: value });
  return [
    text(60, "BOLETO FICTÍCIO PARA TESTE"),
    text(90, code),
    ...(input.beneficiary === false
      ? []
      : [text(120, `Beneficiário: ${supplier.name} - CNPJ ${formatCnpj(supplier.cnpj)}`)]),
    ...(input.note
      ? [text(150, `Número do documento: ${String(input.note)}${input.parcel ? `/${input.parcel}` : ""}`)]
      : []),
    text(180, `Vencimento: ${br(input.dueOn)}`),
    text(210, `Valor do documento: ${(input.cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`),
    text(240, `Pagador: Clínica de teste - CNPJ ${formatCnpj(unitCnpj)}`),
  ];
}
async function readDocument(page: Page, name: string, buffer: Buffer): Promise<Locator> {
  await page.getByRole("button", { name: "Ler documento", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Arquivo do documento", { exact: true })
    .setInputFiles({ name, mimeType: "application/pdf", buffer });
  return dialog;
}

test("a rede de teste: nove notas sem vencimento, vindas do estoque, e a pessoa do Financeiro", async () => {
  test.setTimeout(180_000);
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
  const unit = me.units.find((u) => u.id === unitId)!;
  unitCnpj = unit.legalEntityCnpj;
  bankId = (
    await a.create<{ id: string }>("/finance/accounts", {
      kind: "bank",
      name: `Banco Financeiro ${tag}`,
      legalEntityId: unit.legalEntityId,
      bankCode: "237",
      branch: "4321",
      accountNumber: `${String(randomInt(10_000, 99_999))}-1`,
    })
  ).id;
  const { id: supplierId } = await a.create<{ id: string }>("/suppliers", {
    cnpj: supplier.cnpj,
    corporateName: supplier.name,
  });
  const vaccine = await a.create<{ id: string }>("/vaccines", { name: `Imunizante ${tag}`, route: "intramuscular" });
  const product = await a.create<{ id: string }>("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: "Laboratório Fictício",
    tradeName: `Imunizante ${tag}`,
    anvisaRegistration: String(randomInt(1e12, 9e12)),
    dosesPerVial: 1,
    vialsPerPack: 1,
  });
  for (const { number, total } of Object.values(NOTES)) {
    const first43 = `27${today.slice(2, 4)}${today.slice(5, 7)}${supplier.cnpj}55001${String(number).padStart(9, "0")}112345678`;
    await a.create("/stock/receipts", {
      unitId,
      supplierId,
      invoice: {
        accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
        number,
        series: 1,
        issuedOn: today,
        issuerCnpj: supplier.cnpj,
        recipientCnpj: unitCnpj,
        total,
      },
      arrivalTemperatureC: 5,
      withoutOrderReason: "Entrada fictícia do teste",
      items: [
        {
          productId: product.id,
          commercialUnit: "dose",
          quantity: 10,
          costs: { product: total },
          lots: [{ lotNumber: `L${tag}${String(number)}`, expiresOn: "2029-12-31", doses: 10 }],
        },
      ],
    });
  }
  const { id: categoryId } = await a.create<{ id: string }>("/finance/categories", {
    direction: "expense",
    name: `Vacinas ${tag}`,
  });
  const { items } = await a.get<{ items: FinanceTitle[] }>(
    `/finance/titles?direction=payable&unitId=${unitId}&limit=100`,
  );
  for (const [name, note] of Object.entries(NOTES)) {
    const found = items.filter((t) => t.documentNumber === String(note.number));
    expect(found).toMatchObject([{ amount: note.total, dueOn: null, status: "to_review" }]);
    ids[name as NoteName] = found[0]!.id;
    // Conferida por quem recebeu: em aberto, sem vencimento, à espera da aprovação de outra pessoa.
    const { version } = await a.change<FinanceTitle>(`/finance/titles/${found[0]!.id}`, {
      version: found[0]!.version,
      categoryId,
    });
    expect(await a.act<FinanceTitle>(`/finance/titles/${found[0]!.id}/review`, { version })).toMatchObject({
      dueOn: null,
      status: "open",
    });
  }

  const roles = await a.get<RoleList>("/roles");
  const user = await a.create<CreateUserResponse>("/users", {
    ...finance,
    memberships: [{ roleId: roles.items.find((r) => r.isSystem && r.name === "Financeiro")!.id, unitId: null }],
  });
  await fin.goto("/login");
  await fin.getByLabel("E-mail", { exact: true }).fill(finance.email);
  await fin.getByLabel("Senha", { exact: true }).fill(user.credentials.temporaryPassword);
  await fin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(fin).toHaveURL(/\/login\/nova-senha$/);
  await fin.getByLabel("Nova senha", { exact: true }).fill(FINANCE_PASSWORD);
  await fin.getByLabel("Confirme a nova senha").fill(FINANCE_PASSWORD);
  await fin.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(fin).toHaveURL(/\/login\/mfa\/cadastro$/);
  financeSecret = (await fin.locator("code").first().textContent())?.trim() ?? "";
  await fin.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
  await fin.getByLabel("Código do autenticador").fill(await financeTotp());
  await fin.getByRole("button", { name: "Ativar autenticador" }).click();
  await fin.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
  await fin.getByRole("button", { name: "Continuar" }).click();
  await expect(fin).toHaveURL(/\/dashboard$/);
});

const threeDues = [day(20), day(50), day(80)] as const;
let threeFile: Buffer;

test("três boletos no PDF: acha a nota, vincula com uma confirmação, e o total e as outras notas não mudam", async () => {
  test.setTimeout(150_000);
  const before = await position();
  const noDue = (await summary()).due.no_due.amount;
  threeFile = contractPdf(
    [105_493, 105_493, 105_494].map((cents, i) =>
      boletoPage({ note: NOTES.three.number, parcel: String(i + 1), dueOn: threeDues[i]!, cents }),
    ),
  );
  await open(admin, "/pagar", "Contas a pagar");
  const d = await readDocument(admin, "boletos.pdf", threeFile);
  await expect(d.getByText("Nota localizada")).toBeVisible();
  await saved(d);
  const card = d.getByLabel("Resumo da vinculação");
  for (const [label, value] of [
    ["Saldo atual da compra", "3164.80"],
    ["Total dos 3 boletos novos", "3164.80"],
    ["Diferença", "0.00"],
    ["Saldo depois da vinculação", "3164.80"],
  ] as const)
    await expect(card.locator("div").filter({ hasText: label }).first()).toContainText(brl(value));
  await expect(card).toContainText("A aprovar por outra pessoa");
  const reading = d.getByRole("region", { name: "Resumo da leitura" });
  await expect(reading).toContainText("Páginas com texto reconhecido3 de 3");
  await expect(reading).toContainText("Boletos prontos3 de 3");
  await expect(d.getByRole("button", { name: /Lançar/ })).toHaveCount(0);
  // Conferir não muda nada nas contas.
  expect(await position()).toEqual(before);
  await evidence(admin, "01-previa-tres-boletos");
  await d.getByRole("button", { name: `Vincular 3 boletos à NF ${String(NOTES.three.number)}`, exact: true }).click();
  const result = d.getByText(`3 boletos vinculados à NF ${String(NOTES.three.number)}. Saldo mantido em`);
  await expect(result).toContainText(brl("3164.80"));
  await evidence(admin, "02-resultado");
  await done(admin);

  expect(await position()).toEqual(before);
  const after = await obligation("three");
  expect(after.summary).toMatchObject({ amount: "3164.80", openAmount: "3164.80", parcels: 3, status: "open" });
  expect(after.parcels.map((p) => [p.title.amount, p.title.dueOn, !!p.boleto])).toEqual([
    ["1054.93", threeDues[0], true],
    ["1054.93", threeDues[1], true],
    ["1054.94", threeDues[2], true],
  ]);
  expect(after.parcels.map((p) => p.title.id)).toContain(ids.three);
  for (const other of ["second", "third"] as const)
    expect((await obligation(other)).summary).toMatchObject({
      amount: NOTES[other].total,
      openAmount: NOTES[other].total,
      parcels: 1,
      firstDueOn: null,
    });
  // Sai de "Sem vencimento" exatamente o valor da nota.
  expect(moneyToCents(noDue) - moneyToCents((await summary()).due.no_due.amount)).toBe(moneyToCents("3164.80"));

  // A lista: uma conta, três parcelas que se abrem.
  const list = admin.getByRole("table", { name: "Contas a pagar" });
  const rows = list.locator("tbody tr").filter({ hasText: `Doc. ${String(NOTES.three.number)}` });
  await expect(rows).toHaveCount(3);
  await rows
    .first()
    .getByRole("button", { name: /^Ver as 3 parcelas/ })
    .click();
  await expect(admin.getByText(/^Uma compra de/)).toContainText("em 3 parcelas");
  await evidence(admin, "03-lista-com-parcelas");
});

test("o mesmo arquivo de novo: já vinculado, sem lançar nem vincular outra vez", async () => {
  test.setTimeout(90_000);
  const before = await position();
  await open(admin, "/pagar", "Contas a pagar");
  const d = await readDocument(admin, "boletos-copia.pdf", threeFile);
  await expect(d.getByRole("region", { name: "Já vinculados" })).toBeVisible();
  await expect(d.getByRole("button", { name: "Vincular boletos", exact: true })).toBeDisabled();
  await expect(d.getByRole("button", { name: /Lançar|Cadastrar nova despesa/ })).toHaveCount(0);
  await evidence(admin, "04-ja-vinculado");
  await d.getByRole("button", { name: "Descartar", exact: true }).click();
  await d.getByRole("alertdialog").getByRole("button", { name: "Descartar" }).click();
  await expect(admin.getByRole("dialog")).toHaveCount(0);
  expect(await position()).toEqual(before);
  expect((await obligation("three")).summary.parcels).toBe(3);
});

test("quem recebeu a nota e vinculou os boletos não aprova; a outra pessoa aprova a parcela", async () => {
  test.setTimeout(120_000);
  const row = (page: Page) =>
    page
      .getByRole("table", { name: "Contas a pagar" })
      .locator("tbody tr")
      .filter({ hasText: `Doc. ${String(NOTES.three.number)}` })
      .filter({ hasText: br(threeDues[0]) });
  await open(admin, "/pagar", "Contas a pagar");
  await expect(row(admin)).toContainText("por outra pessoa");
  await expect(row(admin).getByRole("button", { name: /^Aprovar: / })).toHaveCount(0);
  await open(fin, "/pagar", "Contas a pagar");
  await row(fin)
    .getByRole("button", { name: /^Aprovar: / })
    .click();
  const approval = fin.getByRole("dialog").last();
  const check = approval.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  await expect(approval.getByRole("button", { name: "Confirmar", exact: true })).toBeVisible();
  if (await check.count()) await check.check();
  await approval.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(fin.getByRole("dialog").getByRole("button", { name: "Registrar pagamento" })).toBeVisible();
  await fin.keyboard.press("Escape");
  await expect(row(fin)).toContainText("Aprovada");
  const { parcels } = await obligation("three");
  expect(parcels.map((p) => p.title.status)).toEqual(["approved", "open", "open"]);
});

test("páginas escaneadas: o navegador acha os códigos, a pessoa completa o valor, e a conferência espera na volta", async () => {
  test.setTimeout(150_000);
  const before = await position();
  // Duas folhas só com a imagem; o segundo código não traz o valor.
  const barcodes = [
    boletoBarcode(day(25), 15_000, String((serial += 1)).padStart(25, "4")),
    boletoBarcode(day(55), 0, String((serial += 1)).padStart(25, "4")),
  ];
  for (const code of barcodes) {
    const parsed = parsePaymentCode(code, today);
    if (!parsed.ok) throw new Error("boleto fictício inválido");
    codes.push(parsed.digitableLine);
  }
  const scanner = await adminContext.newPage();
  await scanner.setViewportSize({ width: 1240, height: 1754 });
  const photos = [];
  for (const code of barcodes) {
    await scanner.setContent(
      `<body style="margin:0;background:#fff"><div style="padding:300px 60px">${barcodeSvg(code, 2, 110)}</div></body>`,
    );
    photos.push({ jpeg: await scanner.screenshot({ type: "jpeg", quality: 90 }), width: 1240, height: 1754 });
  }
  await scanner.close();
  let d = await linkFrom(admin, "scanned");
  await d
    .getByLabel("Arquivos dos boletos", { exact: true })
    .setInputFiles({ name: "escaneado.pdf", mimeType: "application/pdf", buffer: scannedPdf(photos) });
  await expect(d.getByRole("heading", { name: /^Boleto \d de 2/ })).toHaveCount(2, { timeout: 40_000 });
  await saved(d);
  // O que foi detectado, o que foi lido e o que está pronto são coisas diferentes, e o total só soma o que se sabe.
  const reading = d.getByRole("region", { name: "Resumo da leitura" });
  await expect(reading).toContainText("Códigos conferidos2 de 2");
  await expect(reading).toContainText("Páginas com texto reconhecido0 de 2");
  await expect(reading).toContainText("Boletos prontos1 de 2");
  await expect(d.getByText(/Subtotal identificado/)).toContainText(brl("150.00"));
  await expect(d.getByText(/1 boleto ainda sem valor/)).toBeVisible();
  await expect(d.getByText("Falta conferir o valor").first()).toBeVisible();
  await expect(d.getByRole("button", { name: "Vincular boletos", exact: true })).toBeDisabled();
  await evidence(admin, "05-escaneado-falta-valor");
  await d.getByRole("button", { name: "Salvar para conferir" }).click();
  await expect(admin.getByRole("dialog")).toHaveCount(0);
  expect(await position()).toEqual(before);
  expect((await obligation("scanned")).summary).toMatchObject({ parcels: 1, firstDueOn: null });

  // Sai da tela e volta pela lista.
  await open(admin, "/pagar", "Contas a pagar");
  await admin.getByText("Conferências de boletos para continuar").click();
  await admin.getByRole("button", { name: /^Continuar\s*a conferência de 2 boletos/ }).click();
  d = admin.getByRole("dialog");
  await expect(d.getByRole("heading", { name: /^Boleto \d de 2/ })).toHaveCount(2);
  await d.getByLabel("Valor do boleto", { exact: true }).fill("250,00");
  await d.getByLabel("Valor do boleto", { exact: true }).press("Tab");
  const link = d.getByRole("button", { name: `Vincular 2 boletos à NF ${String(NOTES.scanned.number)}`, exact: true });
  await expect(link).toBeEnabled();
  await link.click();
  await expect(d.getByText(/^2 boletos vinculados/)).toContainText(brl("400.00"));
  await done(admin);
  const after = await obligation("scanned");
  expect(after.parcels.map((p) => [p.title.amount, p.title.dueOn])).toEqual([
    ["150.00", day(25)],
    ["250.00", day(55)],
  ]);
  expect(after.summary).toMatchObject({ amount: "400.00", openAmount: "400.00" });
  expect(await position()).toEqual(before);
});

test("R$ 300,00 já pagos de R$ 1.000,00: dois boletos de R$ 350,00 dividem só o saldo, e a baixa continua", async () => {
  test.setTimeout(120_000);
  const f = api(financeContext);
  const title = await f.get<FinanceTitle>(`/finance/titles/${ids.partial}`);
  await f.act<FinanceTitle>(`/finance/titles/${ids.partial}/approve`, { version: title.version });
  await f.create("/finance/settlement-batches", {
    accountId: bankId,
    settledOn: today,
    lines: [{ titleId: ids.partial, principal: "300.00" }],
  });
  const before = await position();
  const d = await linkFrom(admin, "partial");
  await typeCodes(d, [line(day(30), 35_000), line(day(60), 35_000)]);
  await expect(d.getByLabel("Resumo da vinculação")).toContainText(brl("700.00"));
  await d.getByRole("button", { name: `Vincular 2 boletos à NF ${String(NOTES.partial.number)}`, exact: true }).click();
  await expect(d.getByText(/^2 boletos vinculados/)).toContainText(brl("700.00"));
  await done(admin);
  const after = await obligation("partial");
  expect(after.summary).toMatchObject({ amount: "1000.00", settledAmount: "300.00", openAmount: "700.00" });
  expect(after.parcels.filter((p) => p.boleto).map((p) => p.title.openAmount)).toEqual(["350.00", "350.00"]);
  expect(await position()).toEqual(before);
  await evidence(admin, "06-pago-em-parte");
});

test("parcelas antes, boletos depois e em etapas; trocar, tirar e desfazer não mudam o total", async () => {
  test.setTimeout(180_000);
  const before = await position();
  const s = await openAccount(admin, "staged");
  await s.getByRole("button", { name: "Parcelar saldo" }).click();
  let d = admin.getByRole("dialog");
  await d
    .getByRole("spinbutton", { name: "Parcelas" })
    .or(d.getByRole("textbox", { name: "Parcelas" }))
    .fill("3");
  await d.getByLabel("Primeiro vencimento", { exact: true }).fill(day(28));
  await d.getByRole("button", { name: "Dividir por igual" }).click();
  await expect(d.getByRole("list", { name: "Parcelas" }).getByRole("listitem")).toHaveCount(3);
  await d.getByRole("button", { name: /^Parcelar/ }).click();
  await expect(s.getByText(/Saldo dividido em 3 parcelas/)).toBeVisible();
  const planned = (await obligation("staged")).parcels;
  expect(planned.map((p) => p.title.amount)).toEqual(["300.00", "300.00", "300.00"]);

  // Primeiro um boleto; os outros dois ficam para depois.
  await s.getByRole("button", { name: "Vincular boletos" }).click();
  d = admin.getByRole("dialog");
  await typeCodes(d, [line(planned[0]!.title.dueOn!, 30_000)]);
  await d.getByRole("button", { name: `Vincular 1 boleto à NF ${String(NOTES.staged.number)}`, exact: true }).click();
  await expect(d.getByText(/Ainda sem boleto/)).toContainText(brl("600.00"));
  await done(admin);
  await expect(s.getByText("Uma compra, 3 parcelas · 1 com boleto")).toBeVisible();
  await s.getByRole("button", { name: "Vincular boletos" }).click();
  await typeCodes(d, [line(planned[1]!.title.dueOn!, 30_000), line(planned[2]!.title.dueOn!, 30_000)]);
  await expect(d.getByText(/^Só liga os boletos às parcelas que já existem\./)).toBeVisible();
  await d.getByRole("button", { name: `Vincular 2 boletos à NF ${String(NOTES.staged.number)}`, exact: true }).click();
  await expect(d.getByText(/^2 boletos vinculados/)).toBeVisible();
  await done(admin);
  await expect(s.getByText("Uma compra, 3 parcelas · 3 com boleto")).toBeVisible();
  expect((await obligation("staged")).parcels.map((p) => p.title.id)).toEqual(planned.map((p) => p.title.id));

  // Troca com juros explicados, retirada e volta atrás.
  await s.getByRole("button", { name: /^Trocar o boleto\s*da parcela 1$/ }).click();
  const renewed = line(day(33), 30_500);
  codes.push(renewed);
  await d.getByLabel("Linha digitável do boleto novo").fill(renewed);
  await expect(d.getByText(/Diferença para a parcela/)).toContainText(brl("5.00"));
  await d.getByLabel("Juros", { exact: true }).fill("5,00");
  await d.getByLabel("Juros", { exact: true }).press("Tab");
  await expect(d.getByText("O boleto novo fecha com a parcela.")).toBeVisible();
  await d.getByLabel("Motivo", { exact: true }).fill("Boleto vencido, segunda via do banco");
  await d.getByRole("button", { name: "Trocar o boleto", exact: true }).click();
  await expect(s.getByText("Boleto trocado. O anterior ficou no histórico.")).toBeVisible();
  await s.getByRole("button", { name: /^Tirar o boleto\s*da parcela 3$/ }).click();
  await d.getByLabel("Motivo", { exact: true }).fill("Era de outra compra");
  await d.getByRole("button", { name: "Tirar o boleto", exact: true }).click();
  await expect(s.getByText(/Boleto tirado da conta/)).toBeVisible();
  let now = await obligation("staged");
  expect(now.summary).toMatchObject({ amount: "900.00", openAmount: "900.00", parcels: 3, parcelsWithBoleto: 2 });
  await s.getByText("Mudanças nas parcelas e nos boletos").click();
  await s.getByRole("button", { name: "Desfazer esta mudança" }).click();
  await d.getByLabel("Motivo", { exact: true }).fill("Tirado por engano");
  await d.getByRole("button", { name: "Desfazer", exact: true }).click();
  await expect(s.getByText("Mudança desfeita.")).toBeVisible();
  now = await obligation("staged");
  expect(now.summary).toMatchObject({ amount: "900.00", openAmount: "900.00", parcels: 3, parcelsWithBoleto: 3 });
  expect(await position()).toEqual(before);
  await evidence(admin, "07-parcelas-e-historico");
});

test("arquivo com boletos de duas notas: cada um vai para a sua, e o sem nota fica guardado", async () => {
  test.setTimeout(120_000);
  const before = await position();
  const file = contractPdf([
    boletoPage({ note: NOTES.mixedA.number, dueOn: day(15), cents: 51_000 }),
    boletoPage({ note: NOTES.mixedB.number, dueOn: day(16), cents: 72_000 }),
    // De um valor que não cabe em nenhuma nota deste fornecedor.
    boletoPage({ note: FIRST + 900, dueOn: day(17), cents: 9_999_900 }),
  ]);
  await open(admin, "/pagar", "Contas a pagar");
  const d = await readDocument(admin, "varias-notas.pdf", file);
  await expect(d.getByText("Nota localizada")).toHaveCount(2);
  await saved(d);
  await expect(d.getByRole("heading", { name: /Nenhuma conta encontrada/ })).toBeVisible();
  await evidence(admin, "08-duas-notas-no-arquivo");
  await d.getByRole("button", { name: "Vincular 2 boletos às 2 notas", exact: true }).click();
  await expect(d.getByText("1 boleto vinculado", { exact: false })).toHaveCount(2);
  await expect(d.getByText("Um boleto continua nesta conferência, sem nota confirmada.")).toBeVisible();
  await d.getByRole("button", { name: "Continuar a conferência" }).click();
  await d.getByRole("button", { name: "Salvar para conferir" }).click();
  for (const [name, dueOn] of [
    ["mixedA", day(15)],
    ["mixedB", day(16)],
  ] as const)
    expect((await obligation(name)).summary).toMatchObject({
      amount: NOTES[name].total,
      openAmount: NOTES[name].total,
      parcels: 1,
      parcelsWithBoleto: 1,
      firstDueOn: dueOn,
    });
  expect(await position()).toEqual(before);
  await expect(admin.getByText("Conferências de boletos para continuar")).toBeVisible();
});

test("duas abas com a mesma conferência: o segundo clique mostra o que já foi feito, sem repetir", async () => {
  test.setTimeout(120_000);
  const before = await position();
  const first = await linkFrom(admin, "tabs");
  await typeCodes(first, [line(day(40), 32_000), line(day(70), 32_000)]);
  const other = await adminContext.newPage();
  const s = await openAccount(other, "tabs");
  await s.getByRole("button", { name: "Continuar" }).click();
  const second = other.getByRole("dialog");
  const label = `Vincular 2 boletos à NF ${String(NOTES.tabs.number)}`;
  await expect(second.getByRole("button", { name: label, exact: true })).toBeEnabled();
  await Promise.all([
    first.getByRole("button", { name: label, exact: true }).click(),
    second.getByRole("button", { name: label, exact: true }).click(),
  ]);
  await expect(first.getByText(/^2 boletos vinculados/)).toBeVisible();
  await expect(second.getByText(/^2 boletos vinculados/)).toBeVisible();
  await other.close();
  await done(admin);
  const after = await obligation("tabs");
  expect(after.summary).toMatchObject({ amount: "640.00", openAmount: "640.00", parcels: 2, parcelsWithBoleto: 2 });
  expect(after.operations).toHaveLength(1);
  expect(await position()).toEqual(before);
});

test("no fim: o total das notas é o mesmo do começo, e nenhum código passou pela URL", async () => {
  const total = Object.values(NOTES).reduce((sum, n) => sum + moneyToCents(n.total), 0n);
  let now = 0n;
  for (const name of Object.keys(NOTES) as NoteName[]) now += moneyToCents((await obligation(name)).summary.amount);
  expect(centsToMoney(now)).toBe(centsToMoney(total));
  for (const code of codes) {
    const digits = code.replace(/\D/g, "");
    expect(urls.some((u) => u.replace(/\D/g, "").includes(digits))).toBe(false);
  }
  expect(urls.some((u) => u.includes(supplier.cnpj))).toBe(false);
});
