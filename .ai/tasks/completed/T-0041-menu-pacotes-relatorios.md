---
id: T-0041
titulo: Menu dos pacotes — "Pacotes · Relatórios" vai para Gestão › Relatórios e a Demanda para compras vira uma aba de Pacotes
responsavel: codex
branch: feature/codex-T-0041-menu-pacotes-relatorios
worktree: ../codex-T-0041
base: feature/claude-m12-relatorios@2461cb0
prompt: .ai/prompts/codex/T-0041-menu-pacotes-relatorios.md
contrato: "sem mudança (@sl/contracts 0.20.2)"
escopo: .ai/scope/T-0041.json
depende_de: [T-0040]
criada_em: 2026-11-28
---

# T-0041 — Menu dos pacotes

## Objetivo
Pedido do proprietário de 28/11/2026, com os prints do menu: "este campo deverá estar dentro de relatórios no módulo de gestão" (Pacotes · Relatórios) e "esta aba fica dentro de pacotes" (Pacotes · Demanda para compras). Ver o prompt.

## Base
A worktree parte da `feature/claude-m12-relatorios` (com a T-0040). O caminho é relativo à worktree `claude-m12` (`../codex-T-0041` = `saude-livre-worktrees/codex-T-0041`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0041.json`.

## Histórico
- 2026-11-28 — criada (pending).
- 2026-11-28 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0041` a partir da `feature/claude-m12-relatorios` (a4025b4).
- 2026-11-28 — **aprovada** na rodada 1 (`.ai/reports/T-0041-review.md`): Codex `9bb1881`, testes do Claude `fd93935`, merge `cf5d677`.
