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

  describe("pedido no ar durante a troca do token (unidade ativa, senha, MFA)", () => {
    /**
     * Servidor e cookie simulados: cada pedido leva o token que o navegador tinha ao SAIR; o PUT da unidade troca o
     * token e o navegador guarda o novo quando a resposta chega. `hold` segura um pedido até o teste soltá-lo.
     */
    function world({ validToken = "antigo" }: { validToken?: string | null } = {}) {
      let serverToken = validToken;
      let cookie = "antigo";
      const seen: string[] = [];
      const gates = new Map<string, Promise<void>>();
      const navigate = vi.fn();
      const api = createBrowserApi({
        baseUrl: ORIGIN,
        navigate,
        currentPath: () => "/dashboard",
        fetch: async (input: Request | string | URL) => {
          const request = input as Request;
          const { pathname } = new URL(request.url);
          const token = cookie;
          const label = `${request.method} ${pathname} (${token})`;
          seen.push(label);
          // Antes de chegar ao servidor.
          await gates.get(`${label} ida`);
          if (token !== serverToken) return problem("auth.unauthenticated");
          if (pathname === "/api/v1/me/active-unit") {
            serverToken = "novo";
            // A troca já vale no servidor, mas a resposta (com o cookie) ainda não chegou ao navegador.
            await gates.get(`${label} volta`);
            cookie = "novo";
          }
          return Response.json({ items: [] });
        },
      });
      const hold = (label: string) => {
        const gate = Promise.withResolvers<void>();
        gates.set(label, gate.promise);
        return gate.resolve;
      };
      const change = () => api.PUT("/api/v1/me/active-unit", { body: { unitId: "u" } });
      return { api, navigate, seen, hold, change, end: () => (serverToken = null) };
    }
    const LIST = "GET /api/v1/me/sessions";
    const REVOKE = "DELETE /api/v1/me/sessions";
    const CHANGE = "PUT /api/v1/me/active-unit";

    it("a leitura recusada depois da troca é refeita uma vez, com o token novo, sem ir ao login", async () => {
      const { api, navigate, seen, hold, change } = world();
      const release = hold(`${LIST} (antigo) ida`);
      const reading = api.GET("/api/v1/me/sessions");
      await change();
      release();
      await expect(reading).resolves.toMatchObject({ data: { items: [] } });
      expect(seen).toEqual([`${LIST} (antigo)`, `${CHANGE} (antigo)`, `${LIST} (novo)`]);
      expect(navigate).not.toHaveBeenCalled();
    });

    it("recusada ENQUANTO a troca responde: espera a resposta da troca antes de refazer", async () => {
      const { api, navigate, seen, hold, change } = world();
      const releaseRead = hold(`${LIST} (antigo) ida`);
      const releaseChange = hold(`${CHANGE} (antigo) volta`);
      const reading = api.GET("/api/v1/me/sessions");
      const changing = change();
      await vi.waitFor(() => expect(seen).toContain(`${CHANGE} (antigo)`));
      releaseRead();
      // Dá tempo de a recusa ser lida: sem a espera, a leitura sairia de novo com o token antigo.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(seen).toHaveLength(2);
      expect(navigate).not.toHaveBeenCalled();
      releaseChange();
      await changing;
      await expect(reading).resolves.toMatchObject({ data: { items: [] } });
      expect(seen.at(-1)).toBe(`${LIST} (novo)`);
      expect(navigate).not.toHaveBeenCalled();
    });

    it("sessão encerrada de fato: a segunda recusa leva ao login, sem insistir", async () => {
      const { api, navigate, seen } = world({ validToken: null });
      await expect(api.GET("/api/v1/me/sessions")).rejects.toMatchObject({ code: "auth.unauthenticated" });
      expect(seen).toEqual([`${LIST} (antigo)`, `${LIST} (antigo)`]);
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/login");
    });

    it("sessão encerrada logo depois da troca: a leitura refeita também leva ao login", async () => {
      const { api, navigate, hold, change, end } = world();
      const release = hold(`${LIST} (antigo) ida`);
      const reading = api.GET("/api/v1/me/sessions");
      await change();
      end();
      release();
      await expect(reading).rejects.toMatchObject({ code: "auth.unauthenticated" });
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/login");
    });

    it("gravação recusada NÃO é refeita: confere a sessão, não vai ao login e avisa que nada foi gravado", async () => {
      const { api, navigate, seen, hold, change } = world();
      const release = hold(`${REVOKE} (antigo) ida`);
      const writing = api.DELETE("/api/v1/me/sessions");
      await change();
      release();
      const error = await writing.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ProblemError);
      expect((error as ProblemError).problem.detail).toMatch(/Nada foi gravado/);
      expect(seen).toEqual([`${REVOKE} (antigo)`, `${CHANGE} (antigo)`, "GET /api/v1/me (novo)"]);
      expect(navigate).not.toHaveBeenCalled();
    });

    it("gravação com a sessão encerrada de fato leva ao login", async () => {
      const { api, navigate } = world({ validToken: null });
      await expect(api.DELETE("/api/v1/me/sessions")).rejects.toMatchObject({ code: "auth.unauthenticated" });
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/login");
    });

    it("a própria troca recusada não espera por si mesma: vai ao login", async () => {
      const { navigate, change } = world({ validToken: null });
      await expect(change()).rejects.toMatchObject({ code: "auth.unauthenticated" });
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/login");
    });

    it("troca que falhou na rede não prende as leituras seguintes", async () => {
      let calls = 0;
      const navigate = vi.fn();
      const api = createBrowserApi({
        baseUrl: ORIGIN,
        navigate,
        currentPath: () => "/dashboard",
        fetch: async () => {
          calls += 1;
          if (calls === 1) throw new TypeError("Failed to fetch");
          return problem("auth.unauthenticated");
        },
      });
      await expect(api.PUT("/api/v1/me/active-unit", { body: { unitId: "u" } })).rejects.toMatchObject({
        code: "internal_error",
      });
      await expect(api.GET("/api/v1/me/sessions")).rejects.toMatchObject({ code: "auth.unauthenticated" });
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/login");
    });

    it.each(["auth.session_expired", "auth.tenant_suspended"] as const)(
      "%s é fim de sessão declarado pela API: não refaz o pedido",
      async (code) => {
        const { api, requests, navigate } = setup(problem(code));
        await expect(api.GET("/api/v1/me/sessions")).rejects.toMatchObject({ code });
        expect(requests).toHaveLength(1);
        expect(navigate).toHaveBeenCalledOnce();
      },
    );

    it("sem rede ao refazer: erro de rede, sem concluir que a sessão acabou", async () => {
      let calls = 0;
      const navigate = vi.fn();
      const api = createBrowserApi({
        baseUrl: ORIGIN,
        navigate,
        currentPath: () => "/dashboard",
        fetch: async () => {
          calls += 1;
          if (calls > 1) throw new TypeError("Failed to fetch");
          return problem("auth.unauthenticated");
        },
      });
      await expect(api.GET("/api/v1/me/sessions")).rejects.toMatchObject({ code: "internal_error" });
      expect(navigate).not.toHaveBeenCalled();
    });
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
