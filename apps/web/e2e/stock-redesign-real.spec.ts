// A entrada da nota na tela nova (ADR-0061) com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados
// sintéticos. O que só a API de verdade prova: a conferência guardada no banco, a resposta perdida que não lança duas
// vezes e o saldo igual ao do razão.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { noteXml, type Note } from "../tests/support/receipt-note";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.use({
  reducedMotion: "reduce",
  viewport: { width: 1158, height: 762 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.198" },
  actionTimeout: 15_000,
});

function syntheticCnpj() {
  const base = `${String(randomInt(10_000_000, 99_999_999))}0001`;
  const digit = (value: string) => {
    let weight = 2,
      sum = 0;
    for (const c of [...value].reverse()) {
      sum += Number(c) * weight;
      weight = weight === 9 ? 2 : weight + 1;
    }
    return String(sum % 11 < 2 ? 0 : 11 - (sum % 11));
  };
  const first = digit(base);
  return base + first + digit(base + first);
}

test("a nota vai do XML à entrada: guardada no banco, sem mexer no saldo, e confirmada uma vez só", async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);
  const blocked: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) blocked.push(message.text());
  });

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
  async function api<T>(method: "GET" | "POST", path: string, data?: object): Promise<T> {
    const result = await context.request.fetch("/api/v1" + path, {
      method,
      headers: method === "POST" ? { ...headers, "Idempotency-Key": randomUUID() } : headers,
      data,
    });
    expect(result.ok(), `${method} ${path} · HTTP ${String(result.status())}`).toBe(true);
    return result.json() as Promise<T>;
  }
  const { activeUnitId: unitId, units } = await api<C.SessionContext>("GET", "/me");
  headers["X-Unit-Id"] = unitId!;
  const unit = units.find((u) => u.id === unitId)!;
  const tag = String(randomInt(100_000, 999_999));
  const issuer = syntheticCnpj();
  const anvisa = String(randomInt(10 ** 12, 10 ** 13 - 1));
  await api("POST", "/suppliers", { cnpj: issuer, corporateName: `Distribuidora Fictícia ${tag}` });
  const vaccine = await api<{ id: string }>("POST", "/vaccines", {
    name: `Imunizante entrada ${tag}`,
    route: "intramuscular",
  });
  await api("POST", "/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: `Laboratório ${tag}`,
    tradeName: `Marca ${tag}`,
    anvisaRegistration: anvisa,
    dosesPerVial: 1,
    vialsPerPack: 10,
  });
  const physical = async () => {
    const center = await api<C.StockCenter>("GET", `/stock/center?unitId=${unitId!}&periodDays=90`);
    return { all: center.kpis.quantity.physical, vaccine: center.rows.find((r) => r.vaccineId === vaccine.id) };
  };
  const before = await physical();

  // Dois lotes em uma caixa cada, e um item em "UN", que ninguém adivinha o que é.
  const note: Note = {
    number: randomInt(10_000, 99_999),
    issuer,
    recipient: unit.legalEntityCnpj,
    items: [
      {
        name: `IMUNIZANTE ${tag} CX C/10`,
        unit: "CX",
        quantity: 2,
        value: "300.00",
        anvisa,
        lots: [
          { number: `A${tag}`, quantity: 1, expiresOn: "2099-06-30" },
          { number: `B${tag}`, quantity: 1, expiresOn: "2099-03-31" },
        ],
      },
      {
        name: `IMUNIZANTE ${tag} UNIDADE`,
        unit: "UN",
        quantity: 5,
        value: "75.00",
        anvisa,
        lots: [{ number: `C${tag}`, quantity: 5, expiresOn: "2099-09-30" }],
      },
    ],
  };
  await page.goto("/estoque/recebimentos/novo");
  await page.getByLabel("Enviar a nota (XML, PDF ou foto)").setInputFiles({
    name: "sintetica.xml",
    mimeType: "text/xml",
    buffer: Buffer.from(noteXml(note)),
  });
  const items = page.getByRole("region", { name: "Itens da nota" }).getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(page.getByText("1 de 2 itens")).toBeVisible();
  await expect(items.nth(0)).toContainText("2 lotes");
  await expect(items.nth(1)).toContainText("Sem unidade definida");
  await expect(page.getByText("Guardada", { exact: true })).toBeVisible();

  // A nota está no banco, e o razão continua igual.
  const drafts = () => api<C.StockReceiptDraftList>("GET", `/stock/receipt-drafts?unitId=${unitId!}`);
  const draft = (await drafts()).items.find((d) => d.invoiceNumber === note.number)!;
  expect(draft).toMatchObject({ itemCount: 2, canResume: true });
  expect(await physical()).toEqual(before);
  expect(page.url()).toContain(draft.id);

  // Fecha e volta pela lista do estoque: continua de onde parou.
  await page.goto("/estoque");
  const waiting = page
    .getByRole("region", { name: "Precisa de atenção" })
    .getByRole("article")
    .filter({ hasText: `NF ${String(note.number)}` });
  await expect(waiting).toContainText("ainda não entrou no saldo");
  await waiting.getByRole("link", { name: "Continuar conferência" }).click();
  await expect(page.getByText("1 de 2 itens")).toBeVisible();
  await page.getByRole("button", { name: "Próxima pendência" }).click();
  const item = page.getByRole("dialog");
  await item.getByRole("radio", { name: /^Dose/ }).check();
  await expect(item.getByText("Item conferido")).toBeVisible();
  await item.getByRole("button", { name: "Revisar entrada" }).click();
  await page.getByLabel("Temperatura (°C)").fill("5");
  await page.getByLabel("Justificativa do recebimento sem pedido").fill("Entrada sintética do E2E");
  await page.getByLabel(/Conferi os dados e confirmo a entrada em/).check();

  // A API registra, mas a resposta não chega. A pessoa tenta de novo, com dois cliques.
  const keys: (string | undefined)[] = [];
  await page.route("**/api/v1/stock/receipts", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length > 1) return route.continue();
    const answer = await route.fetch();
    expect(answer.status(), await answer.text()).toBe(201);
    return route.abort("connectionreset");
  });
  await page.getByRole("button", { name: "Confirmar entrada" }).click();
  await expect(page.getByText(/a entrada pode ter sido registrada/)).toBeVisible();
  await page.getByRole("button", { name: "Confirmar entrada" }).dblclick();
  await expect(page.getByRole("heading", { name: "Entrada confirmada" })).toBeVisible();
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(keys[0]).toBeTruthy();

  const after = await physical();
  expect(after.all - before.all).toBe(25);
  expect(after.vaccine).toMatchObject({ physical: 25 });
  const receipts = await api<{ items: { invoiceNumber: number }[] }>(
    "GET",
    `/stock/receipts?unitId=${unitId!}&limit=100`,
  );
  expect(receipts.items.filter((r) => r.invoiceNumber === note.number)).toHaveLength(1);
  expect((await drafts()).items.filter((d) => d.invoiceNumber === note.number)).toEqual([]);

  // A mesma nota de novo não entra: a tela leva ao recebimento.
  await page.goto("/estoque/recebimentos/novo");
  await page.getByLabel("Enviar a nota (XML, PDF ou foto)").setInputFiles({
    name: "sintetica.xml",
    mimeType: "text/xml",
    buffer: Buffer.from(noteXml(note)),
  });
  await expect(page.getByText(/já deu entrada|já tinha dado entrada/)).toBeVisible();
  await page.getByRole("link", { name: "Ver recebimento" }).click();
  await expect(page.getByRole("cell", { name: `A${tag}`, exact: true })).toBeVisible();
  expect((await physical()).all).toBe(after.all);

  // A vacina na lista: o próximo vencimento é o do lote B, e a composição mostra os três lotes.
  await page.goto("/estoque");
  await page.getByRole("searchbox", { name: /Pesquisar no estoque/ }).fill(`B${tag}`);
  const line = page.getByRole("region", { name: "Vacinas" }).getByRole("button", { name: new RegExp(tag) });
  await expect(line).toContainText("31/03/2099");
  await line.click();
  for (const lot of ["A", "B", "C"]) await expect(page.getByRole("dialog")).toContainText(`${lot}${tag}`);
  expect(blocked).toEqual([]);
});
