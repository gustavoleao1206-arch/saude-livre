---
id: T-0033
titulo: Telas da frente 1 do financeiro — receita extra e pedido de estorno no caixa, retirada do suprimento, a decisão do estorno na conferência, receita recebida, despesa já paga com a conferência posterior e a despesa fixa mensal
responsavel: codex
branch: feature/codex-T-0033-telas-caixa-despesas
worktree: ../codex-T-0033
base: feature/claude-financeiro-gerencial
prompt: .ai/prompts/codex/T-0033-telas-caixa-despesas.md
contrato: "@sl/contracts 0.16.0 e 0.16.1 (cash.ts: CashIncome, CashReversalRequest, a retirada do suprimento, CashOptions.incomeCategories e cashIncomeLimit; finance-titles.ts: FinanceTitleSettledCreateRequest, paid_upfront, postReviewed, recurringPayableId; finance-recurring.ts; finance-reports.ts: os alertas paid_upfront_to_review e recurring_to_approve)"
escopo: .ai/scope/T-0033.json
depende_de: []
criada_em: 2026-11-28
---

# T-0033 — Telas da frente 1 do financeiro (decisões 35 a 37)

## Objetivo
O proprietário pediu, em 27/11/2026, o caixa e as despesas completos (abertura e fechamento, receitas extras, controle de despesas). A API está pronta (C-22a e C-22b; contratos 0.16.0 e 0.16.1; `.ai/architecture/M06-revisao-financeiro.md`, seção 4). Ver o prompt.

## Base
A worktree parte da `feature/claude-financeiro-gerencial`, que é o `develop` 1be7449 (as três frentes integradas) mais esta tarefa. O `pnpm codex:task` roda da worktree `claude-financeiro`, por isso o caminho da worktree do Codex é relativo a ela (`../codex-T-0033` = `saude-livre-worktrees/codex-T-0033`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0033.json`.

## Histórico
- 2026-11-28 — criada (pending). O Luis autorizou ("Continue", na sessão principal, em 28/11).
- 2026-11-28 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0033` a partir de d5c0c99.
- 2026-11-28 — rodada 1 entregue (`7979fb5`, na branch); revisão: a lista de títulos lia o detalhe de cada título (contratos 0.19.5, `4cf2c40`) e o texto "Estornada" → rodada 2 (`T-0033-r2`).
- 2026-11-28 — rodada 2 entregue (`8711b7f`); **aprovada** (`.ai/reports/T-0033-review.md`): commit `a23583e` na `feature/claude-financeiro-gerencial`, com o E2E do Claude (`0efc96b`, `944b2e6`).
