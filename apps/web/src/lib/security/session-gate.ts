// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (segurança). O Codex pode IMPORTAR, não editar.
//
// Rotas que exigem sessão: as do grupo `src/app/(app)` (o grupo não aparece na URL, por isso a
// lista é pelo primeiro segmento) e a raiz, que leva ao dashboard. O teste
// `session-gate.test.ts` confere a lista contra as pastas do grupo (rota nova não fica de fora).
//
// Isto é só experiência de uso (o proxy evita renderizar a área logada sem cookie); a validação
// real da sessão é a do layout do grupo, por GET /api/v1/me.

export const SESSION_ROUTE_SEGMENTS = [
  "agendamentos",
  "aplicacoes",
  "auditoria",
  "configuracoes",
  "dashboard",
  "estoque",
  "financeiro",
  "meu-perfil",
  "pacientes",
  "papeis",
  "unidades",
  "usuarios",
  "vendas",
] as const;

const segments = new Set<string>(SESSION_ROUTE_SEGMENTS);

function firstSegment(pathname: string): string {
  const raw = pathname.split("/")[1] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function requiresSession(pathname: string): boolean {
  return pathname === "/" || segments.has(firstSegment(pathname));
}
