import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus, ProblemCode } from "@sl/contracts";
import { navigateAuthStatus } from "@/features/auth/navigation";
import { problemFromCode } from "@/lib/api/problem";
import { sessionRedirectFor } from "@/lib/api/session-redirect";
import { getMockSession } from "@/mocks/session";

const redirect = vi.hoisted(() =>
  vi.fn((href: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { href });
  }),
);
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "sl_session" ? { name, value: "tok" } : undefined) }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7", "user-agent": "Navegador/1.0" }),
}));
const { getSessionContext, requireSession } = await import("@/lib/session/server");

describe("destinos de sessão", () => {
  it.each<AuthStatus>(["mfa_required", "mfa_enrollment_required", "password_change_required"])(
    "passo %s leva à mesma tela do fluxo de login",
    (status) => {
      const replace = vi.fn();
      navigateAuthStatus(status, { replace });
      expect(sessionRedirectFor(`auth.${status}` as ProblemCode)).toBe(replace.mock.calls[0]![0]);
    },
  );
  it("sessão expirada leva ao login com um parâmetro booleano fixo (sem rota de retorno)", () => {
    expect(sessionRedirectFor("auth.session_expired")).toBe("/login?expirada=1");
    expect(sessionRedirectFor("auth.unauthenticated")).toBe("/login");
  });
  it("rede suspensa (0.37.0) é fim de sessão: login com o código fixo, nunca o texto", () => {
    expect(sessionRedirectFor("auth.tenant_suspended")).toBe("/login?suspensa=1");
  });
  it("outros erros não redirecionam", () => {
    expect(sessionRedirectFor("access.forbidden")).toBeNull();
    expect(sessionRedirectFor("internal_error")).toBeNull();
  });
});

describe("getSessionContext / requireSession (layout e páginas do grupo (app))", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.stubEnv("API_INTERNAL_URL", "http://127.0.0.1:3334");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    redirect.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const fail = (code: ProblemCode) =>
    Response.json(problemFromCode(code), {
      status: problemFromCode(code).status,
      headers: { "content-type": "application/problem+json" },
    });

  it("devolve o SessionContext de GET /me com o cookie da requisição", async () => {
    const session = getMockSession("gerente");
    fetchMock.mockResolvedValue(Response.json(session));
    await expect(getSessionContext()).resolves.toEqual(session);
    const request = fetchMock.mock.calls[0]![0] as Request;
    expect(request.url).toBe("http://127.0.0.1:3334/api/v1/me");
    expect(request.headers.get("cookie")).toBe("sl_session=tok");
    expect(request.headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(request.headers.get("user-agent")).toBe("Navegador/1.0");
  });

  it("requireSession é a mesma checagem (GET /me)", async () => {
    const session = getMockSession("admin");
    fetchMock.mockResolvedValue(Response.json(session));
    await expect(requireSession()).resolves.toEqual(session);
    fetchMock.mockResolvedValue(fail("auth.session_expired"));
    await expect(requireSession()).rejects.toMatchObject({ href: "/login?expirada=1" });
  });

  it("access.forbidden (sem unidade ativa acessível) leva à tela de sem acesso", async () => {
    fetchMock.mockResolvedValue(fail("access.forbidden"));
    await expect(getSessionContext()).rejects.toMatchObject({ href: "/sem-acesso" });
    expect(redirect).toHaveBeenCalledExactlyOnceWith("/sem-acesso");
  });

  it.each([
    ["auth.unauthenticated", "/login"],
    ["auth.session_expired", "/login?expirada=1"],
    ["auth.tenant_suspended", "/login?suspensa=1"],
    ["auth.mfa_required", "/login/mfa"],
    ["auth.mfa_enrollment_required", "/login/mfa/cadastro"],
    ["auth.password_change_required", "/login/nova-senha"],
  ] as const)("%s redireciona para %s", async (code, target) => {
    fetchMock.mockResolvedValue(fail(code));
    await expect(getSessionContext()).rejects.toMatchObject({ href: target });
    expect(redirect).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("outros erros não viram 'sem sessão' (sobem para o error boundary)", async () => {
    fetchMock.mockResolvedValue(fail("auth.rate_limited"));
    await expect(getSessionContext()).rejects.toMatchObject({ code: "auth.rate_limited" });
    fetchMock.mockResolvedValue(fail("internal_error"));
    await expect(getSessionContext()).rejects.toMatchObject({ code: "internal_error" });
    fetchMock.mockRejectedValue(new TypeError("ECONNREFUSED"));
    await expect(getSessionContext()).rejects.toMatchObject({ code: "internal_error" });
    expect(redirect).not.toHaveBeenCalled();
  });

  it("resposta fora do contrato vira internal_error", async () => {
    fetchMock.mockResolvedValue(Response.json({ user: { id: "x" } }));
    await expect(getSessionContext()).rejects.toMatchObject({ code: "internal_error" });
  });
});
