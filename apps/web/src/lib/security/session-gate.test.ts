import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, proxy } from "@/proxy";
import { PUBLIC_AUTH_ROUTES, requiresSession, SESSION_ROUTE_SEGMENTS } from "./session-gate";

// O Vitest roda a partir de apps/web.
const appGroup = join(process.cwd(), "src/app/(app)");

describe("rotas que exigem sessão", () => {
  it("cobre todas as pastas do grupo (app)", () => {
    const folders = readdirSync(appGroup, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect([...SESSION_ROUTE_SEGMENTS].sort()).toEqual(folders);
  });

  it.each(["/", "/dashboard", "/usuarios/123", "/meu-perfil", "/%64ashboard", "/vendas/nova"])("%s exige", (path) =>
    expect(requiresSession(path)).toBe(true),
  );
  it.each(["/login", "/login/mfa", "/login/mfa/cadastro", "/login/nova-senha", "/dev/design-system", "/x"])(
    "%s não exige",
    (path) => expect(requiresSession(path)).toBe(false),
  );
  // ADR-0035: a redefinição de senha por e-mail é feita sem sessão (quem esqueceu a senha não entra).
  it.each([...PUBLIC_AUTH_ROUTES])("%s (rota de acesso) não exige sessão", (path) =>
    expect(requiresSession(path)).toBe(false),
  );
  it("as rotas de acesso não são pastas do grupo (app)", () => {
    for (const path of PUBLIC_AUTH_ROUTES) expect(SESSION_ROUTE_SEGMENTS).not.toContain(path.slice(1));
  });
});

describe("proxy", () => {
  const request = (path: string, cookie?: string, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost:3203${path}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } });
  /** Cabeçalho da requisição reescrito pelo proxy (o Next aplica antes de seguir). */
  const forwardedHeader = (response: Response, name: string) =>
    response.headers.get("x-middleware-override-headers")?.split(",").includes(name)
      ? response.headers.get(`x-middleware-request-${name}`)
      : null;
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["/dashboard", {}],
    ["/api/v1/auth/login", {}],
    ["/api/v1/me", {}],
    ["/usuarios", { "next-router-prefetch": "1", rsc: "1" }],
    ["/usuarios", { purpose: "prefetch" }],
  ] as const)("roda em %s %j (inclusive /api e prefetch, por causa do IP do cliente)", (path, headers) => {
    expect(unstable_doesMiddlewareMatch({ config, url: path, headers })).toBe(true);
  });
  it.each(["/_next/static/chunks/x.js", "/_next/image", "/favicon.ico"])("não roda em %s", (path) => {
    expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(false);
  });

  it.each(["/dashboard", "/api/v1/me", "/login"])("%s: X-Forwarded-For forjado é apagado (acesso direto)", (path) => {
    const response = proxy(
      request(path, "sl_session=x", { "x-forwarded-for": "6.6.6.6", "x-real-ip": "6.6.6.6", forwarded: "for=6.6.6.6" }),
    );
    const overridden = response.headers.get("x-middleware-override-headers")?.split(",") ?? [];
    expect(overridden).not.toContain("x-forwarded-for");
    expect(overridden).not.toContain("x-real-ip");
    expect(overridden).not.toContain("forwarded");
  });

  it("atrás da borda (WEB_TRUSTED_PROXY_HOPS=1), fica só o IP que ela acrescentou", () => {
    vi.stubEnv("WEB_TRUSTED_PROXY_HOPS", "1");
    const response = proxy(request("/api/v1/me", undefined, { "x-forwarded-for": "6.6.6.6, 203.0.113.7" }));
    expect(forwardedHeader(response, "x-forwarded-for")).toBe("203.0.113.7");
    expect(response.headers.get("content-security-policy")).toBeNull();
  });

  it("/api e prefetch não recebem redirecionamento de sessão nem CSP", () => {
    for (const response of [
      proxy(request("/api/v1/me")),
      proxy(request("/usuarios", undefined, { "next-router-prefetch": "1" })),
    ]) {
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-security-policy")).toBeNull();
    }
  });

  it("POST nativo de formulário numa página vira 303 para a mesma rota, sem query", () => {
    const response = proxy(
      new NextRequest("http://localhost:3203/login?password=x", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "email=a%40b.test&password=x",
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://localhost:3203/login");
  });

  it.each(["/login?email=a%40b.test&password=x", "/login/mfa?code=123456", "/meu-perfil?currentPassword=x"])(
    "%s volta sem a query",
    (path) => {
      const response = proxy(request(path, "sl_session=x"));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(`http://localhost:3203${path.split("?")[0]}`);
    },
  );

  it("/login?_rsc=… (navegação do Next) não é afetado", () => {
    expect(proxy(request("/login?_rsc=abc")).headers.get("location")).toBeNull();
  });

  it.each(["/dashboard", "/usuarios?x=1", "/"])("sem cookie de sessão, %s vai para /login sem parâmetro", (path) => {
    const response = proxy(request(path));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3203/login");
  });

  it("cookie vazio ou de outro nome não conta como sessão", () => {
    expect(proxy(request("/dashboard", "sl_session=")).status).toBe(307);
    expect(proxy(request("/dashboard", "outra=1")).status).toBe(307);
  });

  it("com cookie de sessão segue com a CSP (quem valida a sessão é cada página, via /me)", () => {
    const response = proxy(request("/dashboard", "sl_session=qualquer"));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-/);
  });

  it("login não exige cookie", () => {
    const response = proxy(request("/login"));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-security-policy")).toBeTruthy();
  });
});
