---
id: T-0101
titulo: Financeiro — leitura do documento da conta e dez telas novas
branch: feature/claude-financeiro-redesenho
worktree: ../saude-livre-worktrees/financeiro-redesenho
base: develop@584e5940
contrato: 0.85.0 (documento da conta) e 0.86.0 (telas)
depende_de: []
criada_em: 2026-12-22
---

# T-0101 — Financeiro: leitura do documento da conta e dez telas novas

## Objetivo
Quem cuida do Financeiro anexa o documento e confere, em vez de digitar; vê o que vence, o que falta conferir e o que fazer em seguida sem procurar; e
nunca lança a mesma despesa duas vezes. Pedido do proprietário de 22/12/2026 (`PEDIDO-FINANCEIRO.md`, fora do repositório). Decisões no ADR-0064.

## Arquivos reservados (trava)
`apps/web/src/features/finance/**`, `apps/web/src/app/(app)/financeiro/**`, `apps/api/src/modules/finance/**`, `apps/api/src/core/documents/**`,
`packages/contracts/src/{finance-*,customer-advances,document-reading,bank-reconciliation}.ts`, as migrações `202612221*`,
`apps/web/e2e/financeiro*.spec.ts` e `docs/financeiro/**`. Pontos de contato: menu lateral, `supervise.sh`, `ci.yml`, `playwright.config.ts`, mocks do comercial e
`features/purchases/shared.tsx` (foco ao fechar janelas).

## Telas, estados e permissões
| Tela | Consultar | Agir |
|---|---|---|
| `/financeiro`, `/receber`, `/pagar`, `/despesas-fixas`, `/contas`, `/transferencias`, `/conciliacao`, `/configuracoes` | `finance.read` | `finance.write`; aprovar, `finance.approve` |
| `/financeiro/adiantamentos` | `finance.read`; nome da pessoa só com `sales.read` | `finance.write` (abater o crédito da empresa) |
| `/financeiro/acerto-entre-cnpjs` | `finance.read` da rede | `finance.write` da rede |

Estados em todas: carregando, vazio, nenhum resultado, falha com nova tentativa e sem permissão.

## Critérios de aceite
Os seis cenários da seção 4 do pedido: leitura dos documentos, uma obrigação só, valores em parte, repetição sem duplicar, telas nas quatro larguras e
totais iguais antes e depois. Mais: com a variável vazia, a tela anterior não muda.

## Testes
Resultados em `.ai/reports/T-0101-review.md`.

## Histórico
- 2026-12-22 — criada e iniciada (pedido do proprietário, pela sessão principal)
- 2026-12-22 — leitura do documento concluída nos primeiros commits (até `e41af074`)
- 2026-12-22 — dez telas, testes e parecer concluídos; enviada para a branch, esperando a integração pela sessão principal
- 2026-12-22 — integrada na `develop`, com o OK do proprietário ("Pode juntar") e a tela nova desligada; ainda não publicada (tem migração: exige o backup dele)
- 2026-12-22 — publicada às 21h38 (publicação 149, producao `4b0c6edf`), com o OK e o backup do proprietário; tela nova desligada nas duas unidades
- 2026-12-22 — ligada só na Serraria às 21h51 (reinício 150), com o OK do proprietário; falta conferir com login
- 2026-12-22 — conferida no login do proprietário, sem gravar. Correção feita com o OK dele (contratos 0.87.1): a lista não oferece mais "Aprovar" a quem lançou, conferiu ou mudou o valor da conta
