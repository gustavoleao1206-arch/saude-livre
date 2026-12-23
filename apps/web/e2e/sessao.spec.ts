// Sessão do shell com a API fictícia: proteção de rota no proxy, validação da sessão em cada
// página (não só no layout), troca de unidade persistida no servidor (PUT /me/active-unit + GET /me),
// "Sair" pela API, falhas de GET /me (sem acesso, API fora, limite, rede suspensa) e o que o web repassa à API
// (IP confiável, navegador e só os cookies da API). Também o pedido que estava no ar durante a troca do token: não
// derruba a sessão. O fluxo contra a API real está em fluxo-real.spec.ts.
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";
import { problemCodeInfo, type ProblemCode } from "@sl/contracts";
import { apiCookieNames } from "../src/lib/api/cookies";
import { PRODUCTION_BUILD, WEB_ORIGIN, useFailingSession, useProfile } from "./support/env";
import type { EchoedHeaders } from "./support/fake-api";
import { holdNextGet } from "./support/held-request";

const SESSION_COOKIE = apiCookieNames(PRODUCTION_BUILD).session;

test.describe("sem sessão", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  for (const path of ["/", "/dashboard", "/usuarios/10000000-0000-4000-8000-000000000004", "/meu-perfil"])
    test(`${path} leva ao login`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
    });
});

test.describe("sessão expirada", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  // A área logada leva a /login?expirada=1 quando a API responde `auth.session_expired`
  // (redirecionamento provado em tests/api/session.test.ts e src/lib/api/browser.test.ts).
  test("o login avisa que a sessão expirou e limpa o parâmetro da barra de endereço", async ({ page }) => {
    await page.goto("/login?expirada=1");
    await expect(
      page.getByRole("status").filter({ hasText: problemCodeInfo("auth.session_expired").message }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
    await page.reload();
    await expect(page.getByText(problemCodeInfo("auth.session_expired").message)).toHaveCount(0);
  });
  for (const query of ["", "?expirada=0", "?expirada=https%3A%2F%2Fexemplo.test"])
    test(`sem o aviso em /login${query}`, async ({ page }) => {
      await page.goto(`/login${query}`);
      await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
      await expect(page.getByText(problemCodeInfo("auth.session_expired").message)).toHaveCount(0);
    });
});

test("troca de unidade vale no servidor e sair encerra a sessão", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/dashboard");
  await page.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" }).click();
  // Depois do aviso, a troca ainda relê a página no servidor (`router.refresh()`). No Firefox, recarregar com essa leitura
  // no ar a derruba, e o Next abre o mesmo endereço por cima da recarga: a página volta certa, mas o `page.reload()` falha
  // com NS_BINDING_ABORTED. As pré-cargas dos links também são RSC e não contam.
  const isRefresh = (request: { url(): string; headers(): Record<string, string> }) => {
    const headers = request.headers();
    return (
      new URL(request.url()).pathname === "/dashboard" && headers["rsc"] === "1" && !headers["next-router-prefetch"]
    );
  };
  // O Chromium dá como interrompida até a leitura entregue inteira, e aí `response.finished()` nunca termina.
  const refreshEnded = Promise.race([
    page.waitForEvent("requestfinished", isRefresh),
    page.waitForEvent("requestfailed", isRefresh),
  ]);
  await page.getByRole("option", { name: /^Boa Viagem Recife/ }).click();
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();
  await expect(page.getByText("Unidade alterada para Boa Viagem")).toBeVisible();
  await refreshEnded;
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();

  await page.getByRole("button", { name: "Menu do usuário" }).click();
  await page.getByRole("menuitem", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await context.cookies()).filter((cookie) => /sl_session$/.test(cookie.name))).toEqual([]);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
});

test.describe("pedido que saiu antes da troca de unidade e foi recusado com o token antigo", () => {
  // A API fictícia não troca o token: a resposta é a que a API real dá ao token antigo (401, sem Set-Cookie), provada
  // em apps/api/test/auth/sessions.e2e.test.ts e, de ponta a ponta, em fluxo-real.spec.ts.
  const refusal = (code: ProblemCode) => {
    const info = problemCodeInfo(code);
    return {
      status: info.status,
      contentType: "application/problem+json",
      body: JSON.stringify({ type: "about:blank", title: info.message, status: info.status, code }),
    };
  };

  test("a leitura é refeita com o token atual e a página continua aberta", async ({ page, context }) => {
    await useProfile(context, "admin");
    const held = await holdNextGet(page, context, "/api/v1/notifications", (route) =>
      route.fulfill(refusal("auth.unauthenticated")),
    );
    await page.goto("/dashboard");
    await held.sent;
    await page.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" }).click();
    await page.getByRole("option", { name: /^Boa Viagem Recife/ }).click();
    await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();

    expect((await held.release()).status()).toBe(401);
    await expect.poll(() => held.statuses).toEqual([401, 200]);
    // O documento é o mesmo: nenhuma ida ao login, nem de passagem.
    await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  // A leitura refeita também é recusada: a sessão foi encerrada de fato. A expirada nem é refeita (provado em
  // src/lib/api/browser.test.ts) e chega ao login com o aviso.
  for (const code of ["auth.unauthenticated", "auth.session_expired"] as const)
    test(`sessão encerrada de fato (${code}) continua indo ao login`, async ({ page, context }) => {
      await useProfile(context, "admin");
      await page.goto("/dashboard");
      await expect(page.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" })).toBeVisible();
      await page.route("**/api/v1/**", (route) => route.fulfill(refusal(code)));
      // A próxima leitura da tela aberta: o sino lê de novo quando a aba volta a ficar visível.
      await expect(async () => {
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        // Pelo caminho: o `?expirada=1` só sai do endereço depois que a página de login carrega por inteiro.
        await expect(page).toHaveURL((url) => url.pathname === "/login", { timeout: 1_000 });
      }).toPass({ timeout: 15_000 });
      await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
      await expect(page.getByText(problemCodeInfo("auth.session_expired").message)).toHaveCount(
        code === "auth.session_expired" ? 1 : 0,
      );
    });
});

test("rede suspensa com a tela aberta: a próxima chamada do navegador leva ao login com o aviso", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  await page.goto("/dashboard");
  await expect(page.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" })).toBeVisible();
  // A plataforma suspende a rede (na API real, o comando no servidor) com a tela aberta.
  const suspended = await page.evaluate(
    async (csrf) => (await fetch("/api/v1/e2e/suspend-tenant", { method: "POST", headers: csrf })).status,
    { "x-sl-requested-with": "fetch" },
  );
  expect(suspended).toBe(204);
  // A próxima chamada da tela aberta recebe 403, encerra a sessão e leva ao login. A troca de unidade chama a API pelo
  // navegador; uma leitura da própria tela pode chegar antes (sob carga, nos testes em paralelo), e vale do mesmo jeito.
  // O aviso só aparece com o parâmetro fixo da rede suspensa: é a prova do destino.
  await page
    .getByRole("combobox", { name: "Unidade ativa: Ponta Verde" })
    .click({ timeout: 5_000 })
    .then(() => page.getByRole("option", { name: /^Boa Viagem Recife/ }).click({ timeout: 5_000 }))
    .catch(() => undefined);
  await expect(
    page.getByRole("status").filter({ hasText: problemCodeInfo("auth.tenant_suspended").message }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect((await context.cookies()).filter((cookie) => /sl_session$/.test(cookie.name))).toEqual([]);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
});

test.describe("navegação RSC parcial (o layout compartilhado não roda de novo)", () => {
  // Árvore do roteador de quem já está em /dashboard: ao pedir /usuarios, o Next só renderiza o
  // segmento da página (o layout do grupo (app), que busca GET /me, fica de fora).
  const fromDashboard = encodeURIComponent(
    JSON.stringify(["", { children: ["(app)", { children: ["dashboard", { children: ["__PAGE__", {}] }] }] }]),
  );
  const rscHeaders = (cookie: string) => ({ rsc: "1", "next-router-state-tree": fromDashboard, cookie });

  /** GET de navegação RSC (o Next 16 responde 307 só para acrescentar o `_rsc`; segue esse passo). */
  async function rscGet(request: APIRequestContext, path: string, cookie: string): Promise<APIResponse> {
    const response = await request.get(path, { headers: rscHeaders(cookie), maxRedirects: 0 });
    const location = response.headers()["location"];
    if (response.status() !== 307 || !location) return response;
    const next = new URL(location, WEB_ORIGIN);
    if (next.pathname !== path || !next.searchParams.has("_rsc")) return response;
    return request.get(`${next.pathname}${next.search}`, { headers: rscHeaders(cookie), maxRedirects: 0 });
  }

  test("com cookie de sessão forjado a página não é entregue: ela mesma valida a sessão", async ({ playwright }) => {
    const anonymous = await playwright.request.newContext({
      baseURL: WEB_ORIGIN,
      storageState: { cookies: [], origins: [] },
    });
    try {
      // Controle: com uma sessão válida, a mesma requisição entrega só o segmento da página.
      const valid = await rscGet(anonymous, "/usuarios", `${SESSION_COOKIE}=perfil-admin-${randomUUID()}`);
      expect(valid.status()).toBe(200);
      expect(valid.headers()["content-type"]).toContain("text/x-component");
      expect(await valid.text()).not.toContain("NEXT_REDIRECT");

      const forged = await rscGet(anonymous, "/usuarios", `${SESSION_COOKIE}=forjado-${randomUUID()}`);
      const body = await forged.text();
      // A página chamou GET /me, recebeu 401 e redirecionou ao login (redirect no payload RSC).
      expect(body).toContain("NEXT_REDIRECT");
      expect(body).toContain("/login");
    } finally {
      await anonymous.dispose();
    }
  });

  test("a navegação atualiza o contexto da sessão no shell", async ({ page, context }) => {
    await useProfile(context, "admin");
    await page.goto("/dashboard");
    await expect(page.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" })).toBeVisible();
    // A unidade muda no servidor por fora da tela (outra aba, por exemplo).
    const changed = await page.evaluate(async (csrf) => {
      const response = await fetch("/api/v1/me/active-unit", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-sl-requested-with": csrf },
        body: JSON.stringify({ unitId: "20000000-0000-4000-8000-000000000003" }),
      });
      return response.status;
    }, "fetch");
    expect(changed).toBe(200);
    // Navegação no cliente (o layout não roda de novo): a página revalida e o shell acompanha.
    await page.getByRole("button", { name: "Menu do usuário" }).click();
    await page.getByRole("menuitem", { name: "Meu perfil" }).click();
    await expect(page).toHaveURL(/\/meu-perfil$/);
    await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();
  });
});

test.describe("falhas de GET /me", () => {
  test("usuário sem unidade acessível (403) vê a tela de sem acesso e consegue sair", async ({ page, context }) => {
    await useFailingSession(context, "forbidden");
    for (const path of ["/dashboard", "/meu-perfil"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/sem-acesso$/);
    }
    await expect(page.getByRole("heading", { name: "Sem acesso no momento" })).toBeVisible();
    await expect(page.getByText(problemCodeInfo("access.forbidden").message)).toBeVisible();
    const logout = page.waitForResponse((r) => r.url().endsWith("/api/v1/auth/logout"));
    await page.getByRole("button", { name: "Sair" }).click();
    expect((await logout).status()).toBe(204);
    await expect(page).toHaveURL(/\/login$/);
    expect((await context.cookies()).filter((cookie) => /sl_session$/.test(cookie.name))).toEqual([]);
  });

  test("rede suspensa (403 auth.tenant_suspended) leva ao login com o aviso, não à tela de erro", async ({
    page,
    context,
  }) => {
    await useFailingSession(context, "suspensa");
    for (const path of ["/dashboard", "/aplicacoes"]) {
      await page.goto(path);
      await expect(
        page.getByRole("status").filter({ hasText: problemCodeInfo("auth.tenant_suspended").message }),
      ).toBeVisible();
      // O aviso tira o parâmetro fixo da barra de endereço (nenhum texto vai na URL).
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Não foi possível carregar esta página" })).toHaveCount(0);
    }
  });

  for (const failure of ["internal", "limite"] as const)
    test(`erro de /me (${failure}) mostra a tela de erro em português, com saída`, async ({ page, context }) => {
      await useFailingSession(context, failure);
      await page.goto("/dashboard");
      await expect(page.getByRole("heading", { name: "Não foi possível carregar esta página" })).toBeVisible();
      await expect(page.getByText(problemCodeInfo("internal_error").message)).toBeVisible();
      await expect(page.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
      await page.getByRole("button", { name: "Sair" }).click();
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole("heading", { name: "Entre na sua conta" })).toBeVisible();
    });
});

test.describe("o que o web repassa à API", () => {
  // Valores forjados pelo navegador: sem proxy de borda confiável (WEB_TRUSTED_PROXY_HOPS=0), o web
  // os descarta e informa à API o IP de quem conectou.
  test.use({
    extraHTTPHeaders: { "X-Forwarded-For": "6.6.6.6", "X-Real-IP": "6.6.6.6", Forwarded: "for=6.6.6.6" },
  });

  test("IP confiável, navegador original e só os cookies da API, nos dois caminhos", async ({ page, context }) => {
    await useProfile(context, "admin");
    await context.addCookies([
      { name: "sidebar_state", value: "true", domain: "localhost", path: "/" },
      { name: "outro", value: "1", domain: "localhost", path: "/" },
    ]);
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    const userAgent = await page.evaluate(() => navigator.userAgent);
    const echo = await page.evaluate(async () => (await fetch("/api/v1/e2e/echo")).json());
    const { request, lastMe } = echo as { request: EchoedHeaders; lastMe: EchoedHeaders };

    // Caminho do navegador (/api/* do web → API).
    expect(request.forwardedFor).toMatch(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/);
    expect(request.realIp).toBeNull();
    expect(request.forwarded).toBeNull();
    expect(request.userAgent).toBe(userAgent);
    expect(request.cookieNames).toEqual([SESSION_COOKIE]);

    // Caminho do servidor (GET /me do layout e da página, pelo serverApi).
    expect(lastMe.forwardedFor).toBe(request.forwardedFor);
    expect(lastMe.realIp).toBeNull();
    expect(lastMe.userAgent).toBe(userAgent);
    expect(lastMe.cookieNames).toEqual([SESSION_COOKIE]);
  });
});
