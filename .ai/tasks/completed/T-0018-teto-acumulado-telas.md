---
id: T-0018
titulo: Aviso do teto da decisão 29 somado no título e com o desconto a pagar (F6/F7); mock alinhado; aviso "Você alterou o valor"
responsavel: codex
branch: feature/codex-T-0018-teto-acumulado-telas
worktree: ../saude-livre-worktrees/codex-T-0018
base: develop
prompt: .ai/prompts/codex/T-0018-teto-acumulado-telas.md
contrato: "@sl/contracts 0.6.5 (finance-titles.ts: settlementTitleChargesCents)"
escopo: .ai/scope/T-0018.json
depende_de: [T-0017]
criada_em: 2026-11-20
---

# T-0018 — Aviso do teto somado no título, com o desconto a pagar

## Objetivo
Levar às telas e ao mock as regras F6 (teto somado nas baixas do título) e F7 (desconto a pagar acima de 5 % no teto) da revisão final da 4b, já na API e no banco. Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0018.json`.

## Histórico
- 2026-11-20 — criada (pending), com o "pode preparar" do proprietário.
- 2026-11-21 — executada pelo Codex, aprovada pelo Claude e mesclada no `develop` (`.ai/reports/T-0018-review.md`).
