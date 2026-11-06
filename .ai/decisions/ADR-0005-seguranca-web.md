# ADR-0005 — Segurança web (CSP com nonce, cabeçalhos, sessão)

- **Status:** aceito (06/11/2026)

## Decisões

1. **CSP com nonce por requisição** em `apps/web/src/proxy.ts` (`script-src 'self' 'nonce-…' 'strict-dynamic'`; `'unsafe-eval'` só em desenvolvimento; `object-src 'none'`; `frame-ancestors 'none'`; `upgrade-insecure-requests` em produção). Estilos com `'unsafe-inline'` (atributos `style` de Radix/gráficos; CSS não executa código).
2. **`cacheComponents`/`partialPrefetching` desligados**: a prerenderização parcial é incompatível com nonce (documentação do Next 16). **O layout raiz chama `await connection()`** para que todas as rotas (inclusive a 404) sejam dinâmicas — validado no build (`ƒ /`, `ƒ /_not-found`) e por teste E2E. Revisar ao migrar para o Next 17, que tornará Cache Components obrigatório (alternativa: CSP por hash/SRI).
3. Cabeçalhos no web: `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `COOP: same-origin`, `Permissions-Policy` restritiva, HSTS em produção, sem `X-Powered-By`.
4. API: helmet com CSP `default-src 'none'` (sem defaults), `frameguard: deny`, CORS desligado, throttling global, logs sem corpo e com redação.
5. **Mesma origem**: o navegador só acessa `/api/*` do frontend (rewrite para a API interna). Cookies de sessão first-party.
6. **Sessão (Módulo 01):** token opaco de 256 bits, hash no banco, cookie `__Host-sl_session` (`Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`), expiração por inatividade e absoluta, rotação no login/mudança de privilégio; argon2id; MFA TOTP obrigatório para administrador e financeiro; CSRF por `SameSite` + verificação de `Origin` + cabeçalho customizado; limite de tentativas no login.
