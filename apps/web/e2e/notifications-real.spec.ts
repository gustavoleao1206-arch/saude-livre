// E2E de ponta a ponta da CENTRAL DE AVISOS (ADR-0025, T-0052) contra a API REAL (só com E2E_FULLSTACK=1). Projeto
// `fullstack-notifications`: roda depois do fluxo-real.spec.ts e continua com a conta do administrador do
// `bootstrap --demo`. O administrador prepara pela API uma transferência da REC para a MCZ (a unidade ativa dele) e
// confere o sino, o painel (que marca os vistos), a lista e a rotina desligada. Em cada tela nova: axe (WCAG 2.2 AA) e
// nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
import { randomInt, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  isValidCnpj,
  nfeAccessKeyCheckDigit,
  type SessionContext,
  type StockBalancePage,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IPs de documentação (RFC 5737), diferentes dos outros specs de ponta a ponta.
const IP = { admin: "192.0.2.90" } as const;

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
  vaccine: `Vacina Avisos ${tag}`,
  product: `Apresentação Avisos ${tag}`,
  supplier: `Distribuidora Avisos ${tag}`,
  supplierCnpj: fictitiousCnpj(),
  gtin: fictitiousGtin(),
  lot: `AV${tag}1`,
};
let mcz = "";
let rec = "";
let transferNumber = 0;

let account: FullstackAdminState;
const ctx: Partial<Record<keyof typeof IP, BrowserContext>> = {};
const page: Partial<Record<keyof typeof IP, Page>> = {};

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

test("o sino mostra a transferência a receber, o painel marca os vistos e a lista tem o aviso", async () => {
  test.setTimeout(240_000);
  const admin = page.admin!;
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  const me = await api(ctx.admin!, "").get<SessionContext>("/me");
  // Destino: a unidade ativa do administrador; origem: outra unidade do mesmo CNPJ.
  const active = me.units.find((u) => u.id === me.activeUnitId)!;
  const origin = me.units.find((u) => u.id !== active.id && u.legalEntityCnpj === active.legalEntityCnpj)!;
  mcz = active.id;
  rec = origin.id;
  const a = api(ctx.admin!, rec);
  const vaccine = await a.create<{ id: string }>("/vaccines", { name: data.vaccine, route: "intramuscular" });
  const product = await a.create<{ id: string }>("/vaccine-products", {
    vaccineId: vaccine.id,
    manufacturer: `Laboratório Avisos ${tag}`,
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
  const first43 = `27${yesterday.slice(2, 4)}${yesterday.slice(5, 7)}${data.supplierCnpj}55001${String(6543).padStart(9, "0")}187654321`;
  await a.create("/stock/receipts", {
    unitId: rec,
    supplierId: supplier.id,
    invoice: {
      accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
      number: 6543,
      series: 1,
      issuedOn: yesterday,
      issuerCnpj: data.supplierCnpj,
      recipientCnpj: origin.legalEntityCnpj,
      total: "50.00",
    },
    arrivalTemperatureC: 5,
    withoutOrderReason: "Estoque do E2E da central de avisos",
    items: [
      {
        productId: product.id,
        commercialUnit: "dose",
        quantity: 5,
        costs: { product: "50.00" },
        lots: [{ lotNumber: data.lot, expiresOn: "2099-06-30", doses: 5 }],
      },
    ],
  });
  const balances = await a.get<StockBalancePage>(`/stock/balances?unitId=${rec}`);
  const lotId = balances.items.find((b) => b.lot.lotNumber === data.lot)!.lot.id;
  const sent = await a.create<{ number: number }>("/stock/transfers", {
    fromUnitId: rec,
    toUnitId: mcz,
    lines: [{ lotId, doses: 2 }],
    temperature: 5,
  });
  transferNumber = sent.number;
  const message = `Transferência nº ${String(transferNumber)} a receber`;

  await admin.goto("/dashboard");
  const bell = admin.getByRole("button", { name: /^Avisos: \d+ não vistos?$/ });
  await expect(bell).toBeVisible();
  const unseenNow = async () =>
    Number((await admin.getByRole("button", { name: /^Avisos:/ }).getAttribute("aria-label"))!.match(/\d+/)![0]);
  // A leitura do sino chega depois da página: espera a contagem com a transferência.
  await expect.poll(unseenNow).toBeGreaterThanOrEqual(1);
  const before = await unseenNow();
  await visual(admin, "barra de cima com o sino");
  await bell.click();
  await expect(admin.getByText(message).first()).toBeVisible();
  await visual(admin, "painel do sino");
  await admin.getByRole("button", { name: "Fechar avisos" }).click();
  // Abrir o painel marca como vistos os avisos mostrados.
  await expect
    .poll(async () =>
      Number((await admin.getByRole("button", { name: /^Avisos:/ }).getAttribute("aria-label"))!.match(/\d+/)![0]),
    )
    .toBeLessThan(before);

  await admin.goto("/avisos");
  await settled(admin);
  await expect(admin.getByText(message).first()).toBeVisible();
  await visual(admin, "lista de avisos");
});

test("a rotina desligada some da lista, e a configuração é do Administrador", async () => {
  test.setTimeout(240_000);
  const admin = page.admin!;
  await admin.goto("/configuracoes/avisos");
  await settled(admin);
  await visual(admin, "rotinas de avisos");
  const toggle = admin.getByRole("switch", { name: "Transferência a receber" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await admin.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(admin.getByText("Transferência a receber").first()).toBeVisible();
  const routineEnabled = async () =>
    (
      await api(ctx.admin!, mcz).get<{ items: { routine: string; enabled: boolean }[] }>("/notification-settings")
    ).items.find((r) => r.routine === "transfer_to_receive")!.enabled;
  // Folga para a primeira chamada da API por um contexto novo (no macOS, a resolução de localhost já levou 5 s).
  await expect.poll(routineEnabled, { timeout: 20_000 }).toBe(false);
  await admin.goto("/avisos");
  await settled(admin);
  await expect(admin.getByText(`Transferência nº ${String(transferNumber)} a receber`)).toHaveCount(0);
  // Religa, para não mudar a rede dos outros specs.
  await admin.goto("/configuracoes/avisos");
  await settled(admin);
  await admin.getByRole("switch", { name: "Transferência a receber" }).click();
  await admin.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          await api(ctx.admin!, mcz).get<{ items: { routine: string; enabled: boolean }[] }>("/notification-settings")
        ).items.find((s) => s.routine === "transfer_to_receive")!.enabled,
      { timeout: 20_000 },
    )
    .toBe(true);
});
