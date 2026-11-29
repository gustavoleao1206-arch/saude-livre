---
id: T-0028
titulo: Telas do M07a — agenda do dia e da semana, novo agendamento, chegada, pendências da recepção e grade da unidade
responsavel: codex
branch: feature/codex-T-0028-telas-agenda
worktree: ../saude-livre-worktrees/codex-T-0028
base: develop
prompt: .ai/prompts/codex/T-0028-telas-agenda.md
contrato: "@sl/contracts 0.13.0 (appointments.ts; applications.ts: ApplicationLotOption.reserved; stock.ts: appointment_doses_unreserved)"
escopo: .ai/scope/T-0028.json
depende_de: []
criada_em: 2026-11-23
---

# T-0028 — Telas da agenda (M07a)

## Objetivo
O proprietário aprovou a Fase A do M07 em 23/11/2026 (AG1 a AG7). A API do M07a está pronta (ADR-0018 e ADR-0019; `.ai/architecture/M07-agendamentos.md`, seção 3). Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0028.json`.

## Histórico
- 2026-11-23 — criada (pending), com a Fase B e a API do M07a. Não executada (a execução espera a ordem do Claude).
- 2026-11-24 — em andamento (in-progress): o Luis escolheu "Seguir agora"; worktree `../saude-livre-worktrees/codex-T-0028` a partir do `develop` (aa58af8).
- 2026-11-24 — rodada 1 entregue (a38a170, na branch); revisão: telas aprovadas, mas a fila de aplicação não abre a dose agendada ou reservada e o mock de sessão não tem as permissões da agenda → rodada 2 (`T-0028-r2`), com o escopo ampliado.
- 2026-11-24 — rodada 2 entregue (027d0e5); E2E com o navegador: só a trilha "Agenda › Agenda" (chave repetida no React) → rodada 3 (`T-0028-r3`).
- 2026-11-24 — rodada 3 entregue; **aprovada** (`.ai/reports/T-0028-review.md`): commit `74f3c37`, merge `62b829f` no `develop`; E2E e API fictícia do Claude em `d2df2fc`.
