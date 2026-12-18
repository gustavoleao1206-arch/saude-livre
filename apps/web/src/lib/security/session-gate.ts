// ARQUIVO SENSÍVEL (segurança): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Rotas que exigem sessão: as do grupo `src/app/(app)` (o grupo não aparece na URL, por isso a
// lista é pelo primeiro segmento) e a raiz, que leva ao dashboard. O teste
// `session-gate.test.ts` confere a lista contra as pastas do grupo (rota nova não fica de fora).
//
// Isto é só experiência de uso (o proxy evita renderizar a área logada sem cookie). Quem valida a
// sessão é a API, por GET /api/v1/me, chamada por CADA página do grupo com `requireSession()`
// (src/lib/session/server.ts; teste em protected-pages.test.ts). O layout do grupo NÃO protege as
// páginas: numa navegação RSC parcial ele não roda de novo.

export const SESSION_ROUTE_SEGMENTS = [
  "agendamentos",
  "aplicacoes",
  "auditoria",
  // M14 (ADR-0025, T-0052): a lista completa da central de avisos.
  "avisos",
  // ADR-0052: a Frente de caixa, separada de Vendas.
  "caixa",
  "catalogo",
  "compras",
  "configuracoes",
  // ADR-0052: a exportação contábil e, nas próximas etapas, o restante do Contábil.
  "contabil",
  // M11 modo A (ADR-0017, T-0026): a lista de contatos da recepção e o histórico.
  "crm",
  "dashboard",
  "empresas",
  "estoque",
  "financeiro",
  // M13 (ADR-0015): notas fiscais e a configuração fiscal.
  "fiscal",
  "fornecedores",
  // ADR-0033 (T-0057): a importação das planilhas de pacientes e de fornecedores.
  "importar-planilhas",
  "meu-perfil",
  "pacientes",
  // M09 (ADR-0016, T-0027): catálogo de pacotes e termo do pacote.
  "pacotes",
  "papeis",
  // M12 (ADR-0021, T-0040): o catálogo, o relatório e a impressão.
  "relatorios",
  "unidades",
  "usuarios",
  "vendas",
] as const;

/**
 * Rotas de acesso, sem sessão (fora do grupo `(app)`): o login e os passos dele, e a redefinição de senha por e-mail
 * (ADR-0035) — o pedido do link e a tela do link, que recebe o token no fragmento (`#token=`). Não exigem sessão e
 * levam formulários de credencial (ver `credential-forms.ts`).
 */
export const PUBLIC_AUTH_ROUTES = ["/login", "/esqueci-a-senha", "/redefinir-senha"] as const;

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
