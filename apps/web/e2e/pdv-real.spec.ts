// ADR-0063 (T-0100): Vendas e Caixa (PDV) com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados
// sintéticos. Percorre o dia da recepção numa tela só (venda da família, caixa aberto na hora, parcela, resposta
// perdida, encaminhamento) e prova que a tela anterior lê os mesmos registros, com os mesmos números.
import { randomInt, randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(process.env.SALES_PDV_UNITS !== "*", "Ative Vendas e Caixa (PDV) nas unidades da rede de teste.");
test.use({
  reducedMotion: "reduce",
  viewport: { width: 1280, height: 800 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.199" },
});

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

test("família vendida, recebida em duas partes e levada à sala numa tela só, e a tela anterior lê o mesmo", async ({
  page,
  context,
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
  async function api<T>(path: string, body?: object): Promise<T> {
    const result = body
      ? await context.request.post("/api/v1" + path, {
          headers: { ...headers, "Idempotency-Key": randomUUID() },
          data: body,
        })
      : await context.request.get("/api/v1" + path, { headers });
    expect(result.ok(), `${path} · HTTP ${String(result.status())}`).toBe(true);
    return result.json() as Promise<T>;
  }
  const me = await api<C.SessionContext>("/me");
  const unitId = me.activeUnitId;
  headers["X-Unit-Id"] = unitId;
  const unit = me.units.find((u) => u.id === unitId)!;
  const evidence = async (name: string) => {
    if (me.user.name === "Marina Exemplo" && process.env.CCA_EVIDENCE)
      await page.screenshot({ path: join(process.env.CCA_EVIDENCE, `pdv-real-${name}.png`), animations: "disabled" });
  };

  // A unidade atende das 0h às 23h55, para o teste não depender da hora em que roda (o padrão da rede fecha às 18h).
  const schedule = await api<C.UnitSchedule>(`/appointment-schedules/${unitId}`);
  const opened = await context.request.put(`/api/v1/appointment-schedules/${unitId}`, {
    headers,
    data: {
      version: schedule.version,
      slotMinutes: 5,
      capacityPerSlot: 1,
      minNoticeMinutes: 0,
      maxAdvanceDays: 365,
      hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: "00:00", end: "23:55" })),
    } satisfies C.UnitScheduleUpdateRequest,
  });
  expect(opened.ok(), `grade da unidade · HTTP ${String(opened.status())}`).toBe(true);

  // --- Cadastros sintéticos: duas pessoas, uma vacina com lote de 10 doses, o preço e o caixa.
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
  const person = (name: string) =>
    api<C.Patient>("/patients", {
      fullName: `${name} ${tag}`,
      birthDate: "1988-07-21",
      sex: "female",
      cpf: cpfFicticio(),
      motherUndeclared: true,
      phones: [{ number: "829" + String(randomInt(10000000, 99999999)) }],
      isPatient: true,
    });
  const payer = await person("Camila Exemplo");
  const relative = await person("Renata Exemplo");
  const vaccineName = `Imunizante Balcão ${tag}`;
  const vaccine = await api<C.Vaccine>("/vaccines", { name: vaccineName, route: "intramuscular" });
  const product = await api<{ id: string }>("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: "Fabricante Sintético",
    tradeName: `Produto ${tag}`,
    anvisaRegistration: digits(13).join("").replace(/^0/, "1"),
    gtin: gtinFicticio(),
    dosesPerVial: 1,
    vialsPerPack: 10,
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
        lots: [{ lotNumber: `L${tag}`, expiresOn: day(365), doses: 10 }],
      },
    ],
  });
  await api("/sale-prices", { itemKind: "vaccine", itemId: vaccine.id, unitId, price: "150.00" });
  const register = await api<{ id: string }>("/finance/accounts", {
    kind: "cash_register",
    name: `Caixa Recepção ${tag}`,
    unitId,
  });

  const sent: { path: string; key?: string }[] = [];
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() === "POST" && /^\/api\/v1\/(sales($|\/[a-f0-9-]{36}\/)|appointments)/.test(pathname))
      sent.push({ path: pathname, key: r.headers()["idempotency-key"] });
  });
  const pick = async (name: string) => {
    await page.getByRole("combobox", { name: "Paciente para novos itens" }).fill(name);
    // Com a ficha nova (ADR-0065), a opção traz também o nascimento e o CPF mascarado.
    await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
  };
  const add = async () => {
    await page.getByRole("combobox", { name: /Buscar vacina/ }).fill(vaccineName);
    await page.getByRole("option", { name: new RegExp(vaccineName) }).click();
  };

  // --- A venda da família, sem horário marcado e com o caixa ainda fechado.
  await page.goto("/vendas");
  await page.getByRole("link", { name: "Nova venda" }).click();
  await pick(payer.fullName);
  await page.getByRole("button", { name: "O pagador é o paciente" }).click();
  await add();
  await page.getByRole("button", { name: "Trocar Paciente para novos itens" }).click();
  await pick(relative.fullName);
  await add();
  for (const n of [1, 2])
    await page
      .getByRole("group", { name: `Atendimento do item ${String(n)}` })
      .getByRole("button", { name: "Aplicar agora" })
      .click();
  await expect(page.getByText("Rascunho salvo", { exact: true })).toBeVisible({ timeout: 12_000 });
  const id = C.UuidSchema.parse(new URL(page.url()).searchParams.get("rascunho"));
  const sale = () => api<C.Sale>(`/sales/${id}`);
  const rights = async () =>
    (await api<C.DoseEntitlementPage>(`/dose-entitlements?unitId=${unitId}&saleId=${id}`)).items;
  await evidence("venda");
  await page.getByRole("button", { name: "Confirmar e receber", exact: true }).first().click();
  const review = page.getByRole("dialog");
  await review.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await review.getByRole("button", { name: "Confirmar e receber" }).click();

  // --- O mesmo endereço recebe. Abrir o caixa não tira ninguém daqui, e nada foi cobrado ainda.
  await expect(page).toHaveURL(new RegExp(`/vendas/${id}\\?acao=receber$`));
  expect(await sale()).toMatchObject({ status: "confirmed", total: "300.00", openBalance: "300.00", payments: [] });
  await page.getByRole("button", { name: "Abrir caixa", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Abrir caixa" });
  await panel.getByLabel("Caixa da unidade", { exact: true }).selectOption(register.id);
  await panel.getByLabel("Dinheiro contado na abertura", { exact: true }).fill("0,00");
  await panel.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await panel.getByRole("button", { name: "Confirmar abertura", exact: true }).click();
  const amount = page.getByLabel("Valor a receber", { exact: true });
  const check = page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true });
  const receive = page.getByRole("button", { name: "Confirmar recebimento", exact: true });
  await expect(amount).toHaveValue("300,00");

  // --- Primeira parte.
  await amount.fill("100,00");
  await page.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("100,00");
  await check.check();
  await receive.click();
  await expect(page.getByText(/Falta R\$ 200,00: escolha a próxima forma de pagamento/)).toBeVisible();
  await expect(amount).toHaveValue("200,00");

  // --- Segunda parte: o servidor grava e a resposta se perde. A tela consulta em vez de cobrar outra vez.
  await page.route(
    "**/payments",
    async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await page.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("200,00");
  await check.check();
  await receive.click();
  await expect(page.getByText("Recebimento registrado. Venda quitada.")).toBeVisible();
  const paid = await sale();
  expect(paid).toMatchObject({ paymentStatus: "paid", paidTotal: "300.00", openBalance: "0.00" });
  expect(paid.payments.map((p) => p.amount)).toEqual(["100.00", "200.00"]);
  const charges = sent.filter((s) => s.path.endsWith("/payments"));
  expect(charges).toHaveLength(2);
  expect(new Set(charges.map((c) => c.key)).size).toBe(2);
  await evidence("quitada");

  // --- A sala, uma pessoa por vez. Domingo e feriado a agenda fecha: a recusa aparece e a venda não muda.
  await page.getByRole("button", { name: "Encaminhar 2 pessoas à sala" }).click();
  const steps = page.getByRole("region", { name: "Próximos passos" });
  const { date: today, time } = C.localDateTimeOf(new Date(), unit.timezone);
  const closed =
    new Date(`${today}T12:00:00Z`).getUTCDay() === 0 || C.holidayOn(today, unit) !== null || time >= "23:55";
  if (closed) {
    await expect(steps.getByRole("alert")).toHaveCount(2);
    expect((await rights()).map((d) => d.status)).toEqual(["pending", "pending"]);
  } else {
    await expect(steps.getByText("Na sala", { exact: true })).toHaveCount(2);
    await expect(page.getByRole("button", { name: /^Encaminhar/ })).toHaveCount(0);
    expect((await rights()).map((d) => d.status)).toEqual(["reserved", "reserved"]);
    await evidence("na-sala");
    const visits = sent.filter((s) => s.path.startsWith("/api/v1/appointments"));
    expect(visits).toHaveLength(2);
    // A sala mostra as duas pessoas, sem ninguém pesquisar a venda de novo.
    await page.goto("/aplicacoes");
    for (const p of [payer, relative]) await expect(page.getByText(p.fullName).first()).toBeVisible();
    await page.goto(`/vendas/${id}?acao=receber`);
  }
  // Encaminhar só muda a situação das doses (pendente → reservada): valor, recebimentos e versão da venda são os mesmos.
  expect(await sale()).toEqual({
    ...paid,
    entitlements: closed ? paid.entitlements : { pending: 0, cancelled: 0, other: 2 },
  });

  // --- O próximo atendimento: a mesma sessão de caixa e a busca pronta.
  await page.getByRole("button", { name: "Próximo atendimento" }).click();
  await expect(page).toHaveURL(/\/vendas$/);
  await expect(page.getByRole("searchbox", { name: "Buscar atendimento" })).toBeFocused();
  await expect(page.getByText(`Caixa Recepção ${tag} · Aberto`)).toBeVisible();

  // --- Ensaio de reversão: a tela anterior lê a mesma venda, os mesmos recebimentos e a mesma sessão.
  const before = { sale: await sale(), rights: await rights() };
  await page.getByRole("button", { name: "Visão clássica" }).click();
  await page.goto(`/vendas/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Detalhes da venda" })).toBeVisible();
  for (const p of paid.payments)
    await expect(page.getByRole("button", { name: `Recibo ${String(p.receiptNumber)}`, exact: true })).toBeVisible();
  await evidence("reversao-classica");
  await page.goto("/vendas");
  await page.getByRole("button", { name: "Voltar ao novo balcão" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Vendas e Caixa" })).toBeVisible();
  expect({ sale: await sale(), rights: await rights() }).toEqual(before);
  const { session } = await api<C.CashSessionCurrent>(`/cash/sessions/current?unitId=${unitId}`);
  expect(session).toMatchObject({ status: "open", register: { id: register.id } });
  expect(JSON.stringify(session)).not.toMatch(/expected|difference/i);
  const submitted = await api<C.CashSessionMine>(`/cash/sessions/${session!.id}/submit`, {
    countedAmount: "300.00",
    version: session!.version,
  });
  expect(submitted.status).toBe("closed");
});
