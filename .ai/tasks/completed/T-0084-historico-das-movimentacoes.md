---
id: T-0084
titulo: Histórico das movimentações do estoque (saldo anterior e posterior)
responsavel: codex
branch: feature/codex-T-0084-historico-das-movimentacoes
worktree: ../codex-T-0084
base: feature/claude-estoque-inteligente (contratos 0.55.0, ADR-0045 etapa 5)
prompt: .ai/prompts/codex/T-0084-historico-das-movimentacoes.md
contrato: 0.55.0 (`packages/contracts/src/stock-management.ts`)
depende_de: [T-0082]
criada_em: 2026-12-12
---

# T-0084 — Histórico das movimentações (etapa 5 do ADR-0045)

## Objetivo

A auditoria final do estoque (pedido do proprietário, seções 47 e 51; aprovação de 12/12/2026): a página
`/estoque/historico`, só de leitura, com cada movimento, o saldo do lote antes e depois, o documento, quem registrou,
quem autorizou e o estorno nos dois sentidos; filtros, paginação, impressão e CSV. A API, a fachada e o mock estão
prontos. O link na navegação é da T-0083.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0084.json`.

## Critérios de aceite (resumo)

- Só leitura: nenhum botão que mude o estoque.
- Saldo anterior e posterior em cada linha; "Sistema" nas rotinas; o estorno ligado nos dois sentidos.
- CSV só com `reports.export`, com o aviso do limite e da auditoria.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela; impressão.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes (menos o erro conhecido da T-0083).

## Histórico

- 2026-12-12 — criada (Claude), em paralelo com a T-0083 (escopos sem interseção)
- 2026-12-12 — em andamento (Claude): worktree criada da `feature/claude-estoque-inteligente` (camada de dados em 83e04be7)

- 12/12/2026: aprovada pelo Claude (revisão em `.ai/reports/T-0084-review.md`) e integrada em `feature/claude-estoque-inteligente`.
