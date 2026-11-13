---
id: T-0007
titulo: Ajustes de tela da revisão final do M02
responsavel: codex
branch: feature/codex-T-0007-ajustes-revisao-m02
worktree: ../saude-livre-worktrees/codex-T-0007
base: develop
prompt: .ai/prompts/codex/T-0007-ajustes-revisao-m02.md
contrato: "@sl/contracts 0.3.2 (+ regras de busca da 0.3.3, descritas no prompt)"
escopo: .ai/scope/T-0007.json
depende_de: [T-0005, T-0006]
criada_em: 2026-11-12
---

# T-0007 — Ajustes de tela da revisão final do M02

## Objetivo
Corrigir nas telas os achados da revisão independente final do M02 (funcional F1, F6–F10, F12; segurança S6 e S8 na parte de tela). Ver o prompt.

Roda em paralelo com as correções da API (Claude, `apps/api`): os arquivos não se sobrepõem.

## Histórico
- 2026-11-12 — criada e iniciada (in-progress)
- 2026-11-12 — rodada 1 entregue; revisão do Claude (`.ai/reports/T-0007-review.md`): aprovada no conteúdo; r2 para usar `networkPermissions` e `legalEntityCnpj` (contratos 0.3.4)
- 2026-11-12 — rodada 2 aprovada (626 testes, 133 E2E) e integrada em develop
