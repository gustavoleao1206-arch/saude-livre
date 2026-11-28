---
id: T-0043
titulo: Relatórios e Demanda para compras como abas da tela Pacotes
responsavel: codex
branch: feature/codex-T-0043-abas-relatorios-e-demanda
worktree: ../codex-T-0043
base: feature/claude-m12-relatorios@4337175
prompt: .ai/prompts/codex/T-0043-abas-relatorios-e-demanda-em-pacotes.md
contrato: "sem mudança (@sl/contracts 0.21.0)"
escopo: .ai/scope/T-0043.json
depende_de: [T-0041]
criada_em: 2026-11-28
---

# T-0043 — Relatórios e Demanda como abas de Pacotes

## Objetivo
Correção do proprietário de 28/11/2026, com o print dos dois itens do menu: "estes dois botoes tem que está dentro da aba PACOTES". Vale mais que a leitura da T-0041, que tinha mandado os relatórios dos pacotes para Gestão › Relatórios. Ver o prompt.

## Base
A worktree parte da `feature/claude-m12-relatorios` (com a T-0040 a T-0042). O caminho é relativo à worktree `claude-m12` (`../codex-T-0043` = `saude-livre-worktrees/codex-T-0043`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0043.json`.

## Histórico
- 2026-11-28 — criada (pending).
- 2026-11-28 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0043` a partir da `feature/claude-m12-relatorios` (fc8f53d).
- 2026-11-28 — **aprovada** na rodada 1 (`.ai/reports/T-0043-review.md`): Codex `0abaa3d`, E2E do Claude `7586050`, merge `0486440`.
