---
id: T-0034
titulo: '"Alterar" e "Excluir", parte 1 — o componente único do design system e as telas da API nova da C-23 (estorno da transferência, cancelar o preço agendado, anular o contato do CRM), com a regra nos mocks'
responsavel: codex
branch: feature/codex-T-0034-alterar-excluir
worktree: ../codex-T-0034
base: feature/claude-financeiro-gerencial
prompt: .ai/prompts/codex/T-0034-alterar-excluir-parte-1.md
contrato: "@sl/contracts 0.23.0 (finance-settlements.ts: FinanceTransferReversalRequest, FinanceTransfer.reversed, a situação reversed; sales.ts: SalePriceEntry.cancelled; crm.ts: CRM_CONTACT_VOID_REASONS e os rótulos, CrmContactVoidRequest, CrmContact.voided, CRM_CONTACT_VOID_WINDOW_HOURS; permissions.ts: crm.void; problems.ts: sale.price_in_effect e crm.void_not_allowed)"
escopo: .ai/scope/T-0034.json
depende_de: []
criada_em: 2026-11-29
---

# T-0034 — "Alterar" e "Excluir", parte 1 (decisão 34)

## Objetivo
O proprietário pediu, em 27/11/2026, os botões "Alterar" e "Excluir" em todos os módulos (decisão 34: "Excluir" conforme o tipo — inativar o cadastro, estornar o lançamento com motivo, apagar só o rascunho). A API que faltava está pronta (C-23, contratos 0.23.0; `.ai/architecture/M06-revisao-financeiro.md`, 5.1 a 5.3).

A frente é grande demais para uma rodada só. A **parte 1** traz:
- o componente único do design system, que todas as telas vão usar;
- as três telas da API nova;
- a regra das três operações nos mocks.

As outras linhas do mapa 5.2 vêm nas partes seguintes, com números novos.

## Base
A worktree parte da `feature/claude-financeiro-gerencial` (o `develop` 0cf75b7 mais esta tarefa). O `pnpm codex:task` roda da worktree `claude-financeiro`; o caminho da worktree do Codex é relativo a ela (`../codex-T-0034` = `saude-livre-worktrees/codex-T-0034`).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0034.json`.

## Histórico
- 2026-11-29 — criada (pending). A sessão principal repassou a ordem de seguir, em 29/11.
- 2026-11-29 — em andamento (in-progress): worktree `saude-livre-worktrees/codex-T-0034` a partir de e991943.
- 2026-11-29 — rodada 1 entregue (`ea50b23`); revisão: o axe `aria-hidden-focus` com o menu aberto e a permissão no mock do estorno → rodada 2 (`T-0034-r2`). O Claude corrigiu o fluxo realizado da API (`603dd76`).
- 2026-11-29 — rodada 2 entregue (`9951f33`); **aprovada** (`.ai/reports/T-0034-review.md`): `37d6f94` e `9f61794` na `feature/claude-financeiro-gerencial`, com o E2E do Claude (`e73d6b7`).
