import { describe, expect, it } from "vitest";
import { forwardedClientIp, normalizeIp, trustedClientIp, trustedProxyHops, withTrustedClientIp } from "./forwarding";

describe("WEB_TRUSTED_PROXY_HOPS", () => {
  it("padrão 0 (acesso direto)", () => {
    expect(trustedProxyHops(undefined)).toBe(0);
    expect(trustedProxyHops("")).toBe(0);
    expect(trustedProxyHops("1")).toBe(1);
  });
  it.each(["-1", "1.5", "abc", "11", "true"])("recusa %s", (value) => {
    expect(() => trustedProxyHops(value)).toThrow(/WEB_TRUSTED_PROXY_HOPS/);
  });
});

describe("normalizeIp", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    [" 2804:14c::1 ", "2804:14c::1"],
    ["::ffff:127.0.0.1", "127.0.0.1"],
    ["::1", "::1"],
  ])("%s → %s", (value, expected) => expect(normalizeIp(value)).toBe(expected));
  it.each(["", "localhost", "203.0.113.7:8080", "[::1]", "unknown", "6.6.6.6, 1.1.1.1", null, undefined])(
    "%s não é IP",
    (value) => expect(normalizeIp(value)).toBeNull(),
  );
});

describe("IP confiável do cliente", () => {
  it("sem proxy na frente (0), o X-Forwarded-For é do cliente e não vale nada", () => {
    expect(trustedClientIp("6.6.6.6", 0)).toBeNull();
  });
  it("com a borda (1), vale a entrada que ela acrescentou (a última)", () => {
    expect(trustedClientIp("6.6.6.6, 203.0.113.7", 1)).toBe("203.0.113.7");
    expect(trustedClientIp("203.0.113.7", 1)).toBe("203.0.113.7");
  });
  it("com dois proxies (2), a penúltima", () => {
    expect(trustedClientIp("6.6.6.6, 203.0.113.7, 10.0.0.2", 2)).toBe("203.0.113.7");
  });
  it("entradas de menos ou valor inválido: nada", () => {
    expect(trustedClientIp(null, 1)).toBeNull();
    expect(trustedClientIp("203.0.113.7", 2)).toBeNull();
    expect(trustedClientIp("6.6.6.6, lixo", 1)).toBeNull();
  });
});

describe("withTrustedClientIp (proxy.ts)", () => {
  const forged = () =>
    new Headers({
      "x-forwarded-for": "6.6.6.6, 203.0.113.7",
      "x-real-ip": "6.6.6.6",
      forwarded: "for=6.6.6.6",
      a: "b",
    });

  it("acesso direto: apaga tudo (o Next grava o IP do socket)", () => {
    const headers = withTrustedClientIp(forged(), 0);
    expect(headers.get("x-forwarded-for")).toBeNull();
    expect(headers.get("x-real-ip")).toBeNull();
    expect(headers.get("forwarded")).toBeNull();
    expect(headers.get("a")).toBe("b");
  });
  it("atrás da borda: um único IP, o confiável", () => {
    const headers = withTrustedClientIp(forged(), 1);
    expect(headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(headers.get("x-real-ip")).toBeNull();
    expect(headers.get("forwarded")).toBeNull();
  });
});

describe("forwardedClientIp (route handler e serverApi)", () => {
  it("repassa o IP único deixado pelo proxy.ts (ou pelo Next, do socket)", () => {
    expect(forwardedClientIp(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
    expect(forwardedClientIp(new Headers({ "x-forwarded-for": "::ffff:127.0.0.1" }))).toBe("127.0.0.1");
  });
  it("lista (não normalizada) ou ausente: nada", () => {
    expect(forwardedClientIp(new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }))).toBeNull();
    expect(forwardedClientIp(new Headers())).toBeNull();
  });
});
