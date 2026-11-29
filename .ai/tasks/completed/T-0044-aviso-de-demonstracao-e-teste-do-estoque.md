---
id: T-0044
titulo: O aviso de demonstração só fora de produção e o teste instável do estoque
responsavel: codex
branch: feature/codex-T-0044-aviso-demonstracao
worktree: ../codex-T-0044
base: develop@29a8957
prompt: .ai/prompts/codex/T-0044-aviso-de-demonstracao-e-teste-do-estoque.md
contrato: "sem mudança"
escopo: .ai/scope/T-0044.json
depende_de: []
criada_em: 2026-11-29
---

# T-0044 — O aviso de demonstração e o teste instável do estoque

## Objetivo
Pedido do proprietário de 29/11/2026: resolver as pendências.
- O aviso "Ambiente de demonstração · dados fictícios" aparece na produção (ccasaude.com), no login e na área logada.
- O teste `tests/stock/screens.test.tsx` ("hash abre pedido próprio…") falhou na CI do `develop` 29a8957 e passou ao repetir.

Ver o prompt.

## Base
A `feature/claude-m12-relatorios`, avançada até o `develop` 29a8957. O caminho é relativo à worktree `claude-m12` (`../codex-T-0044` = `saude-livre-worktrees/codex-T-0044`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0044.json`.

## Histórico
- 2026-11-29 — criada (pending).
- 2026-11-29 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0044` a partir da `feature/claude-m12-relatorios` (b5aeac2, sobre o develop 29a8957).
- 2026-11-29 — **aprovada** na rodada 1 (`.ai/reports/T-0044-review.md`): Codex `beea989`, E2E do Claude `9e50e18` e `d3a8f48`, merge `4ab96ba`.
