import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// O layout raiz precisa ser dinâmico para cada página receber o nonce da CSP (ADR-0005). Sem `await connection()`,
// uma página pré-renderizada sairia com scripts sem nonce, e o navegador os bloquearia.

// O Vitest roda a partir de apps/web.
const source = readFileSync(join(process.cwd(), "src/app/layout.tsx"), "utf8");

describe("layout raiz", () => {
  it("espera a requisição com await connection() antes de renderizar", () => {
    expect(source).toMatch(/import\s*\{[^}]*\bconnection\b[^}]*\}\s*from\s*["']next\/server["']/);
    const body = source.slice(source.search(/export\s+default\s+async\s+function/));
    const call = body.search(/^\s*await\s+connection\(\);/m);
    expect(call).toBeGreaterThan(-1);
    expect(call).toBeLessThan(body.search(/\breturn\b/));
  });
});
