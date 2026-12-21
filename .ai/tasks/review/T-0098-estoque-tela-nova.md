---
id: T-0098
titulo: Estoque — tela nova, entrada por etapas e conferência guardada
branch: feature/claude-estoque-redesenho
worktree: ../saude-livre-worktrees/estoque-redesenho
base: develop@0b7af6bd
contrato: 0.81.0 (`stock-receipt-drafts`; `supplierId` nulo em `stock-automation`)
depende_de: []
criada_em: 2026-12-21
---

# T-0098 — Estoque: tela nova, entrada por etapas e conferência guardada

## Objetivo
A equipe vê o que tem, o que vence e o que falta conferir numa tela só, e dá entrada na nota item por item, sem perder o que já conferiu.
Pedido do proprietário de 21/12/2026 (`Redesign_Estoque_CCA_Saude.txt`). Decisões no ADR-0061.

## Arquivos reservados (trava)
`apps/api/src/modules/stock/receipt-drafts.*`, `apps/web/src/features/stock/{home,receiving}`, `packages/contracts/src/stock-receipt-drafts.ts`.
Acréscimos pequenos em `receipts.service.ts`, `stock-automation.*`, `workspace/{rollout,actions,navigation}.tsx`, `catalog.tsx` (`ProductForm`),
exportação e eliminação da rede, API fictícia e CI.

## Telas, estados e permissões
| Tela | Permissão |
|---|---|
| `/estoque`, lista por vacina e composição do saldo | `stock.read`; custo e margem, `stock.costs.read` |
| `/estoque/recebimentos/novo`, nova entrada e notas em conferência | `stock.receive` na unidade |
| Continuar, salvar ou descartar a conferência | `stock.receive` e ter começado, ou `stock.costs.read` |
| Cadastrar fornecedor ou apresentação sem sair da nota | as permissões de cadastro que já existem |

Estados: carregando, vazio, sem resultado, sem cadastro, falha com nova tentativa, sem acesso, conflito com outra tela e sem conexão.

## Critérios de aceite
- Com 7 itens e 2 sem unidade definida, o filtro mostra exatamente os 2.
- Nenhuma dose em conferência entra em "Disponíveis"; os registros anteriores ficam iguais.
- "UN", "SER" e siglas desconhecidas nunca viram dose sem escolha da pessoa, nem com a unidade da última entrada.
- Sair da conferência sem conexão não perde o que foi preenchido.
- Carregando, falha, falta de acesso e nenhum cadastro são mensagens diferentes, e resolver não perde a conferência.
- Resposta perdida, clique duplo ou nota repetida não criam segunda entrada.
- Trocar de unidade não mistura listas, avisos nem conferências.
- Em 1158 × 762, a ação principal e o começo da lista aparecem sem rolar. Em 360 px, cartões, detalhe em tela cheia e nenhuma rolagem lateral.
- Dá para fazer a entrada inteira pelo teclado.
- Com a variável desligada, nada muda na tela de hoje.

## Testes
Resultados em `.ai/reports/T-0098-review.md`.

## Histórico
- 2026-12-21 — criada e iniciada (pedido do proprietário)
- 2026-12-21 — API, telas e testes concluídos; duas revisões independentes do diff
- 2026-12-21 — achados das revisões corrigidos (um mantido, com motivo, no parecer); `develop@0b7af6bd` juntada; pronta para integrar
