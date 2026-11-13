import { describe, expect, it, vi } from "vitest";
import { CSRF_HEADER, CSRF_HEADER_VALUE, type ProblemCode } from "@sl/contracts";
import { createBrowserApi } from "./browser";
import { ProblemError, problemFromCode } from "./problem";

const ORIGIN = "http://localhost:3203";
const problem = (code: ProblemCode) =>
  new Response(JSON.stringify(problemFromCode(code)), {
    status: problemFromCode(code).status,
    headers: { "content-type": "application/problem+json" },
  });

function setup(response: Response | Error, currentPath = "/dashboard") {
  const requests: Request[] = [];
  const navigate = vi.fn();
  const api = createBrowserApi({
    baseUrl: ORIGIN,
    navigate,
    currentPath: () => currentPath,
    fetch: async (input: Request | string | URL) => {
      requests.push(input as Request);
      if (response instanceof Error) throw response;
      return response.clone();
    },
  });
  return { api, requests, navigate };
}

describe("cliente do navegador", () => {
  it("envia o cabeçalho CSRF e cookies da mesma origem nos métodos que alteram estado", async () => {
    const { api, requests } = setup(Response.json({ status: "authenticated" }));
    const { data } = await api.POST("/api/v1/auth/login", { body: { email: "a@example.test", password: "x" } });
    expect(data).toEqual({ status: "authenticated" });
    const [request] = requests;
    expect(request!.url).toBe(`${ORIGIN}/api/v1/auth/login`);
    expect(request!.headers.get(CSRF_HEADER)).toBe(CSRF_HEADER_VALUE);
    expect(request!.credentials).toBe("same-origin");
    expect(await request!.json()).toEqual({ email: "a@example.test", password: "x" });
  });

  it.each(["PUT", "DELETE"] as const)("%s também leva o cabeçalho CSRF", async (method) => {
    const { api, requests } = setup(new Response(null, { status: 204 }));
    if (method === "PUT") await api.PUT("/api/v1/me/password", { body: { currentPassword: "a", newPassword: "b" } });
    else await api.DELETE("/api/v1/me/sessions");
    expect(requests[0]!.method).toBe(method);
    expect(requests[0]!.headers.get(CSRF_HEADER)).toBe(CSRF_HEADER_VALUE);
  });

  it("GET também leva o cabeçalho CSRF (leituras de paciente o exigem, M02 3.5)", async () => {
    const { api, requests } = setup(Response.json({ items: [] }));
    await api.GET("/api/v1/me/sessions");
    expect(requests[0]!.headers.get(CSRF_HEADER)).toBe(CSRF_HEADER_VALUE);
  });

  it("converte o Problem da API em ProblemError, sem redirecionar em erro de credencial", async () => {
    const { api, navigate } = setup(problem("auth.invalid_credentials"));
    const error = await api
      .POST("/api/v1/auth/login", { body: { email: "a@example.test", password: "x" } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).code).toBe("auth.invalid_credentials");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("corpo que não é Problem vira erro genérico (nada da resposta vaza)", async () => {
    const { api } = setup(new Response("<html>stack</html>", { status: 502 }));
    await expect(api.GET("/api/v1/me")).rejects.toMatchObject({ code: "internal_error" });
  });

  it("falha de rede vira internal_error", async () => {
    const { api } = setup(new TypeError("Failed to fetch"));
    await expect(api.GET("/api/v1/me")).rejects.toMatchObject({ code: "internal_error" });
  });

  it.each([
    ["auth.unauthenticated", "/login"],
    ["auth.session_expired", "/login?expirada=1"],
    ["auth.mfa_required", "/login/mfa"],
    ["auth.mfa_enrollment_required", "/login/mfa/cadastro"],
    ["auth.password_change_required", "/login/nova-senha"],
  ] as const)("sessão recusada (%s) leva a %s e ainda rejeita a chamada", async (code, target) => {
    const { api, navigate } = setup(problem(code));
    await expect(api.GET("/api/v1/me/sessions")).rejects.toMatchObject({ code });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("sessão expirada na própria tela de login não recarrega a página", async () => {
    const { api, navigate } = setup(problem("auth.session_expired"), "/login");
    await expect(api.GET("/api/v1/me")).rejects.toMatchObject({ code: "auth.session_expired" });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("não recarrega a própria tela do passo pendente", async () => {
    const { api, navigate } = setup(problem("auth.mfa_required"), "/login/mfa");
    await expect(api.GET("/api/v1/me")).rejects.toMatchObject({ code: "auth.mfa_required" });
    expect(navigate).not.toHaveBeenCalled();
  });
});
