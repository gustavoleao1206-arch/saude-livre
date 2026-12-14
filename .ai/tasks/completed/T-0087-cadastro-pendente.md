---
id: T-0087
titulo: Cadastro pendente no saldo inicial do estoque
responsavel: codex
branch: feature/codex-T-0087-cadastro-pendente
worktree: ../codex-T-0087
base: feature/claude-estoque-inteligente (contratos 0.57.0, ADR-0045, seção "cadastro pendente")
prompt: .ai/prompts/codex/T-0087-cadastro-pendente.md
contrato: 0.57.0 (`packages/contracts/src/stock-pending.ts` e `stock.ts`)
depende_de: []
criada_em: 2026-12-14
---

# T-0087 — Cadastro pendente no saldo inicial (ADR-0045)

## Objetivo

O pedido do proprietário de 14/12/2026 ("Criar a pendência"), para a carga da Ponta Verde (MCZ-02): o saldo inicial
aceita linhas só com a vacina (sem apresentação; lote e validade quando se sabem), as doses ficam bloqueadas num cadastro
pendente com o alerta "Cadastro pendente" até alguém completar a apresentação, o lote e a validade, com aprovação de
outra pessoa. A API, a fachada e o mock estão prontos (208a3e48, a24ea84d).

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0087.json`.

## Critérios de aceite (resumo)

- Saldo inicial: as linhas completas e as linhas pendentes no mesmo pedido; aviso das doses ainda pendentes na unidade.
- Página `/estoque/cadastro-pendente` (lista) e `/estoque/cadastro-pendente/[id]` (detalhe, razão e completar).
- Aprovações mostram as linhas pendentes do saldo inicial e o pedido de completar.
- Central: coluna, indicador e marca "Cadastro pendente"; o pendente nunca aparece como disponível.
- Inventário: a contagem do pendente, cega como a dos lotes.
- Nenhum lote nem validade inventados na tela; nenhum botão de reservar, aplicar, vender ou transferir pendente.
- 375, 768 e 1440 px sem rolagem lateral; claro e escuro; teclado e leitor de tela.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-14 — criada (Claude), depois da aprovação do proprietário ("Criar a pendência")
- 2026-12-14 — em andamento (Claude): worktree criada da `feature/claude-estoque-inteligente` (032f2aea)
- 2026-12-14 — aprovada pelo Claude, com um ajuste do revisor (revisão em `.ai/reports/T-0087-review.md`), e integrada em `feature/claude-estoque-inteligente` (5a0690cc)
