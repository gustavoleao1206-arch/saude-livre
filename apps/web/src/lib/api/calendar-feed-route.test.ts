import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));
const { forwardToApi } = await import("./proxy-route");
const { proxy } = await import("@/proxy");

const WEB = "http://localhost:3203";
// Token sintético no formato do link (43 caracteres base64url).
const TOKEN = "SinteticoTokenDoCalendario_0123456789abcde";
const PATH = `/api/v1/calendar-feeds/${TOKEN}.ics`;

/** M07 (0.31.0): o .ics do link de assinatura passa pelo web sem sessão, sem log e com os cabeçalhos da API. */
describe("o link .ics da agenda pelo web", () => {
  const upstream = vi.fn<typeof fetch>();
  const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
  beforeEach(() => {
    vi.stubEnv("API_INTERNAL_URL", "http://127.0.0.1:3334");
    upstream.mockReset();
    for (const spy of logs) spy.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("o proxy não leva ao login: o pedido segue sem cookie de sessão", () => {
    const response = proxy(new NextRequest(`${WEB}${PATH}`, { headers: { "user-agent": "Google-Calendar-Importer" } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("o repasse chega à API sem cookie, devolve text/calendar e no-store, e não registra o caminho", async () => {
    upstream.mockResolvedValue(
      new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", {
        status: 200,
        headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, no-store" },
      }),
    );
    const response = await forwardToApi(new NextRequest(`${WEB}${PATH}`), upstream);
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe(`http://127.0.0.1:3334${PATH}`);
    expect(new Headers(init!.headers).get("cookie")).toBeNull();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).toContain("BEGIN:VCALENDAR");
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });

  it("link inexistente: o 404 da API volta como está", async () => {
    upstream.mockResolvedValue(
      new Response('{"code":"resource.not_found"}', {
        status: 404,
        headers: { "content-type": "application/problem+json" },
      }),
    );
    const response = await forwardToApi(new NextRequest(`${WEB}${PATH}`), upstream);
    expect(response.status).toBe(404);
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });
});
