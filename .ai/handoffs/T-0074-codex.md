# T-0074 — Agenda M07c, fase 1

## Entrega

Agenda substituída pelas visões Dia, Semana, Mês, Lista e Fila, usando os contratos 0.49.0 e as fachadas existentes. O horário padrão da rede funciona sem configuração; lotação, feriados, capacidade, ordem da fila e estimativas permanecem sob responsabilidade dos contratos/API.

## Arquivos alterados

Os caminhos desta seção são relativos a `apps/web/`.

| Arquivo | Mudança |
| --- | --- |
| `src/features/appointments/agenda/page.tsx` | Composição da agenda, seleção de unidade pelas permissões da sessão, abas com painéis associados, navegação e DatePicker, filtros, diálogos e confirmação de arrastar/soltar. Preferência somente em `sl:agenda:view`; Dia inicial abaixo de 768 px. |
| `src/features/appointments/agenda/model.ts` | Períodos de segunda a domingo e mês de 42 dias; rótulos de fechamento, tipo e situação; filtros e cores. Os rótulos parciais da fila complementam os rótulos gerais do contrato. |
| `src/features/appointments/agenda/use-agenda.ts` | Carregamento e atualização a cada `C.AGENDA_REFRESH_SECONDS`, somente com aba visível; atualização ao retornar à aba e após ações. Mantém a grade durante atualização e erro. Impede ciclos concorrentes, aguarda todas as respostas mesmo em erro e ignora respostas de períodos abandonados. Consulta os dias do minicalendário e a disponibilidade de hoje para explicar o bloqueio do encaixe. |
| `src/features/appointments/agenda/summary.tsx` | Treze indicadores a partir de `C.agendaSummaryOf`, filtros alternáveis por situação/tipo e faixa com rolagem horizontal interna. Ocupação e espera usam travessão quando não existem valores. |
| `src/features/appointments/agenda/sidebar.tsx` | Minicalendário, hoje/data selecionada, dias fechados informados pela API, filtros, legenda textual e feriado com lei. |
| `src/features/appointments/agenda/time-grid.tsx` | Grade de Dia/Semana, hora à esquerda, colunas por unidade/dia, linha de agora, cartões e faixa Fora da grade. Vagas da unidade ativa ligam ao novo agendamento com `startsAt`; destinos de remarcação exigem `bookable` e disponibilidade. Preserva a exibição de registros fora da configuração atual. |
| `src/features/appointments/agenda/month-grid.tsx` | Mês de seis semanas, contagens e fechamentos, hoje em destaque, quantidade de atendimentos correspondente ao filtro e abertura do dia. Não depende de `days[].slots`. |
| `src/features/appointments/agenda/list-view.tsx` | Tabela com hora, pessoa, idade, vacinas, tipo, situação, unidade e acesso às ações; cartões empilhados no celular. |
| `src/features/appointments/agenda/entry-card.tsx` | Cartão com texto e cor, idade/menor, vacinas, tipo, unidade quando consolidada e nome acessível com pessoa/hora/situação. Drag HTML5 somente quando autorizado. |
| `src/features/appointments/agenda/action-panel.tsx` | Sheet à direita com dados, detalhe, ações e Remarcar pelo SlotPicker. Consulta detalhes apenas para ações na unidade ativa; registros de outras unidades orientam a troca da unidade ativa. |
| `src/features/appointments/agenda/attend-actions.tsx` | Ações compartilhadas de iniciar, concluir e sair, condicionadas a `appointments.attend`; saída exige confirmação. |
| `src/features/appointments/agenda/queue-view.tsx` | Fila na ordem fornecida pela API, quatro etapas, espera/previsão/atraso/duração/profissional, resumo e chegada. Identifica estimativas e ausência de prioridade automática. |
| `src/features/appointments/agenda/fit-in-dialog.tsx` | Encaixe nos três modos com pessoa e doses compartilhadas. Extraordinário exige permissão e motivo; recepção vê opção desabilitada com Precisa do Gerente. Exibe detalhes dos erros e troca de modo quando não há vaga. |
| `src/features/appointments/agenda/next-available.tsx` | Primeiro horário, alternativas do mesmo dia, dia seguinte, outras unidades somente para informação, limite da busca e acesso ao encaixe. Links de agendamento usam `startsAt`. |
| `src/features/appointments/patient-picker.tsx` | Busca e seleção de pessoa extraídas do novo agendamento e reutilizadas no encaixe. |
| `src/features/appointments/dose-picker.tsx` | Seleção compartilhada de doses vendidas/vacinas a vender, pacotes, preços, sugestões e erros por campo. Mantém paginação das doses pendentes. |
| `src/features/appointments/list.tsx` | Reexporta a nova AgendaPage e preserva os componentes de resumo/doses usados pelo detalhe e pelo esquema. |
| `src/features/appointments/new.tsx` | Usa os seletores compartilhados, funciona com horário padrão, valida `startsAt` com `z.iso.datetime`, abre e seleciona o horário recebido, mostra mensagem e sugestões em `slot_full`. O novo link de reagendamento após falta identifica somente o agendamento de origem, resolvendo a pessoa pela fachada. Mantém compatibilidade com entradas antigas já usadas por outros módulos. |
| `src/features/appointments/slot-picker.tsx` | Remove encaixe acima da capacidade e bloqueio por falta de grade própria; horário sem vaga fica Lotado e desabilitado. Apresenta fechamento, feriado, escopo e origem. |
| `src/features/appointments/series.tsx` | Remove encaixe do esquema; dose sem vaga orienta escolher outro dia e não pode entrar na seleção enviada. |
| `src/features/appointments/actions.tsx` | Chegou deixa de mostrar cancelar/alterar; incorpora ações de atendimento. Remarcação mantém SlotPicker, atualização em conflitos e sugestões no erro de lotação. Agendar de novo usa `fromAppointmentId`, sem emitir ID da pessoa na URL. |
| `src/features/appointments/detail.tsx` | Apresenta tipo, autorização, início do atendimento e saída. Aviso histórico de sobrelotação deixa de sugerir que essa modalidade pode ser criada. |
| `src/features/appointments/schedule.tsx` | Configurações mostram fonte do horário, editor sob Usar/Editar horário próprio, retorno ao padrão com confirmação/versionamento, exceções e feriados do ano com lei, conferência e troca de ano. |
| `src/features/appointments/shared.tsx` | Remove NoSchedule, preserva `problem.detail` na leitura e recarrega em conflito de versão/vaga/horário. |
| `src/features/appointments/calendar/week-view.tsx` | Removido: não havia mais consumidor após a substituição da agenda. |
| `src/features/dashboard/appointments.tsx` | Ocupação normal também quando a unidade usa o padrão da rede; remove o estado de grade inexistente. |
| `tests/appointments/calendar/views.test.tsx` | Testes das cinco visões, feriado/domingo, mês sem slots, indicadores/filtros, storage, largura inicial de 375 px, atualização/visibilidade/concorrência, fila e permissões, próximo horário, drag/remarcação por botão/teclado, conflitos e recuperação de erro. Preserva a cobertura do mês sem nomes no Dashboard. |
| `tests/appointments/screens.test.tsx` | Atualiza expectativas antigas, corrige os quatro testes indicados, cobre encaixes/erros/permissões, `startsAt`, padrão da rede e reset/feriados. As faltas de 20/11 foram movidas para 19/11, dia útil. |
| `tests/dashboard/appointments.test.tsx` | Confere ocupação normal sem horário próprio. |

O relatório é o único arquivo editado fora de `apps/web`. O mês antigo em `calendar/month-view.tsx` foi preservado porque continua sendo usado pelo Dashboard, com a fachada de contagens. A página Server Component de `/agendamentos` permanece com `requireSession()` e `SessionSync`.

## Decisões de interface

- O calendário ocupa a área principal. O painel esquerdo é retrátil no desktop e abre em Sheet no celular; as ações ficam no Sheet direito.
- Semana começa na segunda-feira; mês tem sempre 42 dias. A visão escolhida é a única preferência persistida. As entradas antigas `visao`/`data` continuam aceitas, mas a troca de aba usa estado local.
- Rolagem lateral fica dentro da grade, do mês, da tabela e da faixa de indicadores. A cobertura em jsdom verifica estrutura e escolha da visão em 375 px; a medida real de `scrollWidth`, contraste e aparência requer navegador.
- Situação aparece em texto além da cor. Usam-se controles nativos/DS com foco visível, abas associadas aos painéis, diálogos titulados e alternativa de remarcação por teclado/toque.
- A consulta consolidada omite `unitId`. Livre, drag e encaixe operam na unidade ativa; a fila consolidada pede escolha de uma unidade. A API continua responsável por autorizar as operações.
- Indicadores de situação/tipo alternam o filtro; métricas numéricas de capacidade, ocupação e espera são informativas. O filtro aparece como etiqueta removível; no mês também identifica a contagem filtrada, preservando as vagas oficiais da API.
- A confirmação de drag acontece antes de qualquer mutação. Erros de vaga, horário ou versão mantêm a mensagem e atualizam a agenda.
- Dados de pessoa permanecem no estado em memória, sem console/storage. Os novos links de horário contêm apenas `startsAt`; o reagendamento após falta emite somente o ID do agendamento de origem.

## Validação

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, sem erros ou avisos. |
| `pnpm --filter @sl/web typecheck` | Aprovado; geração de tipos do Next e TypeScript sem erros. |
| `pnpm --filter @sl/web test` | Aprovado: 180 arquivos e 3.201 testes. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado em todos os arquivos correspondentes. |
| `pnpm --filter @sl/web exec vitest run tests/appointments/screens.test.tsx tests/appointments/calendar/views.test.tsx` | Aprovado: 85 testes específicos. |
| `git diff --check` | Aprovado. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: servidor Next não pôde escutar `0.0.0.0:3200`, erro `listen EPERM: operation not permitted`. Não foi solicitado acesso ampliado. |

O Vitest emite avisos da base sobre `vite-tsconfig-paths` e `HTMLCanvasElement.getContext()` em jsdom; não houve falha associada. Não foram adicionadas dependências, feitos commits ou acessada a rede externa.

## Para o Claude / solicitações

1. Executar e atualizar os E2E no ambiente com permissão para abrir a porta. Há seletores anteriores à reformulação em `e2e/appointments.spec.ts` (cartão como link direto, dose reservada na agenda, editor da grade já aberto) e `e2e/calendar-real.spec.ts` (links de visão e alteração da URL). Os arquivos E2E não foram editados.
2. Fazer revisão visual em navegador nas larguras 375, 768 e 1440 px, nos temas claro/escuro: ausência de rolagem lateral da página, foco/teclado, contraste, linha da hora atual, drag e Sheets. A validação visual/axe de navegador não foi concluída porque o servidor foi bloqueado pelo sandbox.
3. Fachada/mock/contratos: nenhum bloqueio funcional encontrado que exija alteração nesses arquivos. `nextAvailable` traz `openNow`, mas não o motivo; a tela usa `availability` de hoje para identificar domingo, feriado ou fechamento, mesmo quando o calendário mostra outro período.

## Rodada 2

### Alterações

| Arquivo (relativo a `apps/web/`) | Mudança |
| --- | --- |
| `src/features/appointments/apply-links.tsx` | Novo componente compartilhado `ApplyLinks`: exibe um link por dose aberta com `entitlementId`, apenas em `arrived` ou `in_service` e com `applications.write`. Preserva o nome acessível `Aplicar · {vacina}` e codifica somente o identificador com `encodeURIComponent`. |
| `src/features/appointments/list.tsx` | `AppointmentSummary` passa a usar `ApplyLinks`, mantendo a aplicação disponível no detalhe após iniciar atendimento. |
| `src/features/appointments/agenda/action-panel.tsx` | Usa `ApplyLinks` com `detail.data` dentro da condição já existente de unidade ativa. |
| `src/features/appointments/agenda/sidebar.tsx` | Substitui `opacity-60` por `text-muted-foreground` nos dias fora do mês. Preserva a distinção visual sem reduzir a opacidade. |
| `tests/appointments/screens.test.tsx` | Dez casos novos: detalhe em `arrived`, `in_service` e `completed`; painel para Aplicador autorizado, Recepção e outra unidade em ambas as situações; filtro de doses aplicadas/liberadas/sem direito, múltiplos links e codificação do identificador. O painel é testado com cartão desatualizado para conferir que usa o detalhe atual. |

Não há outra ocorrência de opacidade na agenda, incluindo `month-grid.tsx`, `time-grid.tsx` e `summary.tsx`. Cálculo WCAG de luminância sobre os tokens existentes: no claro, `#464753` sobre fundo/cartão/hover resulta em 8,71:1, 9,18:1 e 8,21:1; no escuro, `#e3e4e5` resulta em 12,65:1, 11,09:1 e 9,89:1. Isso não substitui a conferência visual e o axe em navegador.

### Verificação

| Comando | Saída / resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Código 0; `eslint .`, sem erros ou avisos. |
| `pnpm --filter @sl/web typecheck` | Código 0; `Types generated successfully`, TypeScript sem erros. |
| `pnpm --filter @sl/web exec vitest run tests/appointments/screens.test.tsx` | Código 0; `Test Files 1 passed (1)`, `Tests 75 passed (75)`. |
| `pnpm --filter @sl/web test` | Código 0; `Test Files 180 passed (180)`, `Tests 3211 passed (3211)`; duração 45,33 s. |
| `pnpm exec prettier --check "apps/web/src/features/appointments/**" "apps/web/tests/appointments/**"` | Código 0; `All matched files use Prettier code style!`. |
| `node scripts/scope-guard.mjs --files <6 arquivos desta rodada, incluindo este relatório> --branch feature/codex-T-0074-agenda-nova` | Código 0; `6 arquivo(s) verificados ... todos no escopo de T-0074`. |
| `git diff --check` | Código 0, sem saída. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Código 1, antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200`. |

A primeira execução dos testes identificou cinco falhas porque o Aplicador do mock não tem `applications.write`; a sessão de teste foi ajustada conforme abaixo. A primeira checagem de tipos encontrou um rótulo opcional do contrato; foi acrescentado o fallback para o rótulo geral de situação. Ambos foram corrigidos antes das verificações finais. Os avisos existentes de `vite-tsconfig-paths` e `HTMLCanvasElement.getContext()` continuam na suíte.

### Para o Claude / solicitações

- `apps/web/src/mocks/session.ts` atualmente concede somente `applications.read` ao Aplicador, sem `applications.write`. Como o mock está fora do escopo, os testes positivos partem de `getMockSession("aplicador")` e acrescentam `applications.write` apenas à sessão local do teste, sem modificar o mock compartilhado. O Aplicador do mock, sem esse ajuste, continuará sem ver o link, conforme a guarda exigida. Ajustar o perfil compartilhado se a intenção for permitir aplicação por ele.
- Reexecutar os E2E/axe em navegador nos temas claro/escuro e larguras 768/1440 px em ambiente que possa abrir a porta. Nenhum arquivo de `e2e/` foi alterado.
- Alterações deixadas na worktree, sem commits, dependências novas ou acesso à rede externa.

## Rodada 3

### Alterações

| Arquivo (relativo a `apps/web/`) | Mudança |
| --- | --- |
| `src/features/appointments/agenda/page.tsx` | A chave de `ActionPanel` passa a usar somente o ID do agendamento, preservando o painel quando a agenda recebe outra versão. |
| `src/features/appointments/agenda/action-panel.tsx` | Observa mudanças de `entry.version` e chama `detail.reload()`, mantendo o loader estável e os dados anteriores. Um `fieldset` desabilita Remarcar e `AppointmentActions` enquanto o detalhe carrega. `className="contents"` preserva a disposição existente; o texto de carregamento aparece apenas na carga inicial. “Ver agendamento” permanece fora do bloqueio. |
| `src/features/appointments/agenda/attend-actions.tsx` | Preserva o erro e o diálogo aberto mesmo se a situação atualizada deixar de permitir ações de atendimento. Isso mantém o aviso de conflito também quando outra pessoa já concluiu o atendimento; os botões de iniciar/concluir/sair continuam condicionados à situação e à permissão. |
| `tests/appointments/calendar/views.test.tsx` | Cinco casos novos usando `createAppointmentsMock` e `makeAppointmentsStore`: Concluir desabilitado durante a recarga e envio posterior com a versão atual; Remarcar e Saiu sem atendimento preservados após atualização de 20 s; aviso 409 persistente após outra pessoa iniciar ou concluir. Promessas controladas seguram a resposta do detalhe; os testes verificam a preservação dos elementos e da escolha de horário, além do resultado no mock. |

O relatório é o quinto arquivo alterado. O loader de `useLoad`, a fachada, os mocks compartilhados, os contratos e os E2E não foram modificados. Não houve commits, dependências novas ou acesso à rede externa.

### Verificação

| Comando | Saída / resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Código 0; `eslint .`, sem erros ou avisos. |
| `pnpm --filter @sl/web typecheck` | Código 0; `Types generated successfully`, TypeScript sem erros. |
| `pnpm --filter @sl/web test` | Código 0; `Test Files 180 passed (180)`, `Tests 3216 passed (3216)`; duração 35,93 s. Inclui os cinco casos novos. |
| `pnpm exec prettier --check "apps/web/src/features/appointments/**" "apps/web/tests/appointments/**"` | Código 0; `All matched files use Prettier code style!`. |
| `pnpm --filter @sl/web exec vitest run tests/appointments/calendar/views.test.tsx --reporter=verbose` | Código 0; 24 testes aprovados em 9,94 s, antes de acrescentar a variante de conflito após conclusão, validada na suíte completa. |
| `node scripts/scope-guard.mjs --files <5 arquivos desta rodada> --branch feature/codex-T-0074-agenda-nova` | Código 0; `5 arquivo(s) verificados ... todos no escopo de T-0074`. |
| `git diff --check` | Código 0, sem saída. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Código 1 antes de executar testes: `listen EPERM: operation not permitted 0.0.0.0:3200`; `Process from config.webServer was not able to start`. |

A primeira execução direcionada foi interrompida durante a combinação de interação assíncrona com relógio simulado. Os testes de atualização periódica passaram a usar `fireEvent` dentro de `act`, com avanço explícito do relógio; as demais interações usam `userEvent`. A suíte final passou sem falhas. Permanecem os avisos preexistentes de `vite-tsconfig-paths` e `HTMLCanvasElement.getContext()` no jsdom.

### Para o Claude / solicitações

- Reexecutar E2E e revisão visual em ambiente com permissão para abrir a porta, incluindo iniciar/concluir em sequência e atualização automática com diálogo aberto. Os arquivos de `e2e/` permanecem sob responsabilidade do Claude.
- Alterações disponíveis na mesma worktree e branch `feature/codex-T-0074-agenda-nova`, sobre o checkpoint da Rodada 2, sem commits.
