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
    ["auth.tenant_suspended", "/login?suspensa=1"],
    ["auth.mfa_required", "/login/mfa"],
    ["auth.mfa_enrollment_required", "/login/mfa/cadastro"],
    ["auth.password_change_required", "/login/nova-senha"],
  ] as const)("sessão recusada (%s) leva a %s e ainda rejeita a chamada", async (code, target) => {
    const { api, navigate } = setup(problem(code));
    await expect(api.GET("/api/v1/me/sessions")).rejects.toMatchObject({ code });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(target);
  });

  it.each(["auth.session_expired", "auth.tenant_suspended"] as const)(
    "%s na própria tela de login não recarrega a página (o login mostra o erro)",
    async (code) => {
      const { api, navigate } = setup(problem(code), "/login");
      await expect(api.GET("/api/v1/me")).rejects.toMatchObject({ code });
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it("não recarrega a própria tela do passo pendente", async () => {
    const { api, navigate } = setup(problem("auth.mfa_required"), "/login/mfa");
    await expect(api.GET("/api/v1/me")).rejects.toMatchObject({ code: "auth.mfa_required" });
    expect(navigate).not.toHaveBeenCalled();
  });

  describe("Idempotency-Key pela intenção (revisão da 4a, D2)", () => {
    const send = (api: ReturnType<typeof createBrowserApi>, key: string, amount = "50.00") =>
      api
        .POST("/api/v1/sales/{id}/payments", {
          params: { path: { id: "01890000-0000-7000-8000-000000000001" }, header: { "Idempotency-Key": key } },
          body: { method: "cash", amount, tendered: amount },
        })
        .catch(() => undefined);
    function sequence(...responses: (Response | Error)[]) {
      const requests: Request[] = [];
      const api = createBrowserApi({
        baseUrl: ORIGIN,
        fetch: async (input: Request | string | URL) => {
          requests.push(input as Request);
          const next = responses.shift()!;
          if (next instanceof Error) throw next;
          return next;
        },
      });
      return { api, keys: () => requests.map((r) => r.headers.get("idempotency-key")) };
    }

    it("resposta perdida (rede) e o reenvio igual: a mesma chave; depois da resposta, a intenção termina", async () => {
      const { api, keys } = sequence(
        new TypeError("Failed to fetch"),
        Response.json({}, { status: 201 }),
        Response.json({}, { status: 201 }),
      );
      await send(api, "chave-aaaaaaaa");
      await send(api, "chave-bbbbbbbb");
      await send(api, "chave-cccccccc");
      expect(keys()).toEqual(["chave-aaaaaaaa", "chave-aaaaaaaa", "chave-cccccccc"]);
    });

    it("erro 5xx e conflict.idempotency mantêm a chave; recusa 4xx definitiva e corpo diferente não", async () => {
      const { api, keys } = sequence(
        problem("internal_error"),
        problem("conflict.idempotency"),
        problem("validation_failed"),
        Response.json({}, { status: 201 }),
        Response.json({}, { status: 201 }),
      );
      await send(api, "chave-11111111");
      await send(api, "chave-22222222");
      await send(api, "chave-33333333");
      await send(api, "chave-44444444");
      await send(api, "chave-55555555", "60.00");
      expect(keys()).toEqual([
        "chave-11111111",
        "chave-11111111",
        "chave-11111111",
        "chave-44444444",
        "chave-55555555",
      ]);
    });

    it("o corpo segue como texto, igual ao enviado (sem virar fluxo)", async () => {
      const requests: Request[] = [];
      const api = createBrowserApi({
        baseUrl: ORIGIN,
        fetch: async (input: Request | string | URL) => {
          requests.push(input as Request);
          return Response.json({}, { status: 201 });
        },
      });
      await send(api, "chave-corpo-01");
      expect(await requests[0]!.json()).toEqual({ method: "cash", amount: "50.00", tendered: "50.00" });
      expect(requests[0]!.headers.get(CSRF_HEADER)).toBe(CSRF_HEADER_VALUE);
    });

    it("requisição sem a chave segue sem chave", async () => {
      const { api, keys } = sequence(Response.json({ status: "authenticated" }));
      await api.POST("/api/v1/auth/login", { body: { email: "a@example.test", password: "x" } });
      expect(keys()).toEqual([null]);
    });
  });
});
