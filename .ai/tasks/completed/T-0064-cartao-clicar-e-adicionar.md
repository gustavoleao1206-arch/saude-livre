---
id: T-0064
titulo: Cartão de vacinas — clicar no espaço vazio e adicionar a dose
responsavel: codex
branch: feature/codex-T-0064-cartao-clicar-e-adicionar
worktree: ../codex-T-0064
base: feature/claude-cartao-adicionar (contratos 0.39.1, vaccinationCardSlotDose)
prompt: .ai/prompts/codex/T-0064-cartao-clicar-e-adicionar.md
contrato: 0.39.1 (vaccination-card.ts: vaccinationCardSlotDose)
depende_de: [ADR-0014]
criada_em: 2026-12-03
---

# T-0064 — Cartão de vacinas: clicar no espaço vazio e adicionar

## Objetivo

Pedido do proprietário (03/12/2026): "Verifique se no cartão de vacina ao cadastrar a vacina aparece o campo só para
clicar e adicionar, caso não apareça crie essa opção."

Hoje não aparece. A dose de outro local só é registrada pelo formulário, escolhendo a vacina numa lista. Esta tarefa
põe o botão "Adicionar" em cada espaço vazio da grade do cartão, e ele abre o formulário já com a vacina, a dose, o
local e a origem. O operador digita só a data.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0064.json`.

## Critérios de aceite (resumo)

- "Adicionar" só nos espaços vazios e só com `applications.write`; nunca na impressão.
- O formulário vem com a vacina da linha (ou a lista só com as da linha, ou "fora do catálogo" com o nome), a dose
  sugerida, a rede pública e o cartão de vacinas; o foco vai para a data. "Ao nascer" vem com a data de nascimento.
- Ao salvar, a dose aparece no espaço. Nenhum envio ao DataSUS para a dose de outro local (decisão L9).

## Histórico

- 2026-12-03 — criada e em andamento (in-progress); executada da worktree feature/claude-cartao-adicionar, por isso o
  caminho relativo a ela
- 2026-12-03 — aprovada na rodada 1 (`.ai/reports/T-0064-review.md`): commit 1e082b7 na branch do Codex e junção na
  feature/claude-cartao-adicionar (c7f57f8). O Claude pôs o E2E de ponta a ponta do "Adicionar" no
  `applications-real.spec.ts`
