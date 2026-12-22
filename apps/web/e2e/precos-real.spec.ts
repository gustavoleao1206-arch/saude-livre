// ADR-0062 (T-0099): a tela nova de preços com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados
// sintéticos. Prova que a tela grava pelas rotas de sempre, que o preço da linha é o mesmo que a venda usa
// (GET /sale-prices/current, a regra do balcão), que cancelar não grava e que a vigência futura não troca o preço antes.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(process.env.PRICES_REDESIGN_UNITS !== "*", "Ativar a tela nova de preços para as unidades da rede de teste");
test.use({
  reducedMotion: "reduce",
  viewport: { width: 1300, height: 950 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.198" },
});

test("preço novo pela tela: cancelar não grava, o imediato vale na venda e o futuro espera a hora", async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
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
  const { activeUnitId: unitId } = await api<C.SessionContext>("GET", "/me");
  headers["X-Unit-Id"] = unitId;
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
  const name = `Imunizante preço ${tag}`;
  const vaccine = await api<C.Vaccine>("POST", "/vaccines", { name, route: "intramuscular" });
  const current = async () =>
    (await api<C.SaleCurrentPriceList>("GET", `/sale-prices/current?unitId=${unitId}`)).items.find(
      (i) => i.itemId === vaccine.id,
    )?.price;
  const table = () => api<C.SalePriceTable>("GET", `/sale-prices/table?unitId=${unitId}`);
  const writes: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === "POST" && pathname === "/api/v1/sale-prices") writes.push(request.postData() ?? "");
  });

  await page.goto("/vendas/precos");
  await expect(page.getByRole("heading", { level: 2, name: "Preços vigentes" })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Buscar nos preços" });
  // Sem preço, o item não entra na tabela (nada vira R$ 0,00).
  await search.fill(tag.toLowerCase());
  await expect(page.getByText(`Nenhum item encontrado para “${tag.toLowerCase()}”.`)).toBeVisible();

  // Cancelar: nada é gravado.
  await page.getByRole("button", { name: "Novo preço", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Novo preço" });
  await dialog.getByLabel("Item", { exact: true }).selectOption({ label: name });
  await dialog.getByLabel("Novo preço", { exact: true }).fill("321,45");
  await expect(dialog.locator("[data-price-summary]")).toContainText("sem preço vigente");
  await dialog
    .getByRole("button", { name: /Cancelar|Fechar/ })
    .first()
    .click();
  expect(writes).toEqual([]);
  expect(await current()).toBeUndefined();

  // Imediato, para toda a rede: a linha aparece, e é o mesmo preço da venda.
  await page.getByRole("button", { name: "Novo preço", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Novo preço" });
  await dialog.getByLabel("Item", { exact: true }).selectOption({ label: name });
  await dialog.getByLabel("Origem do preço", { exact: true }).selectOption("network");
  await dialog.getByLabel("Novo preço", { exact: true }).fill("321,45");
  await dialog.getByLabel("Conferi os dados e confirmo esta operação").check();
  await dialog.getByRole("button", { name: "Cadastrar preço" }).dblclick();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`Preço de ${name} atualizado: R$ 321,45 vale a partir de agora na rede.`)).toBeVisible();
  const line = page.locator("[data-price-row]").filter({ has: page.getByText(name, { exact: true }) });
  await expect(line.getByText("R$ 321,45")).toBeVisible();
  await expect(line).toContainText("Rede");
  expect(writes).toHaveLength(1);
  expect(await current()).toBe("321.45");
  // Toda a tabela da tela bate com a regra da venda, item a item.
  const sale = await api<C.SaleCurrentPriceList>("GET", `/sale-prices/current?unitId=${unitId}`);
  const byId = Object.fromEntries(sale.items.map((i) => [`${i.itemKind}:${i.itemId}`, i]));
  for (const row of (await table()).items)
    if (row.current) {
      const inSale = byId[`${row.itemKind}:${row.itemId}`];
      expect(inSale?.price, row.itemName).toBe(row.current.price);
      expect(inSale?.source, row.itemName).toBe(row.current.source);
    }

  // Futuro, só nesta unidade: amanhã às 09:00. A venda continua com o de hoje.
  await line.getByRole("button", { name: `Novo preço de ${name}` }).click();
  dialog = page.getByRole("dialog", { name: "Novo preço" });
  await dialog.getByLabel("Novo preço", { exact: true }).fill("350,00");
  await dialog.getByRole("button", { name: "Data da vigência" }).click();
  await expect(page.getByRole("grid").locator(":focus")).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(dialog.locator("[data-price-summary]")).toContainText("Até lá, continua valendo R$ 321,45");
  await dialog.getByLabel("Conferi os dados e confirmo esta operação").check();
  await dialog.getByRole("button", { name: "Cadastrar preço" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(new RegExp(`Preço de ${name} agendado: R\\$\\s350,00 a partir de`))).toBeVisible();
  await expect(line.locator("td").nth(1)).toContainText("R$ 321,45");
  await expect(line.locator("td").nth(1)).toContainText("R$ 350,00 em");
  expect(await current()).toBe("321.45");
  const row = (await table()).items.find((i) => i.itemId === vaccine.id)!;
  expect(row.current?.price).toBe("321.45");
  expect(row.scheduled).toMatchObject({ price: "350.00", source: "unit" });

  // O histórico mostra o próximo e o vigente; excluir o agendado o tira da linha.
  await line.getByRole("button", { name: `Histórico de ${name}` }).click();
  const panel = page.getByRole("dialog", { name: `Histórico de ${name}` });
  const entries = panel.getByRole("list", { name: "Alterações de preço" }).getByRole("listitem");
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(0)).toContainText("Próximo");
  await expect(entries.nth(1)).toContainText("Vigente");
  await entries
    .nth(0)
    .getByRole("button", { name: /^Ações:/ })
    .click();
  await page.getByRole("menuitem", { name: "Excluir" }).click();
  await page
    .getByRole("dialog", { name: "Excluir este preço agendado?" })
    .getByRole("button", { name: /Excluir|Cancelar preço|Confirmar/ })
    .last()
    .click();
  await expect(entries.nth(0)).toContainText("Cancelado");
  await page.keyboard.press("Escape");
  await expect(line.locator("td").nth(1)).not.toContainText("R$ 350,00 em");
  expect((await table()).items.find((i) => i.itemId === vaccine.id)?.scheduled).toBeNull();
  expect(blocked).toEqual([]);
});
