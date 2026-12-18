// ARQUIVO SENSÍVEL (segurança): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Formulários de credencial (login, nova senha, MFA, cadastro do MFA, troca de senha e, desde o ADR-0035, o pedido
// do link e a redefinição de senha por e-mail) enviados
// ANTES de o React assumir a página — JavaScript desligado, lento ou com erro, ou um gerenciador
// de senhas que chama `form.submit()`. Camadas (revisão da C-04a):
// 1. todo <form> tem method="post" (teste em forms.test.ts): o envio nativo nunca vira GET com a
//    senha na URL;
// 2. o botão de envio só habilita depois da hidratação (`useHydrated`), o que também bloqueia o
//    envio implícito pelo Enter;
// 3. o proxy.ts responde 303 (mesma rota, GET) ao POST nativo de uma página — o corpo é descartado
//    sem ser processado — e descarta a query de /login*, /meu-perfil, /esqueci-a-senha e /redefinir-senha que traga
//    credenciais (URL antiga, link ou extensão que ainda gere GET). O token da redefinição vem no FRAGMENTO
//    (`#token=`), que nunca chega ao servidor; um `?token=` na query é descartado como qualquer credencial.
import type { NextRequest } from "next/server";

/** Nomes de campos dos formulários de credencial (os mesmos dos esquemas de @sl/contracts). */
export const CREDENTIAL_FIELDS = [
  "email",
  "password",
  "currentPassword",
  "newPassword",
  "confirmation",
  "code",
  "recoveryCode",
  "rememberDevice",
  // (ADR-0035) O token do link da redefinição de senha.
  "token",
] as const;

const fields = new Set<string>(CREDENTIAL_FIELDS);

/** Rotas com formulário de credencial, fora do grupo /login (ADR-0035: o pedido do link e a redefinição). */
const CREDENTIAL_PAGES = new Set<string>(["/meu-perfil", "/esqueci-a-senha", "/redefinir-senha"]);

/** Rotas com formulário de credencial. */
export function isCredentialFormPath(pathname: string): boolean {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return path === "/login" || path.startsWith("/login/") || CREDENTIAL_PAGES.has(path);
}

/**
 * A URL traz algum campo de credencial na query (só nas rotas com esses formulários; parâmetros
 * internos do Next, como `_rsc`, não contam).
 */
export function hasCredentialQuery(url: URL): boolean {
  if (!isCredentialFormPath(url.pathname)) return false;
  for (const key of url.searchParams.keys()) if (fields.has(key)) return true;
  return false;
}

/** POST de formulário HTML numa página (não é Server Action, que leva o cabeçalho `next-action`). */
export function isNativeFormPost(request: Pick<NextRequest, "method" | "headers">): boolean {
  if (request.method.toUpperCase() !== "POST" || request.headers.has("next-action")) return false;
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  return (
    type.startsWith("application/x-www-form-urlencoded") ||
    type.startsWith("multipart/form-data") ||
    type.startsWith("text/plain")
  );
}
