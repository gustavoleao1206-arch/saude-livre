---
id: T-0056
titulo: 'Acerto entre CNPJs — a chave da rede e a taxa, o extrato, a prévia, o fechamento mensal e o estorno (M10c, decisões M10-4 a M10-7)'
responsavel: codex
branch: feature/codex-T-0056-acerto-entre-cnpjs
worktree: ../saude-livre-worktrees/codex-T-0056
base: develop (o do dia; a base antiga já foi juntada)
prompt: .ai/prompts/codex/T-0056-acerto-entre-cnpjs.md
contrato: "@sl/contracts 0.33.0, provisório (finance-intercompany.ts; finance.ts e finance-titles.ts: a origem intercompany e a contraparte legal_entity; permissions.ts: finance.intercompany.close)"
escopo: .ai/scope/T-0056.json
depende_de: []
criada_em: 2026-12-01
---

# T-0056 — Acerto entre CNPJs (M10c)

## Objetivo
As telas do backend do M10c (ADR-0030, `.ai/architecture/M10-multiunidade.md`, seção 9.3). A fachada `features/finance/intercompany-data.ts` já existe, testada em `tests/api/intercompany-data-layer.test.ts`. Ver o prompt.

## Base
O `develop` do dia, que já tem o M10c. As telas da transferência (T-0046) e as do painel (T-0053) são de outras tarefas: os arquivos delas ficam fora do escopo.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0056.json`.

## Não rodar antes de
02/12/2026, às 12h54 (limite de uso do Codex).

## Histórico
- 2026-12-01 — criada (pending), com o prompt e a fachada.
- 2026-12-01 — a base passa a ser o `develop` do dia: a `feature/claude-m10c-entre-cnpjs` já entrou nele. Ordem combinada com o proprietário: T-0059, depois T-0057, depois T-0053, T-0055, T-0056 e T-0054, e a T-0058 depois da T-0053.
- 2026-12-02 — em andamento (worktree `codex-T-0056`), a partir da T-0053 e da T-0055 revisadas (`58993d6`, a caminho do `develop`).
- 2026-12-02 — aprovada na rodada 1 e integrada ao `develop` (parecer em `.ai/reports/T-0056-review.md`).
