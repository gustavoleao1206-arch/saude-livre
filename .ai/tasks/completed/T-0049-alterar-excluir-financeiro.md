---
id: T-0049
titulo: '"Alterar" e "Excluir", parte 2 — o financeiro inteiro pelo mapa 5.2 (a pagar e a receber, despesas fixas, baixas, contas, categorias, adquirentes, configurações e saldo inicial), com o componente da T-0034 e o fluxo realizado do mock'
responsavel: codex
branch: feature/codex-T-0049-alterar-excluir-financeiro
worktree: ../codex-T-0049
base: feature/claude-financeiro-gerencial
prompt: .ai/prompts/codex/T-0049-alterar-excluir-financeiro.md
contrato: "@sl/contracts 0.27.0 (sem mudança: as operações do financeiro já existem nas fachadas)"
escopo: .ai/scope/T-0049.json
depende_de: [T-0034]
criada_em: 2026-11-29
---

# T-0049 — "Alterar" e "Excluir", parte 2: o financeiro (decisão 34)

## Objetivo
Levar o componente único da T-0034 (`RecordActions` e `DeleteDialog`) a todas as telas do financeiro do mapa 5.2 (`.ai/architecture/M06-revisao-financeiro.md`). A API e as fachadas já fazem tudo; ver o prompt.

## Base
A worktree parte da `feature/claude-financeiro-gerencial` (o `develop` 910a592 mais esta tarefa).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0049.json`.

## Histórico
- 2026-11-29 — criada (pending). A sessão principal repassou o "Continue" do Luis, em 29/11.
- 2026-11-29 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0049` a partir de 2fbdda5.
- 2026-11-29 — rodada 1 entregue (`e120cb1`); **aprovada** (`.ai/reports/T-0049-review.md`): `bf115f3` na `feature/claude-financeiro-gerencial`, com os E2E do Claude (`06d8ff0`).
