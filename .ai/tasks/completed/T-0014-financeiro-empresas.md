---
id: T-0014
titulo: Telas da Etapa 4b — empresas e contratos, venda à empresa, a receber e a pagar, baixas, contas, fluxo de caixa e alertas (M05/M06)
responsavel: codex
branch: feature/codex-T-0014-financeiro-empresas
worktree: ../saude-livre-worktrees/codex-T-0014
base: develop
prompt: .ai/prompts/codex/T-0014-financeiro-empresas.md
contrato: "@sl/contracts 0.6.0 (companies.ts, sales.ts, finance.ts, finance-titles.ts, finance-settlements.ts, finance-reports.ts, stock.ts, nfe.ts)"
escopo: .ai/scope/T-0014.json
depende_de: [C-14]
criada_em: 2026-11-15
---

# T-0014 — Telas da Etapa 4b (empresas e financeiro)

## Objetivo
Telas de empresas clientes e contratos, da venda à empresa (contrato, preço do contrato, fatura), das contas a receber e a pagar (lançamento manual, conferência, aprovação, cancelamento, "não recebido", chave PIX da devolução), das baixas simples e agrupadas (com o ajuste do adquirente) e do estorno, das contas e extratos, das transferências e depósitos, do fluxo de caixa e dos alertas do Financeiro; e as duplicatas da nota passadas adiante no recebimento do M04. Tudo sobre as fachadas do Claude (`features/{companies,finance,sales}/data.ts`), com a API fictícia em memória `mocks/commerce/*`. Ver o prompt.

A API real já está pronta (C-14, contratos 0.6.0). A C-15b (do Claude) vem depois: E2E de ponta a ponta e roteiro de homologação.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0014.json`.

## Critérios de aceite (resumo)
Seção 7 do prompt.

## Histórico
