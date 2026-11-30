# T-0044 — Avisos de demonstração e teste de estoque

## Arquivos

- `apps/web/src/features/auth/components/login-screen.tsx`
- `apps/web/src/features/auth/components/screens.test.tsx`
- `apps/web/src/components/shell/app-shell.tsx`
- `apps/web/src/components/shell/app-shell.test.tsx`
- `apps/web/tests/stock/screens.test.tsx`
- `.ai/handoffs/T-0044-codex.md`

## Decisões

- Os três avisos dependem de `process.env.NODE_ENV !== "production"`, consultado diretamente durante a renderização. Sem constante de módulo, nova variável de ambiente, consulta à sessão ou efeito de montagem.
- Em produção, o login omite o aviso; a barra lateral omite todo o `SidebarFooter`, incluindo ícone, borda e espaçamento; o rodapé da página mantém apenas `SAÚDE LIVRE CRM`. Fora de produção, o conteúdo existente é preservado.
- Testes do login e shell usam `vi.stubEnv("NODE_ENV", "production")` e restauram o ambiente com `vi.unstubAllEnvs()` após cada caso. Cobrem também o ambiente de teste sem stub. No shell, produção é verificada com menu expandido e recolhido, incluindo ausência do rodapé lateral e do ícone.
- A conferência de `scrollIntoView` no teste de hash agora usa `await waitFor`. A busca no arquivo confirmou que essa é a única conferência de rolagem. Nenhuma tela de estoque foi alterada.
- Consultadas as instruções locais e a documentação instalada do Next.js sobre componentes cliente e ambientes. Alterações limitadas ao escopo T-0044, sem rede, dependências novas ou commits.

## Validação

- `pnpm --filter @sl/web lint`: aprovado.
- `pnpm --filter @sl/web typecheck`: aprovado.
- `pnpm --filter @sl/web test src/features/auth/components/screens.test.tsx src/components/shell/app-shell.test.tsx tests/stock/screens.test.tsx`: 3 arquivos e 97 testes aprovados.
- `pnpm --filter @sl/web test`: 113 arquivos e 2.276 testes aprovados.
- `pnpm --filter @sl/web test tests/stock/screens.test.tsx`: três execuções adicionais consecutivas aprovadas, cada uma com 63 testes.
- `git diff --check`: aprovado.
- O Vitest emitiu um aviso sobre suporte nativo do Vite a caminhos do tsconfig; nenhuma configuração foi alterada.
- E2E não executados nem alterados: responsabilidade do Claude conforme o prompt.

## Solicitações ao Claude

Nenhuma.
