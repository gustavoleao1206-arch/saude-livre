---
id: T-0062
titulo: A lista completa de pacientes na página Pacientes
responsavel: codex
branch: feature/codex-T-0062-lista-completa-de-pacientes
worktree: ../saude-livre-worktrees/codex-T-0062
base: feature/claude-lista-pacientes-tela (o backend e a fachada do ADR-0036)
prompt: .ai/prompts/codex/T-0062-lista-completa-de-pacientes.md
contrato: 0.38.0 (patients.ts: PatientListQuery, PatientPage, PATIENT_LIST_PAGE_SIZES, PATIENT_LIST_INITIALS; permissions.ts: patients.list)
depende_de: [ADR-0036]
criada_em: 2026-12-03
---

# T-0062 — A lista completa de pacientes

## Objetivo
Depois da carga de 2.364 pacientes, a página Pacientes só tinha a busca, e o proprietário achou que eles não tinham
entrado. Ele escolheu a lista completa (ADR-0036). O backend, a fachada `list()` e os mocks são do Claude; esta tarefa
faz a tela.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0062.json`.

## Critérios de aceite (resumo)
- Com `patients.list`, a página abre em "Todos os pacientes", com o total, a tabela, as páginas e os filtros.
- A busca e os "Últimos cadastros abertos" continuam na aba "Buscar".
- Sem `patients.list`, a página fica como hoje.
- Nenhum nome ou documento na URL; o 429 mostra a espera.

## Histórico
- 2026-12-03 — criada (pending)
- 2026-12-03 — em andamento (in-progress), sobre o backend e a fachada do ADR-0036 (feature/claude-lista-pacientes-tela)
- 2026-12-03 — entregue pelo Codex (lint, tipos, 2.967 testes do web; sem conferência visual)
- 2026-12-03 — aprovada pelo Claude na rodada 1 (`.ai/reports/T-0062-review.md`), com o E2E com dados simulados e o de ponta a ponta; concluída (completed)
