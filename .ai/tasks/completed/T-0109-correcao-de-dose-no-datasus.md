---
id: T-0109
titulo: DATASUS — correção de dose como retificação oficial e prazo no sino
branch: feature/claude-datasus-correcao
worktree: ../saude-livre-worktrees/datasus-correcao
base: develop@d6c0ded0
contrato: 0.95.0
depende_de: [T-0103, T-0105]
criada_em: 2026-12-23
---

# T-0109 — Correção de dose no DATASUS e aviso de prazo

## Objetivo
Completar o Envio ao DATASUS: a dose confirmada e depois corrigida na Central gera uma única substituição oficial, e o prazo aparece no sino antes de vencer.
São os dois pontos que faltavam do pedido do proprietário de 22/12/2026. Decisões no ADR-0072.

## Arquivos reservados (trava)
`apps/api/src/modules/official-records/**`, `apps/api/src/modules/applications/center/{rectification.service,official-queue}.ts`, as migrações
`20261227090000` e `20261227100000`, `packages/contracts/src/official-records-workspace.ts`, `apps/web/src/features/official-records/**`,
`docs/envio-datasus/**`. Acréscimos pequenos em `notifications` (contratos, API e tela), `vaccination-center.ts` e `center/record-dialogs.tsx`.
**De outras sessões, não se editam aqui:** recebimento de vacinas (T-0107) e boletos nas notas (T-0108).

## Telas, estados e permissões
| Tela | Mudança | Permissão |
|---|---|---|
| `/aplicacoes` › Histórico › Corrigir registro | Diz antes de gravar o que acontece com o registro na RNDS | `applications.reverse` |
| `/aplicacoes/envios` | Situação "Corrigida por outro registro", com atalho para o registro novo; versões da sequência inteira | `applications.read` |
| Sino e `/avisos` | Envio fora do prazo e perto do prazo | `applications.read` na unidade |
| Avisos › Configurar rotinas | Duas rotinas novas | `admin.settings.manage` |

## Critérios de aceite
- Uma substituição por dose, com o identificador local original e o identificador anterior, e todas as versões guardadas.
- Cobertos: não enviada, em envio, incerta, por outra via, antes do início, já substituída, estorno depois da correção, repetição e concorrência.
- Nenhuma exclusão remota automática.
- Aviso sem dado de pessoa, por unidade e permissão, com a lista já filtrada, e nenhum com o envio desligado.

## Testes
Resultados em `.ai/reports/T-0109-review.md`.

## Histórico
- 2026-12-23 — criada e construída. Não integrada: espera o OK do proprietário.
