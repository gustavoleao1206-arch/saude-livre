# T-0050 — Parecer do Claude (rodada 1)

**Decisão: aprovada**, 29/11/2026.

## O que foi conferido
- **Escopo:** `node scripts/scope-guard.mjs --base 3589df1` (a base da tarefa, `feature/claude-nfse-b`): 7 arquivos,
  todos no escopo da T-0050.
- **Regras dos botões (`features/fiscal/downloads.tsx`):** só com `fiscal.read` na unidade da nota (a API confere de
  novo); só na nota do emissor nacional (`homologation` ou `production`) autorizada ou cancelada; aviso de documento
  de teste na Produção Restrita.
- **Segurança:** o arquivo vai direto para `saveFiscalFile` (o nome vem da API, só com o número da nota); nada de nova
  aba nem de conteúdo na tela; um clique por vez.
- **Recusas:** `fiscal.document_without_xml` e `fiscal.provider_unavailable` com mensagem clara e o `detail`, num
  `role="alert"`.

## Comandos executados pelo Claude (worktree `codex-T-0050`)
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`: verdes.
- `pnpm --filter @sl/web test`: 2.480 de 2.480.
- E2E no build de produção (`CI=1 WEB_PORT=3248 pnpm test:e2e`, API fictícia na 4248, sem o `.env`): 272 aprovados e
  4 instáveis que passaram na nova tentativa (comércio, estoque e suprimentos, fora do fiscal), com a máquina sob carga.

## Pendências (não bloqueiam)
- Sem E2E próprio do download: os testes de componente e do mock cobrem os botões, as regras e as recusas; a API tem os
  testes contra a Sefin e o ADN falsos.
