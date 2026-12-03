// E2E de ponta a ponta da REDEFINIÇÃO DE SENHA POR E-MAIL (ADR-0035, T-0061) contra a API REAL (só com
// E2E_FULLSTACK=1). Projeto `fullstack-password-reset`: roda depois da agenda e usa a conta do administrador do
// `bootstrap --demo` para criar uma Recepção sem MFA. O e-mail é o simulado do `scripts/e2e-fullstack.sh`: cada
// mensagem vira um JSON em `E2E_MAIL_OUTBOX_DIR` (só fora de produção; com CI=1 o envio fica desligado e o spec pula).
// Cobre:
// - "Esqueci a senha" no login leva ao pedido; a resposta é a mesma para um e-mail sem conta, que não recebe nada;
// - o link do e-mail (token no fragmento, que sai da barra), a senha nova, o aviso "senha alterada" e o login com ela;
// - o link de uso único e a senha antiga recusada;
// - axe (WCAG 2.2 AA) e nenhuma rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type CreateUserResponse,
  type RoleList,
  type SessionContext,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
const OUTBOX = process.env.E2E_MAIL_OUTBOX_DIR;
// IPs de documentação (RFC 5737), diferentes dos outros specs de ponta a ponta.
const IP = { admin: "192.0.2.110", person: "192.0.2.111" } as const;
const FIRST_PASSWORD = `Senha primeira ${randomUUID()}`;
const NEW_PASSWORD = `Senha redefinida ${randomUUID()}`;
const tag = randomUUID().slice(0, 8);
const EMAIL = `redefinir.${tag}@rede-demo.test`;

test.describe.configure({ mode: "serial" });
test.use({ reducedMotion: "reduce" });
test.skip(!OUTBOX, "o e-mail simulado só vale fora de produção (sem CI=1)");

let account: FullstackAdminState;
const ctx: Partial<Record<keyof typeof IP, BrowserContext>> = {};
let person: Page;

const newContext = (browser: import("@playwright/test").Browser, ip: string) =>
  browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    reducedMotion: "reduce",
    extraHTTPHeaders: { "X-Forwarded-For": ip },
  });

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  ctx.admin = await newContext(browser, IP.admin);
  ctx.person = await newContext(browser, IP.person);
  person = await ctx.person.newPage();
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

/** As mensagens da caixa simulada para um endereço, da mais antiga. */
function outbox(to: string): { subject: string; text: string }[] {
  let names: string[] = [];
  try {
    names = readdirSync(OUTBOX!).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  return names
    .sort()
    .map((n) => JSON.parse(readFileSync(join(OUTBOX!, n), "utf8")) as { to: string; subject: string; text: string })
    .filter((m) => m.to.toLowerCase() === to.toLowerCase());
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

async function signIn(p: Page, email: string, password: string) {
  await p.goto("/login");
  await p.getByLabel("E-mail", { exact: true }).fill(email);
  await p.getByLabel("Senha", { exact: true }).fill(password);
  await p.getByRole("button", { name: "Entrar", exact: true }).click();
}

test("o administrador cria uma Recepção, que troca a senha provisória", async () => {
  test.setTimeout(300_000);
  const admin = await ctx.admin!.newPage();
  await signIn(admin, ADMIN_EMAIL, account.password);
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);

  const me = (await (await admin.request.get("/api/v1/me")).json()) as SessionContext;
  const mcz = me.units.find((u) => u.code === "MCZ-01")!;
  const headers = { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN, "X-Unit-Id": me.activeUnitId };
  const roles = (await (await admin.request.get("/api/v1/roles", { headers })).json()) as RoleList;
  const reception = roles.items.find((r) => r.isSystem && r.name === "Recepção")!;
  const created = await admin.request.post("/api/v1/users", {
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    data: { name: `Redefinir Senha ${tag}`, email: EMAIL, memberships: [{ roleId: reception.id, unitId: mcz.id }] },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { credentials } = (await created.json()) as CreateUserResponse;

  await signIn(person, EMAIL, credentials.temporaryPassword);
  await expect(person).toHaveURL(/\/login\/nova-senha$/);
  await person.getByLabel("Nova senha", { exact: true }).fill(FIRST_PASSWORD);
  await person.getByLabel("Confirme a nova senha").fill(FIRST_PASSWORD);
  await person.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(person).toHaveURL(/\/dashboard$/);
  await ctx.person!.clearCookies();
});

test("o pedido do link responde igual, com e sem conta, e só a conta recebe", async () => {
  test.setTimeout(120_000);
  await person.goto("/login");
  await person.getByRole("link", { name: "Esqueci a senha" }).click();
  await expect(person).toHaveURL(/\/esqueci-a-senha$/);
  await expect(person.getByRole("heading", { name: "Esqueceu a senha?" })).toBeVisible();
  await visual(person, "Esqueceu a senha?");

  // Um e-mail sem conta: a mesma mensagem, nenhum e-mail.
  const nobody = `ninguem.${tag}@rede-demo.test`;
  await person.getByLabel("E-mail", { exact: true }).fill(nobody);
  await person.getByRole("button", { name: "Enviar link" }).click();
  const sent = person.getByText(/Se houver uma conta com esse e-mail/);
  await expect(sent).toBeVisible();
  const generic = await sent.textContent();
  expect(new URL(person.url()).search).toBe("");

  await person.goto("/esqueci-a-senha");
  await person.getByLabel("E-mail", { exact: true }).fill(EMAIL);
  await person.getByRole("button", { name: "Enviar link" }).click();
  await expect(person.getByText(/Se houver uma conta com esse e-mail/)).toHaveText(generic!);
  await visual(person, "pedido enviado");

  await expect.poll(() => outbox(EMAIL).length, { timeout: 15_000 }).toBe(1);
  expect(outbox(nobody)).toHaveLength(0);
});

test("o link do e-mail cria a senha nova, uma vez só, e a antiga deixa de valer", async () => {
  test.setTimeout(120_000);
  const [mail] = outbox(EMAIL);
  const link = mail!.text.match(/https?:\/\/\S+\/redefinir-senha#token=\S+/)?.[0];
  expect(link, mail!.text).toBeTruthy();
  expect(new URL(link!).origin).toBe(new URL(WEB_ORIGIN).origin);

  await person.goto(link!);
  await expect(person.getByLabel("Nova senha", { exact: true })).toBeVisible();
  // O token sai da barra na hora (fica só na memória da tela).
  await expect.poll(() => new URL(person.url()).hash).toBe("");
  await visual(person, "Redefinir senha");
  await person.getByLabel("Nova senha", { exact: true }).fill(NEW_PASSWORD);
  await person.getByLabel("Confirme a nova senha").fill(NEW_PASSWORD);
  await person.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(person.getByText("Senha alterada. Entre com a senha nova.")).toBeVisible();
  await visual(person, "senha alterada");
  await expect.poll(() => outbox(EMAIL).length, { timeout: 15_000 }).toBe(2);
  expect(outbox(EMAIL)[1]!.text).not.toContain("redefinir-senha#token=");

  // Uso único: o mesmo link não vale de novo. Sai da página antes: de /redefinir-senha para o mesmo caminho com
  // `#token=` o navegador só troca o fragmento, sem carregar a tela de novo (clicar no e-mail abre uma carga nova).
  await person.goto("/login");
  await person.goto(link!);
  await person.getByLabel("Nova senha", { exact: true }).fill(`${NEW_PASSWORD} outra`);
  await person.getByLabel("Confirme a nova senha").fill(`${NEW_PASSWORD} outra`);
  await person.getByRole("button", { name: "Salvar nova senha" }).click();
  await expect(person.getByRole("link", { name: "Pedir outro link" })).toBeVisible();

  // A senha antiga não entra; a nova entra direto (a Recepção não tem MFA).
  await signIn(person, EMAIL, FIRST_PASSWORD);
  await expect(person.getByText("E-mail ou senha incorretos.")).toBeVisible();
  await signIn(person, EMAIL, NEW_PASSWORD);
  await expect(person).toHaveURL(/\/dashboard$/);
  await settled(person);
});
