import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProblemError } from "./problem";
import { apiCookieNames } from "./cookies";

const store = vi.hoisted(() => new Map<string, string>());
const incoming = vi.hoisted(() => new Headers());
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (store.has(name) ? { name, value: store.get(name)! } : undefined) }),
  headers: async () => incoming,
}));
const { apiCookieHeader, apiInternalUrl, apiOnlyFetch, serverApi } = await import("./server");

const API = new URL("http://127.0.0.1:3334");

describe("apiInternalUrl", () => {
  it("aceita http(s) sem credenciais", () => {
    expect(apiInternalUrl("http://127.0.0.1:3334").origin).toBe("http://127.0.0.1:3334");
    expect(apiInternalUrl("https://api.interna").origin).toBe("https://api.interna");
  });
  it.each(["file:///etc/passwd", "javascript:alert(1)", "não é url", "http://user:pass@127.0.0.1:3333"])(
    "recusa %s",
    (value) => expect(() => apiInternalUrl(value)).toThrow(/API_INTERNAL_URL/),
  );
});

describe("apiCookieHeader", () => {
  const cookies: Record<string, string> = {
    sl_session: "sessao",
    sl_mfa_trust: "confianca",
    sidebar_state: "false",
    theme: "dark",
    "__Host-sl_session": "sessao-prod",
  };
  it("repassa só os cookies da API (desenvolvimento)", () => {
    expect(apiCookieHeader((name) => cookies[name], false)).toBe("sl_session=sessao; sl_mfa_trust=confianca");
  });
  it("em produção usa os nomes __Host-", () => {
    expect(apiCookieNames(true)).toEqual({
      session: "__Host-sl_session",
      trustedDevice: "__Host-sl_mfa_trust",
      loginChoice: "__Host-sl_login_choice",
    });
    expect(apiCookieHeader((name) => cookies[name], true)).toBe("__Host-sl_session=sessao-prod");
  });
  it("sem cookies da API, cabeçalho vazio", () => {
    expect(apiCookieHeader(() => undefined, false)).toBe("");
  });
});

describe("apiOnlyFetch", () => {
  const ok = vi.fn<typeof fetch>(async (input) => {
    const headers = (input as Request).headers;
    return Response.json({
      cookie: headers.get("cookie"),
      forwardedFor: headers.get("x-forwarded-for"),
      realIp: headers.get("x-real-ip"),
      userAgent: headers.get("user-agent"),
    });
  });
  const forwarded = { cookie: "sl_session=abc", clientIp: "203.0.113.7", userAgent: "Navegador/1.0" };
  beforeEach(() => {
    ok.mockClear();
  });

  it("anexa cookie, IP do cliente e navegador só na API interna, descartando os que vieram de outro lugar", async () => {
    const send = apiOnlyFetch(API, forwarded, ok);
    const response = await send(
      new Request(`${API.origin}/api/v1/me`, {
        headers: { cookie: "outro=1", "x-forwarded-for": "6.6.6.6", "x-real-ip": "6.6.6.6", "user-agent": "node" },
      }),
    );
    expect(await response.json()).toEqual({
      cookie: "sl_session=abc",
      forwardedFor: "203.0.113.7",
      realIp: null,
      userAgent: "Navegador/1.0",
    });
    expect(ok.mock.calls[0]![1]).toEqual({ cache: "no-store" });
  });

  it("sem IP confiável, não repassa X-Forwarded-For nenhum", async () => {
    const send = apiOnlyFetch(API, { cookie: "" }, ok);
    const response = await send(new Request(`${API.origin}/api/v1/me`, { headers: { "x-forwarded-for": "6.6.6.6" } }));
    expect(await response.json()).toMatchObject({ cookie: null, forwardedFor: null });
  });

  it.each(["https://evil.example/api/v1/me", "http://127.0.0.1:9999/api/v1/me", "http://127.0.0.1:3334/outra/rota"])(
    "recusa %s sem enviar nada",
    async (url) => {
      const send = apiOnlyFetch(API, forwarded, ok);
      await expect(send(new Request(url))).rejects.toThrow(/fora da API interna/);
      expect(ok).not.toHaveBeenCalled();
    },
  );
});

describe("serverApi", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    store.clear();
    for (const name of [...incoming.keys()]) incoming.delete(name);
    vi.stubEnv("API_INTERNAL_URL", "http://127.0.0.1:3334");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("chama a API interna com o cookie de sessão, o IP confiável e o navegador da requisição", async () => {
    store.set("sl_session", "tok");
    store.set("sidebar_state", "true");
    // X-Forwarded-For já normalizado pelo proxy.ts (um único IP).
    incoming.set("x-forwarded-for", "::ffff:198.51.100.23");
    incoming.set("user-agent", "Navegador/1.0");
    fetchMock.mockResolvedValue(Response.json({ items: [] }));
    const api = await serverApi();
    const { data } = await api.GET("/api/v1/me/sessions");
    expect(data).toEqual({ items: [] });
    const request = fetchMock.mock.calls[0]![0] as Request;
    expect(request.url).toBe("http://127.0.0.1:3334/api/v1/me/sessions");
    expect(request.headers.get("cookie")).toBe("sl_session=tok");
    expect(request.headers.get("x-forwarded-for")).toBe("198.51.100.23");
    expect(request.headers.get("user-agent")).toBe("Navegador/1.0");
  });

  it("X-Forwarded-For que não passou pelo proxy.ts (lista) não é repassado", async () => {
    incoming.set("x-forwarded-for", "6.6.6.6, 198.51.100.23");
    fetchMock.mockResolvedValue(Response.json({ items: [] }));
    const api = await serverApi();
    await api.GET("/api/v1/me/sessions");
    expect((fetchMock.mock.calls[0]![0] as Request).headers.get("x-forwarded-for")).toBeNull();
  });

  it("baseUrl por chamada não leva o cookie para outro host", async () => {
    store.set("sl_session", "tok");
    const api = await serverApi();
    await expect(api.GET("/api/v1/me", { baseUrl: "https://evil.example" })).rejects.toBeInstanceOf(ProblemError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("erro da API vira ProblemError", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { type: "about:blank", title: "x", status: 401, code: "auth.unauthenticated" },
        { status: 401, headers: { "content-type": "application/problem+json" } },
      ),
    );
    const api = await serverApi();
    await expect(api.GET("/api/v1/me")).rejects.toMatchObject({ code: "auth.unauthenticated" });
  });
});
