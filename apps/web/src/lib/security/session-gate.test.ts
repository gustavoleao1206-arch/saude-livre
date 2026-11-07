import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { requiresSession, SESSION_ROUTE_SEGMENTS } from "./session-gate";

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
});

describe("proxy", () => {
  const request = (path: string, cookie?: string) =>
    new NextRequest(`http://localhost:3203${path}`, { headers: cookie ? { cookie } : {} });

  it.each(["/dashboard", "/usuarios?x=1", "/"])("sem cookie de sessão, %s vai para /login sem parâmetro", (path) => {
    const response = proxy(request(path));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3203/login");
  });

  it("cookie vazio ou de outro nome não conta como sessão", () => {
    expect(proxy(request("/dashboard", "sl_session=")).status).toBe(307);
    expect(proxy(request("/dashboard", "outra=1")).status).toBe(307);
  });

  it("com cookie de sessão segue com a CSP (a validação real é do layout via /me)", () => {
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
