// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (integração). O Codex pode IMPORTAR, não editar.
//
// Para onde levar o usuário quando a API recusa a sessão (M01 3.5):
// - `auth.unauthenticated` / `auth.session_expired` → login;
// - sessão pré-autenticação (403 com o código do passo pendente) → a tela do passo.
// Os destinos são os mesmos de `features/auth/navigation.ts` (teste em tests/api/session-redirect.test.ts).
import type { ProblemCode } from "@sl/contracts";

export const LOGIN_PATH = "/login";

const SESSION_REDIRECTS: Partial<Record<ProblemCode, string>> = {
  "auth.unauthenticated": LOGIN_PATH,
  "auth.session_expired": LOGIN_PATH,
  "auth.mfa_required": "/login/mfa",
  "auth.mfa_enrollment_required": "/login/mfa/cadastro",
  "auth.password_change_required": "/login/nova-senha",
};

/** Rota interna para o código recebido, ou `null` quando o erro não é de sessão. */
export function sessionRedirectFor(code: ProblemCode): string | null {
  return SESSION_REDIRECTS[code] ?? null;
}
