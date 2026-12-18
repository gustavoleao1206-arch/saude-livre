// ARQUIVO SENSÍVEL (integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Para onde levar o usuário quando a API recusa a sessão (M01 3.5):
// - `auth.unauthenticated` → login;
// - `auth.session_expired` → login com o aviso "Sua sessão expirou" (`/login?expirada=1`: só um
//   parâmetro booleano fixo, sem rota de retorno — nada de open redirect; a tela de login lê o
//   parâmetro e o tira da barra de endereço);
// - `auth.tenant_suspended` (contratos 0.37.0) → login com o aviso da rede suspensa (`/login?suspensa=1`, a mesma
//   regra: só o valor fixo `1`, nunca texto livre). A suspensão encerra as sessões da rede; com a tela aberta, a
//   próxima chamada (no servidor ou no navegador) leva ao login em vez do erro genérico;
// - sessão pré-autenticação (403 com o código do passo pendente) → a tela do passo.
// Os destinos são os mesmos de `features/auth/navigation.ts` (teste em tests/api/session-redirect.test.ts).
import type { ProblemCode } from "@sl/contracts";

export const LOGIN_PATH = "/login";
/** Parâmetro do login que mostra o aviso de sessão expirada (valor fixo `1`). */
export const SESSION_EXPIRED_PARAM = "expirada";
export const SESSION_EXPIRED_PATH = `${LOGIN_PATH}?${SESSION_EXPIRED_PARAM}=1`;
/** Parâmetro do login que mostra o aviso de rede suspensa (valor fixo `1`). */
export const TENANT_SUSPENDED_PARAM = "suspensa";
export const TENANT_SUSPENDED_PATH = `${LOGIN_PATH}?${TENANT_SUSPENDED_PARAM}=1`;
/**
 * Sessão válida, mas sem contexto de trabalho: GET /me responde 403 `access.forbidden` quando o
 * usuário não tem nenhuma unidade ativa acessível (ex.: a unidade dele foi desativada). Só o
 * `getSessionContext` usa este destino — um 403 de outra rota é recusa de ação, não de sessão.
 */
export const NO_ACCESS_PATH = "/sem-acesso";

const SESSION_REDIRECTS: Partial<Record<ProblemCode, string>> = {
  "auth.unauthenticated": LOGIN_PATH,
  "auth.session_expired": SESSION_EXPIRED_PATH,
  "auth.tenant_suspended": TENANT_SUSPENDED_PATH,
  "auth.mfa_required": "/login/mfa",
  "auth.mfa_enrollment_required": "/login/mfa/cadastro",
  "auth.password_change_required": "/login/nova-senha",
};

/** Rota interna para o código recebido, ou `null` quando o erro não é de sessão. */
export function sessionRedirectFor(code: ProblemCode): string | null {
  return SESSION_REDIRECTS[code] ?? null;
}
