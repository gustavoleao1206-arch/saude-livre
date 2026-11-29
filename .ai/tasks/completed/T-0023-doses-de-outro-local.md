---
id: T-0023
titulo: Cartão de vacinas — doses de outro local, situação vacinal e "também conta para" no catálogo
responsavel: codex
branch: feature/codex-T-0023-doses-de-outro-local
worktree: ../saude-livre-worktrees/codex-T-0023
base: develop
prompt: .ai/prompts/codex/T-0023-doses-de-outro-local.md
contrato: "@sl/contracts 0.10.0 (external-doses.ts, vaccination-schedule.ts, catalog.ts: alsoCovers)"
escopo: .ai/scope/T-0023.json
depende_de: [T-0022]
criada_em: 2026-11-22
---

# T-0023 — Doses de outro local e situação vacinal no cartão

## Objetivo
Direção do proprietário (22/11): "O cartão será usado como registro das vacinas que o cliente já tomou e o que poderemos oferecer no chatbot". O "pode seguir" para as partes 1 e 2 veio em 22/11. A API está pronta (ADR-0014). Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0023.json`.

## Histórico
- 2026-11-22 — criada (pending), com o "pode seguir" do proprietário.
- 2026-11-22 — aprovada na rodada 1 e mesclada no `develop` (`.ai/reports/T-0023-review.md`).
