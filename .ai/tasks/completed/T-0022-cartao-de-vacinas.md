---
id: T-0022
titulo: Aba "Cartão de vacinas" na ficha do paciente, impressão no modelo A4 da rede e a linha do cartão no catálogo
responsavel: codex
branch: feature/codex-T-0022-cartao-de-vacinas
worktree: ../saude-livre-worktrees/codex-T-0022
base: develop
prompt: .ai/prompts/codex/T-0022-cartao-de-vacinas.md
contrato: "@sl/contracts 0.9.0 (catalog.ts: VACCINE_CARD_GROUPS; vaccination-card.ts; applications.ts: vaccine.cardGroup)"
escopo: .ai/scope/T-0022.json
depende_de: [T-0021]
criada_em: 2026-11-22
---

# T-0022 — Cartão de vacinas na ficha do paciente

## Objetivo
Pedido do proprietário em 22/11: "Ao abrir o cadastro do cliente crie uma aba onde tem o cartão de vacina dele", com o
modelo impresso da rede (`SAUDELIVRE_Cartão_de_Vacinas_A4`). A grade, a regra de encaixe e a linha da vacina no
catálogo estão prontas nos contratos e na API. Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0022.json`.

## Histórico
- 2026-11-22 — criada (pending), a pedido do proprietário.
- 2026-11-22 — rodada 2 (nome da mãe na capa e fonte da impressão).
- 2026-11-22 — aprovada e mesclada no `develop` (`.ai/reports/T-0022-review.md`).
