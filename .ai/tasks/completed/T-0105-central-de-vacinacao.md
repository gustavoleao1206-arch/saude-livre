---
id: T-0105
titulo: Central de Vacinação
branch: feature/claude-central-vacinacao
worktree: ../saude-livre-worktrees/central-vacinacao
base: develop@a6cde45c
contrato: 0.90.0
depende_de: [T-0103]
criada_em: 2026-12-22
---

# T-0105 — Central de Vacinação

## Objetivo
Transformar o módulo Aplicações numa central em que a equipe acha o paciente, confere a dose, registra a aplicação e acompanha o retorno sem redigitar.
Pedido do proprietário de 22/12/2026. Decisões no ADR-0068; levantamento em `docs/central-vacinacao/MATRIZ.md`.

## Arquivos reservados (trava)
`packages/contracts/src/vaccination-center.ts`, `apps/api/src/modules/applications/center/**`, a migração
`20261224100000_m08_central_de_vacinacao`, `apps/web/src/features/applications/center/**`, `apps/web/src/mocks/vaccination-center/**`,
`apps/web/e2e/central-vacinacao*.spec.ts`, `docs/central-vacinacao/**`. Acréscimos pequenos em `applications.ts` (contratos e serviço), agenda
(cancelar lembrete), menu, CI e produção. **São da sessão do DataSUS (T-0103) e não se editam aqui:** `official-records`, `rnds-*`, `rnds_outbox`,
`/aplicacoes/envios`, `official-record*.tsx`, `ria-context.tsx` e `professional-registry.tsx`.

## Telas, estados e permissões
| Aba de `/aplicacoes` | Permissão na unidade |
|---|---|
| Visão geral | `applications.read` ou `applications.write` |
| Sala de vacinação | `applications.write` |
| Aprazamentos e Doses pendentes | `applications.read`, `applications.write` ou `sales.read` com `appointments.manage` |
| Carteira digital, Histórico, Reações e intercorrências | `applications.read` |
| Corrigir registro, estornar e hora anterior | `applications.reverse` |
| Aprovar as regras do calendário | `stock.clinical.publish` na rede, com registro profissional |

Toda aba tem carregando, vazio, vazio por filtro, falha e sem permissão.

## Critérios de aceite
Os dez cenários da parte 6 do anexo, com o esperado e o obtido em `docs/central-vacinacao/CENARIOS.md`.

## Testes
API (Vitest com banco), contratos, componentes, E2E com a API fictícia e E2E com a API real.

## Histórico
- 2026-12-22 — criada (in-progress)
- 2026-12-23 — construída, com duas revisões independentes (12 achados no servidor e 15 nas telas). Parecer em `.ai/reports/T-0105-review.md`. Não
  integrada: espera o OK do proprietário e a junção do T-0103 antes.
