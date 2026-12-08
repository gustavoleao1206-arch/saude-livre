# T-0074 — A tela nova da agenda (M07c, fase 1)

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` e `apps/web/AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0074.json`.
- **O contrato é o 0.49.0** (`packages/contracts/src/appointments.ts`, seção "M07c: agenda, fila e encaixe", e
  `packages/contracts/src/holidays.ts`). A API, a fachada (`features/appointments/data.ts`), o mock
  (`src/mocks/appointments/data.ts`) e a API fictícia dos E2E já estão prontos. Você faz as telas e os testes delas.
- Leia o ADR-0044 (`.ai/decisions/ADR-0044-agenda-automatica-encaixe-e-fila.md`): é a regra de tudo abaixo.

## 1. O pedido

O proprietário pediu em 08/12/2026 a reformulação completa da agenda. A frase que guia a tarefa: "A agenda deverá
funcionar desde o primeiro acesso, sem configurações manuais desnecessárias."
- **Sem cadastro de grade.** Toda unidade sem horário próprio usa o horário padrão da rede (`C.NETWORK_DEFAULT_SCHEDULE`):
  - segunda a sexta, 08h às 18h: 20 horários de 30 min;
  - sábado, 08h às 12h: 8 horários;
  - 1 vaga por horário; fuso da unidade (`America/Maceio` em Maceió).
- **Domingo e feriados fecham sempre** (nacionais, de Alagoas e de Maceió, com a lei de origem). A API devolve o motivo
  e o feriado de cada dia; a tela só mostra.
- **Nunca mostre "A unidade ainda não tem grade de agendamento"** nem peça para cadastrar grade. `configured: false`
  agora quer dizer "vale o horário padrão da rede".
- Calendário como protagonista, **no estilo do Google Agenda**: limpo, grade de horários com a hora à esquerda, hoje em
  destaque, linha da hora atual, cartões coloridos pela situação.

## 2. O que a fachada já dá (`useAppointments()` → `{ api, unitId, session }`)

| Método | Devolve | Observação |
|---|---|---|
| `api.agenda({ from, to, unitId? })` | `C.Agenda` | Até 42 dias (`C.AGENDA_MAX_DAYS`). `days[].slots` só vem com até 7 dias (`C.AGENDA_SLOT_DETAIL_MAX_DAYS`); no mês, `null`. Sem `unitId`, todas as unidades em que a pessoa vê a agenda. |
| `api.queue({ unitId })` | `C.AppointmentQueue` | A fila de hoje: `expected` (ainda não chegaram), `waiting` (na ordem, com `position`, `waitMinutes`, `estimatedStartAt`), `inService`, `done` e `summary`. |
| `api.nextAvailable({ unitId, after? })` | `C.AppointmentNextAvailable` | `first`, `sameDay` (até 4), `nextDay`, `otherUnits`, `openNow`, `searchedUntil`. |
| `api.fitIn({ unitId, patientId, mode, items, reason? })` | `C.AppointmentDetail` (201) | `mode`: `slot`, `extra` (com `reason`) ou `walk_in`. Nasce "chegou". |
| `api.startService(id, { version })` | `C.AppointmentDetail` | De "chegou" para "em atendimento". |
| `api.complete(id, { version })` | `C.AppointmentDetail` | Conclui (de "chegou" ou "em atendimento"); a dose não aplicada volta a pendente. |
| `api.leave(id, { version })` | `C.AppointmentDetail` | Saiu antes do atendimento (só de "chegou"). |
| `api.resetSchedule(unitId, { version })` | `C.UnitSchedule` | Apaga a grade própria e volta ao padrão da rede. |

As de antes continuam: `schedule`, `updateSchedule`, `exceptions`, `createException`, `removeException`,
`availability`, `list`, `get`, `create`, `reschedule`, `cancel`, `checkIn`, `noShow`, `followUp`, `registerContact`,
`occupancy`, `attendance`, `nextDoses`, `seriesPlan`, `createSeries`.

**Os tipos que você usa:**
- `C.AgendaUnit`: `scheduleSource` (`network` ou `unit`, com `C.AGENDA_SCHEDULE_SOURCE_LABELS`), `slotMinutes`,
  `capacityPerSlot`, `city`, `uf`, `code`.
- `C.AgendaDay`: `closedReason` (`null` aberto; `sunday`, `holiday`, `exception`, `closed_weekday`; rótulos em
  `C.AVAILABILITY_CLOSED_REASON_LABELS`), `holiday` (`{ name, scope, source, date }`, `C.HOLIDAY_SCOPE_LABELS`),
  `exceptionReason`, `capacity`, `occupied`, `available`, `slots`.
- `C.AgendaEntry`: o cartão. `kind` (`C.APPOINTMENT_KIND_LABELS`), `slotted`, `status` (`C.APPOINTMENT_STATUS_LABELS`;
  na fila, `C.APPOINTMENT_QUEUE_STATUS_LABELS`: "Aguardando atendimento"), `patient { id, name, age, isMinor }`,
  `vaccines` (nomes), `arrivedAt`, `serviceStartedAt`, `professional`, `finishedAt`, `overbookReason`, `version`.
  **Não tem CPF nem telefone, e não pode ter.**
- `C.agendaSummaryOf(entries, days, date, now)` → `C.AgendaSummary` (os indicadores do dia).
- `C.holidaysOf(ano, { uf, city })` e `C.HOLIDAYS_REVIEWED_ON`: a lista de feriados do ano para a engrenagem.
- `C.AGENDA_REFRESH_SECONDS` (20), `C.APPOINTMENT_FIT_IN_MODE_LABELS`, `C.APPOINTMENT_OVERBOOK_REASON_LABELS`.

**Erros novos** (`ProblemError.code`; mostre `problem.detail` quando vier):
- `appointment.unit_closed`: a unidade está fechada agora (domingo, feriado, fora do horário);
- `appointment.no_free_slot_today`: sem horário livre hoje (ofereça o extraordinário, se a pessoa puder, e a demanda
  espontânea);
- `appointment.patient_conflict`: a pessoa já está na agenda de hoje ou no mesmo horário;
- `appointment.slot_full`: **agora o agendamento e a remarcação nunca passam da vaga**. Não existe mais "Encaixe acima
  das vagas" no agendamento: mostre o erro e o "Próximo horário disponível".

## 3. A tela da agenda (`/agendamentos`, substitui `AgendaPage` de `features/appointments/list.tsx`)

Organize em `features/appointments/agenda/` (componentes pequenos, um por arquivo). `app/(app)/agendamentos/page.tsx`
continua um Server Component com `requireSession()` e `<SessionSync />` (regra de `apps/web/AGENTS.md`).

### 3.1 Barra do topo
- Título "Agenda"; o seletor de unidade:
  - as unidades da sessão em que a pessoa vê a agenda (na ativa, `session.permissions`; nas outras,
    `unit.permissions ?? session.networkPermissions`; é só UX, a API confere);
  - "Todas as unidades" quando houver mais de uma (visão consolidada, `agenda` sem `unitId`).
- Navegação: "Hoje", anterior e próximo (pelo período da visão) e a data (o `DatePicker` de `components/ui`).
- A troca de visão: **Dia, Semana, Mês, Lista e Fila** (`ToggleGroup` ou `Tabs`).
- Os botões: "Próximo horário disponível", "+ Novo agendamento" e "+ Encaixe" (com `appointments.manage`) e a
  engrenagem "Configurações da agenda" (com `appointments.settings`, leva a `/agendamentos/grade`).
- "Atualizado às HH:MM:SS" e um botão "Atualizar".

### 3.2 Indicadores do dia (cartões)
`C.agendaSummaryOf` do dia escolhido (da unidade escolhida, ou de todas). Cartões: Agendados, Confirmados, Aguardando
confirmação, Aguardando atendimento, Em atendimento, Concluídos, Faltas, Cancelados, Encaixes, Demanda espontânea,
Vagas livres, Ocupação (% ou "—" no dia fechado) e Espera média ("N min" ou "—").
- Clicar num cartão filtra a lista e o calendário por aquela situação ou tipo (de novo, tira o filtro); o filtro ativo
  aparece como etiqueta removível.
- Em 375 px os cartões rolam na horizontal dentro da faixa deles (a página não rola na lateral).

### 3.3 Painel lateral esquerdo (retrátil)
- Um minicalendário do mês: o dia escolhido, hoje e os dias fechados marcados (domingo e feriado, com o nome no
  `title`/`aria-label`).
- Os filtros (situação e tipo) e a legenda das cores.
- O feriado do dia escolhido, com a lei de origem.
- Em telas pequenas, vira um `Sheet`.

### 3.4 As visões (períodos)
- **Dia** (`from = to = data`): a grade de horários do dia (`days[].slots`), uma coluna por unidade na visão
  consolidada. Cada horário mostra os cartões e, quando há vaga e `bookable`, um espaço "Livre" que leva ao novo
  agendamento já com o horário (`/agendamentos/novo?startsAt=<ISO>`; só na unidade ativa). O encaixe extraordinário e
  a demanda espontânea (`slotted: false`) aparecem numa faixa "Fora da grade" no topo do dia.
- **Semana** (segunda a domingo da data, 7 dias): colunas por dia, a mesma grade; na visão consolidada, os cartões com
  o código da unidade e sem o espaço "Livre".
- **Mês** (a grade de 6 semanas que contém o mês, 42 dias, começando na segunda): cada dia com ocupadas/vagas, as vagas
  livres, o nome do feriado ou "Domingo"; clicar abre o dia.
- **Lista** (o dia, com a opção de ver a semana): uma tabela (hora, pessoa, idade, vacinas, tipo, situação, unidade e
  as ações). No celular, cartões empilhados.
- **Fila** (só uma unidade; na visão consolidada, peça para escolher a unidade): `api.queue`.
  - "Aguardando atendimento", na ordem (`position`): espera em minutos, "Previsão: HH:MM (estimativa)", atraso
    (`lateMinutes`), o tipo e as vacinas.
  - "Em atendimento": o profissional e a duração.
  - "Ainda não chegaram": os horários de hoje, com "Registrar chegada" (`checkIn`, `appointments.manage`).
  - "Concluídos e saídas".
  - O resumo (`summary`): aguardando, em atendimento, espera média e máxima, atraso da agenda.
  - Ações com `appointments.attend`: "Iniciar atendimento" (`startService`), "Concluir" (`complete`) e "Saiu sem
    atendimento" (`leave`, com confirmação). Sem a permissão, nada de botão.
  - **Espera e previsão são estimativas:** escreva isso na tela. Não há prioridade automática.

**O dia fechado** nunca some nem fica vazio sem explicação:
- domingo: "Domingo: unidade fechada";
- feriado: "Feriado: <nome> (<escopo>)", com a lei no detalhe;
- fechamento (`exception`): "Fechado: <motivo>";
- dia sem horário na grade própria (`closed_weekday`): "Fechado neste dia da semana".

### 3.5 Cartão e painel de ação (direita)
- O cartão: hora, nome, idade (e "menor"), vacinas, a etiqueta do tipo (Encaixe, Encaixe extraordinário, Demanda
  espontânea) e a situação **em texto e cor** (nunca só cor). Cores sugeridas: agendado azul, confirmado verde,
  aguardando âmbar, em atendimento roxo, concluído cinza, falta vermelho, cancelado riscado, saiu laranja.
- Clicar no cartão abre o painel de ação à direita (`Sheet` no celular): os dados do cartão, "Ver agendamento"
  (`/agendamentos/<id>`) e as ações que a situação e a permissão permitem (as de `AppointmentActions` e as da fila).
- Quem chegou não se cancela (a API recusa): ofereça "Saiu sem atendimento" ou "Concluir".

### 3.6 Arrastar e soltar para remarcar
- Nas visões Dia e Semana, o cartão agendado ou confirmado, da unidade ativa e com `appointments.manage`, pode ser
  arrastado para um horário livre (`bookable` e com vaga). Ao soltar: confirmação "Remarcar <nome> para dd/mm às
  HH:MM?" e `api.reschedule(id, { version, startsAt })`.
- Use HTML5 drag and drop (nada de biblioteca nova). **Alternativa sem arrastar** (teclado e toque): "Remarcar" no
  painel de ação, com o `SlotPicker`.
- Erro (`slot_full`, `slot_unavailable`, `version_conflict`): a mensagem e a agenda recarregada.

### 3.7 "+ Encaixe" (diálogo)
- A pessoa (a mesma busca do novo agendamento) e as doses (a mesma escolha do novo agendamento: dose já vendida ou
  vacina a vender). Extraia componentes compartilhados de `new.tsx` em vez de copiar.
- O modo (`RadioGroup`, com `C.APPOINTMENT_FIT_IN_MODE_LABELS` e uma linha de explicação cada):
  - **Encaixe no próximo horário livre** (`slot`): mostre qual será, se souber (`nextAvailable` com `first` de hoje);
  - **Encaixe extraordinário** (`extra`): só com `appointments.fit_in_extra`; pede o motivo
    (`C.APPOINTMENT_OVERBOOK_REASON_LABELS`). Sem a permissão, a opção aparece desabilitada com "Precisa do Gerente";
  - **Demanda espontânea** (`walk_in`): direto na fila, sem horário.
- Erros: `unit_closed` e `patient_conflict` com o `detail`; `no_free_slot_today` com os botões para trocar o modo.
- Deu certo: "<nome> entrou na fila" (`role="status"`), a agenda e a fila recarregadas.
- Só na unidade ativa e só com a unidade aberta agora (`nextAvailable.openNow`); fechada, o botão fica desabilitado
  com o motivo.

### 3.8 "Próximo horário disponível" (popover ou diálogo)
- O primeiro horário ("qua., 09/12 às 08:00 · 1 vaga") com "Agendar neste horário" (o novo agendamento com
  `startsAt`); os outros do mesmo dia; o do dia seguinte; o das outras unidades (só informação: "Para agendar lá,
  troque a unidade ativa"); e, com a unidade aberta agora, "A unidade está aberta: + Encaixe".
- Sem nenhum até `searchedUntil`: "Sem horário livre até dd/mm/aaaa".

### 3.9 Atualização e preferência
- Recarregue a agenda (e a fila, na visão Fila) a cada `C.AGENDA_REFRESH_SECONDS` segundos **só com a aba visível**
  (`document.visibilityState`), na volta à aba e depois de cada ação. Sem recarregar a página, sem piscar (mantenha os
  dados enquanto busca) e sem duas buscas ao mesmo tempo.
- Guarde **só a visão escolhida** em `localStorage` (chave `sl:agenda:view`). Nada de nome, data ou unidade em storage.
- No celular (largura < 768 px), a visão inicial é Dia quando não houver preferência.

## 4. As outras telas

- **Novo agendamento** (`new.tsx`, `slot-picker.tsx`):
  - aceite `?startsAt=<ISO>` (valide com `z.iso.datetime`): abre no dia e já escolhe o horário;
  - sem "Encaixe acima das vagas": horário lotado aparece "Lotado" e não se escolhe;
  - `slot_full` no envio: "Este horário acabou de ser ocupado" e as sugestões do próximo horário;
  - o dia fechado com o motivo (`availability.closedReason` e `availability.holiday`); tire o `NoSchedule`.
- **Esquema inteiro** (`series.tsx`): sem encaixe; a dose sem vaga fica "Sem vaga: escolha outro dia".
- **Detalhe** (`detail.tsx`, `actions.tsx`): o tipo, "Autorizado por" (`authorizedBy`), "Início do atendimento"
  (`serviceStarted`), "Saiu às" (`left`) e as ações da fila (com `appointments.attend`). Quem chegou não tem "Cancelar".
- **Configurações da agenda** (`/agendamentos/grade`, `schedule.tsx`):
  - no topo, "Horário padrão da rede" (seg–sex 08–18, sáb 08–12, 30 min, 1 vaga) ou "Horário próprio da unidade";
  - "Usar horário próprio" abre o editor de hoje (a grade própria é a exceção); com grade própria, "Voltar ao padrão da
    rede" (confirmação; `resetSchedule` com a versão);
  - os fechamentos e horários especiais (como hoje);
  - **os feriados do ano** da unidade (`C.holidaysOf(ano, { uf, city })` com a cidade e a UF da unidade da sessão):
    data, nome, escopo e lei; a nota "Conferidos em <`C.HOLIDAYS_REVIEWED_ON`>. Ponto facultativo não fecha: para
    fechar num dia, crie um fechamento."; e a troca de ano.
- **Painel inicial** (`features/dashboard/appointments.tsx`): sem "A unidade ainda não tem grade de agendamento"; com
  o padrão da rede, a ocupação normal.
- **`list.tsx`, `calendar/month-view.tsx`, `calendar/week-view.tsx`:** substitua ou reaproveite; apague o que ficar sem
  uso.

## 5. Permissões (a tela só esconde; a API confere)

| Permissão | O que libera |
|---|---|
| `appointments.read` | Ver a agenda, a fila e o próximo horário |
| `appointments.manage` | Novo agendamento, encaixe (`slot` e `walk_in`), remarcar, cancelar, chegada, falta |
| `appointments.fit_in_extra` | O encaixe extraordinário |
| `appointments.attend` | Iniciar, concluir e "saiu sem atendimento" |
| `appointments.settings` | A engrenagem |

Os perfis do mock (`getMockSession`): `gerente` tem todas; `recepcao` não tem `fit_in_extra` nem `settings`;
`aplicador` só `read` e `attend`; `caixa` nenhuma.

## 6. O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, `src/components/ui/**`, os
  contratos, `public/**` nem os E2E (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Não calcule vagas, feriados, ordem da fila nem previsão na tela: tudo vem da API, de `C.agendaSummaryOf` e de
  `C.holidaysOf`.
- Nenhuma dependência nova. Nenhum dado de pessoa em `console`, storage ou URL (o `startsAt` e o id do agendamento na
  URL podem).
- Não remova as verificações de segurança das páginas (`requireSession`, `SessionSync`, `method="post"` nos forms).

## 7. Testes (Vitest + Testing Library, em `tests/appointments/**`)

Use o mock (`createAppointmentsMock`, `makeAppointmentsStore`); veja `tests/appointments/mock-m07c.test.ts`, que mostra
cada regra. O relógio de `tests/appointments/screens.test.tsx` é 24/11/2026, 10:00 em Maceió (terça). O store do mock
nasce com uma grade própria (3 vagas, seg–sex); `db.schedules = []` põe o padrão da rede. Datas úteis: 29/11/2026 é
domingo; 20/11/2026 é feriado nacional; 08/12/2026 é feriado de Maceió (Nossa Senhora da Conceição).

**Corrija os 4 testes que falham na base** (`tests/appointments/screens.test.tsx`):
- "Recepção agenda vacina a vender com sugestão, encaixe, dia fechado e avisos" e "sem vaga, permite escolher encaixe
  com motivo e mostra o aviso do resultado": o "Encaixe acima das vagas" deixou de existir; teste o lotado e o
  `slot_full`;
- os dois de "A5 · faltas à vista": usam 20/11/2026, agora feriado; use outro dia útil.

**Testes novos** (no mínimo):
- as 5 visões com o mock; o domingo e o feriado explicados; o mês sem horários;
- os indicadores e o filtro pelo clique;
- a atualização: com `vi.useFakeTimers`, 20 s depois a agenda é buscada de novo; com a aba escondida, não;
- a visão guardada em `localStorage` e só ela;
- o encaixe nos três modos, a opção extraordinária desabilitada para a `recepcao` e os erros (`unit_closed`,
  `no_free_slot_today`, `patient_conflict`);
- a fila: a ordem, a previsão marcada como estimativa, iniciar/concluir/saiu com o `aplicador`, nada para o `caixa`;
- o próximo horário disponível e o "Agendar neste horário" com o `startsAt`;
- arrastar e soltar (`fireEvent.dragStart`/`drop`) e a alternativa pelo botão "Remarcar";
- a engrenagem: o padrão da rede, "Voltar ao padrão da rede" com confirmação, a lista de feriados com a lei;
- o painel inicial sem "não tem grade".

**Acessibilidade:** botões com nome único (a pessoa e a hora no `aria-label`); a situação em texto; foco visível;
diálogos com título; a grade de horários navegável pelo teclado; 375 px sem rolagem lateral da página.

## 8. Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0074-codex.md`. Inclua:
- o que mudou, arquivo por arquivo;
- as decisões de interface;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E, revisão visual e o que faltar na fachada ou no mock).
