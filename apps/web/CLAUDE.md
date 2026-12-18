# apps/web — regras do frontend

@AGENTS.md

O `AGENTS.md` desta pasta é gerado pelo próprio Next.js (`next dev` o recria): só traz o aviso de ler a documentação da versão instalada. As regras do projeto ficam aqui.

## Next.js 16 e segurança

- As APIs mudaram em relação ao que você conhece. Leia o guia relevante em `node_modules/next/dist/docs/` antes de escrever código (ex.: `middleware` agora é `proxy`).
- O layout raiz (`src/app/layout.tsx`) **mantém `await connection()`**: toda página precisa ser dinâmica para receber o nonce da CSP (ADR-0005). Pode receber providers (tema, tooltip, toasts, React Query); quem injeta `<script>` recebe o nonce de `getCspNonce()` (`@/lib/security/nonce`).
- CSP estrita: nada de script inline sem nonce, `eval`, CDN, fonte ou imagem externa. Fontes via `next/font`.
- **O layout de `src/app/(app)` NÃO protege as páginas.** Numa navegação no cliente o Next renderiza só o segmento da página, sem rodar de novo o layout compartilhado. Toda `page.tsx` do grupo `(app)` é um Server Component `async` que começa com `const session = await requireSession();` (de `@/lib/session/server`) e renderiza `<SessionSync session={session} />` (atualiza o shell). Todo dado protegido vem da API (`serverApi`/`browserApi`), nunca de outra fonte. O teste `src/lib/security/protected-pages.test.ts` falha se uma página não fizer isso.
- Todo `<form>` começa com `method="post"` (teste em `src/lib/security/forms.test.ts`): um envio antes da hidratação nunca põe campos na URL. Formulários de credencial (senha, código MFA) também desabilitam o botão de envio até hidratar (`useHydrated` de `@/hooks/use-hydrated`).
- Esconder algo na tela é **UX, não segurança**: a autorização real é da API.
- Dados pessoais: CPF sempre mascarado; nada de dado pessoal no console, na URL ou em armazenamento do navegador.
- Erros: `src/app/error.tsx`, `src/app/(app)/error.tsx` e `src/app/global-error.tsx` usam `ErrorScreen` (pt-BR, "Tentar novamente" e "Sair"). `GET /me` com 403 `access.forbidden` leva a `/sem-acesso`; 403 `auth.tenant_suspended` (rede suspensa, contratos 0.37.0) é fim de sessão e leva a `/login?suspensa=1`, no servidor e no navegador (`src/lib/api/session-redirect.ts`).
- Os arquivos sensíveis da seção 2 do `CLAUDE.md` da raiz não mudam de passagem numa tela.

## Onde fica cada coisa

- Primitivos em `src/components/ui` (shadcn/ui, base Radix); compostos em `src/components/ds`; shell em `src/components/shell`; telas por domínio em `src/features/<módulo>`.
- Tipos e esquemas vêm de `@sl/contracts`. As telas falam com a API pela fachada do módulo (`src/features/<módulo>/data.ts`), sobre `@/lib/api/browser` (Client Components) ou `@/lib/api/server` (Server Components).
- Mocks tipados em `src/mocks/`, validados pelos esquemas de `@sl/contracts`.
- Dependência nova segue as políticas do `pnpm-workspace.yaml` (seção 5 do `CLAUDE.md` da raiz).

## Interface

- Tudo em **pt-BR**; moeda BRL, datas `dd/mm/aaaa`, formatação com `Intl`.
- Acessibilidade **WCAG 2.2 AA**: teclado completo, foco visível, contraste ≥ 4,5:1 (texto) e ≥ 3:1 (componentes), `prefers-reduced-motion`.
- Responsiva a partir de 375 px, sem rolagem lateral da página.
- Estados de carregando, vazio, erro e sem permissão em toda tela.
- Identidade: navy `#1E2D5A` (primária), dourado `#C4962A` (acento — **nunca como cor de texto sobre branco**, contraste ≈ 2,7:1), branco, cinza `#F5F7FA`. Não copie interfaces protegidas.

## Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
WEB_PORT=3200 pnpm --filter @sl/web test:e2e
```

- Componente: Vitest + Testing Library. E2E: Playwright (`e2e/`), porta via `WEB_PORT`.
- `e2e/smoke.spec.ts`: as verificações de CSP, 404 e acessibilidade não podem ser removidas nem afrouxadas.
