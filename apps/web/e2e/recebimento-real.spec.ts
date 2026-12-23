// O recebimento de vacinas novo (ADR-0070) com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados
// sintéticos. O que só a API de verdade prova: a identificação pelo catálogo, o cadastro no meio da conferência, a conta
// de disponíveis, retidas e recusadas no razão, o custo por dose, o vínculo memorizado e a nota que não entra duas vezes.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { noteXml, type Note } from "../tests/support/receipt-note";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.use({
  reducedMotion: "reduce",
  viewport: { width: 1366, height: 768 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.207" },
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
/** Um GTIN-13 fictício, com o dígito verificador certo. */
function syntheticGtin() {
  const base = `789${String(randomInt(100_000_000, 999_999_999))}`;
  const sum = [...base].reduce((n, c, i) => n + Number(c) * (i % 2 ? 3 : 1), 0);
  return base + String((10 - (sum % 10)) % 10);
}

test("da nota ao estoque: identifica, cadastra no painel, divide os lotes, recusa e confirma uma vez só", async ({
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
  const gtin = syntheticGtin();
  const supplier = await api<{ id: string }>("POST", "/suppliers", {
    cnpj: issuer,
    corporateName: `Distribuidora Fictícia ${tag}`,
  });
  const vaccine = await api<{ id: string }>("POST", "/vaccines", {
    name: `Imunizante recebimento ${tag}`,
    route: "intramuscular",
  });
  const product = (tradeName: string, code: string | null, anvisa: number) => ({
    vaccineId: vaccine.id,
    manufacturer: `Laboratório ${tag}`,
    tradeName,
    anvisaRegistration: String(anvisa),
    gtin: code,
    dosesPerVial: 1,
    vialsPerPack: 1,
    volumeMl: 0.5,
  });
  await api("POST", "/vaccine-products", product(`Marcalfa ${tag}`, gtin, randomInt(10 ** 12, 5 * 10 ** 12)));
  const stock = async () => {
    const center = await api<C.StockCenter>("GET", `/stock/center?unitId=${unitId!}&periodDays=90`);
    const { physical, available } = center.kpis.quantity;
    return { physical, available };
  };
  const before = await stock();

  const note: Note = {
    number: randomInt(10_000, 99_999),
    issuer,
    recipient: unit.legalEntityCnpj,
    items: [
      {
        name: `MARCALFA ${tag} SERP 0,5ML`,
        unit: "CX",
        quantity: 20,
        value: "1000.00",
        code: `A${tag}`,
        gtin,
        lots: [{ number: `L1${tag}`, quantity: 20, expiresOn: "2099-06-30" }],
      },
      {
        name: `MARCABETA ${tag} CX 1SERP 0.5ML`,
        unit: "CX",
        quantity: 21,
        value: "1050.00",
        code: `B${tag}`,
        lots: [{ number: `L2${tag}`, quantity: 21, expiresOn: "2099-04-30" }],
      },
    ],
  };
  const upload = async (sent: Note) => {
    await page.goto("/estoque/recebimentos/novo");
    await page.getByLabel("Enviar a nota (XML, PDF ou foto)").setInputFiles({
      name: "sintetica.xml",
      mimeType: "text/xml",
      buffer: Buffer.from(noteXml(sent)),
    });
  };
  await upload(note);
  await expect(page.getByText("0 de 2 itens conferidos · 1 para identificar")).toBeVisible();
  const list = page.getByRole("region", { name: "Itens da nota" });
  await list.getByRole("button", { name: new RegExp(`Marcalfa ${tag}`) }).click();
  const first = page.getByRole("region", { name: "Item 1", exact: true });
  await expect(first.getByText("Identificada pelo código de barras")).toBeVisible();

  // 20 previstas: 12 disponíveis, 6 retidas em outro lote e 2 recusadas.
  await first.getByLabel("Alguma dose deste item foi recusada na porta").check();
  await first.getByLabel("Doses recusadas", { exact: true }).fill("2");
  await first.getByLabel("Motivo da recusa").selectOption("damaged");
  await first.getByLabel("Doses", { exact: true }).fill("12");
  await first.getByRole("button", { name: "Outro lote" }).click();
  await first.getByLabel("Lote 2", { exact: true }).fill(`L3${tag}`);
  await first.getByLabel("Validade", { exact: true }).nth(1).fill("07/2099");
  await first.getByLabel("Doses", { exact: true }).nth(1).fill("6");
  await first
    .getByLabel(/Reter este lote/)
    .nth(1)
    .check();
  await first.getByLabel("Motivo da retenção").fill("Embalagem amassada, a conferir");
  await expect(first.getByText("Entram 18 doses: 12 disponíveis e 6 retidas.")).toBeVisible();
  await first.getByRole("button", { name: "Conferir e avançar" }).click();

  // O segundo não tem código na nota: cadastra ali mesmo.
  const second = page.getByRole("region", { name: "Item 2", exact: true });
  await second.getByRole("button", { name: "Cadastrar apresentação" }).click();
  const form = page.getByRole("region", { name: "Cadastrar apresentação" });
  await form.getByLabel(/^Vacina/).selectOption(vaccine.id);
  await form.getByLabel("Fabricante", { exact: true }).fill(`Laboratório ${tag}`);
  await form.getByLabel(/Nome comercial/).fill(`Marcabeta ${tag}`);
  await form.getByLabel(/Doses por frasco/).fill("1");
  await form.getByLabel(/Frascos por embalagem/).fill("1");
  await form.getByLabel(/Registro/).fill(String(randomInt(5 * 10 ** 12, 9 * 10 ** 12)));
  await form.getByRole("button", { name: "Salvar" }).click();
  await expect(second.getByText("Cadastrada nesta conferência")).toBeVisible();
  await expect(second.getByLabel("Doses", { exact: true })).toHaveValue("21");
  await expect(page.getByText(/^Salvo às/)).toBeVisible();
  expect(await stock()).toEqual(before);

  // Sai e retoma: continua de onde parou, sem ter mexido no saldo.
  await second.getByRole("button", { name: "Salvar e sair" }).click();
  await page
    .getByRole("article")
    .filter({ hasText: String(note.number) })
    .getByRole("button", { name: "Retomar conferência" })
    .click();
  await expect(page.getByText("1 de 2 itens conferidos")).toBeVisible();
  await page.getByRole("button", { name: "Próxima pendência" }).click();
  await second.getByRole("button", { name: "Conferir e revisar" }).click();
  await page.getByLabel("Temperatura (°C)").fill("5");
  await page.getByLabel(/^Justificativa/).fill("Entrada sintética do E2E");
  await page.getByLabel(/Conferi os dados e confirmo a entrada em/).check();

  // A API registra, mas a resposta não chega. A pessoa tenta de novo, com dois toques.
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

  // Físico +18 +21, disponível +12 +21: as retidas não ficam disponíveis e as recusadas não entram.
  const after = await stock();
  expect(after.physical - before.physical).toBe(39);
  expect(after.available - before.available).toBe(33);
  const receipts = await api<{ items: { id: string; invoiceNumber: number }[] }>(
    "GET",
    `/stock/receipts?unitId=${unitId!}&limit=100`,
  );
  const mine = receipts.items.filter((r) => r.invoiceNumber === note.number);
  expect(mine).toHaveLength(1);
  const receipt = await api<C.StockReceipt>("GET", `/stock/receipts/${mine[0]!.id}`);
  // R$ 1.000,00 por 20: as 2 recusadas levam a parte delas, e o custo por dose continua R$ 50,00.
  expect(receipt.items.map((i) => [i.doses, i.unitCostPerDose])).toEqual([
    [18, "50.0000"],
    [21, "50.0000"],
  ]);
  expect(receipt.refusals).toMatchObject([{ doses: 2, reason: "damaged" }]);
  const drafts = await api<C.StockReceiptDraftList>("GET", `/stock/receipt-drafts?unitId=${unitId!}`);
  expect(drafts.items.filter((d) => d.invoiceNumber === note.number)).toEqual([]);

  // O comprovante leva ao recebimento e a cada lote.
  await expect(page.getByRole("link", { name: /Ver o lote/ })).toHaveCount(3);

  // A mesma nota de novo não entra. A próxima do mesmo fornecedor já reconhece a segunda vacina pelo vínculo.
  await page.unroute("**/api/v1/stock/receipts");
  await upload(note);
  await expect(page.getByRole("link", { name: "Ver recebimento" })).toBeVisible();
  expect(await stock()).toEqual(after);
  await upload({ ...note, number: note.number + 1, items: [note.items[1]!] });
  await expect(page.getByText("0 de 1 item conferido")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Item 1", exact: true }).getByText("Identificada pelo vínculo deste fornecedor"),
  ).toBeVisible();
  const [open] = (await api<C.StockReceiptDraftList>("GET", `/stock/receipt-drafts?unitId=${unitId!}`)).items.filter(
    (d) => d.invoiceNumber === note.number + 1,
  );
  expect(open).toMatchObject({ itemCount: 1 });
  expect(await stock()).toEqual(after);
  expect(supplier.id).toBeTruthy();
  expect(blocked).toEqual([]);
});
