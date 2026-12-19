// E2E de ponta a ponta do M10 (ADR-0024 e decisões M10-1 a M10-3) contra a API REAL (só com E2E_FULLSTACK=1; ver
// README, "Testes E2E"). Projeto `fullstack-multiunit`: roda depois do fluxo-real.spec.ts e continua com a conta do
// administrador do `bootstrap --demo` (support/fullstack-state.ts). MCZ-01 e REC-01 são do mesmo CNPJ. Dados
// fictícios, com CNPJ, GTIN, CPF e lote sorteados a cada execução.
//
// Fluxo (testes em série, sobre os mesmos navegadores):
// 1. O administrador prepara pela API: estoque na MCZ, o preço, o caixa da REC, a pessoa que paga, uma venda
//    confirmada na MCZ e três pessoas sem MFA (Aplicador da MCZ, Aplicador da REC e Caixa da REC).
// 2. Envio pela tela: o Aplicador da MCZ manda 3 doses para a REC com a caixa a 5 °C.
// 3. Recebimento cego: o Aplicador da REC conta 2 sem ver o enviado; o administrador (outra pessoa) resolve a
//    diferença como "encontrada no destino". Os saldos fecham no razão.
// 4. O Caixa da REC acha a venda da MCZ pelo número e pela pessoa e recebe o saldo na própria sessão.
// 5. (contratos 0.37.0) A dose vendida na MCZ é agendada na REC; com a chegada, o Aplicador da REC segue o link
//    "Aplicar" da agenda e registra a aplicação pela tela (antes, a fila dizia que a dose não estava em aberto).
// Em cada tela nova: axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
import { randomInt, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type CreateUserResponse,
  type DoseEntitlementPage,
  isValidCnpj,
  isValidCpf,
  nfeAccessKeyCheckDigit,
  type RoleList,
  type Sale,
  type SessionContext,
  type StockBalancePage,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IPs de documentação (RFC 5737), diferentes dos outros specs de ponta a ponta.
const IP = { admin: "192.0.2.80", aplMcz: "192.0.2.81", aplRec: "192.0.2.82", cashier: "192.0.2.83" } as const;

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
function fictitiousGtin(): string {
  const base = [7, 8, 9, ...Array.from({ length: 9 }, () => randomInt(10))];
  const sum = base.reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 1 : 3), 0);
  return [...base, (10 - (sum % 10)) % 10].join("");
}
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
  vaccine: `Vacina Multiunidade ${tag}`,
  product: `Apresentação Multiunidade ${tag}`,
  supplier: `Distribuidora Multiunidade ${tag}`,
  supplierCnpj: fictitiousCnpj(),
  gtin: fictitiousGtin(),
  lot: `MU${tag}1`,
  register: `Caixa Multiunidade ${tag}`,
  payer: `Pagadora Multiunidade ${tag}`,
  aplMcz: { name: `Aplicador MCZ ${tag}`, email: `aplicador.mcz.${tag.toLowerCase()}@rede-demo.test` },
  aplRec: { name: `Aplicador REC ${tag}`, email: `aplicador.rec.${tag.toLowerCase()}@rede-demo.test` },
  cashier: { name: `Caixa REC ${tag}`, email: `caixa.rec.${tag.toLowerCase()}@rede-demo.test` },
};
const PASSWORD = `Senha multiunidade ${randomUUID()}`;

let account: FullstackAdminState;
const ctx: Partial<Record<keyof typeof IP, BrowserContext>> = {};
const page: Partial<Record<keyof typeof IP, Page>> = {};
let mcz = "";
let rec = "";
let recName = "";
let recTimezone = "America/Recife";
let saleId = "";
let saleNumber = 0;
let transferUrl = "";
let payerId = "";
let aplRecUserId = "";

async function newBrowser(browser: Browser, forwardedFor: string) {
  return browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    reducedMotion: "reduce",
    extraHTTPHeaders: { "X-Forwarded-For": forwardedFor },
  });
}

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  for (const who of Object.keys(IP) as (keyof typeof IP)[]) {
    ctx[who] = await newBrowser(browser, IP[who]);
    page[who] = await ctx[who]!.newPage();
  }
});
test.afterAll(async () => {
  for (const c of Object.values(ctx)) await c?.close();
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

/** Chamada direta à API pela origem do web (cookies da sessão do contexto + anti-CSRF), na unidade indicada. */
function api(c: BrowserContext, unitId: string) {
  const headers = (extra: Record<string, string> = {}) => ({
    [CSRF_HEADER]: CSRF_HEADER_VALUE,
    Origin: WEB_ORIGIN,
    ...(unitId ? { "X-Unit-Id": unitId } : {}),
    ...extra,
  });
  return {
    get: async <T>(path: string): Promise<T> => {
      const res = await c.request.get(`/api/v1${path}`, { headers: headers() });
      expect(res.status(), `GET ${path}`).toBe(200);
      return (await res.json()) as T;
    },
    create: async <T>(path: string, body: object): Promise<T> => {
      const res = await c.request.post(`/api/v1${path}`, {
        headers: headers({ "Idempotency-Key": randomUUID() }),
        data: body,
      });
      expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(201);
      return (await res.json()) as T;
    },
    post: async <T>(path: string, body: object): Promise<T> => {
      const res = await c.request.post(`/api/v1${path}`, {
        headers: headers({ "Idempotency-Key": randomUUID() }),
        data: body,
      });
      expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
    put: async <T>(path: string, body: object): Promise<T> => {
      const res = await c.request.put(`/api/v1${path}`, { headers: headers(), data: body });
      expect(res.status(), `PUT ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
  };
}

const settled = async (p: Page) => {
  await expect(p.getByText(/Carregando/)).toHaveCount(0);
};
async function confirm(p: Page, label: string, scope: Page | Locator = p.getByRole("dialog")) {
  await expect(scope.getByRole("button", { name: label, exact: true })).toBeVisible();
  const check = scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  if (await check.count()) await check.check();
  await scope.getByRole("button", { name: label, exact: true }).click();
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

/** Primeiro acesso de um papel sem permissão sensível: só a troca da senha provisória. */
async function firstAccess(p: Page, email: string, temporaryPassword: string) {
  await p.goto("/login");
  await p.getByLabel("E-mail", { exact: true }).fill(email);
  await p.getByLabel("Senha", { exact: true }).fill(temporaryPassword);
  await p.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(p).toHaveURL(/\/login\/nova-senha$/);
  await p.getByLabel("Nova senha", { exact: true }).fill(PASSWORD);
  await p.getByLabel("Confirme a nova senha").fill(PASSWORD);
  await p.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(p).toHaveURL(/\/dashboard$/);
}

async function lotOnHand(unitId: string): Promise<number> {
  const balances = await api(ctx.admin!, unitId).get<StockBalancePage>(
    `/stock/balances?unitId=${unitId}&includeEmpty=true`,
  );
  return balances.items.find((b) => b.lot.lotNumber === data.lot)?.onHand ?? 0;
}

test("o administrador prepara o estoque da MCZ, o caixa da REC, uma venda da MCZ e três pessoas sem MFA", async () => {
  test.setTimeout(180_000);
  const admin = page.admin!;
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  const me = await api(ctx.admin!, "").get<SessionContext>("/me");
  const unit = (code: string) => me.units.find((u) => u.code === code)!;
  mcz = unit("MCZ-01").id;
  rec = unit("REC-01").id;
  recName = unit("REC-01").name;
  recTimezone = unit("REC-01").timezone;
  const a = api(ctx.admin!, mcz);

  const vaccine = await a.create<{ id: string }>("/vaccines", { name: data.vaccine, route: "intramuscular" });
  const product = await a.create<{ id: string }>("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: `Laboratório Multiunidade ${tag}`,
    tradeName: data.product,
    anvisaRegistration: "1234567890123",
    gtin: data.gtin,
    dosesPerVial: 1,
    vialsPerPack: 1,
    openVialHours: 6,
  });
  const supplier = await a.create<{ id: string }>("/suppliers", {
    cnpj: data.supplierCnpj,
    corporateName: data.supplier,
  });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const first43 = `27${yesterday.slice(2, 4)}${yesterday.slice(5, 7)}${data.supplierCnpj}55001${String(5432).padStart(9, "0")}187654321`;
  await a.create("/stock/receipts", {
    unitId: mcz,
    supplierId: supplier.id,
    invoice: {
      accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
      number: 5432,
      series: 1,
      issuedOn: yesterday,
      issuerCnpj: data.supplierCnpj,
      recipientCnpj: unit("MCZ-01").legalEntityCnpj,
      total: "100.00",
    },
    arrivalTemperatureC: 5,
    withoutOrderReason: "Estoque do E2E multiunidade",
    items: [
      {
        productId: product.id,
        commercialUnit: "dose",
        quantity: 10,
        costs: { product: "100.00" },
        lots: [{ lotNumber: data.lot, expiresOn: "2099-06-30", doses: 10 }],
      },
    ],
  });
  expect(await lotOnHand(mcz)).toBe(10);

  await a.create("/sale-prices", { itemKind: "vaccine", itemId: vaccine.id, unitId: null, price: "150.00" });
  await api(ctx.admin!, rec).create("/finance/accounts", { kind: "cash_register", name: data.register, unitId: rec });
  const payer = await a.create<{ id: string }>("/patients", {
    fullName: data.payer,
    birthDate: "1988-07-21",
    sex: "female",
    cpf: fictitiousCpf(),
    motherUndeclared: true,
    phones: [{ number: `829${String(randomInt(10_000_000, 99_999_999))}` }],
    isPatient: true,
  });
  const draft = await a.create<Sale>("/sales", {
    unitId: mcz,
    payerPersonId: payer.id,
    items: [
      { itemKind: "vaccine", itemId: vaccine.id, beneficiaryPersonId: payer.id, quantity: 1, intent: "scheduled" },
    ],
  });
  payerId = payer.id;
  const confirmed = await a.post<Sale>(`/sales/${draft.id}/confirm`, { version: draft.version });
  saleId = confirmed.id;
  saleNumber = confirmed.number!;

  const roles = await a.get<RoleList>("/roles");
  const roleOf = (name: string) => roles.items.find((r) => r.isSystem && r.name === name)!.id;
  const newUser = (who: { name: string; email: string }, role: string, unitId: string) =>
    a.create<CreateUserResponse>("/users", {
      name: who.name,
      email: who.email,
      memberships: [{ roleId: roleOf(role), unitId }],
    });
  const aplMcz = await newUser(data.aplMcz, "Aplicador (enfermagem)", mcz);
  const aplRec = await newUser(data.aplRec, "Aplicador (enfermagem)", rec);
  aplRecUserId = aplRec.user.id;
  const cashier = await newUser(data.cashier, "Caixa", rec);
  await firstAccess(page.aplMcz!, data.aplMcz.email, aplMcz.credentials.temporaryPassword);
  await firstAccess(page.aplRec!, data.aplRec.email, aplRec.credentials.temporaryPassword);
  await firstAccess(page.cashier!, data.cashier.email, cashier.credentials.temporaryPassword);
});

test("envio pela tela: o Aplicador da MCZ manda 3 doses para a REC com a caixa a 5 °C", async () => {
  test.setTimeout(180_000);
  const p = page.aplMcz!;
  await p.goto("/estoque/transferencias");
  await settled(p);
  await visual(p, "lista de transferências");
  await p.getByRole("link", { name: "Enviar vacinas e insumos" }).click();
  await expect(p).toHaveURL(/\/estoque\/transferencias\/enviar$/);
  await settled(p);
  await p.getByLabel("Destino", { exact: true }).selectOption({ label: recName });
  const lot = p.getByLabel("Lote 1", { exact: true });
  const option = await lot.locator("option", { hasText: data.lot }).getAttribute("value");
  await lot.selectOption(option!);
  await p.getByLabel("Doses do lote 1", { exact: true }).fill("3");
  await p.getByLabel("Temperatura da caixa na saída (°C)", { exact: true }).fill("5");
  // Mesmo CNPJ: a chave da NF-e não aparece.
  await expect(p.getByLabel("Chave da NF-e de transferência")).toHaveCount(0);
  await visual(p, "envio");
  await p.getByRole("button", { name: "Revisar envio", exact: true }).click();
  await expect(p.getByRole("dialog")).toContainText(recName);
  await confirm(p, "Confirmar envio");
  await expect(p).toHaveURL(/\/estoque\/transferencias\/[0-9a-f-]{36}$/);
  await expect(p.getByText("Em trânsito").first()).toBeVisible();
  transferUrl = new URL(p.url()).pathname;
  await visual(p, "detalhe em trânsito (origem)");
  expect(await lotOnHand(mcz)).toBe(7);
});

test("recebimento cego e a diferença resolvida por outra pessoa", async () => {
  test.setTimeout(360_000);
  const p = page.aplRec!;
  await p.goto(transferUrl);
  await settled(p);
  await expect(p.getByText("Em trânsito").first()).toBeVisible();
  // Conferência cega: nenhum número do que saiu.
  await expect(p.getByText(/Enviado:/)).toHaveCount(0);
  await visual(p, "detalhe cego (destino)");
  await p.getByRole("button", { name: "Receber vacinas", exact: true }).click();
  const dialog = p.getByRole("dialog");
  await dialog.getByLabel(`Contagem do lote ${data.lot}`, { exact: true }).fill("2");
  await dialog.getByLabel("Temperatura da caixa na chegada (°C)", { exact: true }).fill("5");
  await visual(p, "recebimento cego");
  await confirm(p, "Confirmar recebimento");
  await expect(p.getByText("Com diferença").first()).toBeVisible();
  expect(await lotOnHand(rec)).toBe(2);
  // Quem recebeu não resolve.
  await expect(p.getByRole("button", { name: "Resolver a diferença" })).toHaveCount(0);

  const admin = page.admin!;
  await admin.goto(transferUrl);
  await settled(admin);
  await admin.getByRole("button", { name: "Resolver a diferença", exact: true }).click();
  const resolve = admin.getByRole("dialog");
  await resolve
    .getByLabel(`Destino da diferença do lote ${data.lot}`, { exact: true })
    .selectOption({ label: "Encontrada no destino" });
  await resolve.getByLabel("Motivo", { exact: true }).fill("A dose estava no fundo da caixa");
  await visual(admin, "resolução da diferença");
  await confirm(admin, "Confirmar resolução");
  await expect(admin.getByText("Diferença resolvida").first()).toBeVisible();
  await visual(admin, "detalhe resolvido");
  expect(await lotOnHand(rec)).toBe(3);
  expect(await lotOnHand(mcz)).toBe(7);
});

test("o Caixa da REC acha a venda da MCZ pelo número e recebe o saldo na própria sessão", async () => {
  test.setTimeout(300_000);
  const p = page.cashier!;
  await p.goto("/caixa");
  await settled(p);
  await p.getByLabel("Caixa da unidade", { exact: true }).selectOption({ label: data.register });
  await p.getByLabel("Dinheiro contado na abertura", { exact: true }).fill("0,00");
  await confirm(p, "Confirmar abertura", p);
  await expect(p.getByText("Caixa aberto. Você já pode receber vendas.")).toBeVisible();

  await p.goto("/vendas");
  await settled(p);
  await p.getByRole("link", { name: "Receber venda de outra unidade" }).click();
  await expect(p).toHaveURL(/\/vendas\/outra-unidade$/);
  await settled(p);
  await visual(p, "busca da venda de outra unidade");
  await p.getByLabel("Buscar pessoa que paga por nome", { exact: true }).fill(data.payer);
  await expect(p.getByText("1 resultados encontrados.")).toBeVisible();
  await p.getByRole("combobox", { name: "Pessoa que paga", exact: true }).click();
  await p.getByRole("option", { name: data.payer, exact: true }).click();
  await p.getByLabel("Número da venda", { exact: true }).fill(String(saleNumber));
  await p.getByRole("button", { name: "Buscar venda", exact: true }).click();
  const found: Locator = p.getByRole("region", { name: `Venda ${saleNumber}` }).or(p.getByText(`Venda ${saleNumber}`));
  await expect(found.first()).toBeVisible();
  await expect(p.getByText("R$ 150,00").first()).toBeVisible();
  await visual(p, "venda de outra unidade achada");
  await p.getByRole("button", { name: `Receber venda ${saleNumber}`, exact: true }).click();
  await visual(p, "recebimento da venda de outra unidade");
  await confirm(p, "Confirmar recebimento", p);
  await expect(p.getByText("Venda quitada.")).toBeVisible();
  // O recibo abre sozinho depois do pagamento: é o nº 1 do caixa da REC, com o nome dela.
  const receipt = p.getByRole("dialog", { name: "Recibo para impressão" });
  await expect(receipt).toContainText("Recibo de pagamento nº 1");
  await expect(receipt).toContainText(recName);

  const sale = await api(ctx.admin!, mcz).get<Sale>(`/sales/${saleId}`);
  expect(sale.payments.map((x) => x.amount)).toEqual(["150.00"]);
});

test("a dose vendida na MCZ é agendada na REC e o Aplicador da REC a aplica pela agenda", async () => {
  test.setTimeout(300_000);
  const r = api(ctx.admin!, rec);
  // A grade da REC: todos os dias, das 00h às 23h55, de 5 em 5 minutos (o horário de hoje mais próximo).
  const schedule = await r.get<{ version: number }>(`/appointment-schedules/${rec}`);
  await r.put(`/appointment-schedules/${rec}`, {
    version: schedule.version,
    slotMinutes: 5,
    capacityPerSlot: 5,
    minNoticeMinutes: 0,
    maxAdvanceDays: 60,
    hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: "00:00", end: "23:55" })),
  });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: recTimezone }).format(new Date());
  const availability = await r.get<{ slots: { startsAt: string; bookable: boolean; available: number }[] }>(
    `/appointments/availability?unitId=${rec}&date=${today}`,
  );
  const slot = availability.slots.find((s) => s.bookable && s.available > 0);
  // A chegada só vale no dia do horário: sem horário livre hoje (perto da meia-noite da REC), o passo é pulado.
  test.skip(!slot, "Sem horário livre hoje na REC para agendar e registrar a chegada.");

  const dose = (
    await api(ctx.admin!, mcz).get<DoseEntitlementPage>(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`)
  ).items[0]!;
  expect(dose).toMatchObject({ soldUnitId: mcz, status: "pending" });
  const appointment = await r.create<{ id: string; version: number }>("/appointments", {
    unitId: rec,
    patientId: payerId,
    startsAt: slot!.startsAt,
    items: [{ entitlementId: dose.id }],
  });
  await r.post(`/appointments/${appointment.id}/check-in`, { version: appointment.version });
  await r.put(`/users/${aplRecUserId}/professional-registry`, {
    registry: { council: "COREN", number: "765432", uf: "PE" },
  });

  const p = page.aplRec!;
  // M07c (T-0074-r2): o "Aplicar" fica no painel do atendimento, aberto pela lista da agenda.
  await p.goto(`/agendamentos?visao=lista&data=${today}`);
  await settled(p);
  await p.getByRole("button", { name: new RegExp(`^Abrir ações · ${data.payer} · `) }).click();
  const panel = p.getByRole("dialog");
  await expect(panel.getByRole("heading", { name: data.payer })).toBeVisible();
  const apply = panel.getByRole("link", { name: `Aplicar · ${data.vaccine}` });
  await expect(apply).toBeVisible();
  await apply.click();
  await expect(p).toHaveURL(new RegExp(`/aplicacoes\\?entitlementId=${dose.id}$`));
  const flow = p.getByRole("dialog", { name: "Registrar aplicação" });
  await expect(flow.getByText(data.payer, { exact: true })).toBeVisible();
  await expect(flow.getByText(`${data.vaccine} · Venda nº ${saleNumber}`, { exact: true })).toBeVisible();
  await expect(p.getByText("Esta dose não está mais em aberto nesta unidade.")).toHaveCount(0);
  await visual(p, "aplicação da dose vendida em outra unidade");

  await flow.getByRole("button", { name: "Continuar" }).click();
  for (const radio of await flow.getByRole("radio", { name: "Não" }).all()) await radio.check();
  await flow.getByRole("button", { name: "Continuar" }).click();
  // O lote da REC (o que chegou pela transferência) já vem escolhido.
  await expect(flow.getByLabel("Lote", { exact: true }).locator("option:checked")).toContainText(data.lot);
  await flow.getByRole("checkbox", { name: /Conferi o lote/ }).check();
  await flow.getByRole("button", { name: "Continuar" }).click();
  await flow.getByLabel("Dose", { exact: true }).selectOption("D1");
  await flow.getByLabel("Local da aplicação", { exact: true }).selectOption("left_deltoid");
  await flow.getByRole("button", { name: "Continuar" }).click();
  const saved = p.waitForResponse(
    (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/api/v1/applications",
  );
  await flow.getByRole("button", { name: "Registrar aplicação" }).click();
  expect((await saved).status()).toBe(201);
  await expect(flow.getByText("Comprovante de aplicação")).toBeVisible();
  await expect(flow.getByText(new RegExp(`Lote ${data.lot}`)).first()).toBeVisible();

  // A venda continua da MCZ; a aplicação e a baixa do lote são da REC.
  const applied = (
    await api(ctx.admin!, mcz).get<DoseEntitlementPage>(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`)
  ).items[0]!;
  expect(applied).toMatchObject({ id: dose.id, soldUnitId: mcz, status: "applied", applicationUnitId: rec });
  expect(await lotOnHand(rec)).toBe(2);
  expect(await lotOnHand(mcz)).toBe(7);
});
