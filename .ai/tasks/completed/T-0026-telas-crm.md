---
id: T-0026
titulo: Telas do M11 CRM modo A — lista de contatos da recepção (doses compradas e oportunidades), registro do contato e histórico
responsavel: codex
branch: feature/codex-T-0026-telas-crm
worktree: ../saude-livre-worktrees/codex-T-0026
base: develop
prompt: .ai/prompts/codex/T-0026-telas-crm.md
contrato: "@sl/contracts 0.12.0 em diante (crm.ts; consents.ts: vaccine_history_offers)"
escopo: .ai/scope/T-0026.json
depende_de: []
criada_em: 2026-11-27
---

# T-0026 — Telas do CRM modo A (M11)

## Objetivo
O proprietário aprovou C9 a C12 em 22/11/2026. A API do modo A está pronta desde então (ADR-0017; `.ai/architecture/M11-chatbot.md`, seção 3.1). Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0026.json`.

## Histórico
- 2026-11-27 — criada (pending), com a fachada `features/crm/data.ts`; a sessão principal mandou seguir depois da T-0027.
- 2026-11-27 — em andamento (in-progress): worktree `../saude-livre-worktrees/codex-T-0026` a partir do `develop` (3c7997c).
- 2026-11-27 — rodada 1 entregue; **aprovada** (`.ai/reports/T-0026-review.md`): commit `bd308e7`, merge `e2901f9`; a rota `crm` na lista de sessão, o teste do menu, a API fictícia e os E2E do Claude no commit seguinte.
