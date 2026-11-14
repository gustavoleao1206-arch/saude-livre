---
id: T-0013
titulo: Reedição do desconto, aviso da alçada e recontagem da abertura (Etapa 4a, contratos 0.5.2)
responsavel: codex
branch: feature/codex-T-0013-alcada-reedicao
worktree: ../saude-livre-worktrees/codex-T-0013
base: develop
prompt: .ai/prompts/codex/T-0013-alcada-reedicao.md
contrato: "@sl/contracts 0.5.2"
escopo: .ai/scope/T-0013.json
depende_de: [T-0012]
criada_em: 2026-11-14
concluida_em: 2026-11-14
revisao: .ai/reports/T-0013-review.md
---

# T-0013 — Reedição do desconto, aviso da alçada e recontagem da abertura

## Objetivo
1. **Reedição:** o rascunho volta com o desconto de cada item e o da venda como foram informados (`SaleItem.discount`, `Sale.saleDiscount`).
2. **Alçada:** o resumo da venda avisa antes de confirmar se o desconto passa da alçada de quem vende (`SaleCurrentPriceList.discountLimitPercent`).
3. **Abertura:** a conferência do caixa mostra a contagem do operador e a recontagem de quem conferiu (`CashSession.openingReview`).
4. **Testes** de cada ponto.

Fecha as duas pendências de contrato da revisão da T-0012 (`.ai/reports/T-0012-review.md`). Ver o prompt.

## Histórico
- 2026-11-14: criada e iniciada (in-progress)
- 2026-11-14: rodada 2 (corrida no detalhe da venda); aprovada e integrada
