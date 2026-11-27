# T-0031 — Relatório de entrega do Codex

## 1. Resumo do que foi entregue

O novo agendamento usa `api.nextDoses({ unitId, patientId })` ao escolher a pessoa. Removidos os imports, as leituras de `applications.record` e `catalog.getVaccine` e as condições de `applications.read`/`stock.read`. A Recepção vê as sugestões pela permissão de gestão da agenda já exigida pela página.

Cada dose selecionada encontra sua linha por `vaccineIds` e mostra “Pelo cartão: já pode tomar” ou “Pelo cartão: a partir de dd/mm/aaaa”. Sem associação, não mostra sugestão. A seção recolhível “Próximas doses pelo cartão de vacinas” está disponível a todos que acessam a tela, com rótulos de linha e dose dos contratos, estados sem nascimento/sem linhas e componentes existentes de carregamento/erro.

Sugestões continuam informativas: o agendamento pode ser criado enquanto elas carregam e antes de `dueFrom`. O aviso `before_due_date` continua vindo da resposta de criação. Os testes detectaram que “Recarregar”, do componente de estado compartilhado, também submetia o formulário. A tela agora só chama a criação quando o botão que submeteu tem `type="submit"` explícito; o componente compartilhado não foi alterado. Há regressão com dose e horário preenchidos para garantir que recarregar não cria um agendamento.

## 2. Arquivos criados/alterados

1. `apps/web/src/features/appointments/new.tsx`
2. `apps/web/src/mocks/appointments/data.ts`
3. `apps/web/src/mocks/appointments/README.md`
4. `apps/web/tests/appointments/screens.test.tsx`
5. `apps/web/tests/appointments/mock.test.ts`
6. `.ai/handoffs/T-0031-codex.md`

## 3. Mock e contratos

`createAppointmentsMock.nextDoses` valida `AppointmentNextDosesQuerySchema`, exige `appointments.manage` na unidade ativa, isola o tenant, devolve `resource.not_found` (404) para pessoa desconhecida e valida a resposta com `AppointmentNextDosesSchema`. Não depende de `appointments.read`, `applications.read` ou `stock.read`.

A base sintética tem nascimento, próximas doses por pessoa e vacinas com `cardGroup`/`active`. Inclui hepatite B em dois dias (`upcoming`) e influenza no dia atual (`due`), calculadas pelo relógio injetável e fuso da unidade. A associação inclui todas as vacinas ativas da linha. Sem nascimento, devolve `no_birth_date` com lista vazia. O README documenta os controles e os limites do mock.

## 4. Decisões de interface

Mantidos o layout, tokens, formatação de datas e componentes existentes. A seção usa `details`/`summary` nativos, inicialmente recolhida, com foco visível. As respostas ficam no estado da tela; a troca de pessoa desmonta o formulário anterior e consulta novamente. Não há novo dado em URL, console ou armazenamento local.

## 5. Validações executadas

| Comando | Resultado | Números |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 | Sem erros |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0 | Tipos de rota gerados; TypeScript sem erros |
| `pnpm --filter @sl/web test` | Aprovado, saída 0 | 99 arquivos, **1.927 testes**, 18,44 s |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0 | Todos os arquivos correspondentes formatados |
| `pnpm --filter @sl/web exec vitest run tests/appointments` | Aprovado, saída 0 | 2 arquivos, **38 testes**, 4,78 s |
| `node scripts/scope-guard.mjs --base feature/claude-proxima-dose --branch feature/codex-T-0031-proxima-dose` | Aprovado, saída 0 | 6 arquivos no escopo |
| `git diff --check` | Aprovado, saída 0 | Sem erros de whitespace |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox, saída 1 | **0 testes executados**; porta 3200 recusada |

São **16 testes novos**: 7 de tela e 9 do mock. Cobrem Recepção sem acesso clínico/estoque, dose comprada e a vender, due/upcoming, lista recolhível, ausência de chamadas antigas, ausência de associação, sem nascimento, sem linhas, carregamento sem bloquear criação, recarga após erro sem submissão, troca de pessoa, permissão/unidade/tenant, 404, esquemas, vacinas ativas e virada do dia no fuso da unidade. Os testes anteriores de criação e avisos foram atualizados e continuam passando.

Saídas finais resumidas:

```text
$ pnpm --filter @sl/web lint
$ eslint .
[saída 0]

$ pnpm --filter @sl/web typecheck
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
[saída 0]

$ pnpm --filter @sl/web test
Test Files  99 passed (99)
     Tests  1927 passed (1927)
  Duration  18.44s
[saída 0]

$ pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
Checking formatting...
All matched files use Prettier code style!
[saída 0]

$ node scripts/scope-guard.mjs --base feature/claude-proxima-dose --branch feature/codex-T-0031-proxima-dose
scope-guard: usando escopo específico de T-0031 (.ai/scope/T-0031.json).
scope-guard: 6 arquivo(s) verificados na branch feature/codex-T-0031-proxima-dose — todos no escopo de T-0031.
[saída 0]

$ WEB_PORT=3200 pnpm --filter @sl/web test:e2e
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
Error: Process from config.webServer was not able to start. Exit code: 1
[saída 1; nenhum teste executado]
```

O aviso informativo de `vite-tsconfig-paths` permanece; nenhuma configuração foi alterada. A primeira execução focada encontrou a submissão indevida ao recarregar e a ausência de simulação nativa de Enter no `summary` pelo ambiente de teste. A submissão foi corrigida; a abertura da seção foi validada por clique em Testing Library. Não se declara validação de teclado em navegador real.

## 6. Capturas de tela

Não produzidas. Sem inspeção visual em navegador nesta sessão; o servidor E2E foi bloqueado pelo sandbox.

## 7. Desvios do escopo

Trabalho na branch `feature/codex-T-0031-proxima-dose`, com base em `feature/claude-proxima-dose`. Apenas os seis arquivos listados acima foram alterados. Sem commits, dependências novas ou acesso externo à rede. Fachadas, API, contratos, componentes compartilhados, API fictícia e E2E não foram editados.

## 8. Limitações e pendências conhecidas

- E2E e revisão visual/teclado dependem de ambiente que permita iniciar o servidor local.
- O mock representa previsões sintéticas e não recalcula o calendário clínico. `nextDoses` e o mapa `due` usado pelo aviso de criação têm datas iniciais coerentes; testes que alterem cenários de intervalo devem manter os dois campos coerentes, conforme README.
- A auditoria e as regras clínicas reais pertencem à API; não foram reproduzidas no frontend.

## 9. Solicitações ao Claude

Executar os E2E e revisar em navegador, incluindo teclado, no ambiente autorizado. A pendência da T-0028, seção 8, item 2, está resolvida nesta tela pela leitura própria da agenda. Nenhuma dependência nova solicitada.

## 10. Riscos percebidos

Nenhum bloqueio funcional identificado nos testes de frontend. A homologação E2E/visual permanece pendente pelo limite do ambiente. Permissões simuladas são apenas verificação do mock; a API real continua responsável pela autorização e pela auditoria.
