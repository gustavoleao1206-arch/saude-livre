# apps/web — regras específicas (complementam o AGENTS.md da raiz)

- Este é o único app onde o Codex trabalha. Caminhos permitidos: `.ai/scope/codex.json` + prompt da tarefa.
- Arquivos do Claude (não editar): `src/proxy.ts`, `src/lib/security/**`, `src/lib/api/**`, `next.config.ts`, `package.json`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `playwright.config.ts`, `components.json`.
- `src/app/layout.tsx` pode receber providers (tema, tooltip, toasts, React Query), mas **mantém `await connection()`** e repassa o nonce (`getCspNonce()`) a quem injeta script.
- `e2e/smoke.spec.ts`: as verificações de CSP, 404 e acessibilidade não podem ser removidas nem afrouxadas.
- Testes de componente: Vitest + Testing Library (`src/**/*.test.tsx`). E2E: Playwright (`e2e/`), porta via `WEB_PORT`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
