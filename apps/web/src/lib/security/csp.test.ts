import { describe, expect, it } from "vitest";
import { buildCsp, generateNonce } from "./csp";

describe("generateNonce", () => {
  it("gera valores diferentes a cada chamada, com 128 bits", () => {
    const a = generateNonce();
    const b = generateNonce();
    expect(a).not.toBe(b);
    expect(Buffer.from(a, "base64")).toHaveLength(16);
  });
});

describe("buildCsp", () => {
  it("em produção: scripts só com nonce e sem eval", () => {
    const csp = buildCsp({ nonce: "abc", isDev: false });
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("nunca permite scripts inline sem nonce", () => {
    for (const isDev of [true, false]) {
      const scriptSrc = buildCsp({ nonce: "n", isDev })
        .split("; ")
        .find((d) => d.startsWith("script-src"));
      expect(scriptSrc).not.toContain("unsafe-inline");
    }
  });

  it("quadros: só o documento aberto da memória da tela (ADR-0064), nunca uma página", () => {
    for (const isDev of [true, false]) {
      const frame = buildCsp({ nonce: "n", isDev })
        .split("; ")
        .find((d) => d.startsWith("frame-src"));
      expect(frame).toBe("frame-src blob:");
    }
  });

  it("em desenvolvimento: libera eval (React) e websocket do HMR", () => {
    const csp = buildCsp({ nonce: "abc", isDev: true });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("connect-src 'self' ws:");
  });
});
