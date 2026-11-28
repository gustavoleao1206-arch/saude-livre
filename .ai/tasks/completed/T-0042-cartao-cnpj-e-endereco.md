---
id: T-0042
titulo: O cartão CNPJ no cadastro do CNPJ (com "Atualizar pela Receita") e o endereço no cadastro da unidade
responsavel: codex
branch: feature/codex-T-0042-cartao-cnpj-e-endereco
worktree: ../codex-T-0042
base: feature/claude-m12-relatorios
prompt: .ai/prompts/codex/T-0042-cartao-cnpj-e-endereco.md
contrato: "@sl/contracts 0.21.0 (organization.ts: LegalEntity.receita, LegalEntityReceita, Cnae, formatCnae, CNPJ_LOOKUP_SOURCE_LABELS, Unit.address, Create/UpdateUnitRequest com o endereço; problems.ts: legal_entity.receita_unavailable e receita_not_found)"
escopo: .ai/scope/T-0042.json
depende_de: [T-0041]
criada_em: 2026-11-28
---

# T-0042 — O cartão CNPJ e o endereço da unidade

## Objetivo
Pedido do proprietário de 28/11/2026 e ADR-0022: os dados do cartão CNPJ por consulta automática na Receita (BrasilAPI) e o endereço de cada unidade. A API está pronta (C-31, `f00f307`, contratos 0.21.0). Ver o prompt.

## Base
A worktree parte da `feature/claude-m12-relatorios`. O caminho é relativo à worktree `claude-m12` (`../codex-T-0042` = `saude-livre-worktrees/codex-T-0042`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0042.json`.

## Histórico
- 2026-11-28 — criada (pending), com `refreshLegalEntityFromReceita` na fachada `features/admin/data.ts`.
- 2026-11-28 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0042` a partir da `feature/claude-m12-relatorios` (ab128c5).
- 2026-11-28 — **aprovada** na rodada 1 (`.ai/reports/T-0042-review.md`): Codex `3d34ed7`, E2E do Claude `1eaa8bd`, merge `a095377`.
