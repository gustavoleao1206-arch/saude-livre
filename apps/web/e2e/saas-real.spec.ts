// E2E de ponta a ponta da ADMINISTRAÇÃO SAAS (M15, T-0059; ADR-0027, ADR-0029 e ADR-0031) contra a API REAL (só com
// E2E_FULLSTACK=1). Projeto `fullstack-saas`: roda depois do fluxo-real.spec.ts e continua com a conta do administrador
// do `bootstrap --demo`. Cobre:
// - a marca da rede: nome de exibição e logotipo, que aparecem na barra lateral, e a remoção;
// - a exportação da rede: o pedido com o aviso dos dados pessoais, a recusa do segundo pedido e o cancelamento;
// - os limites: sem limite (o padrão), nenhum aviso nas listas de usuários e de unidades.
// Em cada tela nova: axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
import { randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { CSRF_HEADER, CSRF_HEADER_VALUE, TENANT_EXPORT_STATUS_LABELS, type TenantExportList } from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const IP = "192.0.2.95";

test.describe.configure({ mode: "serial" });
test.use({ reducedMotion: "reduce" });

const tag = randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase();
let account: FullstackAdminState;
let ctx: BrowserContext;
let admin: Page;

/** Um PNG de verdade (RGB, uma cor), para o logotipo: a API confere o formato e as dimensões. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8 bits por canal
  header[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x2a)]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", pixels),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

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

async function apiGet<T>(path: string): Promise<T> {
  const res = await ctx.request.get(`/api/v1${path}`, {
    headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN },
  });
  expect(res.status(), `GET ${path}`).toBe(200);
  return (await res.json()) as T;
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

test("a marca da rede: o nome e o logotipo aparecem na barra lateral e saem ao remover", async () => {
  test.setTimeout(240_000);
  await admin.goto("/login");
  // Endereço sem rede cadastrada: a marca do produto e o aviso de demonstração (a rede do bootstrap --demo).
  await expect(admin.getByText("Ambiente de demonstração · dados fictícios")).toBeVisible();
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  // Uma rede só: nada de "Escolha a rede".
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  await admin.goto("/configuracoes");
  await admin.getByRole("link", { name: "Marca da rede", exact: true }).click();
  await expect(admin).toHaveURL(/\/configuracoes\/marca$/);
  await settled(admin);
  await expect(admin.getByText("Nenhum endereço cadastrado.")).toBeVisible();
  await visual(admin, "marca da rede");

  const name = `Rede E2E ${tag}`;
  const status = admin.getByRole("status").filter({ hasText: "Marca atualizada." });
  await admin.getByLabel("Nome de exibição").fill(name);
  await admin.getByRole("button", { name: "Salvar nome" }).click();
  await expect(status).toBeVisible();
  // Sem logotipo próprio, a barra continua com a marca da Saúde Livre (a imagem carrega de verdade).
  const productBrand = admin.getByRole("link", { name: "Saúde Livre CRM — início" });
  const sidebarBrand = admin.getByRole("link", { name: `${name} — início` });
  await expect(productBrand).toBeVisible();
  await expect
    .poll(() => productBrand.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(sidebarBrand).toHaveCount(0);

  // Nome com 1 caractere: a validação do contrato, sem chamar a API.
  await admin.getByLabel("Nome de exibição").fill("X");
  await admin.getByRole("button", { name: "Salvar nome" }).click();
  // Na área principal: o anunciador de rotas do Next também tem role="alert".
  await expect(admin.getByRole("main").getByRole("alert")).toContainText("2 caracteres");
  await expect(productBrand).toBeVisible();

  await admin.getByLabel("Enviar logotipo").setInputFiles({
    name: "logotipo.png",
    mimeType: "image/png",
    buffer: png(48, 32),
  });
  await expect(admin.getByText(/48 × 32\s+pixels/)).toBeVisible();
  await expect(admin.getByText(/^SHA-256: [0-9a-f]{64}$/)).toBeVisible();
  // O logotipo da barra vem da mesma origem e carrega (a imagem existe de verdade).
  const logo = sidebarBrand.locator("img");
  await expect(logo).toHaveAttribute("src", /^\/api\/v1\//);
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(48);
  await visual(admin, "marca da rede com logotipo");

  await admin.getByRole("button", { name: "Remover", exact: true }).click();
  await expect(admin.getByLabel("Enviar logotipo")).toBeVisible();
  await expect(sidebarBrand).toHaveCount(0);
  await expect(productBrand).toBeVisible();

  // Vazio volta ao nome da rede; sem logotipo, a barra segue com a marca da Saúde Livre.
  await admin.getByLabel("Nome de exibição").fill("");
  await admin.getByRole("button", { name: "Salvar nome" }).click();
  await expect(productBrand).toBeVisible();
});

test("a exportação da rede: o pedido avisa dos dados pessoais, não repete e pode ser cancelado", async () => {
  test.setTimeout(240_000);
  await admin.goto("/configuracoes");
  await admin.getByRole("link", { name: "Exportação da rede", exact: true }).click();
  await expect(admin).toHaveURL(/\/configuracoes\/exportacao$/);
  await settled(admin);
  await expect(admin.getByText("A senha do ZIP chega por telefone ou pessoalmente, nunca pelo sistema.")).toBeVisible();
  await visual(admin, "exportação da rede");

  await admin.getByRole("button", { name: "Pedir exportação completa" }).click();
  let dialog = admin.getByRole("dialog");
  await expect(dialog).toContainText("O arquivo terá dados pessoais e de saúde de todas as pessoas da rede.");
  await dialog.getByRole("button", { name: "Confirmar" }).click();
  await expect(dialog).toBeHidden();
  const item = admin.getByRole("article");
  await expect(item.getByRole("heading", { name: TENANT_EXPORT_STATUS_LABELS.requested })).toBeVisible();
  await expect(item).toContainText("Downloads: 0 de 5");
  // Pedida (ainda não pronta): nada de baixar nem de confirmar o recebimento.
  await expect(item.getByRole("button", { name: "Baixar" })).toHaveCount(0);
  await expect(item.getByRole("button", { name: "Confirmar recebimento" })).toHaveCount(0);
  await visual(admin, "exportação pedida");

  // Uma aberta por vez: a recusa da API aparece no diálogo.
  await admin.getByRole("button", { name: "Pedir exportação completa" }).click();
  dialog = admin.getByRole("dialog");
  await dialog.getByRole("button", { name: "Confirmar" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toBeHidden();
  const open = await apiGet<TenantExportList>("/tenant-exports");
  expect(open.items.filter((e) => e.status === "requested")).toHaveLength(1);

  await item.getByRole("button", { name: "Cancelar", exact: true }).click();
  dialog = admin.getByRole("dialog");
  await expect(dialog).toContainText("Cancelar a exportação");
  await dialog.getByRole("button", { name: "Confirmar" }).click();
  await expect(dialog).toBeHidden();
  await expect(item.getByRole("heading", { name: TENANT_EXPORT_STATUS_LABELS.canceled })).toBeVisible();
  // O foco volta a um ponto estável da tela.
  await expect(admin.getByRole("button", { name: "Atualizar lista" })).toBeFocused();
  const after = await apiGet<TenantExportList>("/tenant-exports");
  expect(after.items[0]?.status).toBe("canceled");
});

test("os limites: sem limite na rede, nenhum aviso em usuários e unidades", async () => {
  await admin.goto("/usuarios");
  await settled(admin);
  await expect(admin.getByRole("button", { name: "Novo usuário" })).toBeVisible();
  await expect(admin.getByText(/A rede usa \d+ de \d+/)).toHaveCount(0);
  await admin.goto("/unidades");
  await settled(admin);
  await expect(admin.getByRole("button", { name: "Nova unidade" })).toBeVisible();
  await expect(admin.getByText(/A rede usa \d+ de \d+/)).toHaveCount(0);
});
