// Sessão no servidor (integração C-04a, Claude): GET /api/v1/me com o cookie da requisição.
// A validação REAL da sessão é esta (o proxy só confere a presença do cookie):
// - 401 `auth.unauthenticated` / `auth.session_expired` → /login;
// - 403 com o código do passo pendente do login → a tela do passo;
// - qualquer outro erro sobe para o error boundary (nunca é tratado como "sem sessão").
import { cache } from "react";
import { redirect } from "next/navigation";
import { SessionContextSchema, type SessionContext } from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { parseData } from "@/lib/api/response";
import { serverApi } from "@/lib/api/server";
import { sessionRedirectFor } from "@/lib/api/session-redirect";

export const getSessionContext = cache(async (): Promise<SessionContext> => {
  let target: string | null = null;
  try {
    const api = await serverApi();
    return parseData(SessionContextSchema, await api.GET("/api/v1/me"));
  } catch (error) {
    target = error instanceof ProblemError ? sessionRedirectFor(error.code) : null;
    if (!target) throw error;
  }
  // Fora do try: `redirect()` funciona lançando um erro próprio do Next.
  redirect(target);
});
