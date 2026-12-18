// ARQUIVO SENSÍVEL (integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Nomes dos cookies emitidos pela API (apps/api/src/core/auth/cookies.ts). Em produção usam o
// prefixo `__Host-` (exige HTTPS, `Path=/` e nenhum `Domain`); em desenvolvimento e testes, sem
// prefixo. O web nunca lê o valor: só verifica a presença (proxy) e repassa à API interna (server.ts).

export interface ApiCookieNames {
  readonly session: string;
  readonly trustedDevice: string;
  /** (M15b, ADR-0028) Escolha da rede depois da senha, cifrada pela API, por 2 minutos. */
  readonly loginChoice: string;
}

export function apiCookieNames(production = process.env.NODE_ENV === "production"): ApiCookieNames {
  const prefix = production ? "__Host-" : "";
  return {
    session: `${prefix}sl_session`,
    trustedDevice: `${prefix}sl_mfa_trust`,
    loginChoice: `${prefix}sl_login_choice`,
  };
}
