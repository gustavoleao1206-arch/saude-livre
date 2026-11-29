---
id: T-0046
titulo: Telas do M10a e do M10b — transferência de estoque entre unidades com a contagem cega, e o caixa que recebe a venda de outra unidade do mesmo CNPJ
responsavel: codex
branch: feature/codex-T-0046-telas-multiunidade
worktree: ../codex-T-0046
base: feature/claude-m10-m14-m15-analise
prompt: .ai/prompts/codex/T-0046-telas-multiunidade.md
contrato: "@sl/contracts 0.23.0 (stock-transfers.ts; sales.ts: SaleOtherUnitQuery, SaleOtherUnitList; problems: stock.transfer_*, dose.other_entity)"
escopo: .ai/scope/T-0046.json
depende_de: []
criada_em: 2026-11-29
---

# T-0046 — Telas do M10a e do M10b

## Objetivo
O proprietário iniciou o M10 em 29/11/2026 e decidiu M10-1 a M10-7. A API do M10a (transferência, ADR-0024) e do M10b (dose avulsa e pagamento em outra unidade do mesmo CNPJ) está pronta, com as fachadas `features/stock/transfers-data.ts` e `features/sales/other-unit-data.ts`. Ver o prompt.

## Base
A worktree parte da `feature/claude-m10-m14-m15-analise`, que tem o `develop` 29a8957 e o M10a e o M10b ainda fora do `develop`.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0046.json`.

## Histórico
- 2026-11-29 — criada (pending), com as duas fachadas e o teste da camada de dados (`tests/api/multiunit-data-layer.test.ts`).
- 2026-11-29 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0046` a partir da `feature/claude-m10-m14-m15-analise` (c2c627c).
- 2026-11-29 — rodada 1 entregue e **aprovada** (`.ai/reports/T-0046-review.md`): commit `342c9c2`, merge `74687f8` na `feature/claude-m10-m14-m15-analise`. Na revisão, a observação do envio passou a voltar nula na conferência cega (API, `5481982`). Pendentes na integração do Claude: a API fictícia dos E2E, um E2E de ponta a ponta das telas novas e a revisão visual.
