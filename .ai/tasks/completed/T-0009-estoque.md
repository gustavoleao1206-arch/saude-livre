---
id: T-0009
titulo: Telas de estoque, recebimento e cadeia de frio (M04)
responsavel: codex
branch: feature/codex-T-0009-estoque
worktree: ../saude-livre-worktrees/codex-T-0009
base: develop
prompt: .ai/prompts/codex/T-0009-estoque.md
contrato: "@sl/contracts 0.4.3 (stock.ts, nfe.ts, money.ts, catalog.ts, suppliers.ts, purchases.ts)"
escopo: .ai/scope/T-0009.json
depende_de: [T-0008]
criada_em: 2026-11-13
concluida_em: 2026-11-13
revisao: .ai/reports/T-0009-review.md
---

# T-0009 — Estoque, recebimento e cadeia de frio

## Objetivo
Telas do estoque (saldo por vacina e por lote em FEFO, visão da rede, livro-razão, alertas), do recebimento pela NF-e (com a leitura do XML do Claude), dos pedidos com controle duplo (estorno, devolução, perda acima do limite, saldo inicial, correção de validade), de perdas, bloqueios, recolhimentos, inventário cego, estoque mínimo e cadeia de frio, sobre as fachadas `features/stock/{data,cold-chain-data}.ts` (do Claude) com a API fictícia em memória `mocks/supplies/{stock,cold-chain}.ts`. Ver o prompt.

Roda em paralelo com a C-10 (API de estoque do Claude, em `apps/api`): os arquivos não se sobrepõem (escopo em `.ai/scope/T-0009.json`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0009.json`.

## Critérios de aceite (resumo)
Seção 7 do prompt.

## Histórico
- 2026-11-13 — criada e iniciada (in-progress), em paralelo com a C-10
