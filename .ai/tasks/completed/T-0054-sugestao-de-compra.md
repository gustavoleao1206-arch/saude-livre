---
id: T-0054
titulo: 'Tela "Sugestão de compra" — a conta à vista por vacina e o rascunho do pedido (M14b, decisão M14-2)'
responsavel: codex
branch: feature/codex-T-0054-sugestao-de-compra
worktree: ../saude-livre-worktrees/codex-T-0054
base: develop@<o develop do dia, com a fachada features/purchases/suggestions-data.ts>
prompt: .ai/prompts/codex/T-0054-sugestao-de-compra.md
contrato: "@sl/contracts (purchase-suggestions.ts, 0.28.1; purchases.ts: PurchaseOrderCreateRequest)"
escopo: .ai/scope/T-0054.json
depende_de: []
criada_em: 2026-12-01
nao_rodar_antes_de: 2026-12-02 12:54
---

# T-0054 — Sugestão de compra

## Objetivo
O backend do M14b está pronto (`GET /purchase-suggestions`, seção 9.2 de `.ai/architecture/M14-automacoes-ia.md`), com
a fachada `features/purchases/suggestions-data.ts` testada. Falta a página `/compras/sugestao`. O Gerente da unidade, com
`purchases.write`, vê por vacina quanto comprar e por quê, com a conta à vista. Depois escolhe o fornecedor, as embalagens
e o preço e cria o **rascunho** do pedido pela rota de sempre. Nada é aprovado nem enviado sozinho.

## Base
O `develop` do dia. Não depende de outra tarefa e não divide arquivo com elas. Pode rodar junto da T-0053, da T-0055 e da T-0056.
Não rodar antes de 02/12/2026, às 12h54 (cota do Codex).

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0054.json`.

## Critérios de aceite (resumo)
- A página e o botão "Sugestão de compra" na lista de pedidos aparecem só com `purchases.write` na unidade ativa.
- A cobertura vai de 7 a 180 dias e começa em 30. A tabela traz cada número da conta e a explicação em texto.
- O rascunho leva só as linhas com embalagem e abre o pedido criado. O contrato valida antes da rede.
- Acessibilidade WCAG 2.2 AA, 375, 768 e 1440 px, temas claro e escuro, e testes em `tests/supplies/suggestions/**`.

## Histórico
- 2026-12-01 — criada (pending), com o backend do M14b no `develop` e a fachada pronta.
- 2026-12-02 — em andamento (worktree `codex-T-0054`), a partir das tarefas anteriores revisadas (`237c73d`, a caminho do `develop`).
- 2026-12-02 — aprovada na rodada 1 e integrada ao `develop` (parecer em `.ai/reports/T-0054-review.md`).
