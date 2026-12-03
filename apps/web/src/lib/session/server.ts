// Sessão no servidor (integração C-04a, Claude) — a camada de acesso a dados (DAL) da sessão:
// GET /api/v1/me com o cookie da requisição, no máximo uma vez por requisição (React `cache`).
//
// QUEM PROTEGE A ÁREA LOGADA: cada page.tsx do grupo (app) chama `await requireSession()` antes de
// renderizar qualquer coisa (teste em src/lib/security/protected-pages.test.ts), e todo Server
// Component que mostre dado protegido busca esse dado pela API (serverApi), nunca por fora dela.
// O layout do grupo também chama `getSessionContext()` — para montar o shell —, mas NÃO protege as
// páginas: numa navegação RSC parcial o Next renderiza só o segmento que mudou, sem rodar de novo o
// layout compartilhado (node_modules/next/dist/docs/01-app/02-guides/authentication.md, "Layouts
// and auth checks"). O proxy só confere a presença do cookie.
//
// Respostas de GET /me:
// - 401 `auth.unauthenticated` / `auth.session_expired` → /login;
// - 403 `auth.tenant_suspended` (a rede suspensa encerrou a sessão, contratos 0.37.0) → /login com o aviso
//   da rede suspensa;
// - 403 com o código do passo pendente do login → a tela do passo;
// - 403 `access.forbidden` (sessão válida, sem nenhuma unidade ativa acessível) → /sem-acesso,
//   tela com "Sair" (não depende do error boundary, que em produção perde a mensagem);
// - qualquer outro erro (API fora do ar, 429, resposta fora do contrato) sobe para os error
//   boundaries (src/app/error.tsx e src/app/(app)/error.tsx) — nunca vira "sem sessão".
import { cache } from "react";
import { redirect } from "next/navigation";
import { SessionContextSchema, type SessionContext } from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { parseData } from "@/lib/api/response";
import { serverApi } from "@/lib/api/server";
import { NO_ACCESS_PATH, sessionRedirectFor } from "@/lib/api/session-redirect";

export const getSessionContext = cache(async (): Promise<SessionContext> => {
  let target: string | null = null;
  try {
    const api = await serverApi();
    return parseData(SessionContextSchema, await api.GET("/api/v1/me"));
  } catch (error) {
    if (error instanceof ProblemError)
      target = error.code === "access.forbidden" ? NO_ACCESS_PATH : sessionRedirectFor(error.code);
    if (!target) throw error;
  }
  // Fora do try: `redirect()` funciona lançando um erro próprio do Next.
  redirect(target);
});

/**
 * Guarda de toda página da área logada: devolve o `SessionContext` da sessão válida ou redireciona
 * (login, passo pendente ou sem acesso). Chame no início da página, antes de buscar qualquer dado:
 *
 *   export default async function Page() {
 *     const session = await requireSession();
 *     ...
 *   }
 */
export function requireSession(): Promise<SessionContext> {
  return getSessionContext();
}
