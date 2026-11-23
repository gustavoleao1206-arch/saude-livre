---
id: T-0030
titulo: Fornecedores sem AFE e sem licença sanitária
responsavel: codex
branch: feature/codex-T-0030-fornecedores-sem-licenca
worktree: ../codex-T-0030
base: feature/claude-fornecedores-sem-licenca
prompt: .ai/prompts/codex/T-0030-fornecedores-sem-licenca.md
contrato: "@sl/contracts 0.12.1 (suppliers.ts, stock.ts, problems.ts)"
escopo: .ai/scope/T-0030.json
depende_de: []
criada_em: 2026-11-23
---

# T-0030 — Fornecedores sem AFE e sem licença sanitária

## Objetivo
Pedido do proprietário (23/11): "No cadastro de fornecedores pode excluir: Número da AFE, Número da licença sanitária e a validade da licença". A API e os contratos 0.12.1 estão na branch `feature/claude-fornecedores-sem-licenca`. O número T-0028 ficou para as telas do M07a e o T-0029 para o M07b. Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0030.json`.

## Histórico
- 2026-11-23 — criada (pending).
- 2026-11-23 — em andamento: worktree criada e `pnpm codex:task T-0030`.
- 2026-11-23 — aprovada na rodada 1 e mesclada na branch `feature/claude-fornecedores-sem-licenca` (`.ai/reports/T-0030-review.md`).
