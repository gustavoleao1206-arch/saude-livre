// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (segurança). O Codex não deve editá-lo.
//
// Next.js 16: "proxy" substitui o antigo "middleware".
// 1. Área logada sem cookie de sessão → /login (só experiência de uso: a validação real é a do
//    layout do grupo (app), por GET /api/v1/me). Sem parâmetro de retorno: nada de open redirect.
// 2. CSP com nonce em todas as páginas.
// Autenticação e autorização são decididas na API.
import { type NextRequest, NextResponse } from "next/server";
import { apiCookieNames } from "@/lib/api/cookies";
import { LOGIN_PATH } from "@/lib/api/session-redirect";
import { buildCsp, generateNonce } from "@/lib/security/csp";
import { requiresSession } from "@/lib/security/session-gate";

export function proxy(request: NextRequest) {
  if (requiresSession(request.nextUrl.pathname) && !request.cookies.get(apiCookieNames().session)?.value) {
    const login = request.nextUrl.clone();
    login.pathname = LOGIN_PATH;
    login.search = "";
    return NextResponse.redirect(login);
  }

  const nonce = generateNonce();
  const csp = buildCsp({ nonce, isDev: process.env.NODE_ENV === "development" });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Exclui a API (tem cabeçalhos próprios), arquivos estáticos e prefetches.
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
