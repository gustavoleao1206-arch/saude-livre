---
id: T-0107
titulo: Recebimento de vacinas — conferência por item, identificação automática e recusa por item
branch: feature/claude-recebimento-vacinas
worktree: ../saude-livre-worktrees/recebimento-vacinas
base: develop@d6c0ded0
contrato: 0.93.0
depende_de: [T-0098]
criada_em: 2026-12-23
---

# T-0107 — Recebimento de vacinas

## Objetivo
A equipe abre a nota, vê o que o sistema já identificou, confere as caixas e resolve só o que está pendente.
Pedido do proprietário de 23/12/2026 (`Prompt_Claude_Recebimento_de_Vacinas_CCA_Saude.txt`). Decisões no ADR-0070.

## Arquivos reservados (trava)
`apps/web/src/features/stock/receiving/**`, `apps/api/src/modules/stock/{receipts,stock-automation,receipt-drafts}.*`,
`packages/contracts/src/{receipt-match,stock-automation,stock-receipt-drafts,nfe}.ts`.
Acréscimos pequenos em `stock.ts`, `catalog.ts`, no catálogo da API e do site (volume), na API fictícia, em `workspace/rollout.tsx` e na CI.

## Telas, estados e permissões
| Tela | Permissão |
|---|---|
| `/estoque/recebimentos/novo`, conferência por item | `stock.receive` na unidade, com a unidade em `RECEIVING_REDESIGN_UNITS` |
| Continuar a conferência guardada | `stock.receive` e ter começado, ou `stock.costs.read` |
| Cadastrar apresentação ou vacina no painel | `stock.catalog.manage`; sem ela, a pendência fica guardada |
| Custo por embalagem e por dose | `stock.costs.read` |

Estados: carregando, vazio, sem resultado, sem cadastro, apresentação desativada, falha com nova tentativa, sem acesso, conflito com outra
tela, sem conexão e entrada já feita.

## Critérios de aceite
Os doze testes da seção 9 do pedido, com o resultado de cada um em `.ai/reports/T-0107-review.md`, e com a variável desligada nada muda na
tela de hoje.

## Histórico
- 2026-12-23 — criada e iniciada (pedido do proprietário); causa reproduzida com dados fictícios antes de qualquer mudança
- 2026-12-23 — construída e revisada; CI da branch verde (51372765962, `270478bd`). Fica aqui até entrar na `develop`; ligar em produção é decisão do proprietário
