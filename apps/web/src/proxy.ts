// ARQUIVO SENSÍVEL (segurança): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Next.js 16: "proxy" substitui o antigo "middleware". Roda em TODAS as requisições (páginas,
// prefetch e /api/*), menos arquivos estáticos:
// 1. IP do cliente: o X-Forwarded-For fica reduzido ao IP confiável (ou é apagado, para o Next
//    gravar o do socket), e X-Real-IP/Forwarded somem — ver src/lib/api/forwarding.ts. É o que o
//    /api/* e o serverApi repassam à API.
// 2. Formulário de credencial enviado antes da hidratação (sem JavaScript): POST nativo em página
//    vira 303 para a mesma rota, e credenciais na query de /login* e /meu-perfil são descartadas
//    (nunca ficam no histórico, nos logs ou no Referer).
// 3. Área logada sem cookie de sessão → /login (só experiência de uso: quem valida a sessão é a
//    API, chamada por cada página com `requireSession()`). Sem parâmetro de retorno: nada de open
//    redirect.
// 4. CSP com nonce em todas as páginas.
// Autenticação e autorização são decididas na API.
import { type NextRequest, NextResponse } from "next/server";
import { apiCookieNames } from "@/lib/api/cookies";
import { withTrustedClientIp } from "@/lib/api/forwarding";
import { LOGIN_PATH } from "@/lib/api/session-redirect";
import { buildCsp, generateNonce } from "@/lib/security/csp";
import { hasCredentialQuery, isNativeFormPost } from "@/lib/security/credential-forms";
import { requiresSession } from "@/lib/security/session-gate";

function isPrefetch(request: NextRequest): boolean {
  return request.headers.has("next-router-prefetch") || request.headers.get("purpose") === "prefetch";
}

/** Mesma rota, sem query, com GET. */
function cleanRedirect(request: NextRequest, status: 303 | 307): NextResponse {
  const target = request.nextUrl.clone();
  target.search = "";
  return NextResponse.redirect(target, status);
}

export function proxy(request: NextRequest) {
  const headers = withTrustedClientIp(request.headers);
  const { pathname } = request.nextUrl;

  // /api/* (repassado pelo route handler) e prefetches: só o IP do cliente.
  if (pathname === "/api" || pathname.startsWith("/api/") || isPrefetch(request)) {
    return NextResponse.next({ request: { headers } });
  }

  if (isNativeFormPost(request)) return cleanRedirect(request, 303);
  if (hasCredentialQuery(request.nextUrl)) return cleanRedirect(request, 307);

  if (requiresSession(pathname) && !request.cookies.get(apiCookieNames().session)?.value) {
    const login = request.nextUrl.clone();
    login.pathname = LOGIN_PATH;
    login.search = "";
    return NextResponse.redirect(login);
  }

  const nonce = generateNonce();
  const csp = buildCsp({ nonce, isDev: process.env.NODE_ENV === "development" });

  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  // Tudo, menos arquivos estáticos (inclusive /api/* e prefetches, por causa do IP do cliente).
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
