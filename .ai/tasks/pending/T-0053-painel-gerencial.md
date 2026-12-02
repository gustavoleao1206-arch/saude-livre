---
id: T-0053
titulo: 'Painel gerencial no Dashboard — indicadores com a comparação, gráficos dinâmicos com a tabela equivalente e o detalhamento num painel lateral (frente 3, decisões 38 a 40)'
responsavel: codex
branch: feature/codex-T-0053-painel-gerencial
worktree: ../saude-livre-worktrees/codex-T-0053
base: develop (o do dia; a base antiga já foi juntada)
prompt: .ai/prompts/codex/T-0053-painel-gerencial.md
contrato: "@sl/contracts 0.29.0 (dashboard-management.ts: DashboardManagement, DashboardBreakdown, os indicadores, as séries e as combinações do detalhamento; permissions.ts: dashboard.management.read)"
escopo: .ai/scope/T-0053.json
depende_de: []
criada_em: 2026-11-29
---

# T-0053 — Painel gerencial no Dashboard (frente 3)

## Objetivo
O proprietário pediu, em 27/11/2026, "gráficos dinâmicos com estrutura gerencial". A API está pronta (C-24, contratos 0.29.0, `5d24e0f`; `.ai/architecture/M06-revisao-financeiro.md`, seção 6). Ver o prompt.

## Base
A worktree parte da `feature/claude-financeiro-gerencial` (o `develop` 910a592 mais a frente 2, a C-24 e esta tarefa). A T-0052 do M14 (o sino e a central de avisos) roda ao mesmo tempo: `components/shell/**` está fora do escopo.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0053.json`.

## Histórico
- 2026-11-29 — criada (pending). A sessão principal pediu as telas depois do backend, com a cota abaixo de 85% (80%).
- 2026-11-29 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0053` a partir de b8b4191.
- 2026-11-29 — **parada** e de volta a pending: o Codex respondeu que o limite de uso da conta acabou até 02/12/2026, 12h54 (sem compra de créditos: serviço pago). Nada foi feito na worktree `codex-T-0053`, que fica limpa para a retomada (`pnpm codex:task T-0053`). O backend (C-24, `5d24e0f`) está pronto.
- 2026-12-01 — a base passa a ser o `develop` do dia: a `feature/claude-financeiro-gerencial` já entrou nele. Ordem combinada com o proprietário: T-0059, depois T-0057, depois T-0053, T-0055, T-0056 e T-0054, e a T-0058 depois da T-0053.
