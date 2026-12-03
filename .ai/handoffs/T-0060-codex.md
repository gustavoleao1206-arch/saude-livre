# T-0060 — Unidades com permissão nos seletores

## O que foi feito

- Criadas `unitPermissions` e `unitsWithPermission` em `apps/web/src/lib/session/unit-permissions.ts`, usando os tipos dos contratos e preservando a ordem de `session.units`.
- `managementUnits` e `calendarUnits` agora usam a função comum. Os seletores oferecem as unidades com a permissão efetiva correspondente.
- A seção Calendários exige `appointments.read` na unidade ativa ou de rede, independentemente de existir permissão em outra unidade.
- Removido o aviso que orientava trocar a unidade ativa para conferir acesso. A seleção inicial continua sendo a unidade ativa.
- Acrescentados testes da função comum, dos seletores, da geração do link de REC com MCZ ativa, do bloqueio das seções com SSA ativa, dos filtros da URL e dos agregados do mock gerencial.

## Decisões

- Uma lista explícita em `unit.permissions`, inclusive vazia, prevalece sobre o fallback. Sem esse campo, somente a unidade ativa utiliza `session.permissions`. A permissão de rede permite todas as unidades no filtro.
- `canReadManagement`, `readFilters` e `management-filters.tsx` foram preservados: já aplicam a regra necessária usando `managementUnits`.
- O mock gerencial não precisou de alteração: já utiliza `managementUnits` e exige a permissão ativa ou de rede. Os novos testes verificam a agregação de MCZ e REC, a recusa de SSA e o bloqueio quando a ativa não tem acesso.
- Mantidos os testes existentes de sessões antigas sem `unit.permissions`, além dos testes de foco, confirmação, descarte de segredo e administração dos calendários.
- Mantidos os rótulos solicitados e os controles acessíveis existentes, sem alteração visual ou de navegação por teclado.

## Verificações executadas

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0 |
| `pnpm --filter @sl/web test` | Aprovado, 160 arquivos e 2.874 testes, saída 0 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0 |
| `git diff --check` | Aprovado |

O Vitest emitiu avisos sobre `vite-tsconfig-paths` e a ausência de implementação de `HTMLCanvasElement.getContext` no ambiente de testes; não houve falhas.

## O que ficou de fora

- E2E não executado nem editado, conforme a instrução específica da T-0060 que o atribui ao Claude.
- Sem mudanças na página administrativa de calendários, fachadas, contratos, backend, dependências ou configurações.
- Sem acesso à rede e sem commits. Alterações deixadas na worktree para revisão.

## Solicitações ao Claude

Nenhuma solicitação adicional; revisão e E2E conforme combinado na tarefa.
