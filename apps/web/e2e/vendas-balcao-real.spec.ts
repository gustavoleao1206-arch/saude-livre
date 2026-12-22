// Teste opt-in com API e banco locais do bootstrap --demo. Usa exclusivamente cadastros sintéticos.
import { randomInt, randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.use({
  reducedMotion: "reduce",
  viewport: { width: 1366, height: 900 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.172" },
});

function cpfFicticio() {
  function digit(values: number[]) {
    const n = (values.reduce((sum, d, i) => sum + d * (values.length + 1 - i), 0) * 10) % 11;
    return n === 10 ? 0 : n;
  }
  const values = Array.from({ length: 9 }, () => randomInt(10));
  if (new Set(values).size === 1) values[0] = (values[0]! + 1) % 10;
  values.push(digit(values));
  values.push(digit(values));
  return values.join("");
}

test("Balcão completo · serviço, conferência, pagamento em dinheiro, histórico e fechamento", async ({
  page,
  context,
}) => {
  test.setTimeout(180000);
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
    expect(result.ok(), path + " · HTTP " + result.status()).toBe(true);
    return result.json() as Promise<T>;
  }
  const { activeUnitId: unitId, user } = await api<C.SessionContext>("/me");
  headers["X-Unit-Id"] = unitId;
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
  const fullName = "Camila Exemplo " + tag;
  const serviceName = "Atendimento domiciliar " + tag;
  const service = await api<C.SaleService>("/sale-services", { name: serviceName });
  await api("/sale-prices", { itemKind: "service", itemId: service.id, unitId, price: "300.00" });
  const person = await api<C.Patient>("/patients", {
    fullName,
    birthDate: "1988-07-21",
    sex: "female",
    cpf: cpfFicticio(),
    motherUndeclared: true,
    phones: [{ number: "829" + String(randomInt(10000000, 99999999)) }],
    isPatient: true,
  });
  const register = await api<{ id: string }>("/finance/accounts", {
    kind: "cash_register",
    name: "Caixa Recepção " + tag,
    unitId,
  });
  const opened = await api<C.CashSessionMine>("/cash/sessions", {
    registerId: register.id,
    unitId,
    countedAmount: "0.00",
  });
  expect(opened.status).toBe("open");
  const evidence = user.name === "Marina Exemplo" ? process.env.CCA_EVIDENCE : undefined;
  const operations: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "POST" && /^\/api\/v1\/sales(?:\/[a-f0-9-]{36}\/(?:confirm|payments))?$/.test(path))
      operations.push(path);
  });
  await page.goto("/vendas/nova");
  await page.getByRole("combobox", { name: "Paciente para novos itens" }).fill(fullName);
  // Com a ficha nova (ADR-0065), a opção traz também o nascimento e o CPF mascarado.
  await page.getByRole("option", { name: new RegExp(`^${fullName}`) }).click();
  await page.getByRole("button", { name: "O pagador é o paciente" }).click();
  await page.getByRole("combobox", { name: /Buscar vacina/ }).fill(serviceName);
  await page.getByRole("option", { name: new RegExp(serviceName) }).click();
  const saved = page.getByText("Rascunho salvo", { exact: true });
  await expect(saved).toBeVisible({ timeout: 12000 });
  const id = C.UuidSchema.parse(new URL(page.url()).searchParams.get("rascunho"));
  const sale = () => api<C.Sale>("/sales/" + id);
  expect(await sale()).toMatchObject({
    status: "draft",
    number: null,
    unitId,
    payer: { personId: person.id },
    items: [{ itemKind: "service", itemId: service.id, beneficiary: null }],
    total: "300.00",
    paidTotal: "0.00",
    payments: [],
    entitlements: { pending: 0, cancelled: 0, other: 0 },
  });
  if (evidence)
    await page.screenshot({ path: join(evidence, "depois-carrinho-real.png"), animations: "disabled", fullPage: true });
  await page.getByRole("button", { name: "Confirmar venda", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await dialog.getByRole("button", { name: "Confirmar operação" }).click();
  const receive = dialog.getByRole("button", { name: "Confirmar recebimento", exact: true });
  await expect(receive).toBeVisible({ timeout: 15000 });
  expect(await sale()).toMatchObject({
    status: "confirmed",
    paymentStatus: "unpaid",
    openBalance: "300.00",
    payments: [],
  });
  await expect(dialog.getByLabel("Valor a receber", { exact: true })).toHaveValue("300,00");
  await dialog.getByLabel("Valor entregue pelo cliente", { exact: true }).fill("350,00");
  await dialog.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  if (evidence) await page.screenshot({ path: join(evidence, "depois-recebimento-real.png"), animations: "disabled" });
  await receive.click();
  await expect(page.getByText(/Pagamento registrado\. O recibo/)).toBeVisible();
  const paid = await sale();
  expect(paid).toMatchObject({
    status: "confirmed",
    paymentStatus: "paid",
    total: "300.00",
    paidTotal: "300.00",
    openBalance: "0.00",
    payments: [{ method: "cash", amount: "300.00", tendered: "350.00", change: "50.00" }],
    entitlements: { pending: 0, cancelled: 0, other: 0 },
  });
  expect(operations).toEqual([
    "/api/v1/sales",
    "/api/v1/sales/" + id + "/confirm",
    "/api/v1/sales/" + id + "/payments",
  ]);
  const receipt = paid.payments[0]!.receiptNumber;
  await expect(page.getByRole("button", { name: "Recibo " + receipt, exact: true })).toBeVisible();
  await page.goto("/vendas");
  await page.getByRole("searchbox", { name: "Buscar atendimento" }).fill(fullName);
  const row = page.getByRole("listitem").filter({ has: page.locator("#atendimento-" + id) });
  await expect(row).toContainText("Quitada");
  await expect(row).toContainText("Não se aplica");
  const queue = await api<C.SalesDeskPage>("/sales-desk/query", { unitId, saleId: id });
  expect(queue.rows).toMatchObject([
    { id, status: "confirmed", payment: "paid", total: "300.00", balance: "0.00", doses: 0, rnds: null },
  ]);
  await page.goto("/vendas/" + id);
  await expect(page.getByRole("button", { name: "Recibo " + receipt, exact: true })).toBeVisible();
  expect((await sale()).payments).toHaveLength(1);
  const { session } = await api<C.CashSessionCurrent>("/cash/sessions/current?unitId=" + unitId);
  expect(session?.id).toBe(opened.id);
  expect(JSON.stringify(session)).not.toMatch(/expected|difference/i);
  const closed = await api<C.CashSessionMine>("/cash/sessions/" + opened.id + "/submit", {
    countedAmount: "300.00",
    version: session!.version,
  });
  expect(closed.status).toBe("closed");
  const report = await api<C.CashSessionReport>("/cash/sessions/" + opened.id + "/report");
  expect(report.byMethod).toContainEqual({ method: "cash", count: 1, total: "300.00" });
  expect(report.session.difference).toBe("0.00");
});
