// E2E de ponta a ponta da SUGESTÃO DE COMPRA (M14b, decisão M14-2, T-0054) contra a API REAL (só com E2E_FULLSTACK=1).
// Projeto `fullstack-purchase-suggestions`: roda depois do fluxo-real.spec.ts e continua com a conta do administrador
// do `bootstrap --demo`. Tudo na unidade de Fortaleza (FOR-01), que os outros specs de ponta a ponta não usam: o
// `PUT /stock/minimums` substitui os mínimos da unidade. A unidade ativa é da sessão deste navegador. Cobre:
// - o botão na lista de pedidos e a página, com a cobertura e o erro fora de 7 a 180 dias;
// - a vacina nova com o mínimo de 20 doses: a sugestão, a conta em texto e a embalagem sugerida;
// - o rascunho do pedido com o fornecedor, a embalagem e o preço, conferido pela API (rascunho, sem aprovação);
// - axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
// Etapa 3 do estoque (ADR-0045, T-0078 e T-0079), no segundo teste:
// - "Pedir cotação" na sugestão, a proposta do fornecedor e os rascunhos gerados pela cotação, conferidos pela API
//   (cotação "ordered", pedido em rascunho, nada aprovado nem enviado);
// - as telas novas (rentabilidade, margens, curva ABC, comparativo, sugestões de transferência e mínimos) lendo a
//   API real sem estado de erro.
import { randomInt, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  isValidCnpj,
  type PurchaseOrder,
  type PurchaseQuote,
  type SessionContext,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const IP = "192.0.2.105";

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

const tag = randomUUID()
  .replace(/[^a-f]/g, "")
  .slice(0, 4)
  .padEnd(4, "x")
  .toUpperCase();
const data = {
  vaccine: `Vacina Sugestão ${tag}`,
  product: `Apresentação Sugestão ${tag}`,
  supplier: `Distribuidora Sugestão ${tag} Ltda`,
};

let account: FullstackAdminState;
let ctx: BrowserContext;
let admin: Page;

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    reducedMotion: "reduce",
    extraHTTPHeaders: { "X-Forwarded-For": IP },
  });
  admin = await ctx.newPage();
});
test.afterAll(async () => {
  await ctx?.close();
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

/** Chamada direta à API pela origem do web (cookies da sessão + anti-CSRF), na unidade indicada. */
function api(unitId: string) {
  const headers = (extra: Record<string, string> = {}) => ({
    [CSRF_HEADER]: CSRF_HEADER_VALUE,
    Origin: WEB_ORIGIN,
    ...(unitId ? { "X-Unit-Id": unitId } : {}),
    ...extra,
  });
  return {
    get: async <T>(path: string): Promise<T> => {
      const res = await ctx.request.get(`/api/v1${path}`, { headers: headers() });
      expect(res.status(), `GET ${path}`).toBe(200);
      return (await res.json()) as T;
    },
    create: async <T>(path: string, body: object): Promise<T> => {
      const res = await ctx.request.post(`/api/v1${path}`, {
        headers: headers({ "Idempotency-Key": randomUUID() }),
        data: body,
      });
      expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(201);
      return (await res.json()) as T;
    },
    put: async <T>(path: string, body: object): Promise<T> => {
      const res = await ctx.request.put(`/api/v1${path}`, { headers: headers(), data: body });
      expect(res.status(), `PUT ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
  };
}

const settled = async (p: Page) => {
  await expect(p.getByText(/Carregando/)).toHaveCount(0);
};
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

test("a sugestão pelo mínimo da vacina, a conta em texto e o rascunho do pedido", async () => {
  test.setTimeout(300_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  // A massa pela API: a vacina, a apresentação (10 doses por embalagem), o fornecedor e o mínimo de 20 doses.
  const me = await api("").get<SessionContext>("/me");
  const fortaleza = me.units.find((u) => u.name.startsWith("Demo Fortaleza"))!;
  const a = api(fortaleza.id);
  const vaccine = await a.create<{ id: string }>("/vaccines", { name: data.vaccine, route: "intramuscular" });
  await a.create("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: `Laboratório Sugestão ${tag}`,
    tradeName: data.product,
    anvisaRegistration: "1234567890123",
    gtin: fictitiousGtin(),
    dosesPerVial: 1,
    vialsPerPack: 10,
    openVialHours: 6,
  });
  await a.create("/suppliers", { cnpj: fictitiousCnpj(), corporateName: data.supplier });
  await a.put("/stock/minimums", { unitId: fortaleza.id, minimums: [{ vaccineId: vaccine.id, minDoses: 20 }] });

  // A unidade ativa desta sessão passa a ser Fortaleza.
  const selector = admin.getByRole("combobox", { name: /^Unidade ativa: / });
  if ((await selector.getAttribute("aria-label")) !== `Unidade ativa: ${fortaleza.name}`) {
    await selector.click();
    const change = admin.waitForResponse((r) => r.url().endsWith("/api/v1/me/active-unit"));
    await admin.getByRole("option", { name: new RegExp(`^${fortaleza.name} `) }).click();
    expect((await change).status()).toBe(200);
  }
  await expect(admin.getByRole("combobox", { name: `Unidade ativa: ${fortaleza.name}` })).toBeVisible();

  await admin.goto("/compras");
  await admin.getByRole("link", { name: "Sugestão de compra", exact: true }).click();
  await expect(admin).toHaveURL(/\/compras\/sugestao$/);
  await settled(admin);
  await expect(admin.getByLabel("Cobertura (dias)")).toHaveValue("30");

  // A cobertura fora de 7 a 180 dias mostra o erro do contrato no campo.
  await admin.getByLabel("Cobertura (dias)").fill("200");
  await admin.getByLabel("Cobertura (dias)").press("Tab");
  await expect(admin.getByLabel("Cobertura (dias)")).toHaveAttribute("aria-invalid", "true");
  await admin.getByRole("group", { name: "Atalhos de cobertura" }).getByRole("button", { name: "30" }).click();
  await expect(admin.getByLabel("Cobertura (dias)")).toHaveValue("30");
  await settled(admin);

  // A vacina nova: só o mínimo pesa (20 doses), e a embalagem sugerida é 2 (10 doses cada).
  await expect(admin.getByText(data.vaccine, { exact: true }).first()).toBeVisible();
  await admin.locator("summary").filter({ hasText: data.vaccine }).first().click();
  await expect(admin.getByText(/mínimo \(20\)/).first()).toBeVisible();
  const line = admin.getByRole("group", { name: data.product });
  await expect(line.getByLabel("Embalagens")).toHaveValue("2");
  await line.getByLabel("Preço da embalagem (R$)").fill("45,00");
  await expect(line.getByText(/=\s*20 doses/)).toBeVisible();

  await admin.getByLabel("Buscar fornecedor").fill(data.supplier);
  await expect(
    admin.getByLabel("Fornecedor", { exact: true }).locator("option", { hasText: data.supplier }),
  ).toHaveCount(1);
  await admin.getByLabel("Fornecedor", { exact: true }).selectOption({ label: data.supplier });
  await expect(
    admin.getByText("O pedido nasce como rascunho e segue as alçadas de aprovação de sempre.", { exact: false }),
  ).toBeVisible();
  await visual(admin, "sugestão de compra");

  await admin.getByRole("button", { name: "Criar rascunho do pedido" }).click();
  await expect(admin).toHaveURL(/\/compras\/[0-9a-f-]{36}$/);
  const id = new URL(admin.url()).pathname.split("/").pop()!;
  const order = await a.get<PurchaseOrder>(`/purchase-orders/${id}`);
  expect(order.status).toBe("draft");
  expect(order.items).toHaveLength(1);
  expect(order.items[0]).toMatchObject({ packs: 2 });
});

test("etapa 3: a cotação pela sugestão, os rascunhos pela cotação e as telas novas na API real", async () => {
  test.setTimeout(300_000);
  const me = await api("").get<SessionContext>("/me");
  const fortaleza = me.units.find((u) => u.name.startsWith("Demo Fortaleza"))!;
  const a = api(fortaleza.id);

  // "Pedir cotação" só abre o diálogo preenchido; quem grava é "Criar cotação".
  await admin.goto("/compras/sugestao");
  await settled(admin);
  const line = admin.getByRole("group", { name: data.product });
  await line.getByLabel("Embalagens").fill("2");
  await admin.getByRole("button", { name: "Pedir cotação", exact: true }).click();
  const dialog = admin.getByRole("dialog");
  await expect(dialog.getByLabel("Apresentação 1")).not.toHaveValue("");
  await expect(dialog.getByLabel("Embalagens 1")).toHaveValue("2");
  await dialog.getByLabel("Buscar fornecedor").fill(data.supplier);
  await dialog.getByRole("checkbox", { name: data.supplier }).check();
  await dialog.getByRole("button", { name: "Criar cotação", exact: true }).click();
  await expect(admin).toHaveURL(/\/compras\/cotacoes\/[0-9a-f-]{36}$/);
  const quoteId = new URL(admin.url()).pathname.split("/").pop()!;
  await settled(admin);
  expect((await a.get<PurchaseQuote>(`/purchase-quotes/${quoteId}`)).status).toBe("open");

  // A proposta do fornecedor, digitada a partir do que ele respondeu por e-mail ou WhatsApp.
  await admin.getByRole("button", { name: `Registrar proposta de ${data.supplier}` }).click();
  const response = admin.getByRole("dialog");
  await response.getByLabel(`${data.product} — preço da embalagem (R$)`).fill("45,00");
  await response.getByLabel("Frete (R$)").fill("12,00");
  await response.getByRole("button", { name: "Salvar proposta", exact: true }).click();
  await expect(response).toHaveCount(0);
  await settled(admin);
  await visual(admin, "detalhe da cotação");

  // Os rascunhos só depois da confirmação; a alçada é a de sempre e nada vai ao fornecedor.
  await admin.getByRole("button", { name: "Menor preço de cada item", exact: true }).click();
  await admin.getByRole("button", { name: "Gerar rascunhos dos pedidos", exact: true }).click();
  const confirm = admin.getByRole("dialog");
  await expect(confirm).toContainText("nada é enviado ao fornecedor");
  await confirm.getByRole("button", { name: "Confirmar e gerar rascunhos", exact: true }).click();
  await expect(admin.getByRole("heading", { name: "Pedidos gerados", exact: true })).toBeVisible();
  const quote = await a.get<PurchaseQuote>(`/purchase-quotes/${quoteId}`);
  expect(quote.status).toBe("ordered");
  expect(quote.orders).toHaveLength(1);
  const order = await a.get<PurchaseOrder>(`/purchase-orders/${quote.orders[0]!.id}`);
  expect(order.status).toBe("draft");
  expect(order.items).toHaveLength(1);
  expect(order.items[0]).toMatchObject({ packs: 2 });

  // As telas novas leem a API real sem estado de erro (o contrato das respostas confere na fachada).
  for (const [url, title] of [
    ["/compras/cotacoes", "Cotações"],
    ["/compras/comparativo", "Comparativo de fornecedores"],
    ["/estoque/transferencias/sugestoes", "Sugestões de transferência"],
    ["/estoque/minimos", "Mínimo, ideal e máximo"],
    ["/estoque/custo-medio", "Custo médio"],
    ["/estoque/margens", "Margens e tributos"],
    ["/estoque/curva-abc", "Curva ABC"],
    ["/estoque/rentabilidade", "Rentabilidade"],
  ] as const) {
    await admin.goto(url);
    await expect(admin.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await settled(admin);
    await expect(admin.getByRole("button", { name: "Tentar novamente" }), url).toHaveCount(0);
  }
  await expect(admin.getByRole("heading", { name: "Resumo do período", exact: true })).toBeVisible();
  await visual(admin, "rentabilidade");
});
