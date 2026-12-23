---
id: T-0103
titulo: Envio ao DATASUS (RNDS) — transmissor oficial por unidade e tela nova
branch: feature/claude-envio-datasus
worktree: ../saude-livre-worktrees/envio-datasus
base: develop@b8f88b63
contrato: 0.88.0
depende_de: []
criada_em: 2026-12-22
---

# T-0103 — Envio ao DATASUS (RNDS)

## Objetivo
Cada dose aplicada chega à RNDS uma vez só, sem ninguém precisar lembrar; quem cuida do envio vê o que exige ação e abre a correção certa. Pedido do
proprietário de 22/12/2026 (arquivo fora do repositório). Decisões no ADR-0066.

## Arquivos reservados (trava)
`apps/api/src/modules/official-records/**`, `apps/web/src/features/official-records/**`, `apps/web/src/app/(app)/aplicacoes/envios/**`,
`packages/contracts/src/{official-records*,rnds-*}.ts`, a migração `20261222230000`, `apps/web/e2e/envio-datasus*.spec.ts` e `docs/envio-datasus/**`.

## Telas, estados e permissões
| Tela | Consultar | Agir |
|---|---|---|
| `/aplicacoes/envios` | `applications.read` na unidade | tentar e consultar: `applications.write`; retificar, excluir, registrar por outra via e liberar: `applications.reverse` |
| `/aplicacoes/envios/configuracao` | `admin.units.manage` | `admin.units.manage` |

Estados: carregando, vazio, fila em dia, nenhum resultado, falha com nova tentativa, sem permissão e serviço indisponível.

## Critérios de aceite
Os dez cenários do pedido, em `apps/api/test/applications/rnds-scenarios.e2e.test.ts`. Com a variável vazia, a tela anterior não muda.

## Testes
Resultados em `.ai/reports/T-0103-review.md`.
