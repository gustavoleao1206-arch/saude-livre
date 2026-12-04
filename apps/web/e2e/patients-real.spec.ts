// E2E de ponta a ponta de PACIENTES contra a API REAL (só com E2E_FULLSTACK=1; ver README, "Testes
// E2E"). Projeto `fullstack-patients`: roda depois do admin-real.spec.ts e continua com a conta do
// administrador do `bootstrap --demo` (support/fullstack-state.ts). A rede de demonstração já tem
// pessoas fictícias (família Cavalcanti Moura). Os cadastros desta execução têm nomes e CPFs sorteados.
//
// Fluxo (testes em série, no mesmo navegador):
// 1. o administrador entra com a senha e o TOTP;
// 2. busca por nome e abre um cadastro: o termo vai no CORPO de um POST, "mostrar completo" responde
//    `no-store`, e nenhum termo ou CPF aparece em URL ou storage;
// 3. cadastra uma criança com a mãe no mesmo envio (Idempotency-Key) e vê o dependente do lado da mãe;
// 3b. consentimento: a mãe autoriza pela criança (lembretes) e depois só o SMS é retirado, com a
//    mesma autora e o mesmo termo (revogação parcial, contratos 0.3.2);
// 4. CPF repetido: recusado com o link para o cadastro existente;
// 5. provável duplicidade: o diálogo aparece e "cadastrar mesmo assim" funciona;
// 6. edição simultânea em duas abas: a segunda recebe o conflito de versão;
// 7. limite de buscas por hora (ajustado pela API e restaurado no fim).
// (ADR-0036) Antes da busca, a lista completa: a página abre no total da rede, e a inicial filtra.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page, type Request } from "@playwright/test";
import { CSRF_HEADER, CSRF_HEADER_VALUE, formatCpf, isValidCpf } from "@sl/contracts";
import { PRODUCTION_BUILD, WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
const ADMIN_IP = "192.0.2.30";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test.describe.configure({ mode: "serial" });

/** CPF fictício com dígitos verificadores calculados (base sorteada). */
function fictitiousCpf(): string {
  for (;;) {
    const base = Array.from({ length: 9 }, () => randomInt(10));
    const dv = (ds: number[]) => {
      const r = (ds.reduce((acc, d, i) => acc + d * (ds.length + 1 - i), 0) * 10) % 11;
      return r === 10 ? 0 : r;
    };
    const d1 = dv(base);
    const cpf = `${base.join("")}${d1}${dv([...base, d1])}`;
    if (isValidCpf(cpf)) return cpf;
  }
}

const tag = randomUUID()
  .replace(/[^a-f]/g, "")
  .slice(0, 4)
  .padEnd(4, "x");
const family = {
  child: `Criança Ponta a Ponta ${tag}`,
  mother: `Mãe Ponta a Ponta ${tag}`,
  motherCpf: fictitiousCpf(),
};

let account: FullstackAdminState;
let context: BrowserContext;
let admin: Page;
const urls: string[] = [];
let revealedCpf = "";
let motherId = "";
let childId = "";

async function newBrowser(browser: Browser) {
  const ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    extraHTTPHeaders: { "X-Forwarded-For": ADMIN_IP },
  });
  ctx.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  return ctx;
}

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  context = await newBrowser(browser);
  admin = await context.newPage();
});
test.afterAll(async () => {
  await context?.close();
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

/** Requisição da API (pelo /api/* do web) com o método e o caminho informados. */
const apiRequest = (target: Page, method: string, path: RegExp) =>
  target.waitForRequest((r) => r.method() === method && path.test(new URL(r.url()).pathname));
const apiResponse = (target: Page, method: string, path: RegExp) =>
  target.waitForResponse((r) => r.request().method() === method && path.test(new URL(r.url()).pathname));

/** Chamada direta à API pela origem do web (cookies da sessão + cabeçalho anti-CSRF). */
const api = (method: "get" | "post" | "patch", path: string, data?: object) =>
  context.request[method](`/api/v1${path}`, {
    headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN },
    ...(data ? { data } : {}),
  });

test("o administrador entra com a senha e o TOTP", async () => {
  test.setTimeout(120_000);
  await admin.goto("/login");
  await admin.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await admin.getByLabel("Senha", { exact: true }).fill(account.password);
  await admin.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(admin).toHaveURL(/\/login\/mfa$/);
  await admin.getByLabel("Código do autenticador").fill(await nextTotp());
  await expect(admin).toHaveURL(/\/dashboard$/);
});

test("lista completa (ADR-0036): o administrador abre a página no total da rede, com páginas e a inicial", async () => {
  const listed = apiResponse(admin, "GET", /^\/api\/v1\/patients$/);
  await admin.goto("/pacientes");
  const response = await listed;
  expect(response.status()).toBe(200);
  expect(response.request().headers()[CSRF_HEADER]).toBe(CSRF_HEADER_VALUE);
  const body = (await response.json()) as { total: number; pageSize: number; items: { displayName: string }[] };
  expect(body.total).toBeGreaterThan(0);
  expect(body.pageSize).toBe(50);
  await expect(admin.getByRole("tab", { name: "Todos os pacientes", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const label = body.total === 1 ? "1 paciente" : `${body.total.toLocaleString("pt-BR")} pacientes`;
  await expect(admin.getByText(label, { exact: true })).toBeVisible();
  await expect(admin.getByRole("link", { name: body.items[0]!.displayName, exact: true })).toBeVisible();

  const byInitial = apiResponse(admin, "GET", /^\/api\/v1\/patients$/);
  await admin.getByRole("group", { name: "Inicial" }).getByRole("button", { name: "J", exact: true }).click();
  const filtered = await byInitial;
  expect(new URL(filtered.url()).searchParams.get("initial")).toBe("J");
  const names = ((await filtered.json()) as { items: { displayName: string }[] }).items.map((i) => i.displayName);
  expect(names).toContain("Juliana Cavalcanti Moura");
  for (const name of names) expect(name.normalize("NFD").toUpperCase()).toMatch(/^J/);
  await expect(admin.getByRole("link", { name: "Juliana Cavalcanti Moura", exact: true })).toBeVisible();
});

test("busca e abre: o termo vai no corpo, mostrar completo é no-store e nada vai para URL ou storage", async () => {
  await admin.goto("/pacientes?aba=buscar");
  await admin.getByLabel("Buscar pessoa").fill("Cavalcanti Moura");
  const sent = apiRequest(admin, "POST", /^\/api\/v1\/patients\/search$/);
  const answered = apiResponse(admin, "POST", /^\/api\/v1\/patients\/search$/);
  await admin.getByRole("button", { name: "Buscar", exact: true }).click();
  const request: Request = await sent;
  expect(request.postDataJSON()).toMatchObject({ query: "Cavalcanti Moura" });
  expect(request.headers()[CSRF_HEADER]).toBe(CSRF_HEADER_VALUE);
  expect((await answered).status()).toBe(200);

  const opened = apiResponse(admin, "GET", /^\/api\/v1\/patients\/[0-9a-f-]{36}$/);
  await admin.getByRole("link", { name: "Juliana Cavalcanti Moura" }).click();
  expect((await opened).status()).toBe(200);
  await expect(admin).toHaveURL(/\/pacientes\/[0-9a-f-]{36}$/);
  await expect(admin.getByText(/•••\.•••\.•••-\d{2}/).first()).toBeVisible();

  const reveal = apiResponse(admin, "POST", /^\/api\/v1\/patients\/[0-9a-f-]{36}\/reveal-identifiers$/);
  await admin.getByRole("button", { name: "Mostrar completo" }).click();
  const revealed = await reveal;
  expect(revealed.status()).toBe(200);
  expect(revealed.headers()["cache-control"]).toBe("no-store");
  revealedCpf = ((await revealed.json()) as { cpf: string }).cpf;
  await expect(admin.getByText(formatCpf(revealedCpf), { exact: true })).toBeVisible();
  await admin.getByRole("button", { name: "Ocultar" }).click();
  await expect(admin.getByText(formatCpf(revealedCpf), { exact: true })).toHaveCount(0);

  const stored = await admin.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  );
  for (const secret of [revealedCpf, formatCpf(revealedCpf)]) expect(stored).not.toContain(secret);
});

test("cadastra uma criança com a mãe no mesmo envio e vê o dependente do lado da mãe", async () => {
  await admin.goto("/pacientes/novo");
  await admin.getByLabel(/^Nome civil/).fill(family.child);
  await admin.getByLabel(/^Data de nascimento/).fill("2021-06-15");
  await expect(admin.getByRole("heading", { name: "Responsável legal obrigatório" })).toBeVisible();
  await admin.getByLabel(/^Sexo/).first().selectOption("female");
  await admin.getByLabel("Ainda sem CPF").check();
  const mother = admin.getByRole("group", { name: "Responsável 1", exact: true });
  await mother.getByLabel(/^Nome civil/).fill(family.mother);
  await mother.getByLabel(/^Data de nascimento/).fill("1992-03-08");
  await mother.getByLabel(/^CPF/).fill(family.motherCpf);
  await mother.getByLabel(/^Telefone 1 \*/).fill("82988887777");
  const created = apiResponse(admin, "POST", /^\/api\/v1\/patients$/);
  await admin.getByRole("button", { name: "Cadastrar pessoa" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().headers()["idempotency-key"]).toMatch(UUID);
  childId = ((await response.json()) as { id: string }).id;
  await expect(admin.getByRole("heading", { name: family.child, exact: true })).toBeVisible();
  await admin.getByRole("link", { name: family.mother, exact: true }).click();
  await expect(admin.getByRole("link", { name: family.child, exact: true })).toBeVisible();
  motherId = new URL(admin.url()).pathname.split("/").pop()!;
  expect(motherId).toMatch(UUID);
});

test("consentimento: a mãe autoriza pela criança e depois só o SMS é retirado, mantendo a autoria", async () => {
  await admin.goto(`/pacientes/${childId}`);
  const section = admin.getByRole("region", { name: "Consentimentos de comunicação", exact: true });
  await section.getByRole("button", { name: /^Ações: .*lembretes de vacinação/i }).click();
  await admin.getByRole("menuitem", { name: "Alterar" }).click();
  let dialog = admin.getByRole("dialog", { name: "Autorizar", exact: true });
  await dialog.getByLabel("WhatsApp", { exact: true }).check();
  await dialog.getByLabel("SMS", { exact: true }).check();
  await dialog.getByLabel("Forma *").selectOption("signed_form");
  let recorded = apiResponse(admin, "POST", /^\/api\/v1\/patients\/[0-9a-f-]{36}\/consents$/);
  await dialog.getByRole("button", { name: "Salvar registro" }).click();
  let response = await recorded;
  expect(response.status()).toBe(201);
  expect(response.request().headers()["idempotency-key"]).toMatch(UUID);
  const authorization = response.request().postDataJSON() as {
    givenBy: string;
    givenByGuardianId: string;
    termId: string;
  };
  expect(authorization).toMatchObject({
    givenBy: "guardian",
    givenByGuardianId: motherId,
    channels: ["whatsapp", "sms"],
  });
  await expect(dialog).toHaveCount(0);

  await section.getByRole("button", { name: /^Ações: .*lembretes de vacinação/i }).click();
  await admin.getByRole("menuitem", { name: "Excluir" }).click();
  dialog = admin.getByRole("dialog", { name: "Retirar canais" });
  await dialog.getByLabel("SMS", { exact: true }).uncheck();
  await dialog.getByLabel("Forma *").selectOption("verbal_in_person");
  recorded = apiResponse(admin, "POST", /^\/api\/v1\/patients\/[0-9a-f-]{36}\/consents$/);
  await dialog.getByRole("button", { name: "Salvar registro" }).click();
  response = await recorded;
  expect(response.status()).toBe(201);
  // Revogação parcial (contratos 0.3.2): mesma autora e mesmo termo do registro anterior.
  expect(response.request().postDataJSON()).toMatchObject({
    channels: ["whatsapp"],
    givenBy: "guardian",
    givenByGuardianId: motherId,
    termId: authorization.termId,
  });
  const state = (await (await api("get", `/patients/${childId}/consents`)).json()) as {
    current: { purpose: string; channel: string; authorized: boolean }[];
    history: unknown[];
  };
  const reminders = state.current.filter((c) => c.purpose === "vaccination_reminders");
  expect(reminders.filter((c) => c.authorized).map((c) => c.channel)).toEqual(["whatsapp"]);
  expect(state.history).toHaveLength(2);
});

test("CPF repetido é recusado com o link para o cadastro existente", async () => {
  await admin.goto("/pacientes/novo");
  await admin.getByLabel(/^Nome civil/).fill(`Outra Pessoa ${tag}`);
  await admin.getByLabel(/^Data de nascimento/).fill("1985-11-20");
  await admin.getByLabel(/^Sexo/).selectOption("male");
  await admin.getByLabel(/^CPF/).fill(family.motherCpf);
  await admin.getByRole("button", { name: "Adicionar telefone" }).click();
  await admin.getByLabel(/^Telefone 1 \*/).fill("82977776666");
  await admin.getByRole("button", { name: "Cadastrar pessoa" }).click();
  await expect(admin.locator(`a[href="/pacientes/${motherId}"]`).first()).toBeVisible();
  await expect(admin).toHaveURL(/\/pacientes\/novo$/);
});

test("provável duplicidade: o diálogo aparece e cadastrar mesmo assim funciona", async () => {
  await admin.goto("/pacientes/novo");
  await admin.getByLabel(/^Nome civil/).fill(family.mother);
  await admin.getByLabel(/^Data de nascimento/).fill("1992-03-08");
  await admin.getByLabel(/^Sexo/).selectOption("female");
  await admin.getByLabel(/^CPF/).fill(fictitiousCpf());
  await admin.getByRole("button", { name: "Adicionar telefone" }).click();
  await admin.getByLabel(/^Telefone 1 \*/).fill("82966665555");
  await admin.getByRole("button", { name: "Cadastrar pessoa" }).click();
  const dialog = admin.getByRole("dialog", { name: "Provável duplicidade" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(family.mother).first()).toBeVisible();
  const created = apiResponse(admin, "POST", /^\/api\/v1\/patients$/);
  await dialog.getByRole("button", { name: "É outra pessoa, cadastrar mesmo assim" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(
    (response.request().postDataJSON() as { acknowledgedDuplicateIds: string[] }).acknowledgedDuplicateIds,
  ).toContain(motherId);
  await expect(admin.getByRole("heading", { name: "Detalhes do cadastro", exact: true })).toBeVisible();
});

test("edição simultânea em duas abas: a segunda recebe o conflito de versão", async () => {
  const second = await context.newPage();
  for (const page of [admin, second]) {
    await page.goto(`/pacientes/${motherId}/editar`);
    await expect(page.getByRole("heading", { name: "Editar cadastro", exact: true })).toBeVisible();
  }
  await admin.getByLabel("Observações administrativas").fill("Primeira aba: contato conferido");
  await admin.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(admin.getByText("Primeira aba: contato conferido", { exact: true })).toBeVisible();
  await second.getByLabel("Observações administrativas").fill("Segunda aba: versão antiga");
  const conflict = apiResponse(second, "PATCH", /^\/api\/v1\/patients\/[0-9a-f-]{36}$/);
  await second.getByRole("button", { name: "Salvar alterações" }).click();
  const response = await conflict;
  expect(response.status()).toBe(409);
  expect(((await response.json()) as { code: string }).code).toBe("resource.version_conflict");
  await expect(second.getByRole("button", { name: "Recarregar" })).toBeVisible();
  await second.close();
});

test("CEP (ADR-0039): o CEP vai só no corpo; a API preenche o endereço (ou avisa, desligada) e o cadastro salva", async () => {
  await admin.goto("/pacientes/novo");
  await admin.getByLabel(/^Nome civil/).fill(`Pessoa do CEP ${tag}`);
  await admin.getByLabel(/^Data de nascimento/).fill("1990-02-14");
  await admin.getByLabel(/^Sexo/).selectOption("female");
  await admin.getByLabel(/^CPF/).fill(fictitiousCpf());
  await admin.getByRole("button", { name: "Adicionar telefone" }).click();
  await admin.getByLabel(/^Telefone 1 \*/).fill("82955554444");
  const lookup = apiResponse(admin, "POST", /^\/api\/v1\/addresses\/cep-lookup$/);
  await admin.getByLabel("CEP", { exact: true }).fill("57035-123");
  const answered = await lookup;
  expect(answered.request().postDataJSON()).toEqual({ cep: "57035123" });
  if (PRODUCTION_BUILD) {
    // No build de produção (CI) a API roda em produção com a consulta desligada (scripts/e2e-fullstack.sh): nenhum
    // teste chama a BrasilAPI ou o ViaCEP. A tela avisa e o endereço é digitado à mão.
    expect(answered.status()).toBe(503);
    await expect(admin.getByText("A consulta do CEP não respondeu agora. Preencha o endereço à mão.")).toBeVisible();
    await admin.getByLabel("Logradouro", { exact: true }).fill("Rua Simulada 123");
    await admin.getByLabel("Bairro", { exact: true }).fill("Bairro Simulado");
    await admin.getByLabel("Cidade", { exact: true }).fill("Maceió");
    await admin.getByLabel("UF", { exact: true }).selectOption("AL");
  } else {
    // Fora de produção, a API usa o provedor simulado (sem rede).
    expect(answered.status()).toBe(200);
    expect(await answered.json()).toMatchObject({ street: "Rua Simulada 123", city: "Maceió", source: "simulated" });
    await expect(admin.getByLabel("Logradouro", { exact: true })).toHaveValue("Rua Simulada 123");
    await expect(admin.getByLabel("Bairro", { exact: true })).toHaveValue("Bairro Simulado");
    await expect(admin.getByLabel("UF", { exact: true })).toHaveValue("AL");
  }
  await admin.getByLabel("Número", { exact: true }).fill("45");
  const created = apiResponse(admin, "POST", /^\/api\/v1\/patients$/);
  await admin.getByRole("button", { name: "Cadastrar pessoa" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect((response.request().postDataJSON() as { address: unknown }).address).toMatchObject({
    postalCode: "57035123",
    street: "Rua Simulada 123",
    number: "45",
    district: "Bairro Simulado",
    city: "Maceió",
    uf: "AL",
  });
  await expect(admin.getByRole("heading", { name: "Detalhes do cadastro", exact: true })).toBeVisible();
  await expect(admin.getByText(/Rua Simulada 123/).first()).toBeVisible();
  expect(urls.filter((url) => url.includes("57035"))).toEqual([]);
});

test("limite de buscas por hora: a busca é recusada com o horário de liberação", async () => {
  const before = (await (await api("get", "/settings/security")).json()) as { patientSearchesPerHour: number };
  expect((await api("patch", "/settings/security", { patientSearchesPerHour: 10 })).status()).toBe(200);
  try {
    let refused = false;
    for (let i = 0; i < 12 && !refused; i += 1) {
      refused = (await api("post", "/patients/search", { query: "Moura" })).status() === 429;
    }
    expect(refused).toBe(true);
    await admin.goto("/pacientes?aba=buscar");
    await admin.getByLabel("Buscar pessoa").fill("Cavalcanti");
    const answered = apiResponse(admin, "POST", /^\/api\/v1\/patients\/search$/);
    await admin.getByRole("button", { name: "Buscar", exact: true }).click();
    const response = await answered;
    expect(response.status()).toBe(429);
    const body = (await response.json()) as { code: string; retryAfterSeconds: number };
    expect(body.code).toBe("patient.usage_limit_reached");
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    await expect(
      admin
        .getByRole("alert")
        .filter({ hasText: /limite/i })
        .first(),
    ).toBeVisible();
  } finally {
    await api("patch", "/settings/security", { patientSearchesPerHour: before.patientSearchesPerHour });
  }
});

test("nenhum termo de busca, nome ou CPF apareceu em URL", async () => {
  expect(urls.length).toBeGreaterThan(0);
  const forbidden = ["Cavalcanti", "Moura", family.motherCpf, formatCpf(family.motherCpf), family.child, family.mother];
  if (revealedCpf) forbidden.push(revealedCpf, formatCpf(revealedCpf));
  expect(urls.filter((url) => forbidden.some((term) => url.includes(term)))).toEqual([]);
});
