// ADR-0074 (T-0111): a sala de vacinação por atendimento com a API e o banco de verdade, sobre a rede do bootstrap --demo.
// Só dados sintéticos. Três pessoas na mesma unidade: a recepção registra a chegada, duas aplicadoras disputam o início, uma
// aplica a primeira vacina (e a resposta se perde) e a outra assume e termina. No fim, prova que saíram duas doses do
// estoque e uma do pacote, que nada foi cobrado de novo, que a Visão geral soma o mesmo e que as duas telas anteriores leem
// tudo o que foi gravado na nova.
import { randomInt, randomUUID } from "node:crypto";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(
  process.env.VACCINATION_CENTER_UNITS !== "*" || process.env.VACCINATION_ROOM_REDESIGN_UNITS !== "*",
  "Ative a Central e a sala por atendimento nas unidades da rede de teste.",
);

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
function gtinFicticio() {
  const values = [7, 8, 9, ...digits(9)];
  const sum = [...values].reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return [...values, (10 - (sum % 10)) % 10].join("");
}
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const TAG = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
const PERSON = `Lia Exemplo ${TAG}`;
const CPF = cpfFicticio();
const urls: string[] = [];
const evidence = async (page: Page, name: string) => {
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({ path: join(process.env.CCA_EVIDENCE, `real-${name}.png`), animations: "disabled" });
};

async function context(browser: { newContext: (options: object) => Promise<BrowserContext> }, ip: string) {
  const ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Maceio",
    reducedMotion: "reduce",
    viewport: { width: 1366, height: 768 },
    extraHTTPHeaders: { "X-Forwarded-For": ip },
  });
  ctx.setDefaultTimeout(15_000);
  ctx.on("request", (r) => urls.push(decodeURIComponent(r.url())));
  return ctx;
}
/** O primeiro acesso de quem acabou de ser cadastrado: senha nova e, se o papel pedir, o autenticador. */
async function firstAccess(page: Page, email: string, temporary: string) {
  const password = `Senha do teste ${randomUUID()}`;
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(temporary);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/nova-senha$/);
  await page.getByLabel("Nova senha", { exact: true }).fill(password);
  await page.getByLabel("Confirme a nova senha").fill(password);
  await page.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(page).toHaveURL(/\/(dashboard|login\/mfa\/cadastro)$/);
  if (!page.url().endsWith("/login/mfa/cadastro")) return;
  const secret = (await page.locator("code").first().textContent())?.trim() ?? "";
  await page.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
  await page.getByLabel("Código do autenticador").fill(totpAtStep(secret, totpStep()));
  await page.getByRole("button", { name: "Ativar autenticador" }).click();
  await page.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}
const panelOf = (page: Page) => page.getByRole("dialog", { name: PERSON, exact: true });
async function begin(page: Page) {
  await panelOf(page)
    .getByRole("checkbox", { name: /Confirmei o nome e o nascimento/ })
    .check();
  await panelOf(page).getByRole("button", { name: "Iniciar atendimento" }).click();
}
async function conference(page: Page, lot: string) {
  const p = panelOf(page);
  await p.getByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }).check();
  for (const radio of await p.getByRole("radio", { name: "Não" }).all()) await radio.check();
  await p.getByRole("button", { name: "Continuar", exact: true }).click();
  // O lote que vence antes vem primeiro e já escolhido.
  await expect(p.getByRole("radio", { name: new RegExp(lot) })).toBeChecked();
  await p.getByRole("checkbox", { name: new RegExp(`Conferi no frasco: lote ${lot}`) }).check();
  await p.getByRole("button", { name: "Continuar", exact: true }).click();
  await p.getByLabel("Local da aplicação").selectOption("left_deltoid");
  await p.getByRole("button", { name: "Continuar", exact: true }).click();
  await p.getByRole("checkbox", { name: /A dose já foi administrada/ }).check();
}

test("da chegada à última dose: três pessoas na sala, um atendimento e duas aplicações", async ({ browser }) => {
  test.setTimeout(300_000);
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);

  // --- A administração entra e prepara a clínica fictícia pela API.
  const adminCtx = await context(browser, "192.0.2.220");
  const admin = await adminCtx.newPage();
  const state = readAdminState();
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test");
  await admin.getByLabel("Senha", { exact: true }).fill(state.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  const step = reserveAdminTotpStep();
  while (step > totpStep() + 1) await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
  await admin.getByLabel("Código do autenticador").fill(totpAtStep(state.secret, step));
  await expect(admin).toHaveURL(/\/dashboard$/);

  const headers: Record<string, string> = { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN };
  async function api<T>(path: string, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const result = await adminCtx.request.fetch("/api/v1" + path, {
      method,
      headers: { ...headers, ...(body && { "Idempotency-Key": randomUUID() }) },
      ...(body && { data: body }),
    });
    const code = result.ok() ? "" : ((await result.json()) as { code?: string }).code;
    expect(result.ok(), `${method} ${path} · HTTP ${String(result.status())} ${code ?? ""}`).toBe(true);
    return result.json() as Promise<T>;
  }
  const me = await api<C.SessionContext>("/me");
  const unitId = me.activeUnitId;
  headers["X-Unit-Id"] = unitId;
  const unit = me.units.find((u) => u.id === unitId)!;

  const schedule = await api<C.UnitSchedule>(`/appointment-schedules/${unitId}`);
  await api(
    `/appointment-schedules/${unitId}`,
    {
      version: schedule.version,
      slotMinutes: 5,
      capacityPerSlot: 1,
      minNoticeMinutes: 0,
      maxAdvanceDays: 365,
      hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: "00:00", end: "23:55" })),
    } satisfies C.UnitScheduleUpdateRequest,
    "PUT",
  );
  const zone = unit.timezone;
  const supplierCnpj = cnpjFicticio();
  const supplier = await api<{ id: string }>("/suppliers", {
    cnpj: supplierCnpj,
    corporateName: `Distribuidora ${TAG} Ltda`,
  });
  /** Uma vacina com dois lotes: o que vence antes tem de sair primeiro. */
  async function stocked(name: string) {
    const vaccine = await api<C.Vaccine>("/vaccines", { name, route: "intramuscular", cardGroup: "hepatitis_b" });
    const product = await api<{ id: string }>("/vaccine-products", {
      vaccineId: vaccine.id,
      manufacturer: "Fabricante Sintético",
      tradeName: `Produto ${name}`,
      anvisaRegistration: digits(13).join("").replace(/^0/, "1"),
      gtin: gtinFicticio(),
      dosesPerVial: 1,
      vialsPerPack: 10,
    });
    const issued = day(-1);
    const number = randomInt(1, 999_999);
    const first43 = `27${issued.slice(2, 4)}${issued.slice(5, 7)}${supplierCnpj}55001${String(number).padStart(9, "0")}112345678`;
    const key = name.slice(0, 1);
    await api("/stock/receipts", {
      unitId,
      supplierId: supplier.id,
      invoice: {
        accessKey: first43 + String(C.nfeAccessKeyCheckDigit(first43)),
        number,
        series: 1,
        issuedOn: issued,
        issuerCnpj: supplierCnpj,
        recipientCnpj: unit.legalEntityCnpj,
        total: "500.00",
      },
      arrivalTemperatureC: 5,
      withoutOrderReason: "Semente do teste",
      ...(unit.legalEntityCnpj.slice(8, 12) !== "0001" ? { branchReason: "Semente do teste" } : {}),
      items: [
        {
          productId: product.id,
          commercialUnit: "dose",
          quantity: 10,
          costs: { product: "500.00" },
          lots: [
            { lotNumber: `${key}2${TAG}`, expiresOn: day(400), doses: 5 },
            { lotNumber: `${key}1${TAG}`, expiresOn: day(90), doses: 5 },
          ],
        },
      ],
    });
    return { id: vaccine.id, name, lot: `${key}1${TAG}` };
  }
  const packed = await stocked(`Pacote Vacina ${TAG}`);
  const single = await stocked(`Avulsa Vacina ${TAG}`);
  const patient = await api<C.Patient>("/patients", {
    fullName: PERSON,
    birthDate: "1988-07-21",
    sex: "female",
    cpf: CPF,
    motherUndeclared: true,
    phones: [{ number: "829" + String(randomInt(10000000, 99999999)) }],
    isPatient: true,
  });
  const pack = await api<C.VaccinePackage>("/vaccine-packages", {
    name: `Pacote da Sala ${TAG}`,
    items: [{ vaccineId: packed.id, doses: 3, intervalDays: 30 }],
  });
  await api("/sale-prices", { itemKind: "package", itemId: pack.id, unitId: null, price: "300.00" });
  for (const v of [packed, single])
    await api("/sale-prices", { itemKind: "vaccine", itemId: v.id, unitId, price: "120.00" });
  const term = await api<C.PackageTerm>("/package-terms", { body: "Termo sintético do teste da sala." });
  await api(`/package-terms/${term.id}/publish`, {});
  // Quem repete o teste no mesmo banco já tem o caixa aberto.
  if (!(await api<C.CashSessionCurrent>(`/cash/sessions/current?unitId=${unitId}`)).session) {
    const register = await api<{ id: string }>("/finance/accounts", {
      kind: "cash_register",
      name: `Caixa Sala ${TAG}`,
      unitId,
    });
    await api("/cash/sessions", { unitId, registerId: register.id, countedAmount: "0.00" });
  }
  async function sell(item: object, amount: string) {
    const draft = await api<C.Sale>("/sales", {
      unitId,
      payerPersonId: patient.id,
      items: [{ beneficiaryPersonId: patient.id, quantity: 1, ...item }],
    });
    const sale = await api<C.Sale>(`/sales/${draft.id}/confirm`, { version: draft.version });
    await api(`/sales/${sale.id}/payments`, { method: "cash", amount, tendered: amount });
    return sale;
  }
  const sales = [
    await sell({ itemKind: "package", itemId: pack.id }, "300.00"),
    await sell({ itemKind: "vaccine", itemId: single.id, intent: "scheduled" }, "120.00"),
  ];
  const rights = async (sale: C.Sale) =>
    (await api<C.DoseEntitlementPage>(`/dose-entitlements?unitId=${unitId}&saleId=${sale.id}`)).items.sort(
      (a, b) => a.doseIndex - b.doseIndex,
    );
  const available = async (vaccineId: string) =>
    (await api<{ items: { vaccineId: string; available: number }[] }>(`/stock/summary?unitId=${unitId}`)).items.find(
      (i) => i.vaccineId === vaccineId,
    )!.available;
  const packDoses = await rights(sales[0]!);
  const singleDose = (await rights(sales[1]!))[0]!;
  expect(packDoses.map((d) => d.status)).toEqual(["pending", "pending", "pending"]);
  const stock = { packed: await available(packed.id), single: await available(single.id) };
  const today = C.localDateTimeOf(new Date(), zone).date;
  const { slots } = await api<C.AppointmentAvailability>(`/appointments/availability?unitId=${unitId}&date=${today}`);
  const visit = await api<{ id: string }>("/appointments", {
    unitId,
    patientId: patient.id,
    startsAt: slots.find((s) => s.bookable && s.available > 0)!.startsAt,
    items: [{ entitlementId: packDoses[0]!.id }, { entitlementId: singleDose.id }],
  });
  // Marcar reserva as duas doses: elas já saem do disponível aqui, e aplicar não pode descontar de novo.
  expect({ packed: await available(packed.id), single: await available(single.id) }).toEqual({
    packed: stock.packed - 1,
    single: stock.single - 1,
  });

  // --- A recepção e duas aplicadoras, cada uma com o seu papel do sistema.
  const roles = await api<C.RoleList>("/roles");
  async function hire(name: string, role: string, ip: string, registry?: string) {
    const email = `${name.split(" ")[0]!.toLowerCase()}.${TAG.toLowerCase()}@rede-demo.test`;
    const created = await api<C.CreateUserResponse>("/users", {
      name,
      email,
      memberships: [{ roleId: roles.items.find((r) => r.name === role)!.id, unitId }],
    });
    if (registry)
      await api(
        `/users/${created.user.id}/professional-registry`,
        { registry: { council: "COREN", number: registry, uf: "AL" } },
        "PUT",
      );
    const ctx = await context(browser, ip);
    const page = await ctx.newPage();
    await firstAccess(page, email, created.credentials.temporaryPassword);
    return { name, ctx, page };
  }
  const desk = await hire(`Recepcionista Exemplo ${TAG}`, "Recepção", "192.0.2.221");
  const nurses = [
    await hire(`Aplicadora Exemplo ${TAG}`, "Aplicador (enfermagem)", "192.0.2.222", "123456"),
    await hire(`Enfermeira Exemplo ${TAG}`, "Aplicador (enfermagem)", "192.0.2.223", "654321"),
  ];

  // --- A chegada, em duas abas da recepção: um atendimento só.
  const deskTab = await desk.ctx.newPage();
  const arrive = (page: Page) => page.getByRole("button", { name: `Registrar chegada: ${PERSON}` });
  for (const page of [desk.page, deskTab]) {
    await page.goto("/aplicacoes?etapa=chegar");
    await page.getByRole("searchbox", { name: "Buscar na sala" }).fill(PERSON);
    await expect(arrive(page)).toBeVisible();
  }
  await Promise.all([arrive(desk.page).click(), arrive(deskTab).click()]);
  await expect(arrive(desk.page)).toHaveCount(0);
  await expect(arrive(deskTab)).toHaveCount(0);
  await desk.page.goto("/aplicacoes");
  await desk.page.getByRole("searchbox", { name: "Buscar na sala" }).fill(PERSON);
  const line = desk.page.getByRole("table", { name: "Na fila" }).getByRole("row").filter({ hasText: PERSON });
  await expect(line).toHaveCount(1);
  await expect(line).toContainText("+1 dose");
  await evidence(desk.page, "recepcao");
  // Quem recebe vê a fila, mas não inicia nem confere.
  await expect(desk.page.getByRole("button", { name: `Conferir: ${PERSON}` })).toHaveCount(0);
  await expect(desk.page.getByRole("button", { name: "Ver próximo" })).toHaveCount(0);

  // --- As duas iniciam ao mesmo tempo: uma assume, a outra é avisada.
  for (const { page } of nurses) {
    await page.goto("/aplicacoes");
    await page.getByRole("searchbox", { name: "Buscar na sala" }).fill(PERSON);
    await page.getByRole("button", { name: `Conferir: ${PERSON}` }).click();
    await expect(panelOf(page)).toContainText("Nascimento 21/07/1988");
  }
  expect(
    (await new AxeBuilder({ page: nurses[0]!.page }).withTags(["wcag2a", "wcag2aa", "wcag22aa"]).analyze()).violations,
  ).toEqual([]);
  await evidence(nurses[0]!.page, "identidade");
  await Promise.all(nurses.map(({ page }) => begin(page)));
  const taken = (page: Page) => panelOf(page).getByText(/está com este atendimento/);
  await expect(async () => {
    expect((await Promise.all(nurses.map(({ page }) => taken(page).count()))).sort()).toEqual([0, 1]);
  }).toPass({ timeout: 15_000 });
  const first = (await taken(nurses[0]!.page).count()) ? nurses[1]! : nurses[0]!;
  const second = first === nurses[0] ? nurses[1]! : nurses[0]!;
  await expect(taken(second.page)).toContainText(first.name);
  await expect(panelOf(second.page).getByRole("button", { name: /^Conferir/ })).toHaveCount(0);
  await evidence(second.page, "outra-pessoa");
  await expect(panelOf(first.page).getByText("Falta conferir 2 doses")).toBeVisible();

  // --- A primeira aplica a avulsa. O sistema grava, e a resposta se perde: nada é repetido às cegas.
  let posts = 0;
  await first.page.route(/\/api\/v1\/applications$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts++;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort("connectionreset");
  });
  await panelOf(first.page)
    .getByRole("button", { name: new RegExp(`^Conferir ${single.name}`) })
    .click();
  await conference(first.page, single.lot);
  await evidence(first.page, "confirmar");
  await panelOf(first.page).getByRole("button", { name: "Confirmar aplicação" }).click();
  await expect(panelOf(first.page).getByText(`uma dose saiu do lote ${single.lot}`, { exact: false })).toBeVisible();
  await expect(panelOf(first.page).getByText("Falta 1 dose deste atendimento.")).toBeVisible();
  await evidence(first.page, "primeira-dose");
  expect(posts).toBe(1);
  expect((await rights(sales[1]!)).map((d) => d.status)).toEqual(["applied"]);
  expect((await rights(sales[0]!)).map((d) => d.status)).toEqual(["reserved", "pending", "pending"]);
  expect(await available(single.id)).toBe(stock.single - 1);

  // --- A segunda assume, com o motivo, e termina o atendimento.
  await panelOf(second.page).getByRole("button", { name: "Assumir atendimento" }).click();
  await panelOf(second.page).getByLabel("Motivo da troca").selectOption({ label: "Troca de turno" });
  await panelOf(second.page).getByRole("button", { name: "Confirmar a troca" }).click();
  await expect(panelOf(second.page).getByText("Quem já atendeu")).toBeVisible();
  await panelOf(second.page)
    .getByRole("button", { name: new RegExp(`^Conferir ${packed.name}`) })
    .click();
  await conference(second.page, packed.lot);
  await panelOf(second.page).getByRole("button", { name: "Confirmar aplicação" }).dblclick();
  await expect(panelOf(second.page).getByText(`uma dose saiu do lote ${packed.lot}`, { exact: false })).toBeVisible();
  await expect(panelOf(second.page).getByText(/Ele está concluído/)).toBeVisible();
  await evidence(second.page, "concluido");
  await panelOf(second.page).getByRole("button", { name: "Voltar à fila" }).click();
  expect((await rights(sales[0]!)).map((d) => d.status)).toEqual(["applied", "pending", "pending"]);
  expect({ packed: await available(packed.id), single: await available(single.id) }).toEqual({
    packed: stock.packed - 1,
    single: stock.single - 1,
  });
  // A agenda conta a mesma história: o mesmo horário, concluído.
  expect((await api<C.AppointmentDetail>(`/appointments/${visit.id}`)).status).toBe("completed");

  // --- A Visão geral soma o mesmo, e o faturamento é o da receita reconhecida na aplicação.
  await admin.goto("/aplicacoes?aba=visao&periodo=hoje");
  await admin.getByRole("combobox", { name: "Vacina" }).selectOption({ label: single.name });
  const period = admin.getByRole("region", { name: "No período" });
  await expect(period.getByRole("button", { name: /Aplicadas no período/ })).toContainText("1");
  await expect(period.getByRole("button", { name: /Faturamento das doses aplicadas/ })).toContainText("120,00");
  await admin.getByRole("combobox", { name: "Vacina" }).selectOption({ label: packed.name });
  await expect(period.getByRole("button", { name: /Faturamento das doses aplicadas/ })).toContainText("100,00");
  const { provider } = await api<C.OfficialRecordSummary>(`/official-records/summary?unitId=${unitId}`);
  if (provider === "disabled")
    await expect(admin.getByRole("region", { name: "Agora" })).toContainText("Envio desligado");
  await evidence(admin, "visao-geral");

  // --- Nada foi cobrado de novo.
  for (const [i, total] of ["300.00", "120.00"].entries()) {
    const sale = await api<C.Sale>(`/sales/${sales[i]!.id}`);
    expect(sale).toMatchObject({ total, paidTotal: total, openBalance: "0.00", paymentStatus: "paid" });
    expect(sale.payments).toHaveLength(1);
  }

  // --- A volta: a Central anterior e a tela Aplicações leem tudo o que a sala gravou, e a sala nova volta igual.
  const { page } = second;
  await page.getByRole("button", { name: "Usar a Central anterior" }).click();
  await expect(page.getByRole("region", { name: "Indicadores" })).toBeVisible();
  await page.goto("/aplicacoes?aba=historico&periodo=hoje");
  await page.getByLabel("Buscar no histórico").fill(PERSON);
  await expect(page.getByRole("button", { name: /^Ver registro: / })).toHaveCount(2);
  await evidence(page, "central-anterior");
  await page.goto("/aplicacoes");
  await page.getByLabel("Buscar na fila").fill(PERSON);
  await expect(page.getByRole("table", { name: "Fila de doses" }).getByRole("row")).toHaveCount(3);
  await page.getByRole("button", { name: "Usar a tela anterior de Aplicações" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Aplicações" })).toBeVisible();
  await expect(page.getByRole("button", { name: `Aplicar ${packed.name} em ${PERSON}` }).first()).toBeVisible();

  for (const url of urls)
    for (const secret of [PERSON, encodeURIComponent(PERSON), "Lia Exemplo", CPF, C.formatCpf(CPF)])
      expect(url.includes(secret), "dado pessoal em endereço").toBe(false);
  for (const ctx of [adminCtx, desk.ctx, ...nurses.map((n) => n.ctx)]) await ctx.close();
});
