---
id: T-0008
titulo: Telas de catálogo, fornecedores, pedidos de compra e alçadas (M03/M04)
responsavel: codex
branch: feature/codex-T-0008-suprimentos-compras
worktree: ../saude-livre-worktrees/codex-T-0008
base: develop
prompt: .ai/prompts/codex/T-0008-suprimentos-compras.md
contrato: "@sl/contracts 0.4.0 (catalog.ts, suppliers.ts, purchases.ts, money.ts, br.ts)"
escopo: .ai/scope/T-0008.json
depende_de: []
criada_em: 2026-11-13
---

# T-0008 — Catálogo, fornecedores, pedidos de compra e alçadas

## Objetivo
Telas do catálogo de vacinas (vacinas e apresentações), dos fornecedores (com a situação da licença), dos pedidos de compra (lista, fila de aprovação, novo, edição do rascunho, detalhe com as transições) e das alçadas de aprovação, sobre as fachadas `features/{catalog,suppliers,purchases}/data.ts` (do Claude) com a API fictícia em memória `mocks/supplies/`. Ver o prompt.

Roda em paralelo com a C-09 (API de compras do Claude, em `apps/api`): os arquivos não se sobrepõem (escopo em `.ai/scope/T-0008.json`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0008.json`.

## Critérios de aceite (resumo)
Seção 7 do prompt.

## Histórico
- 2026-11-13 — criada e iniciada (in-progress), em paralelo com a C-09
- 2026-11-13 — rodada 1 entregue; revisão do Claude e revisão independente (`.ai/reports/T-0008-review.md`): correções (paridade do mock com a C-09, aviso de pedido fracionado, busca numérica, dinheiro negativo, fuso, foco, E2E); o Claude corrigiu na API e nos contratos a chave do nome da vacina e a lista de fornecedores sem contato (0.4.2); prompt `T-0008-r2`
- 2026-11-13 — rodada 2: quase tudo resolvido (147 E2E com axe); regressões no total do pedido e nos dados depois de um erro; prompt `T-0008-r3`
- 2026-11-13 — rodada 3 aprovada (816 testes do web, 147 E2E; axe das telas novas estável em 4 repetições) e integrada em develop (671d744)
