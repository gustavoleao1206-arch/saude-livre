// ADR-0068 (T-0105): a Central de Vacinação com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados
// sintéticos. Percorre o caminho inteiro: pacote vendido e pago → dose conferida e aplicada → comprovante → retorno
// agendado → reação. No fim, prova que saiu uma dose do estoque e uma do pacote, que nada foi cobrado de novo, que a tela
// anterior lê os mesmos registros e que nenhum nome nem CPF passou por endereço.
import { randomInt, randomUUID } from "node:crypto";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(process.env.VACCINATION_CENTER_UNITS !== "*", "Ative a Central de Vacinação nas unidades da rede de teste.");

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
const PERSON = `Joana Exemplo ${TAG}`;
const VACCINATOR = `Aplicadora Exemplo ${TAG}`;
const CPF = cpfFicticio();
const PASSWORD = `Senha da aplicadora ${randomUUID()}`;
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
    viewport: { width: 1440, height: 906 },
    extraHTTPHeaders: { "X-Forwarded-For": ip },
  });
  ctx.setDefaultTimeout(15_000);
  ctx.on("request", (r) => urls.push(decodeURIComponent(r.url())));
  await ctx.addInitScript(() => {
    window.print = () => {
      const w = window as unknown as { printed?: number };
      w.printed = (w.printed ?? 0) + 1;
    };
  });
  return ctx;
}

test("do pacote pago à reação: uma aplicação, uma baixa e um retorno agendado", async ({ browser }) => {
  test.setTimeout(240_000);
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);

  // --- A administração entra e prepara a clínica fictícia pela API.
  const adminCtx = await context(browser, "192.0.2.210");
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
  const vaccineName = `Imunizante Central ${TAG}`;
  const vaccine = await api<C.Vaccine>("/vaccines", {
    name: vaccineName,
    route: "intramuscular",
    cardGroup: "hepatitis_b",
  });
  const product = await api<{ id: string }>("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: "Fabricante Sintético",
    tradeName: `Produto ${TAG}`,
    anvisaRegistration: digits(13).join("").replace(/^0/, "1"),
    gtin: gtinFicticio(),
    dosesPerVial: 1,
    vialsPerPack: 10,
  });
  const cnpj = cnpjFicticio();
  const supplier = await api<{ id: string }>("/suppliers", { cnpj, corporateName: `Distribuidora ${TAG} Ltda` });
  const issued = day(-1);
  const number = randomInt(1, 999_999);
  const first43 = `27${issued.slice(2, 4)}${issued.slice(5, 7)}${cnpj}55001${String(number).padStart(9, "0")}112345678`;
  await api("/stock/receipts", {
    unitId,
    supplierId: supplier.id,
    invoice: {
      accessKey: first43 + String(C.nfeAccessKeyCheckDigit(first43)),
      number,
      series: 1,
      issuedOn: issued,
      issuerCnpj: cnpj,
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
          { lotNumber: `B${TAG}`, expiresOn: day(400), doses: 5 },
          { lotNumber: `A${TAG}`, expiresOn: day(90), doses: 5 },
        ],
      },
    ],
  });
  const person = (fullName: string, birthDate: string, cpf: string) =>
    api<C.Patient>("/patients", {
      fullName,
      birthDate,
      sex: "female",
      cpf,
      motherUndeclared: true,
      phones: [{ number: "829" + String(randomInt(10000000, 99999999)) }],
      isPatient: true,
    });
  const patient = await person(PERSON, "1988-07-21", CPF);
  const homonym = await person(PERSON, "1961-02-03", cpfFicticio());
  const pack = await api<C.VaccinePackage>("/vaccine-packages", {
    name: `Pacote Central ${TAG}`,
    items: [{ vaccineId: vaccine.id, doses: 3, intervalDays: 30 }],
  });
  await api("/sale-prices", { itemKind: "package", itemId: pack.id, unitId: null, price: "300.00" });
  await api("/sale-prices", { itemKind: "vaccine", itemId: vaccine.id, unitId, price: "120.00" });
  const term = await api<C.PackageTerm>("/package-terms", { body: "Termo sintético do teste da Central." });
  await api(`/package-terms/${term.id}/publish`, {});
  // Quem repete o teste no mesmo banco já tem o caixa aberto.
  if (!(await api<C.CashSessionCurrent>(`/cash/sessions/current?unitId=${unitId}`)).session) {
    const register = await api<{ id: string }>("/finance/accounts", {
      kind: "cash_register",
      name: `Caixa Central ${TAG}`,
      unitId,
    });
    await api("/cash/sessions", { unitId, registerId: register.id, countedAmount: "0.00" });
  }
  const sell = async (item: object, payerPersonId: string) => {
    const draft = await api<C.Sale>("/sales", { unitId, payerPersonId, items: [item] });
    return api<C.Sale>(`/sales/${draft.id}/confirm`, { version: draft.version });
  };
  const sale = await sell(
    { itemKind: "package", itemId: pack.id, beneficiaryPersonId: patient.id, quantity: 1 },
    patient.id,
  );
  await api(`/sales/${sale.id}/payments`, { method: "cash", amount: "300.00", tendered: "300.00" });
  await sell(
    { itemKind: "vaccine", itemId: vaccine.id, beneficiaryPersonId: homonym.id, quantity: 1, intent: "immediate" },
    homonym.id,
  );
  const rights = async () =>
    (await api<C.DoseEntitlementPage>(`/dose-entitlements?unitId=${unitId}&saleId=${sale.id}`)).items.sort(
      (a, b) => a.doseIndex - b.doseIndex,
    );
  const available = async () =>
    (await api<{ items: { vaccineId: string; available: number }[] }>(`/stock/summary?unitId=${unitId}`)).items.find(
      (i) => i.vaccineId === vaccine.id,
    )!.available;
  const doses = await rights();
  expect(doses.map((d) => d.status)).toEqual(["pending", "pending", "pending"]);
  const stockBefore = await available();

  // --- A Aplicadora: papel do sistema, na unidade, com o registro gravado por outra pessoa.
  const roles = await api<C.RoleList>("/roles");
  const email = `aplicadora.${TAG.toLowerCase()}@rede-demo.test`;
  const user = await api<C.CreateUserResponse>("/users", {
    name: VACCINATOR,
    email,
    memberships: [{ roleId: roles.items.find((r) => r.name === "Aplicador (enfermagem)")!.id, unitId }],
  });
  await api(
    `/users/${user.user.id}/professional-registry`,
    { registry: { council: "COREN", number: "123456", uf: "AL" } },
    "PUT",
  );
  const roomCtx = await context(browser, "192.0.2.211");
  const page = await roomCtx.newPage();
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(user.credentials.temporaryPassword);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/nova-senha$/);
  await page.getByLabel("Nova senha", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirme a nova senha").fill(PASSWORD);
  await page.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(page).toHaveURL(/\/(dashboard|login\/mfa\/cadastro)$/);
  if (page.url().endsWith("/login/mfa/cadastro")) {
    const secret = (await page.locator("code").first().textContent())?.trim() ?? "";
    await page.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
    await page.getByLabel("Código do autenticador").fill(totpAtStep(secret, totpStep()));
    await page.getByRole("button", { name: "Ativar autenticador" }).click();
    await page.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
    await page.getByRole("button", { name: "Continuar" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  }

  // --- O menu leva à Central, que abre na sala. A busca acha a pessoa e a homônima, separadas pelo nascimento.
  await page.getByRole("link", { name: "Central de Vacinação" }).first().click();
  await expect(page).toHaveURL(/\/aplicacoes$/);
  await expect(page).toHaveTitle(/Central de Vacinação/);
  await expect(page.getByRole("heading", { level: 1, name: "Central de Vacinação" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sala de vacinação" })).toHaveAttribute("aria-current", "page");
  await page.getByLabel("Buscar na fila").fill(PERSON);
  const queue = page.getByRole("table", { name: "Fila de doses" });
  await expect(queue.getByRole("row")).toHaveCount(5);
  await expect(queue.getByText(/1961/)).toHaveCount(1);
  await evidence(page, "sala");
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag22aa"]).analyze()).violations).toEqual([]);

  // --- Conferência em quatro etapas. Fechar no meio não registra nada.
  const row = queue.getByRole("row").filter({ hasText: "dose 1 de 3" });
  const confer = row.getByRole("button", { name: `Conferir dose: ${vaccineName}, ${PERSON}` });
  await confer.click();
  const panel = page.getByRole("dialog", { name: PERSON });
  await expect(panel.getByText(/Nascimento 21\/07\/1988/)).toBeVisible();
  await panel.getByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }).check();
  await panel.getByRole("button", { name: "Fechar", exact: true }).last().click();
  await page.getByRole("button", { name: "Sair sem registrar" }).click();
  await expect(panel).toHaveCount(0);
  expect((await rights()).map((d) => d.status)).toEqual(["pending", "pending", "pending"]);
  await confer.click();
  await panel.getByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }).check();
  for (const radio of await panel.getByRole("radio", { name: "Não" }).all()) await radio.check();
  await evidence(page, "conferencia-paciente");
  await panel.getByRole("button", { name: "Continuar", exact: true }).click();
  // O lote que vence antes vem primeiro e já escolhido.
  await expect(panel.getByRole("radio", { name: new RegExp(`A${TAG}`) })).toBeChecked();
  await expect(panel.getByText("Use primeiro: vence antes dos outros")).toBeVisible();
  await panel.getByRole("checkbox", { name: new RegExp(`Conferi no frasco: lote A${TAG}`) }).check();
  await evidence(page, "conferencia-lote");
  await panel.getByRole("button", { name: "Continuar", exact: true }).click();
  await panel.getByLabel("Local da aplicação").selectOption("left_deltoid");
  await panel.getByRole("button", { name: "Continuar", exact: true }).click();
  await panel.getByRole("checkbox", { name: /A dose já foi administrada/ }).check();
  await evidence(page, "conferencia-confirmar");
  const answer = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/applications",
  );
  await panel.getByRole("button", { name: "Confirmar aplicação" }).dblclick();
  expect((await answer).status()).toBe(201);
  const done = page.getByRole("dialog", { name: "Aplicação registrada" });
  await expect(done.getByText(`uma dose saiu do lote A${TAG}`, { exact: false })).toBeVisible();
  await evidence(page, "aplicada");
  expect((await rights()).map((d) => d.status)).toEqual(["applied", "pending", "pending"]);
  expect(await available()).toBe(stockBefore - 1);

  // --- O comprovante, duas vezes: nada muda no estoque.
  for (let i = 1; i <= 2; i++) {
    await done.getByRole("button", { name: "Emitir comprovante" }).click();
    const paper = page.getByRole("dialog", { name: "Comprovante de aplicação" });
    await expect(paper.getByText(PERSON)).toBeVisible();
    await expect(paper.getByText(/COREN 123456\/AL/)).toBeVisible();
    await paper.getByRole("button", { name: "Imprimir ou salvar em PDF" }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { printed?: number }).printed ?? 0))
      .toBeGreaterThanOrEqual(i);
    if (i === 1) await evidence(page, "comprovante");
    await paper.getByRole("button", { name: "Fechar", exact: true }).last().click();
  }
  expect(await available()).toBe(stockBefore - 1);

  // --- O retorno da dose 2: a data escolhida por quem aplicou, num dia em que a agenda abre.
  let ahead = 28;
  const open = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay() !== 0 && !C.holidayOn(d, unit);
  while (!open(day(ahead))) ahead++;
  const back = day(ahead);
  await done.getByRole("button", { name: "Programar retorno" }).click();
  const forecast = page.getByRole("dialog", { name: `Retorno de ${vaccineName}` });
  await forecast.getByRole("radio", { name: /Definir outra data/ }).check();
  await forecast.getByLabel("Data", { exact: true }).fill(back);
  await forecast.getByRole("radio", { name: /Validar agora/ }).check();
  await evidence(page, "retorno");
  await forecast.getByRole("button", { name: "Validar a data" }).click();
  await page
    .getByRole("dialog", { name: "Retorno definido" })
    .getByRole("button", { name: "Concluir", exact: true })
    .click();
  await done.getByRole("button", { name: "Voltar à fila" }).click();
  await expect(done).toHaveCount(0);
  await expect(queue.getByRole("row")).toHaveCount(4);
  await expect(queue.getByText("dose 1 de 3")).toHaveCount(0);

  // --- A reação, a partir do histórico. O relato não vai para a lista.
  await page.getByRole("link", { name: "Histórico" }).click();
  await page.getByLabel("Buscar no histórico").fill(PERSON);
  await page.getByRole("button", { name: `Ver registro: ${vaccineName}, ${PERSON}` }).click();
  const record = page.getByRole("dialog", { name: PERSON });
  await record.getByRole("button", { name: `Mais: ${vaccineName}, ${PERSON}` }).click();
  await page.getByRole("menuitem", { name: "Registrar reação" }).click();
  const reaction = page.getByRole("dialog", { name: "Registrar reação" });
  const now = C.localDateTimeOf(new Date(), unit.timezone);
  await reaction.getByLabel("Quando começou").fill(`${now.date}T${now.time}`);
  await reaction.getByLabel("Gravidade").selectOption({ index: 1 });
  await reaction.getByLabel("O que a pessoa relatou").fill("Dor leve no local, relato sintético.");
  await reaction.getByRole("radio").first().check();
  await reaction.getByRole("button", { name: "Registrar reação" }).click();
  await expect(reaction).toHaveCount(0);
  await expect(record.getByRole("button", { name: "Abrir caso" })).toBeVisible();
  await expect(record.getByText("Nenhuma reação registrada para esta dose.")).toHaveCount(0);
  await evidence(page, "registro");
  await record.getByRole("button", { name: "Fechar", exact: true }).first().click();
  await page.getByRole("link", { name: "Reações e intercorrências" }).click();
  await page.getByLabel("Buscar nas reações").fill(PERSON);
  await expect(page.getByRole("button", { name: `Abrir caso: ${vaccineName}, ${PERSON}` })).toBeVisible();
  await expect(page.getByText("Dor leve no local")).toHaveCount(0);
  await evidence(page, "reacoes");
  expect(await available()).toBe(stockBefore - 1);

  // --- A carteira separa o confirmado, o previsto e o contratado.
  await page.getByRole("link", { name: "Carteira digital" }).click();
  await page.getByLabel("Procurar pessoa").fill(PERSON);
  await page
    .getByRole("listitem")
    .filter({ hasText: "21/07/1988" })
    .getByRole("button", { name: `Abrir carteira de ${PERSON}` })
    .click();
  await expect(page.getByRole("region", { name: "Confirmadas na rede" }).getByRole("listitem")).toHaveCount(1);
  await expect(
    page.getByRole("region", { name: "Contratadas e ainda não aplicadas" }).getByRole("listitem"),
  ).toHaveCount(2);
  await expect(page.getByRole("region", { name: "Retornos previstos" }).getByRole("listitem")).toHaveCount(1);
  await evidence(page, "carteira");

  // --- Quem cuida da agenda marca o horário a partir do retorno, já no dia certo, sem criar outra dose.
  await admin.goto("/aplicacoes?aba=retornos&ver=next");
  await admin.getByLabel("Buscar nos retornos").fill(PERSON);
  await admin.getByRole("link", { name: `Agendar retorno: ${vaccineName}, ${PERSON}` }).click();
  await expect(admin).toHaveURL(new RegExp(`/agendamentos/novo\\?.*dia=${back}`));
  await evidence(admin, "agendar");
  // Um horário livre: quem repete o teste no mesmo banco já ocupou o primeiro.
  const { slots } = await api<C.AppointmentAvailability>(`/appointments/availability?unitId=${unitId}&date=${back}`);
  const booked = await api<{ id: string }>("/appointments", {
    unitId,
    patientId: patient.id,
    startsAt: slots.find((s) => s.bookable && s.available > 0)!.startsAt,
    items: [{ entitlementId: doses[1]!.id }],
  });
  expect((await rights()).map((d) => d.status)).toEqual(["applied", "scheduled", "pending"]);
  await admin.goto("/aplicacoes?aba=retornos&ver=scheduled");
  await admin.getByLabel("Buscar nos retornos").fill(PERSON);
  await expect(admin.getByRole("link", { name: new RegExp(`Abrir o agendamento: ${vaccineName}`) })).toHaveAttribute(
    "href",
    `/agendamentos/${booked.id}`,
  );
  await evidence(admin, "aprazamentos");

  // --- Uma cobrança só, e a tela anterior lê os mesmos registros.
  const after = await api<C.Sale>(`/sales/${sale.id}`);
  expect(after).toMatchObject({ total: "300.00", paidTotal: "300.00", openBalance: "0.00", paymentStatus: "paid" });
  expect(after.payments).toHaveLength(1);
  await page.goto("/aplicacoes");
  await page.getByRole("button", { name: "Usar a tela anterior de Aplicações" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Aplicações" })).toBeVisible();
  await expect(page.getByRole("button", { name: `Aplicar ${vaccineName} em ${PERSON}` }).first()).toBeVisible();

  for (const url of urls)
    for (const secret of [PERSON, encodeURIComponent(PERSON), "Joana", CPF, C.formatCpf(CPF)])
      expect(url.includes(secret), "dado pessoal em endereço").toBe(false);
  await roomCtx.close();
  await adminCtx.close();
});
