import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// O layout do grupo (app) NÃO protege as páginas: numa navegação RSC parcial o Next renderiza só o
// segmento que mudou, sem rodar de novo o layout compartilhado (ver node_modules/next/dist/docs/
// 01-app/02-guides/authentication.md, "Layouts and auth checks"). Por isso toda página do grupo
// valida a sessão por conta própria, com `await requireSession()` (GET /me, com cache por requisição).

// O Vitest roda a partir de apps/web.
const appGroup = join(process.cwd(), "src/app/(app)");

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pages(path);
    return /^page\.(tsx|ts|jsx|js|mdx)$/.test(entry.name) ? [path] : [];
  });
}

const found = pages(appGroup).map((path) => [relative(appGroup, path), readFileSync(path, "utf8")] as const);

describe("páginas da área logada", () => {
  it("existem (a busca encontrou o grupo)", () => {
    expect(found.length).toBeGreaterThan(10);
  });

  it.each(found)("%s valida a sessão com await requireSession()", (_path, source) => {
    expect(source).not.toMatch(/^\s*["']use client["']/m);
    expect(source).toMatch(/import\s*\{[^}]*\brequireSession\b[^}]*\}\s*from\s*["']@\/lib\/session\/server["']/);
    // Chamada no corpo da página exportada por padrão (assíncrona), antes de qualquer retorno.
    const start = source.search(/export\s+default\s+async\s+function/);
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start);
    const call = body.search(/\bawait\s+requireSession\(\)/);
    expect(call).toBeGreaterThan(-1);
    expect(call).toBeLessThan(body.search(/\breturn\b/));
  });

  // Título da aba do navegador ("Usuários · SAÚDE LIVRE CRM"): sem ele, todas as abas ficam iguais.
  // O nome que muda com a unidade ativa (ADR-0068) vem de `generateMetadata`, que também precisa devolver um título.
  it.each(found)("%s define o título da aba (metadata.title)", (_path, source) => {
    expect(source).toMatch(
      /export\s+const\s+metadata\s*=\s*\{\s*title:\s*"[^"]+"|export\s+async\s+function\s+generateMetadata\(\)[^}]*\breturn\s*\{\s*title:[^}]*"[^"]+"/,
    );
  });
});
