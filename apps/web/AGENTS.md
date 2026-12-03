# apps/web — regras específicas (complementam o AGENTS.md da raiz)

- Este é o único app onde o Codex trabalha. Caminhos permitidos: `.ai/scope/codex.json` + prompt da tarefa.
- Arquivos do Claude (não editar): `src/proxy.ts`, `src/lib/security/**`, `src/lib/api/**`, `next.config.ts`, `package.json`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `playwright.config.ts`, `components.json`.
- `src/app/layout.tsx` pode receber providers (tema, tooltip, toasts, React Query), mas **mantém `await connection()`** e repassa o nonce (`getCspNonce()`) a quem injeta script.
- `e2e/smoke.spec.ts`: as verificações de CSP, 404 e acessibilidade não podem ser removidas nem afrouxadas.
- Testes de componente: Vitest + Testing Library (`src/**/*.test.tsx`). E2E: Playwright (`e2e/`), porta via `WEB_PORT`.
- Arquivos do Claude também: `src/app/api/**` (repasse `/api/*` → API) e `src/lib/session/server.ts` (DAL da sessão).
- **O layout de `src/app/(app)` NÃO protege as páginas.** Numa navegação no cliente o Next renderiza só o segmento da página, sem rodar de novo o layout compartilhado. Toda `page.tsx` do grupo `(app)` é um Server Component `async` que começa com `const session = await requireSession();` (de `@/lib/session/server`) e renderiza `<SessionSync session={session} />` (atualiza o shell). Todo dado protegido vem da API (`serverApi`/`browserApi`), nunca de outra fonte. O teste `src/lib/security/protected-pages.test.ts` falha se uma página não fizer isso.
- Todo `<form>` começa com `method="post"` (teste em `src/lib/security/forms.test.ts`): um envio antes da hidratação nunca põe campos na URL. Formulários de credencial (senha, código MFA) também desabilitam o botão de envio até hidratar (`useHydrated` de `@/hooks/use-hydrated`).
- Erros: `src/app/error.tsx`, `src/app/(app)/error.tsx` e `src/app/global-error.tsx` usam `ErrorScreen` (pt-BR, "Tentar novamente" e "Sair"). `GET /me` com 403 `access.forbidden` leva a `/sem-acesso`; 403 `auth.tenant_suspended` (rede suspensa, contratos 0.37.0) é fim de sessão e leva a `/login?suspensa=1`, no servidor e no navegador (`src/lib/api/session-redirect.ts`).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
