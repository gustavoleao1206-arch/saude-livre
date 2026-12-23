---
id: T-0110
titulo: Pacientes — a lista com a busca junto
branch: feature/claude-layout-pacientes
worktree: ../saude-livre-worktrees/layout-pacientes
base: develop@1f016fdc
contrato: 0.96.0
depende_de: [T-0062, T-0102]
criada_em: 2026-12-23
---

# T-0110 — Lista de Pacientes com a busca junto

## Objetivo
Refazer a aba Pacientes (`/pacientes`) para o atendimento achar a pessoa certa sem rolar a página nem trocar de aba. Pedido do proprietário de 23/12/2026
(`Prompt_Claude_Layout_Pacientes_CCA_Saude.txt`). Decisões no ADR-0073.

## Arquivos reservados (trava)
`apps/web/src/features/patients/directory/**`, `apps/web/src/app/(app)/pacientes/page.tsx`, `apps/web/e2e/pacientes-lista*.spec.ts`,
`apps/web/tests/patients/directory.test.tsx`, `docs/pacientes/**`, `apps/api/test/patients/patients-directory.e2e.test.ts` e
`apps/api/test/perf/patient-directory.perf.test.ts`. Acréscimos em `packages/contracts/src/patients.ts`, no módulo `patients` da API, em
`features/patients/{full-list,shared,form,data}`, no mock de pacientes e no `(app)/layout.tsx`.

## Telas, estados e permissões
| Tela | Mudança | Permissão |
|---|---|---|
| `/pacientes` | Lista, busca e filtros juntos, com páginas | `patients.list` na unidade |
| `/pacientes` | Últimos abertos; com um termo, até 50 | `patients.read` |
| `/pacientes?aba=buscar` | "Busca avançada": a busca anterior, inteira | `patients.read` |
| Menu do fim da linha | Abrir; alterar e inativar, com o motivo quando não pode | `patients.write` para os dois últimos |

Estados: carregando, atualizando, sem resultado, página que ficou vazia, termo incompleto, limite de buscas, falha e sem permissão.

## Critérios de aceite
Os cinco grupos da seção 6 do pedido, conferidos um a um em `.ai/reports/T-0110-review.md`.

## Fora do escopo
Mudar permissões, índices ou tabelas; a ficha; as buscas da agenda, das vendas e do topo.

## Histórico
- 2026-12-23 — criada e construída. Não integrada: espera o OK do proprietário.
