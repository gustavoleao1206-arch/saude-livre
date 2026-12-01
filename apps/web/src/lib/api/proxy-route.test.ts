import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CSRF_HEADER, CSRF_HEADER_VALUE } from "@sl/contracts";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));
const { forwardToApi } = await import("./proxy-route");

const WEB = "http://localhost:3203";

describe("repasse /api/* para a API interna", () => {
  const upstream = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.stubEnv("API_INTERNAL_URL", "http://127.0.0.1:3334");
    upstream.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  const sent = () => {
    const [url, init] = upstream.mock.calls[0]!;
    return { url: String(url), init: init!, headers: new Headers(init!.headers) };
  };

  it("leva método, caminho, query, corpo, CSRF e navegador; IP só o normalizado; só cookies da API", async () => {
    upstream.mockResolvedValue(Response.json({ status: "authenticated" }));
    const request = new NextRequest(`${WEB}/api/v1/auth/login?x=1`, {
      method: "POST",
      body: JSON.stringify({ email: "a@b.test", password: "x" }),
      headers: {
        "content-type": "application/json",
        [CSRF_HEADER]: CSRF_HEADER_VALUE,
        origin: WEB,
        "sec-fetch-site": "same-origin",
        "user-agent": "Navegador/1.0",
        cookie: "sl_session=tok; sl_mfa_trust=dev; sl_login_choice=escolha; sidebar_state=true; outro=1",
        // Como o proxy.ts deixa: um único IP.
        "x-forwarded-for": "203.0.113.7",
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "https",
        "x-real-ip": "6.6.6.6",
        forwarded: "for=6.6.6.6",
        "x-middleware-subrequest": "x",
        "next-router-state-tree": "x",
        "accept-encoding": "gzip",
        // Escolhido pelo navegador: não pode ir para os logs nem para a auditoria (S4).
        "x-request-id": "00000000-0000-4000-8000-000000000000",
      },
    });
    const response = await forwardToApi(request, upstream);
    expect(await response.json()).toEqual({ status: "authenticated" });

    const { url, init, headers } = sent();
    expect(url).toBe("http://127.0.0.1:3334/api/v1/auth/login?x=1");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe('{"email":"a@b.test","password":"x"}');
    expect(headers.get(CSRF_HEADER)).toBe(CSRF_HEADER_VALUE);
    expect(headers.get("origin")).toBe(WEB);
    expect(headers.get("sec-fetch-site")).toBe("same-origin");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("user-agent")).toBe("Navegador/1.0");
    expect(headers.get("cookie")).toBe("sl_session=tok; sl_mfa_trust=dev; sl_login_choice=escolha");
    expect(headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(headers.get("accept-encoding")).toBe("identity");
    for (const name of [
      "x-forwarded-host",
      "x-forwarded-proto",
      "x-real-ip",
      "forwarded",
      "x-middleware-subrequest",
      "next-router-state-tree",
      "host",
      "x-request-id",
    ])
      expect(headers.get(name), name).toBeNull();
  });

  it("X-Forwarded-For em lista (não normalizado) não segue", async () => {
    upstream.mockResolvedValue(new Response(null, { status: 204 }));
    await forwardToApi(
      new NextRequest(`${WEB}/api/v1/me`, { headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.7" } }),
      upstream,
    );
    expect(sent().headers.get("x-forwarded-for")).toBeNull();
  });

  it("devolve status, corpo e cada Set-Cookie da API, sem cabeçalhos de conexão", async () => {
    const headers = new Headers({
      "content-type": "application/problem+json",
      "retry-after": "30",
      connection: "keep-alive",
    });
    headers.append("set-cookie", "sl_session=novo; Path=/; HttpOnly; SameSite=Lax");
    headers.append("set-cookie", "sl_mfa_trust=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    upstream.mockResolvedValue(new Response('{"code":"auth.rate_limited"}', { status: 429, headers }));
    const response = await forwardToApi(new NextRequest(`${WEB}/api/v1/me`), upstream);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(response.headers.get("connection")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([
      "sl_session=novo; Path=/; HttpOnly; SameSite=Lax",
      "sl_mfa_trust=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ]);
    expect(await response.text()).toBe('{"code":"auth.rate_limited"}');
  });

  it("a planilha (ADR-0033): o corpo binário de 5 MB segue byte a byte, com o tipo e o nome do arquivo", async () => {
    upstream.mockResolvedValue(Response.json({ id: "x" }, { status: 202 }));
    const bytes = new Uint8Array(5 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i += 4096) bytes[i] = i % 251;
    bytes.set([0x50, 0x4b, 0x03, 0x04], 0);
    const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const request = new NextRequest(`${WEB}/api/v1/imports/suppliers`, {
      method: "POST",
      body: bytes,
      headers: {
        "content-type": type,
        "x-file-name": encodeURIComponent("Fornecedores março.xlsx"),
        [CSRF_HEADER]: CSRF_HEADER_VALUE,
        origin: WEB,
      },
    });
    const response = await forwardToApi(request, upstream);
    expect(response.status).toBe(202);
    const { init, headers } = sent();
    const body = new Uint8Array(init.body as ArrayBuffer);
    expect(body.byteLength).toBe(bytes.byteLength);
    expect(Buffer.from(body).equals(Buffer.from(bytes))).toBe(true);
    expect(headers.get("content-type")).toBe(type);
    expect(headers.get("x-file-name")).toBe(encodeURIComponent("Fornecedores março.xlsx"));
    expect(headers.get("content-length")).toBeNull();
  });

  it("204 sem corpo; GET sem corpo", async () => {
    upstream.mockResolvedValue(new Response(null, { status: 204 }));
    const response = await forwardToApi(new NextRequest(`${WEB}/api/v1/auth/logout`, { method: "POST" }), upstream);
    expect(response.status).toBe(204);
    expect(sent().init.body).toBeUndefined();
  });

  it("API fora do ar → 502 com o Problem internal_error", async () => {
    upstream.mockRejectedValue(new TypeError("fetch failed"));
    const response = await forwardToApi(new NextRequest(`${WEB}/api/v1/me`), upstream);
    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toMatchObject({ code: "internal_error", status: 502 });
  });

  describe("limite de 30 s só até os cabeçalhos (ADR-0027: download grande)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("a API que não responde em 30 s → 502", async () => {
      upstream.mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init!.signal!.addEventListener("abort", () => reject(new DOMException("timeout", "AbortError"))),
          ),
      );
      const pending = forwardToApi(new NextRequest(`${WEB}/api/v1/me`), upstream);
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await pending).status).toBe(502);
    });

    it("com os cabeçalhos recebidos, o corpo segue além dos 30 s", async () => {
      let signal: AbortSignal | undefined;
      upstream.mockImplementation((_url, init) => {
        signal = init!.signal!;
        return Promise.resolve(new Response("zip", { status: 200 }));
      });
      const response = await forwardToApi(new NextRequest(`${WEB}/api/v1/tenant-exports/x/file`), upstream);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(signal!.aborted).toBe(false);
      expect(await response.text()).toBe("zip");
    });
  });
});
