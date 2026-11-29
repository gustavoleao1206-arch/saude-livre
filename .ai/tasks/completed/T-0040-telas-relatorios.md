---
id: T-0040
titulo: Telas do M12 Relatórios (1ª entrega) — o catálogo, o relatório em tabela com os filtros, o CSV e a página de impressão
responsavel: codex
branch: feature/codex-T-0040-telas-relatorios
worktree: ../codex-T-0040
base: feature/claude-m12-relatorios@dd959ff
prompt: .ai/prompts/codex/T-0040-telas-relatorios.md
contrato: "@sl/contracts 0.20.1 (reports.ts: REPORT_CATALOG, reportColumns, reportQuerySchema, ReportTable, ReportCatalog, rótulos e formatos; permissions.ts: reports.export; problems.ts: report.export_limit_reached)"
escopo: .ai/scope/T-0040.json
depende_de: []
criada_em: 2026-11-28
---

# T-0040 — Telas do M12 Relatórios (1ª entrega)

## Objetivo
O proprietário pediu o módulo de relatórios em 28/11/2026 e decidiu RL1 a RL4. A API está pronta (C-30a a C-30c; contratos 0.20.0 e 0.20.1; `.ai/architecture/M12-relatorios.md`, seção 16; ADR-0021). Ver o prompt.

## Base
A worktree parte da `feature/claude-m12-relatorios` (que já tem o `develop` 97b0fd7 e a API do M12). O `pnpm codex:task` roda da worktree `claude-m12`, por isso o caminho da worktree do Codex é relativo a ela (`../codex-T-0040` = `saude-livre-worktrees/codex-T-0040`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0040.json`.

## Histórico
- 2026-11-28 — criada (pending), com a fachada `features/reports/data.ts` e o teste da camada de dados (`tests/api/reports-data-layer.test.ts`).
- 2026-11-28 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0040` a partir da `feature/claude-m12-relatorios` (9090a2d).
- 2026-11-28 — rodada 1 entregue (`a10e6ec`, na branch); revisão: as opções dos filtros (0.20.2, `239c7af`), a rota com sessão (`d8e189a`), a API fictícia e o E2E com mocks (`3eccc00`), e os filtros parciais na URL → rodada 2 (`T-0040-r2`).
- 2026-11-28 — rodada 2 entregue; **aprovada** (`.ai/reports/T-0040-review.md`): commit `e5d46a2`, merge `a1a9acc` na `feature/claude-m12-relatorios`; o E2E de ponta a ponta `e2e/reports-real.spec.ts` (projeto `fullstack-reports`) do Claude em `a1d4b00`.
