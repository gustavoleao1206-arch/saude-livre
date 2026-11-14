---
id: T-0012
titulo: Telas da Etapa 4a — vendas, caixa, aprovações, preços e configuração do financeiro (M05/M06)
responsavel: codex
branch: feature/codex-T-0012-vendas-caixa
worktree: ../saude-livre-worktrees/codex-T-0012
base: develop
prompt: .ai/prompts/codex/T-0012-vendas-caixa.md
contrato: "@sl/contracts 0.5.1 (sales.ts, cash.ts, finance.ts, money.ts)"
escopo: .ai/scope/T-0012.json
depende_de: [C-12]
criada_em: 2026-11-14
---

# T-0012 — Vendas, caixa e configuração do financeiro (Etapa 4a)

## Objetivo
Telas de venda (nova venda com preço da tabela e desconto com alçada, detalhe com pagamentos, recibos, troca, cancelamento e devolução), do caixa (abertura, sangria, suprimento, despesa, fechamento cego), da conferência e das aprovações (quem aprova vê tudo o que aprova), de preços, serviços e alçadas, e da configuração do financeiro (contas, saldo inicial, unidade, adquirentes, categorias), sobre as fachadas `features/{sales,cash,finance}/data.ts` (do Claude) com a API fictícia em memória `mocks/commerce/*`. Ver o prompt.

Roda em paralelo com a C-13 (API de vendas e caixa do Claude, em `apps/api`): os arquivos não se sobrepõem (escopo em `.ai/scope/T-0012.json`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0012.json`.

## Critérios de aceite (resumo)
Seção 7 do prompt.

## Histórico
