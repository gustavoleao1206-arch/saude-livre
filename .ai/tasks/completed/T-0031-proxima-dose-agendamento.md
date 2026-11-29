---
id: T-0031
titulo: Novo agendamento com a sugestão da próxima dose pela leitura da agenda (sem o cartão de vacinas)
responsavel: codex
branch: feature/codex-T-0031-proxima-dose
worktree: ../codex-T-0031
base: feature/claude-proxima-dose
prompt: .ai/prompts/codex/T-0031-proxima-dose-agendamento.md
contrato: "@sl/contracts 0.13.2 (appointments.ts: AppointmentNextDoses; features/appointments/data.ts: nextDoses)"
escopo: .ai/scope/T-0031.json
depende_de: [T-0028]
criada_em: 2026-11-27
---

# T-0031 — Próxima dose no novo agendamento

## Objetivo
Pendência da revisão da T-0028: a Recepção agenda, mas não tem `applications.read` e não via a sugestão de data. A API agora tem `GET /appointments/next-doses` (0.13.2, `appointments.manage`). Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0031.json`.

## Histórico
- 2026-11-27 — criada já em andamento (in-progress), sobre a branch `feature/claude-proxima-dose` (API e fachada do Claude, `2c28f4b`); worktree relativa à worktree dessa branch, como na T-0030.
- 2026-11-27 — rodada 1 entregue e **aprovada** (`.ai/reports/T-0031-review.md`): commit `967d06d`, mesclado em `feature/claude-proxima-dose` (merge `1f9b56c`).
