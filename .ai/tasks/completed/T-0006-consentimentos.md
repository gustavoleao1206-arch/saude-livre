---
id: T-0006
titulo: Consentimentos e configurações (M02)
responsavel: codex
branch: feature/codex-T-0006-consentimentos
worktree: ../saude-livre-worktrees/codex-T-0006
base: develop
prompt: .ai/prompts/codex/T-0006-consentimentos.md
contrato: "@sl/contracts 0.3.1 (consents.ts, patients.ts, settings.ts)"
escopo: .ai/scope/T-0006.json
depende_de: [T-0005]
criada_em: 2026-11-12
---

# T-0006 — Consentimentos e configurações

## Objetivo
Consentimentos no cadastro (quadro por finalidade e canal com o "pode contatar?", registro e revogação, histórico, consentimentos iniciais no cadastro) e Configurações (termos de consentimento com rascunho e publicação; limites de uso; "MFA para todos"). Ver o prompt.

Roda em paralelo com a C-07 (integração do Claude): os arquivos não se sobrepõem (escopo em `.ai/scope/T-0006.json`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0006.json`.

## Histórico
- 2026-11-12 — criada e iniciada (in-progress), em paralelo com a C-07
- 2026-11-12 — rodada 1 entregue; revisão do Claude (`.ai/reports/T-0006-review.md`): correções necessárias (revogação parcial virava autorização de outra pessoa; termo e autor da revogação parcial; nada pré-preenchido que vire prova; mock igual à API 0.3.2); prompt `T-0006-r2`
- 2026-11-12 — rodada 2 aprovada (572 testes, 130 E2E com axe) e integrada em develop (5e17699)
