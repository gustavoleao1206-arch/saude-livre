---
id: T-0036
titulo: Telas do M09 completo — condições do modelo, duplicar e resumo comercial, "Meus pacotes" e o extrato, "Coberto pelo pacote", estorno com descarte, pessoas por lote, relatórios, demanda para as compras e o envio oficial à RNDS
responsavel: codex
branch: feature/codex-T-0036-telas-pacotes-completo
worktree: ../codex-T-0036
base: feature/claude-m09-pacotes
prompt: .ai/prompts/codex/T-0036-telas-pacotes-completo.md
contrato: "@sl/contracts 0.19.3 (packages.ts: condições, duplicar, resumo comercial, PatientPackageList, PackageReport, PackageDemand; applications.ts: lossReason, origin, productDiscarded, officialRecord, ApplicationLotPatientList; sales.ts: DoseEntitlement.package.usableUntil/expired)"
escopo: .ai/scope/T-0036.json
depende_de: []
criada_em: 2026-11-28
---

# T-0036 — Telas do M09 completo (pedido de 28/11/2026)

## Objetivo
O proprietário pediu o módulo de pacotes completo em 28/11/2026 e decidiu Q1 a Q4. A API está pronta (C-25, C-26 e C-27; contratos 0.19.0 a 0.19.3; `.ai/architecture/M09-pacotes.md`, seção 6). Ver o prompt.

## Base
O `develop` local não pôde ser atualizado em 28/11 (o checkout principal tem arquivos fora do disco no iCloud). A worktree parte da `feature/claude-m09-pacotes`, que já tem o `develop` e a C-25 a C-27. O `pnpm codex:task` roda da worktree `claude-m09`, por isso o caminho da worktree do Codex é relativo a ela (`../codex-T-0036` = `saude-livre-worktrees/codex-T-0036`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0036.json`.

## Histórico
- 2026-11-28 — criada (pending), com as fachadas `features/packages/data.ts` e `features/applications/data.ts` estendidas (fead317).
- 2026-11-28 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0036` a partir da `feature/claude-m09-pacotes`.
- 2026-11-28 — rodada 1 entregue (`f65edfe`, na branch); revisão: o selo da agenda por item do agendamento (0.19.4, `ca18883`), o mock da agenda e a sala de vacina sem a leitura auditada → rodada 2 (`T-0036-r2`).
- 2026-11-28 — rodada 2 entregue; **aprovada** (`.ai/reports/T-0036-review.md`): commit `fe291f4`, merge `31a268d`; as rotas da API fictícia e o E2E `e2e/packages-complete.spec.ts` do Claude no commit seguinte.
