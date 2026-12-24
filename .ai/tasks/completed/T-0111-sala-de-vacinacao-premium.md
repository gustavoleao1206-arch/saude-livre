---
id: T-0111
titulo: Sala de vacinação por atendimento e Visão geral da gestão
branch: feature/claude-central-premium
worktree: ../saude-livre-worktrees/central-premium
base: develop@1f016fdc
contrato: 0.97.0
depende_de: [T-0105, T-0109]
criada_em: 2026-12-23
---

# T-0111 — Sala de vacinação por atendimento e Visão geral da gestão

## Objetivo
A enfermagem abre a sala e vê quem chegou, há quanto tempo espera, as doses previstas e o próximo passo. A gestão acompanha as duas unidades numa visão própria.
Pedido do proprietário de 23/12/2026. Decisões no ADR-0074.

## Arquivos reservados (trava)
`packages/contracts/src/vaccination-room.ts`, `apps/api/src/modules/applications/center/room*.ts` e `overview*.ts`, a migração
`20261228090000_m08_transferencia_do_atendimento`, `apps/web/src/features/applications/room/**`, `apps/web/e2e/sala-vacinacao*.spec.ts`,
`docs/central-vacinacao/sala/**` e `docs/central-vacinacao/conferencia.sql`. Acréscimos pequenos em `vaccination-center.ts`, `applications.ts` (contratos e
serviço), no mock da Central, em `center/rollout.tsx`, na CI e na produção.

## Telas, estados e permissões
| Área | Permissão na unidade |
|---|---|
| Visão geral | `applications.read` ou `applications.write`; faturamento com `dashboard.management.read` |
| Sala de vacinação | A fila: `applications.read`, `applications.write` ou `sales.read` com `appointments.manage` |
| Chegada, cancelar e saída | `appointments.manage` (saída também com `appointments.attend`) |
| Iniciar, transferir e encerrar | `appointments.attend`; transferir também `applications.write` |
| Registrar a dose | `applications.write` com registro profissional |

Cada área tem carregando, vazio, vazio por busca, falha, sem conexão e sem permissão.

## Critérios de aceite
Os 12 cenários da seção 09 do pedido, com o esperado, o observado e a evidência, em `docs/central-vacinacao/sala/CENARIOS.md`.

## Testes
Contratos, API com o PostgreSQL de teste (concorrência inclusive), componentes, E2E com a API fictícia (Chrome e Firefox, quatro tamanhos) e com a API real.

## Histórico
- 2026-12-23 — criada (in-progress)
- 2026-12-23 — duas revisões independentes (7 achados no servidor e 13 nas telas), todos corrigidos com prova
- 2026-12-23 — a medição com 20 mil pessoas achou a busca por nome lenta demais; corrigida
- 2026-12-23 — junta com a T-0110 e a T-0112, que já estão na `develop`; em revisão, esperando o OK do proprietário para juntar, publicar e ligar
- 2026-12-24 — publicada às 11h10 (publicação 162, `51627f74`) e ligada só na Serraria às 11h36 (reinício 163), com o OK do proprietário
