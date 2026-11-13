---
id: T-0005
titulo: Telas de pacientes (M02)
responsavel: codex
branch: feature/codex-T-0005-pacientes
worktree: ../saude-livre-worktrees/codex-T-0005
base: develop
prompt: .ai/prompts/codex/T-0005-pacientes.md
contrato: "@sl/contracts 0.3.1 (patients.ts, consents.ts, br.ts)"
escopo: .ai/scope/T-0005.json
depende_de: []
criada_em: 2026-11-12
---

# T-0005 — Telas de pacientes

## Objetivo
Busca e últimos abertos, cadastro e edição (papéis, máscaras, responsável para menor, provável duplicidade, pendências), detalhe (dados, responsáveis e dependentes, inativação e marcação de duplicado, mostrar identificadores) e busca global, sobre a fachada `features/patients/data.ts` (do Claude) com a API fictícia em memória `mocks/patients/`. Ver o prompt.

Roda em paralelo com a C-06 (API do Claude, em `apps/api`): os arquivos não se sobrepõem (escopo em `.ai/scope/T-0005.json`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0005.json`.

## Critérios de aceite (resumo)
Seção 7 do prompt.

## Histórico
- 2026-11-12 — criada e iniciada (in-progress), em paralelo com a C-06
- 2026-11-12 — rodada 1 entregue; revisão do Claude (`.ai/reports/T-0005-review.md`): correções necessárias (contraste no tema escuro, Enter na busca aninhada, busca global, id da rota, fidelidade do mock à C-06); prompt `T-0005-r2`
- 2026-11-12 — rodada 2 aprovada (526 testes, 118 E2E com axe nos temas claro e escuro) e integrada em develop (c80752e)
