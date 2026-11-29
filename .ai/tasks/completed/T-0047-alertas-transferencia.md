---
id: T-0047
titulo: Alertas da transferência na visão geral do estoque (link para o detalhe)
responsavel: codex
branch: feature/codex-T-0047-alertas-transferencia
worktree: ../codex-T-0047
base: feature/claude-m10-m14-m15-analise
prompt: .ai/prompts/codex/T-0047-alertas-transferencia.md
contrato: "@sl/contracts 0.23.0 (stock.ts: alertas transfer_to_receive e transfer_discrepancy, entidade stock_transfer)"
escopo: .ai/scope/T-0047.json
depende_de: [T-0046]
criada_em: 2026-11-29
---

# T-0047 — Alertas da transferência na visão geral do estoque

## Objetivo
Os alertas novos do estoque (`transfer_to_receive`, `transfer_discrepancy`) usam a entidade `stock_transfer`. A visão geral do estoque precisa levar o link ao detalhe da transferência. Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0047.json`.

## Histórico
- 2026-11-29 — criada e em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0047`.
- 2026-11-29 — rodada 1 entregue e **aprovada** (`.ai/reports/T-0047-review.md`), juntada na `feature/claude-m10-m14-m15-analise`.
