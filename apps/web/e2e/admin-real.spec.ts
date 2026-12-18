// E2E de ponta a ponta da ADMINISTRAÇÃO contra a API REAL (só com E2E_FULLSTACK=1; ver README,
// "Testes E2E"). Projeto `fullstack-admin`: roda depois do fluxo-real.spec.ts e continua com a conta
// do administrador do `bootstrap --demo` que ele preparou (support/fullstack-state.ts). Dados
// fictícios, com nomes sorteados a cada execução. A API roda com TRUST_PROXY=loopback e cada navegador
// manda o X-Forwarded-For que a borda gravaria (como no fluxo-real).
//
// Fluxo (testes em série, sobre os mesmos navegadores):
// 1. o administrador entra com a senha e o TOTP;
// 2. cadastra um CNPJ alfanumérico e uma unidade nele (Idempotency-Key em cada criação);
// 3. cadastra um usuário de unidade (Recepção) e vê a senha provisória uma única vez;
// 4. esse usuário entra com a senha provisória, troca a senha e só vê o que o papel permite: sem o
//    menu de Administração, /usuarios mostra "sem acesso" sem chamar a API, e a API recusa a rota;
// 4b. com a sessão dele aberta, o administrador acrescenta um papel sensível (Gerente de unidade): a
//    próxima navegação leva ao cadastro do MFA com o mesmo cookie (a API não troca o token na recusa
//    do GET /me), a sessão rebaixada confirma a senha atual (revisão final do M01, S2) e o cadastro
//    devolve a área logada com o papel novo, sem novo login (token novo);
// 5. o administrador gera nova senha provisória (encerra a sessão do usuário e a senha antiga deixa
//    de valer) e desativa o usuário (a senha nova responde "conta desativada");
// 6. cria um papel de unidade, com as permissões só de rede bloqueadas;
// 7. altera as configurações de segurança;
// 8. filtra a auditoria e encontra o evento de cada ação, inclusive o acesso negado, sem senha nos detalhes.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page, type Response } from "@playwright/test";
import {
  AUDIT_ACTION_LABELS,
  PERMISSION_CATALOG,
  formatCnpj,
  isValidCnpj,
  problemCodeInfo,
  type AuditAction,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
const ADMIN_NAME = process.env.E2E_ADMIN_NAME ?? "Luis Thiago Leão Amorim";
// IPs de documentação (RFC 5737), diferentes dos usados pelo fluxo-real.
const ADMIN_IP = "192.0.2.10";
const STAFF_IP = "192.0.2.20";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIN_LINKS = ["Unidades", "Usuários", "Papéis e permissões", "Auditoria", "Configurações"];

test.describe.configure({ mode: "serial" });

/** CNPJ alfanumérico fictício com dígitos verificadores válidos (base sorteada). */
function fictitiousCnpj(): string {
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (;;) {
    const base = Array.from({ length: 12 }, () => chars[randomInt(chars.length)]).join("");
    for (let dv = 0; dv < 100; dv += 1) {
      const candidate = base + String(dv).padStart(2, "0");
      if (isValidCnpj(candidate)) return candidate;
    }
  }
}

// Cadastros desta execução (sorteados: uma nova tentativa não esbarra nos da anterior).
const tag = randomUUID().slice(0, 6).toUpperCase();
const data = {
  cnpj: fictitiousCnpj(),
  corporateName: `Clínica E2E ${tag} Ltda`,
  tradeName: `Clínica E2E ${tag}`,
  unitName: `E2E Natal ${tag}`,
  unitCode: `E2E-${tag}`,
  userName: `Recepção E2E ${tag}`,
  userEmail: `recepcao-${tag.toLowerCase()}@rede-demo.test`,
  roleName: `Consulta E2E ${tag}`,
};
// Senhas da conta criada: as provisórias vêm da API (só em memória); a escolhida é gerada na hora.
const staff = { firstTemporary: "", resetTemporary: "", password: `Frase E2E ${randomUUID()}`, detailPath: "" };

let account: FullstackAdminState;
/** Tudo o que os navegadores escreveram no console (a senha provisória nunca pode aparecer). */
const consoleLines: string[] = [];
let adminContext: BrowserContext;
let admin: Page;
let staffContext: BrowserContext;
let staffPage: Page;

async function newBrowser(browser: Browser, forwardedFor: string) {
  const context = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    extraHTTPHeaders: { "X-Forwarded-For": forwardedFor },
  });
  const page = await context.newPage();
  page.on("console", (message) => consoleLines.push(message.text()));
  return { context, page };
}

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  ({ context: adminContext, page: admin } = await newBrowser(browser, ADMIN_IP));
  ({ context: staffContext, page: staffPage } = await newBrowser(browser, STAFF_IP));
});
test.afterAll(async () => {
  await adminContext?.close();
  await staffContext?.close();
});

/** Próximo código TOTP aceitável (a API recusa repetir um passo); o passo usado fica gravado. */
async function nextTotp(): Promise<string> {
  let current = totpStep();
  const step = reserveAdminTotpStep();
  while (step > current + 1) {
    await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
    current = totpStep();
  }
  account.lastTotpStep = step;
  return totpAtStep(account.secret, step);
}

// A resposta que abre a sessão (`authenticated`) é conferida pelo status e pelo /dashboard, sem ler o corpo: ao
// entrar, o web troca o documento (navegação completa) e o corpo some junto.
async function login(target: Page, email: string, password: string) {
  await target.goto("/login");
  await target.getByLabel("E-mail", { exact: true }).fill(email);
  await target.getByLabel("Senha", { exact: true }).fill(password);
  const response = target.waitForResponse((r) => r.url().endsWith("/api/v1/auth/login"));
  await target.getByRole("button", { name: "Entrar", exact: true }).click();
  return response;
}

/** Resposta da API (pelo /api/* do web) com o método e o caminho informados. */
const apiResponse = (target: Page, method: string, path: RegExp) =>
  target.waitForResponse((r) => r.request().method() === method && path.test(new URL(r.url()).pathname));

/** Criação com sucesso e uma Idempotency-Key (UUID) enviada pelo navegador. */
function expectCreated(response: Response, status = 201) {
  expect(response.status()).toBe(status);
  expect(response.request().headers()["idempotency-key"]).toMatch(UUID);
}

/** Resposta com senha provisória: nenhum cache (navegador, proxy ou Next) pode guardá-la. */
function expectNotCached(response: Response) {
  expect(response.headers()["cache-control"]).toContain("no-store");
}

/** A senha provisória só existe na tela: nem na URL, nem no armazenamento do navegador, nem em cookies. */
async function expectNotStored(target: Page, secret: string) {
  expect(target.url()).not.toContain(secret);
  const stored = await target.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie]),
  );
  expect(stored).not.toContain(secret);
  expect(JSON.stringify(await target.context().cookies())).not.toContain(secret);
}

/** Confere e fecha o diálogo da senha provisória (Escape não fecha antes de "Anotei a senha"). */
async function acknowledgePassword(target: Page, secret: string) {
  const dialog = target.getByRole("dialog", { name: "Senha provisória" });
  await expect(dialog.getByText(secret, { exact: true })).toBeVisible();
  await expect(dialog.getByText(/^Válida até .+ \(72 horas\)\.$/)).toBeVisible();
  await expectNotStored(target, secret);
  await target.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Anotei a senha").check();
  await dialog.getByRole("button", { name: "Concluir" }).click();
  await expect(dialog).toBeHidden();
  await expect(target.getByText(secret)).toHaveCount(0);
}

async function confirm(target: Page, label: string) {
  await target.getByRole("button", { name: label, exact: true }).click();
  await target.getByRole("dialog", { name: label }).getByRole("button", { name: "Confirmar" }).click();
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("o administrador entra com a senha e o TOTP e vê o menu de Administração", async () => {
  test.setTimeout(120_000);
  const response = await login(admin, ADMIN_EMAIL, account.password);
  expect(await response.json()).toEqual({ status: "mfa_required" });
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  const verify = admin.waitForResponse((r) => r.url().endsWith("/api/v1/auth/mfa/verify"));
  // Seis dígitos enviam sozinhos.
  await admin.getByLabel("Código do autenticador").fill(await nextTotp());
  expect((await verify).status()).toBe(200);
  await expect(admin).toHaveURL(/\/dashboard$/);
  const nav = admin.getByRole("navigation", { name: "Navegação principal" });
  for (const label of ADMIN_LINKS) await expect(nav.getByRole("link", { name: label, exact: true })).toBeVisible();
});

test("cadastra um CNPJ alfanumérico e uma unidade nele", async () => {
  await test.step("CNPJ", async () => {
    await admin.goto("/unidades");
    await admin.getByRole("tab", { name: "Pessoas jurídicas (CNPJ)" }).click();
    await admin.getByRole("button", { name: "Novo CNPJ" }).click();
    const sheet = admin.getByRole("dialog", { name: "Novo CNPJ" });
    await sheet.getByLabel("CNPJ", { exact: true }).fill(formatCnpj(data.cnpj));
    await sheet.getByLabel("Razão social").fill(data.corporateName);
    await sheet.getByLabel("Nome fantasia (opcional)").fill(data.tradeName);
    const created = apiResponse(admin, "POST", /^\/api\/v1\/legal-entities$/);
    await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
    const response = await created;
    expectCreated(response);
    expect(await response.json()).toMatchObject({
      cnpj: data.cnpj,
      corporateName: data.corporateName,
      tradeName: data.tradeName,
      status: "active",
    });
    await expect(sheet).toBeHidden();
    await expect(admin.getByText(data.corporateName, { exact: true })).toBeVisible();
  });

  await test.step("unidade no CNPJ novo", async () => {
    await admin.getByRole("tab", { name: "Unidades", exact: true }).click();
    await admin.getByRole("button", { name: "Nova unidade" }).click();
    const sheet = admin.getByRole("dialog", { name: "Nova unidade" });
    await sheet
      .getByLabel("Pessoa jurídica (CNPJ)")
      .selectOption({ label: `${formatCnpj(data.cnpj)} · ${data.tradeName}` });
    await sheet.getByLabel("Nome da unidade").fill(data.unitName);
    await sheet.getByLabel("Código", { exact: true }).fill(data.unitCode.toLowerCase());
    await sheet.getByLabel("Cidade").fill("Natal");
    await sheet.getByLabel("UF", { exact: true }).selectOption("RN");
    await sheet.getByLabel("Fuso horário").selectOption("America/Fortaleza");
    const created = apiResponse(admin, "POST", /^\/api\/v1\/units$/);
    await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
    const response = await created;
    expectCreated(response);
    expect(await response.json()).toMatchObject({
      name: data.unitName,
      code: data.unitCode,
      uf: "RN",
      status: "active",
    });
    await expect(sheet).toBeHidden();
    await expect(admin.getByText(data.unitName, { exact: true })).toBeVisible();
  });
});

test("cadastra um usuário de unidade (Recepção) e vê a senha provisória uma única vez", async () => {
  // Navegação completa: a sessão (GET /me) já traz a unidade nova para os vínculos.
  await admin.goto("/usuarios");
  await admin.getByRole("button", { name: "Novo usuário" }).click();
  const sheet = admin.getByRole("dialog", { name: "Novo usuário" });
  await sheet.getByLabel("Nome completo").fill(data.userName);
  await sheet.getByLabel("E-mail", { exact: true }).fill(data.userEmail.toUpperCase());
  await sheet.getByLabel("Papel do vínculo 1").selectOption({ label: "Recepção" });
  await sheet.getByLabel("Unidade do vínculo 1").selectOption({ label: data.unitName });
  const created = apiResponse(admin, "POST", /^\/api\/v1\/users$/);
  await sheet.getByRole("button", { name: "Criar usuário" }).click();
  const response = await created;
  expectCreated(response);
  expectNotCached(response);
  const body = (await response.json()) as {
    user: { email: string; mustChangePassword: boolean; mfaRequired: boolean };
    credentials: { temporaryPassword: string };
  };
  expect(body.user).toMatchObject({ email: data.userEmail, mustChangePassword: true, mfaRequired: false });
  staff.firstTemporary = body.credentials.temporaryPassword;
  await acknowledgePassword(admin, staff.firstTemporary);

  // O detalhe do usuário não traz a senha de novo (nem na tela, nem na resposta da API).
  await admin.getByLabel("Buscar usuários").fill(data.userName);
  const detail = apiResponse(admin, "GET", /^\/api\/v1\/users\/[0-9a-f-]{36}$/);
  await admin.getByRole("link", { name: data.userName, exact: true }).click();
  expect(await (await detail).text()).not.toContain(staff.firstTemporary);
  await expect(admin.getByRole("heading", { name: data.userName, exact: true })).toBeVisible();
  await expect(admin.getByText("Troca de senha pendente", { exact: true })).toBeVisible();
  await expect(admin.getByText(staff.firstTemporary)).toHaveCount(0);
  staff.detailPath = new URL(admin.url()).pathname;
  expect(staff.detailPath).toMatch(/^\/usuarios\/[0-9a-f-]{36}$/);
});

test("o usuário de unidade entra com a senha provisória, troca a senha e só vê o que o papel permite", async () => {
  await test.step("senha provisória → troca obrigatória → dashboard (Recepção: MFA opcional)", async () => {
    const response = await login(staffPage, data.userEmail, staff.firstTemporary);
    expect(await response.json()).toEqual({ status: "password_change_required" });
    await expect(staffPage).toHaveURL(/\/login\/nova-senha$/);
    await staffPage.getByLabel("Nova senha", { exact: true }).fill(staff.password);
    await staffPage.getByLabel("Confirme a nova senha").fill(staff.password);
    const changed = staffPage.waitForResponse((r) => r.url().endsWith("/api/v1/auth/password/change-required"));
    await staffPage.getByRole("button", { name: "Salvar nova senha" }).click();
    expect((await changed).status()).toBe(200);
    await expect(staffPage).toHaveURL(/\/dashboard$/);
    await expect(staffPage.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    await expect(staffPage.getByRole("combobox", { name: `Unidade ativa: ${data.unitName}` })).toBeVisible();
  });

  await test.step("menu sem Gestão e administração", async () => {
    const nav = staffPage.getByRole("navigation", { name: "Navegação principal" });
    await expect(nav.getByRole("link", { name: "Pacientes", exact: true })).toBeVisible();
    for (const label of ADMIN_LINKS) await expect(nav.getByRole("link", { name: label, exact: true })).toHaveCount(0);
    await expect(nav.getByText("Gestão e administração", { exact: true })).toHaveCount(0);
  });

  await test.step("/usuarios mostra 'sem acesso' sem buscar dados; a API recusa a rota", async () => {
    const adminCalls: string[] = [];
    const watch = (request: { url: () => string }) => {
      const path = new URL(request.url()).pathname;
      if (/^\/api\/v1\/(users|lookups|roles|permissions|units|legal-entities|audit-events|settings)/.test(path))
        adminCalls.push(path);
    };
    staffPage.on("request", watch);
    await staffPage.goto("/usuarios");
    await expect(staffPage.getByText("Você não tem acesso a esta área")).toBeVisible();
    await expect(staffPage.getByRole("button", { name: "Novo usuário" })).toHaveCount(0);
    staffPage.off("request", watch);
    expect(adminCalls).toEqual([]);

    const direct = await staffPage.request.get("/api/v1/users");
    expect(direct.status()).toBe(403);
    expect((await direct.json()).code).toBe("access.forbidden");
  });
});

test("papel sensível concedido com a sessão aberta: a próxima navegação leva ao cadastro do MFA, sem novo login", async () => {
  test.setTimeout(120_000);
  const sessionToken = async () =>
    (await staffContext.cookies()).find((cookie) => cookie.name.endsWith("sl_session"))?.value ?? "";
  const before = await sessionToken();
  expect(before).not.toBe("");
  // Nenhum login novo no caminho: o navegador continua com o cookie que já tinha.
  const logins: string[] = [];
  const watchLogin = (request: { url: () => string }) => {
    if (new URL(request.url()).pathname === "/api/v1/auth/login") logins.push(request.url());
  };
  staffPage.on("request", watchLogin);

  await test.step("o administrador acrescenta Gerente de unidade (exige MFA) ao usuário logado", async () => {
    await admin.goto(staff.detailPath);
    await expect(admin.getByRole("heading", { name: data.userName, exact: true })).toBeVisible();
    await admin.getByRole("button", { name: "Adicionar vínculo" }).click();
    await admin.getByLabel("Papel do vínculo 2").selectOption({ label: "Gerente de unidade" });
    await admin.getByLabel("Unidade do vínculo 2").selectOption({ label: data.unitName });
    const saved = apiResponse(admin, "PUT", /^\/api\/v1\/users\/[0-9a-f-]{36}\/memberships$/);
    await admin.getByRole("button", { name: "Salvar vínculos" }).click();
    expect((await saved).status()).toBe(200);
    await expect(admin.getByText("MFA obrigatório", { exact: true }).first()).toBeVisible();
  });

  await test.step("a próxima navegação do usuário leva ao cadastro do MFA, com o mesmo cookie", async () => {
    // GET /me no servidor do web: 403 do passo pendente; a API não troca o token na recusa (o
    // Server Component não repassaria o Set-Cookie) e a página leva à tela do passo.
    await staffPage.goto("/dashboard");
    await expect(staffPage).toHaveURL(/\/login\/mfa\/cadastro$/);
    expect(await sessionToken()).toBe(before);
  });

  await test.step("a sessão rebaixada prova a senha atual antes do QR (S2)", async () => {
    // Sem a senha, uma sessão antiga (ou roubada) herdaria o papel novo cadastrando o autenticador.
    await expect(staffPage.getByText(/confirme sua senha atual antes de cadastrar/)).toBeVisible();
    await expect(staffPage.getByRole("img", { name: /QR para cadastrar/ })).toHaveCount(0);
    await staffPage.getByLabel("Senha atual").fill(staff.password);
    const enrolled = staffPage.waitForResponse((r) => r.url().endsWith("/api/v1/auth/mfa/enroll"));
    await staffPage.getByRole("button", { name: "Confirmar senha" }).click();
    expect((await enrolled).status()).toBe(200);
  });

  await test.step("cadastra o autenticador e volta à área logada com o papel novo", async () => {
    await expect(staffPage.getByRole("img", { name: /QR para cadastrar/ })).toBeVisible();
    const secret = (await staffPage.locator("code").first().textContent())?.trim() ?? "";
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    await staffPage.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
    await staffPage.getByLabel("Código do autenticador").fill(totpAtStep(secret, totpStep()));
    const confirmed = staffPage.waitForResponse((r) => r.url().endsWith("/api/v1/auth/mfa/enroll/confirm"));
    await staffPage.getByRole("button", { name: "Ativar autenticador" }).click();
    expect((await (await confirmed).json()).status).toBe("authenticated");
    await expect(staffPage.getByRole("list", { name: "Códigos de recuperação" }).getByRole("listitem")).toHaveCount(10);
    await staffPage.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
    await staffPage.getByRole("button", { name: "Continuar" }).click();
    await expect(staffPage).toHaveURL(/\/dashboard$/);
    const nav = staffPage.getByRole("navigation", { name: "Navegação principal" });
    await expect(nav.getByRole("link", { name: "Usuários", exact: true })).toBeVisible();
    // O privilégio subiu: aí sim, token novo.
    expect(await sessionToken()).not.toBe(before);
  });

  staffPage.off("request", watchLogin);
  expect(logins).toEqual([]);
});

test("o administrador gera nova senha provisória e desativa o usuário", async () => {
  await admin.goto(staff.detailPath);
  await expect(admin.getByRole("heading", { name: data.userName, exact: true })).toBeVisible();

  await test.step("nova senha provisória (uma vez), sessão do usuário encerrada, senha antiga sem valor", async () => {
    const reset = apiResponse(admin, "POST", /^\/api\/v1\/users\/[0-9a-f-]{36}\/reset-password$/);
    await confirm(admin, "Redefinir senha");
    const response = await reset;
    expectCreated(response, 200);
    expectNotCached(response);
    staff.resetTemporary = ((await response.json()) as { temporaryPassword: string }).temporaryPassword;
    expect(staff.resetTemporary).not.toBe(staff.firstTemporary);
    await acknowledgePassword(admin, staff.resetTemporary);
    await expect(admin.getByText("Troca de senha pendente", { exact: true })).toBeVisible();

    await staffPage.goto("/dashboard");
    await expect(staffPage).toHaveURL(/\/login$/);
    const old = await login(staffPage, data.userEmail, staff.password);
    expect(old.status()).toBe(401);
    expect((await old.json()).code).toBe("auth.invalid_credentials");
  });

  await test.step("desativação: a senha nova responde 'conta desativada'", async () => {
    const deactivate = apiResponse(admin, "POST", /^\/api\/v1\/users\/[0-9a-f-]{36}\/deactivate$/);
    // T-0051: a desativação é o "Excluir" do usuário.
    await admin.getByRole("button", { name: "Excluir", exact: true }).click();
    await admin.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" }).click();
    expect((await deactivate).status()).toBe(200);
    await expect(admin.getByRole("button", { name: "Reativar usuário" })).toBeVisible();
    await expect(admin.getByText("Desativado", { exact: true })).toBeVisible();

    const disabled = await login(staffPage, data.userEmail, staff.resetTemporary);
    expect((await disabled.json()).code).toBe("auth.account_disabled");
    await expect(staffPage.getByText(problemCodeInfo("auth.account_disabled").message)).toBeVisible();
    await expect(staffPage).toHaveURL(/\/login$/);
  });
});

test("cria um papel de unidade com as permissões só de rede bloqueadas", async () => {
  await admin.goto("/papeis");
  await admin.getByRole("button", { name: "Novo papel" }).click();
  const sheet = admin.getByRole("dialog", { name: "Novo papel" });
  await sheet.getByLabel("Nome do papel").fill(data.roleName);
  await expect(sheet.getByLabel("Escopo", { exact: true })).toHaveValue("unit");
  const networkOnly = PERMISSION_CATALOG.filter((p) => p.networkOnly);
  expect(networkOnly.length).toBeGreaterThan(0);
  for (const permission of networkOnly)
    await expect(
      sheet.getByRole("checkbox", { name: new RegExp(`^${escapeRegExp(permission.description)}`) }),
    ).toBeDisabled();
  await expect(sheet.getByText(/indisponível neste escopo/)).toHaveCount(networkOnly.length);
  await sheet.getByRole("checkbox", { name: "Ver o painel inicial" }).check();
  const created = apiResponse(admin, "POST", /^\/api\/v1\/roles$/);
  await sheet.getByRole("button", { name: "Criar papel" }).click();
  const response = await created;
  expectCreated(response);
  expect(await response.json()).toMatchObject({
    name: data.roleName,
    scope: "unit",
    permissions: ["dashboard.view"],
    requiresMfa: false,
    isSystem: false,
  });
  await expect(sheet).toBeHidden();
  await expect(admin.getByText(data.roleName, { exact: true })).toBeVisible();
});

test("altera as configurações de segurança", async () => {
  await admin.goto("/configuracoes");
  const idle = admin.getByLabel("Inatividade da sessão (min)");
  await expect(idle).not.toHaveValue("");
  const target = (await idle.inputValue()) === "45" ? "50" : "45";
  await idle.fill(target);
  const saved = apiResponse(admin, "PATCH", /^\/api\/v1\/settings\/security$/);
  await admin.getByRole("button", { name: "Salvar", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ sessionIdleMinutes: Number(target) });
  await expect(admin.getByText("Alterações salvas.")).toBeVisible();
  await admin.reload();
  await expect(admin.getByLabel("Inatividade da sessão (min)")).toHaveValue(target);
});

test("filtra a auditoria e encontra o evento de cada ação, sem senha nos detalhes", async () => {
  test.setTimeout(90_000);
  await admin.goto("/auditoria");
  const table = admin.getByRole("region", { name: "Eventos de auditoria" });
  await expect(table).toHaveAttribute("aria-busy", "false");

  /** Aplica os filtros e espera a lista pedida com eles. */
  async function apply(expected: Record<string, string>) {
    const listed = admin.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        url.pathname === "/api/v1/audit-events" &&
        Object.entries(expected).every(([key, value]) => url.searchParams.get(key) === value)
      );
    });
    await admin.getByRole("button", { name: "Aplicar filtros" }).click();
    expect((await listed).status()).toBe(200);
    await expect(table).toHaveAttribute("aria-busy", "false");
  }

  const actions: Array<[AuditAction, string]> = [
    ["legal_entity.created", data.corporateName],
    ["unit.created", data.unitCode],
    ["user.created", data.userName],
    ["user.password_reset_by_admin", data.userName],
    ["user.deactivated", data.userName],
    ["role.created", data.roleName],
    ["settings.security_updated", "Segurança da rede"],
  ];
  for (const [action, target] of actions) {
    await test.step(AUDIT_ACTION_LABELS[action], async () => {
      await admin.getByLabel("Ação", { exact: true }).selectOption(action);
      await apply({ action });
      const row = table.getByRole("row").filter({ hasText: target }).filter({ hasText: ADMIN_NAME }).first();
      await expect(row).toBeVisible();
      await expect(row.getByRole("button", { name: AUDIT_ACTION_LABELS[action], exact: true })).toBeVisible();
      if (action === "user.password_reset_by_admin" || action === "user.created") {
        await row.getByRole("button", { name: AUDIT_ACTION_LABELS[action], exact: true }).click();
        const details = admin.getByRole("dialog", { name: "Detalhes do evento" });
        await expect(details).toBeVisible();
        const text = await details.innerText();
        expect(text).not.toContain(staff.firstTemporary);
        expect(text).not.toContain(staff.resetTemporary);
        await admin.keyboard.press("Escape");
        await expect(details).toBeHidden();
      }
    });
  }

  await test.step("acesso negado da Recepção, filtrado por autor e resultado", async () => {
    await admin.getByLabel("Buscar autor").fill(data.userName);
    await admin.getByLabel("Autor", { exact: true }).selectOption({ label: data.userName });
    await admin.getByLabel("Ação", { exact: true }).selectOption("auth.access_denied");
    await admin.getByLabel("Resultado", { exact: true }).selectOption("denied");
    await apply({ action: "auth.access_denied", outcome: "denied" });
    const rows = table.getByRole("row").filter({ hasText: data.userName });
    await expect(rows.first()).toBeVisible();
    await expect(rows.first()).toContainText("Negado");
    await expect(rows.first()).toContainText(data.unitName);
    await expect(table.getByRole("row").filter({ hasText: ADMIN_NAME })).toHaveCount(0);
  });

  await test.step("nenhuma senha provisória foi para o console dos navegadores", async () => {
    for (const secret of [staff.firstTemporary, staff.resetTemporary]) {
      expect(secret).not.toBe("");
      expect(consoleLines.filter((line) => line.includes(secret))).toEqual([]);
    }
  });
});
