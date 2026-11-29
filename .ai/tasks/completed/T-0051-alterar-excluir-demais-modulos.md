---
id: T-0051
titulo: '"Alterar" e "Excluir", parte 3 — caixa, vendas, cadastros, estoque, compras, agenda, pacientes, aplicações e administração pelo mapa 5.2, com o componente da T-0034'
responsavel: codex
branch: feature/codex-T-0051-alterar-excluir-modulos
worktree: ../codex-T-0051
base: feature/claude-financeiro-gerencial
prompt: .ai/prompts/codex/T-0051-alterar-excluir-demais-modulos.md
contrato: "@sl/contracts 0.27.0 (sem mudança: as operações já existem nas fachadas)"
escopo: .ai/scope/T-0051.json
depende_de: [T-0034, T-0049]
criada_em: 2026-11-29
---

# T-0051 — "Alterar" e "Excluir", parte 3: os demais módulos (decisão 34)

## Objetivo
Fechar a frente 2: o componente único da T-0034 nas telas do mapa 5.2 que faltam (`.ai/architecture/M06-revisao-financeiro.md`). Ficam de fora o fiscal (sessão do M13) e os pacotes (sessão do M09). A API e as fachadas já fazem tudo; ver o prompt.

## Base
A worktree parte da `feature/claude-financeiro-gerencial` (o `develop` 910a592 mais as partes 1 e 2 e esta tarefa).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0051.json`.

## Histórico
- 2026-11-29 — criada (pending). A sessão principal pediu a parte 3 antes da frente 3, em 29/11.
- 2026-11-29 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0051` a partir de 16f2c09; renumerada de T-0050 para T-0051 (a T-0050 é da sessão da NFS-e).
- 2026-11-29 — rodada 1 entregue; **aprovada** (`.ai/reports/T-0051-review.md`): `8d5a9e5` na `feature/claude-financeiro-gerencial`, com os E2E do Claude (`e1e2466`).
