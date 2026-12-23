// ADR-0066 (T-0103): da dose aplicada à fila do Envio ao DATASUS com a API e o banco de verdade, sobre a rede do
// bootstrap --demo. Só dados sintéticos, e nenhuma ligação com a RNDS: o transmissor é simulado fora de produção e
// desligado nela. Prova que a venda não cria envio, que a aplicação cria um só, e que corrigir o cadastro basta para a
// dose sair de "Falta um dado", sem digitar de novo.
import { randomInt, randomUUID } from "node:crypto";
import { type BrowserContext, expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(process.env.OFFICIAL_RECORDS_REDESIGN_UNITS !== "*", "Ative a tela nova do envio na rede de teste.");
test.use({
  reducedMotion: "reduce",
  viewport: { width: 1280, height: 800 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.203" },
});

const digits = (n: number) => Array.from({ length: n }, () => randomInt(10));
const mod11 = (values: number[]) => {
  const n = (values.reduce((sum, d, i) => sum + d * (values.length + 1 - i), 0) * 10) % 11;
  return n === 10 ? 0 : n;
};
function cpfFicticio() {
  const values = [1, ...digits(8)];
  values.push(mod11(values));
  values.push(mod11(values));
  return values.join("");
}
function cnsFicticio() {
  for (;;) {
    const cns = "7" + digits(14).join("");
    if (C.CnsSchema.safeParse(cns).success) return cns;
  }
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

test("a venda não envia nada, a aplicação cria um registro, e corrigir o cadastro devolve a dose à fila", async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);

  const state = readAdminState();
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test");
  await page.getByLabel("Senha", { exact: true }).fill(state.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/mfa$/);
  const step = reserveAdminTotpStep();
  while (step > totpStep() + 1) await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
  await page.getByLabel("Código do autenticador").fill(totpAtStep(state.secret, step));
  await expect(page).toHaveURL(/\/dashboard$/);

  const headers: Record<string, string> = { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN };
  async function call<T>(as: BrowserContext, path: string, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const result = await as.request.fetch("/api/v1" + path, {
      method,
      headers: { ...headers, ...(body ? { "Idempotency-Key": randomUUID() } : {}) },
      ...(body ? { data: body } : {}),
    });
    expect(result.ok(), `${method} ${path} · HTTP ${String(result.status())}`).toBe(true);
    return result.json() as Promise<T>;
  }
  const api = <T>(path: string, body?: object, method?: string) => call<T>(context, path, body, method);
  const me = await api<C.SessionContext>("/me");
  const unitId = me.activeUnitId!;
  headers["X-Unit-Id"] = unitId;
  const unit = me.units.find((u) => u.id === unitId)!;

  // --- Cadastros sintéticos. Falta só o CNS de quem aplica.
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
  await api(`/units/${unitId}`, { cnes: "0000001" }, "PATCH");
  const { items: roles } = await api<C.RoleList>("/roles");
  const vaccinator = await api<C.CreateUserResponse>("/users", {
    name: `Aplicadora ${tag}`,
    email: `aplicadora.${tag.toLowerCase()}@rede-demo.test`,
    memberships: [{ roleId: roles.find((r) => r.isSystem && r.name === "Aplicador (enfermagem)")!.id, unitId }],
  });
  const registryPath = `/users/${vaccinator.user.id}/professional-registry`;
  await api(registryPath, { registry: { council: "COREN", number: "123456", uf: "AL", cns: null } }, "PUT");
  const patient = await api<C.Patient>("/patients", {
    fullName: `Camila Exemplo ${tag}`,
    birthDate: "1988-07-21",
    sex: "female",
    cpf: cpfFicticio(),
    motherUndeclared: true,
    phones: [{ number: "829" + String(randomInt(10000000, 99999999)) }],
    isPatient: true,
  });
  const vaccine = await api<C.Vaccine>("/vaccines", {
    name: `Imunizante Envio ${tag}`,
    route: "intramuscular",
    sipniCode: "9",
  });
  const product = await api<{ id: string }>("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: "Fabricante Sintético",
    tradeName: `Produto ${tag}`,
    anvisaRegistration: digits(13).join("").replace(/^0/, "1"),
    dosesPerVial: 1,
    vialsPerPack: 1,
    rndsManufacturerCode: C.RNDS_MANUFACTURERS[0]!.code,
  });
  const cnpj = cnpjFicticio();
  const supplier = await api<{ id: string }>("/suppliers", { cnpj, corporateName: `Distribuidora ${tag} Ltda` });
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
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
      total: "50.00",
    },
    arrivalTemperatureC: 5,
    withoutOrderReason: "Semente do teste",
    ...(unit.legalEntityCnpj.slice(8, 12) !== "0001" ? { branchReason: "Semente do teste" } : {}),
    items: [
      {
        productId: product.id,
        commercialUnit: "dose",
        quantity: 1,
        costs: { product: "50.00" },
        lots: [{ lotNumber: `L${tag}`, expiresOn: day(365), doses: 1 }],
      },
    ],
  });
  await api("/sale-prices", { itemKind: "vaccine", itemId: vaccine.id, unitId, price: "150.00" });
  const { session } = await api<C.CashSessionCurrent>(`/cash/sessions/current?unitId=${unitId}`);
  if (!session) {
    const register = await api<{ id: string }>("/finance/accounts", {
      kind: "cash_register",
      name: `Caixa Envio ${tag}`,
      unitId,
    });
    await api("/cash/sessions", {
      unitId,
      registerId: register.id,
      countedAmount: "0.00",
    } satisfies C.CashSessionOpenRequest);
  }

  // --- A venda paga: nenhum envio.
  const totals = () =>
    api<C.OfficialRecordOverview>("/official-records/overview", { unitId, search: `Camila Exemplo ${tag}` });
  const draft = await api<C.Sale>("/sales", {
    unitId,
    payerPersonId: patient.id,
    items: [
      {
        itemKind: "vaccine",
        itemId: vaccine.id,
        beneficiaryPersonId: patient.id,
        quantity: 1,
        intent: "immediate",
      },
    ],
  });
  const sale = await api<C.Sale>(`/sales/${draft.id}/confirm`, { version: draft.version });
  await api(`/sales/${draft.id}/payments`, { method: "cash", amount: sale.openBalance, tendered: sale.openBalance });
  expect((await totals()).counts.total).toBe(0);

  // --- A aplicação: um registro só, e a tela diz o que falta, com o caminho.
  const [right] = (await api<C.DoseEntitlementPage>(`/dose-entitlements?unitId=${unitId}&saleId=${draft.id}`)).items;
  const clinic = await browser.newContext({
    baseURL: WEB_ORIGIN,
    reducedMotion: "reduce",
    extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.204" },
  });
  const vac = await clinic.newPage();
  vac.setDefaultTimeout(15_000);
  const password = `Ap-${randomUUID()}`;
  await vac.goto("/login");
  await vac.getByLabel("E-mail", { exact: true }).fill(vaccinator.user.email);
  await vac.getByLabel("Senha", { exact: true }).fill(vaccinator.credentials.temporaryPassword);
  await vac.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(vac).toHaveURL(/\/login\/nova-senha$/);
  await vac.getByLabel("Nova senha", { exact: true }).fill(password);
  await vac.getByLabel("Confirme a nova senha").fill(password);
  await vac.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(vac).toHaveURL(/\/(dashboard|login\/mfa\/cadastro)$/);
  if (vac.url().endsWith("/login/mfa/cadastro")) {
    const secret = (await vac.locator("code").first().textContent())!.trim();
    await vac.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
    await vac.getByLabel("Código do autenticador").fill(totpAtStep(secret, totpStep()));
    await vac.getByRole("button", { name: "Ativar autenticador" }).click();
    await vac.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
    await vac.getByRole("button", { name: "Continuar" }).click();
    await expect(vac).toHaveURL(/\/dashboard$/);
  }
  const options = await call<C.ApplicationOptions>(
    clinic,
    `/applications/options?unitId=${unitId}&entitlementId=${right!.id}`,
  );
  await call(clinic, "/applications", {
    unitId,
    entitlementId: right!.id,
    lotId: options.lots[0]!.lotId,
    dose: "D1",
    route: "intramuscular",
    site: "left_deltoid",
    screeningVersion: options.screening.version,
    screening: options.screening.questions.map((q) => ({
      questionId: q.id,
      answer: q.riskAnswer === "yes" ? "no" : "yes",
    })),
    ria: { group: "000210", maternal: "1" },
  });
  await clinic.close();
  expect((await totals()).counts).toMatchObject({ total: 1, action: 1 });

  await page.goto("/aplicacoes/envios");
  await expect(page.getByRole("heading", { level: 1, name: "Envio ao DATASUS" })).toBeVisible();
  const search = page.getByRole("searchbox");
  await search.fill(tag);
  const rows = page.getByRole("table", { name: "Doses aplicadas e a situação do envio" }).locator("tbody tr");
  // Pelo lote também: os dois levam à mesma e única linha.
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Falta um dado");
  expect(page.url()).not.toContain(tag);
  await rows.getByRole("button", { name: /^Abrir o envio/ }).click();
  const panel = page.getByRole("dialog", { name: patient.fullName });
  await expect(panel).toContainText("Falta o CNS do aplicador");
  await panel.getByRole("link", { name: "Corrigir cadastro" }).click();

  // --- O campo que falta já está em foco. Salvar e voltar: a dose anda sozinha.
  const field = page.getByLabel("CNS do vacinador (opcional)", { exact: true }).and(page.locator("input"));
  await expect(field).toBeFocused();
  await field.fill(cnsFicticio());
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith(registryPath));
  await page
    .locator("form")
    .filter({ has: field })
    .getByRole("button", { name: /^Salvar/ })
    .click();
  expect((await saved).ok()).toBe(true);
  await page.getByRole("link", { name: /Voltar ao Envio ao DATASUS/ }).click();
  await expect(panel).toBeVisible();
  await expect(panel).not.toContainText("Falta o CNS do aplicador");
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(/Aguardando liberação|Na fila|Enviando|Simulado, sem valor oficial/);
  const after = (await totals()).counts;
  expect(after).toMatchObject({ total: 1, action: 0 });
  // A tentativa de envio não mexe na venda nem no direito já usado.
  const [used] = (await api<C.DoseEntitlementPage>(`/dose-entitlements?unitId=${unitId}&saleId=${draft.id}`)).items;
  expect(used).toMatchObject({ id: right!.id, status: "applied" });
  expect((await api<C.Sale>(`/sales/${draft.id}`)).paymentStatus).toBe("paid");

  // --- Corrigida na Central por outra pessoa (ADR-0072): um registro só continua seguindo, e nada é excluído sozinho.
  const listed = await api<C.OfficialRecordApplicationPage>("/official-records/applications/search", {
    unitId,
    search: `Camila Exemplo ${tag}`,
  });
  const original = listed.items[0]!.applicationId;
  const detail = (id: string) => api<C.OfficialRecordDetail>(`/official-records/applications/${id}`);
  const before = await api<C.RectificationOptions>(`/applications/${original}/rectification`);
  expect(["first_send", "checking", "replace"]).toContain(before.officialEffect);
  const fixed = await api<C.VaccineApplication>(`/applications/${original}/rectification`, {
    lotId: before.current.lotId,
    dose: "D1",
    site: "right_deltoid",
    appliedAt: listed.items[0]!.appliedAt,
    reason: "Local anotado errado (fictício)",
  } satisfies C.ApplicationRectificationRequest);
  await expect
    .poll(async () => (await detail(original)).item.state, { timeout: 60_000 })
    .toMatch(/^(not_sent|corrected)$/);
  await expect
    .poll(async () => (await detail(fixed.id)).item.state, { timeout: 60_000 })
    .toMatch(/^(waiting_channel|queued|replacing|sending|simulated)$/);
  const [old, fresh] = [await detail(original), await detail(fixed.id)];
  expect(old.actions).toEqual([]);
  // Já aceito, continua com o identificador original; não enviado, só o certo sai, com o próprio.
  expect(fresh.localId).toBe(old.item.state === "corrected" ? original : fixed.id);
  await page.goto(`/aplicacoes/envios?dose=${fixed.id}`);
  await expect(page.getByRole("dialog", { name: patient.fullName })).toContainText(
    C.APPLICATION_SITE_LABELS.right_deltoid,
  );
});
