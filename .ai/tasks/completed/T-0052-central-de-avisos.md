---
id: T-0052
titulo: Telas do M14a e do M14c — o sino na barra de cima, a lista dos avisos e a configuração das rotinas prontas
responsavel: codex
branch: feature/codex-T-0052-central-de-avisos
worktree: ../codex-T-0052
base: feature/claude-m10-m14-m15-analise
prompt: .ai/prompts/codex/T-0052-central-de-avisos.md
contrato: "@sl/contracts 0.28.0 provisório (notifications.ts)"
escopo: .ai/scope/T-0052.json
depende_de: [T-0051]
criada_em: 2026-11-29
---

# T-0052 — Central de avisos (telas)

## Objetivo
A API da central de avisos (ADR-0025) está pronta, com a fachada `features/notifications/data.ts`. Ver o prompt.

## Espera
A T-0051 (financeiro) foi concluída em 29/11 (8875ea9, na `feature/claude-financeiro-gerencial`), e as páginas estão liberadas. A junção das duas branches é da sessão principal: aqui, só arquivos novos e o mínimo nos que já existem.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0052.json`.

## Histórico
- 2026-11-29 — criada (pending), com a fachada e o teste da camada de dados (`tests/api/notifications-data-layer.test.ts`).
- 2026-11-29 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0052` a partir da `feature/claude-m10-m14-m15-analise`.
- 2026-11-29 — rodada 1 entregue e **aprovada** (`.ai/reports/T-0052-review.md`): Codex `626dd61`, Claude `f97d451` (session-gate, API fictícia e o E2E de ponta a ponta), juntadas na `feature/claude-m10-m14-m15-analise`.
