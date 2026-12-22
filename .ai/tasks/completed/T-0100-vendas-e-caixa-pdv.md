---
id: T-0100
titulo: Vendas e Caixa (PDV) — vender, receber e encaminhar no mesmo atendimento
branch: feature/claude-pdv-unificado
worktree: ../saude-livre-worktrees/pdv-unificado
base: develop@9fc0f212
contrato: 0.83.0 (sem mudança)
depende_de: []
criada_em: 2026-12-22
---

# T-0100 — Vendas e Caixa (PDV): vender, receber e encaminhar no mesmo atendimento

## Objetivo
A recepção localiza o atendimento, monta a venda, recebe e encaminha a pessoa à sala sem trocar de módulo, procurar a venda de novo ou
redigitar dados. O Financeiro continua com as mesmas sessões, valores, conferências e conciliação. Pedido do proprietário de 22/12/2026.
Decisões no ADR-0063.

## Arquivos reservados (trava)
`apps/web/src/features/sales/{rollout,desk-shell,desk-queue,desk-panel,desk-model,quick-sale,quick-sale-summary,quick-sale-people,payment,detail,data,shared,use-sale-draft,other-unit,approvals}*`,
`apps/web/src/features/sales/pdv/**`, `apps/web/src/features/cash/{session,opening,management}.tsx`, `apps/web/src/features/finance/accounts.tsx`,
`apps/web/src/config/navigation.ts`, `apps/web/src/components/shell/{app-shell,global-search}.tsx`, `apps/web/src/app/(app)/{layout,vendas/[id]/page,caixa/page,financeiro/contas/page,financeiro/caixas/page}.tsx`,
`apps/web/e2e/pdv*.spec.ts`, `apps/web/tests/commerce/pdv*.test.tsx`, `apps/api/test/commerce/pdv.e2e.test.ts`.
Acréscimos pequenos: mocks e API fictícia de vendas, `playwright.config.ts`, CI, `supervise.sh`, `.env.example` e `infra/production/README.md`.

## Telas, estados e permissões
| Tela | Permissão |
|---|---|
| `/vendas` Balcão | `sales.read` na unidade |
| `/vendas/nova`, `/vendas/:id/editar` | `sales.write` |
| `/vendas/:id?acao=receber` atendimento; receber | `sales.read`; `sales.write` + `sales.cash.operate` e caixa aberto da própria pessoa |
| Encaminhar à sala | `appointments.manage` + `patients.read` |
| `/caixa` Meu caixa | `sales.cash.operate` |
| `/vendas/aprovacoes` | `sales.approve`, ou `finance.read` (só conferência de caixas) |
| `/financeiro/caixas` Gestão de caixas | `sales.cash.operate`, `sales.approve` ou `finance.read`, cada um com a sua parte |

Estados do caixa: consultando, falha, sem caixa cadastrado, fechado, caixas ocupados, aberto, dia encerrado, abertura em revisão, em conferência e
recontagem. Estados da fila: carregando, falha, sem conexão, vazia, sem resultado e restrita.

## Critérios de aceite
- Vender, receber em duas formas e encaminhar duas crianças no mesmo atendimento, sem abrir outro item do menu e sem procurar a venda de novo.
- A dose do pacote paga entra sem cobrança; a vacina da outra criança é cobrada.
- Resposta perdida de pagamento: "Pagamento em conferência", releitura antes de repetir e nenhuma cobrança dupla.
- 1280 × 800 com o menu aberto: busca, ação principal e primeira linha à vista. 390 × 844: sem rolagem lateral.
- Com `SALES_PDV_UNITS` vazia, nada muda: os testes anteriores passam sem alteração.
- Desligar o PDV depois de usar não perde nem desfaz operação nenhuma.
- T01 a T12 do pedido, com o resultado individual no parecer.

## Testes
Resultados em `.ai/reports/T-0100-review.md`.

## Histórico
- 2026-12-22 — criada e iniciada (pedido do proprietário, pela sessão principal)
- 2026-12-22 — construída; revisão independente com 15 achados, todos corrigidos; ensaio de reversão feito
- 2026-12-22 — integrada na `develop`, com o OK do proprietário ("junte, publique e ligue na unidade serraria primeiro")
- 2026-12-22 — publicada às 13h30 (publicação 146) e ligada só na Serraria às 13h31 (reinício 147); conferida com login às 13h35, sem gravar
