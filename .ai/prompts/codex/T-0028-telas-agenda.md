# T-0028 — Telas da agenda (M07a)

## Contexto

A agenda marca dia e hora para a pessoa tomar a vacina **na unidade** (ADR-0018 e ADR-0019, contratos 0.13.0; `.ai/architecture/M07-agendamentos.md`, seções 2 e 3). Decisões do proprietário (23/11/2026):
- **grade por unidade** com vagas por horário, sem agenda por profissional;
- **agendar sem ter vendido:** cada dose é um direito já vendido na unidade **ou** uma vacina a vender na chegada;
- **reserva de estoque** quando faltam 7 dias ou menos, no lote que vale na data;
- **confirmação automática pelo WhatsApp oficial** na véspera (8h às 20h). Hoje o envio é **simulado**: nada sai de verdade;
- **falta** devolve a dose a pendente, sem multa;
- **Recepção e Gerente agendam**; o Aplicador vê a lista do dia; só o Gerente cuida da grade.

O atendimento em domicílio é de outra parte (M07b, T-0029): **não** faça nada de domicílio agora.

**Fachada `features/appointments/data.ts`** (do Claude; importe, não edite). `createAppointmentsData(session)` devolve:

| Operação | Rota | Permissão |
|---|---|---|
| `schedule(unitId)` | `GET /appointment-schedules/:unitId` | `appointments.read`. Sem grade: `configured: false`, `version: 0` |
| `updateSchedule(unitId, input)` | `PUT` | `appointments.settings`. A grade inteira; `version` 0 cria; depois, a versão atual |
| `exceptions(unitId, { from, to })` | `GET …/exceptions` | `appointments.read`; até 366 dias |
| `createException(unitId, input)` | `POST …/exceptions` | `appointments.settings`; uma por data; devolve `affectedAppointments` |
| `removeException(unitId, id)` | `DELETE …/exceptions/:id` | `appointments.settings` |
| `availability({ unitId, date, vaccineId? })` | `GET /appointments/availability` | `appointments.read`. Horários do dia (`startsAt`, `time`, `capacity`, `booked`, `available`, `bookable`), `closedReason` e, com a vacina, `stock.validDoses` |
| `list({ unitId, from, to, status? })` | `GET /appointments` | `appointments.read`; até 31 dias, nos dias da unidade |
| `get(id)` | `GET /appointments/:id` | `appointments.read`; com `messages` e `contacts` |
| `create(input)` | `POST /appointments` | `appointments.manage`; devolve `warnings` |
| `reschedule(id, { version, startsAt, overbookReason? })` | `POST …/reschedule` | `appointments.manage`; devolve o **novo** agendamento |
| `cancel(id, { version, reason })` | `POST …/cancel` | `appointments.manage` |
| `checkIn(id, { version })` | `POST …/check-in` | `appointments.manage`; só no dia do horário |
| `noShow(id, { version })` | `POST …/no-show` | `appointments.manage`; só depois do horário |
| `followUp({ unitId, reason? })` | `GET /appointments/follow-up` | `appointments.read`; hoje a 7 dias |
| `registerContact(id, { channel, outcome })` | `POST …/contacts` | `appointments.manage` |

**Contratos** (importe de `@sl/contracts`, somente leitura):
- `Appointment`, `AppointmentDetail`, `AppointmentItem`, `UnitSchedule`, `ScheduleException`, `AppointmentAvailability`, `AppointmentFollowUpItem`, `AppointmentContact`, `AppointmentMessage`;
- rótulos: `APPOINTMENT_STATUS_LABELS`, `APPOINTMENT_OVERBOOK_REASON_LABELS`, `APPOINTMENT_CANCEL_REASON_LABELS`, `APPOINTMENT_RESERVATION_STATE_LABELS`, `APPOINTMENT_FOLLOW_UP_REASON_LABELS`, `APPOINTMENT_CONTACT_OUTCOME_LABELS`, `OUTBOUND_MESSAGE_TEMPLATE_LABELS`, `OUTBOUND_MESSAGE_STATUS_LABELS`, `MESSAGE_REPLY_LABELS`, `MESSAGING_MODE_LABELS`, `WEEKDAY_LABELS`, `SCHEDULE_EXCEPTION_KIND_LABELS`, `AVAILABILITY_CLOSED_REASON_LABELS`, `CONSENT_CHANNEL_LABELS`;
- funções puras: `instantOf(date, time, timezone)`, `localDateTimeOf(instant, timezone)`, `addDays`, `weekdayOf`, `slotTimesOf`, `openingHoursErrors`, `SCHEDULE_SLOT_MINUTES`.

**Horários:** o dia e a hora são **sempre os da unidade** (`timezone` vem na grade, na disponibilidade e na lista). Para mandar um horário, use o `startsAt` que a disponibilidade devolve (ou `instantOf`). Nunca use o fuso do navegador.

**Problemas** (mostre a mensagem do catálogo; os de campo vão para o campo):

| Problema | Quando |
|---|---|
| `appointment.schedule_not_configured` | a unidade ainda não tem grade |
| `appointment.slot_unavailable` | horário fora da grade, no passado ou fora da antecedência |
| `appointment.slot_full` | sem vaga: ofereça o **encaixe**, com o motivo (lista fechada) |
| `appointment.entitlement_unavailable` | a dose já está em outro agendamento, foi aplicada, é de outra pessoa ou unidade |
| `appointment.patient_unavailable` | a pessoa não está ativa |
| `appointment.invalid_transition` | a situação não permite (o `detail` explica: "a chegada é no dia do horário", "a falta só depois do horário") |
| `resource.version_conflict` | alguém mudou antes: recarregue |

**Regras gerais:**
- escopo `.ai/scope/T-0028.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro, datas `dd/mm/aaaa` e horas `HH:MM`;
- acessibilidade como nas telas anteriores (teclado, foco visível, contraste, `aria-live` nos avisos);
- tablet de 768 px sem rolagem horizontal da página;
- toda `page.tsx` do grupo `(app)` segue `apps/web/AGENTS.md` (`requireSession` e `SessionSync`);
- esconder um botão é UX: a autorização real é da API.

**Relatório:** `.ai/handoffs/T-0028-codex.md`.

## 1. Agenda (`/agendamentos`)

- Troque a página provisória. Título "Agenda", da **unidade ativa**.
- **Duas visões:** **Dia** (padrão: hoje) e **Semana** (segunda a domingo), com "anterior", "hoje" e "próximo". Lê `list({ unitId, from, to })`.
- **Cada horário:** hora, pessoa (nome e idade; "menor" quando for), as doses (vacina; "a vender" quando `toSell`; o selo da reserva por `reservationState`), a situação (selo com `APPOINTMENT_STATUS_LABELS`), "encaixe" quando `overbookReason` e a confirmação (por onde).
- **Ações por linha**, só com `appointments.manage` e nas situações que a API aceita:
  - **Registrar chegada** (agendado ou confirmado, no dia);
  - **Registrar falta** (agendado ou confirmado, depois do horário);
  - **Remarcar** (abre o seletor de horário da seção 2 e mostra o novo horário ao terminar);
  - **Cancelar** (diálogo com o motivo: a pedido da pessoa, a pedido da unidade ou outro).
- **O Aplicador** (só `appointments.read`) vê a lista do dia, sem as ações. As pessoas que **chegaram** ficam em destaque, com o link "Aplicar" para a tela de aplicação (`/aplicacoes`), passando o direito da dose (`entitlementId`) como a fila da sala de vacina já faz.
- **Atalhos:** "Novo agendamento", "Pendências" (com a contagem) e, para quem tem `appointments.settings`, "Grade da unidade".
- **Sem grade:** um estado vazio "A unidade ainda não tem grade de agendamento", com o link para a grade (só para quem pode configurar).

## 2. Novo agendamento (`/agendamentos/novo`)

Passos numa página só (ou num assistente), com **Voltar** e o resumo no fim:
1. **Pessoa:** busca pelo `patients.search` (a mesma da venda). Só pessoa ativa.
2. **Doses:**
   - as **doses compradas** da pessoa na unidade: `sales.entitlements({ unitId, personId, status: "pending" })`;
   - **vacinas a vender na chegada:** escolha pela tabela de preços da unidade (`sales.currentPrices`), com o preço à mostra;
   - até 10 doses. Mostre a **sugestão de data** de cada linha pelo cartão de vacinas (`applications.record(personId)`, o `dueFrom` da linha), quando a pessoa puder ver (`applications.read`). Sem a permissão, sem a sugestão.
3. **Dia e hora:** um calendário (a partir de hoje, até a antecedência máxima da grade) e os horários de `availability({ unitId, date, vaccineId })`:
   - cada horário com as vagas ("2 de 3 livres"); sem vaga, desabilitado, com a opção **Encaixe** (motivo da lista `APPOINTMENT_OVERBOOK_REASON_LABELS`);
   - `bookable: false` desabilitado ("fora da antecedência");
   - dia fechado: a mensagem de `AVAILABILITY_CLOSED_REASON_LABELS` (e o motivo da exceção);
   - com uma vacina: "N doses que valem na data" (informativo; a reserva é a 7 dias).
4. **Confirmar:** `create`. Depois de criar, mostre os `warnings`:
   - `before_due_date`: "A data fica antes do intervalo mínimo desta vacina (a partir de dd/mm/aaaa). Quem decide é o profissional na triagem." (não bloqueia);
   - `overbooked`: "Encaixe acima das vagas";
   - e a reserva de cada dose ("Dose reservada no lote L…", "A reserva é feita a 7 dias da data", "Sem estoque para reservar").

## 3. Detalhe do agendamento (`/agendamentos/[id]`)

- **Cabeçalho:** pessoa, unidade, dia e hora, situação, encaixe, "remarcado de" e "remarcado para" (links), confirmação, chegada, falta, cancelamento (quem, quando e motivo).
- **Doses:** vacina, "a vender", situação da dose (em aberto, aplicada, liberada, com o motivo) e a reserva (lote e validade).
- **Venda na chegada:** com a pessoa "chegou" e dose "a vender", o botão **Vender as doses** (só com `sales.write`): cria a venda pelo `sales.create` com as vacinas a vender (beneficiária a pessoa; pagador a pessoa adulta ou o responsável do menor, escolhido no diálogo; `intent: "immediate"`) e leva para a venda (`/vendas/[id]`), onde a recepção confirma e recebe como sempre. **Ao confirmar a venda, a dose entra sozinha no agendamento** (a tela da agenda mostra o direito depois de atualizar).
- **Mensagens:** modelo (`OUTBOUND_MESSAGE_TEMPLATE_LABELS`), situação, tentativas, a resposta (`MESSAGE_REPLY_LABELS`) e o erro. Mensagem `simulated: true` leva o selo **Simulação — nada foi enviado**.
- **Contatos:** quem atendeu, canal, resultado, quem registrou e quando.
- **Ações:** as mesmas da agenda.

## 4. Pendências da recepção (`/agendamentos/pendencias`)

- `followUp({ unitId, reason? })`. No topo, o modo do canal (`MESSAGING_MODE_LABELS[messaging]`); no modo simulado, o aviso "Envio simulado: nenhuma mensagem sai de verdade".
- **Filtro** pelos motivos (`APPOINTMENT_FOLLOW_UP_REASON_LABELS`), com a contagem de cada um.
- **Cada item:** dia e hora, pessoa, os motivos (selos), **quem atende** (a pessoa ou o responsável legal, com os telefones e "WhatsApp"; "Não quer mais mensagens" quando `whatsappOptedOut`), a última mensagem e o último contato.
- **Ações** (`appointments.manage`):
  - **Registrar contato:** diálogo com o canal (ligação, WhatsApp, SMS, e-mail) e o resultado (`APPOINTMENT_CONTACT_OUTCOME_LABELS`), **sem campo de texto**. "Confirmou" confirma; "Cancelou" cancela; "Não quer mais mensagens" registra a oposição. Atualize a lista depois;
  - **Remarcar** e **Cancelar**, como na agenda.
- Lista vazia: "Nada a resolver de hoje a 7 dias".

## 5. Grade da unidade (`/agendamentos/grade`)

- Só para quem tem `appointments.settings` na unidade ativa (os outros: sem acesso, com a mensagem da tela).
- **Formulário:** intervalo (`SCHEDULE_SLOT_MINUTES`), vagas por horário (1 a 50), antecedência mínima (minutos) e máxima (dias), e os períodos de cada dia da semana (`WEEKDAY_LABELS`; até 4 por dia; adicionar e remover). Valide com `openingHoursErrors` antes de enviar e mostre os erros da API em cada campo. `version` 0 cria; `resource.version_conflict` recarrega.
- **Prévia** dos horários de um dia da semana (`slotTimesOf`).
- **Exceções:** lista dos próximos 12 meses (`exceptions`), **Nova exceção** (data, fechado ou horário especial, motivo) e **Remover**. Depois de criar, se `affectedAppointments > 0`: "N agendamentos ativos ficaram fora do horário: eles estão nas pendências".

## 6. Painel e aplicação

- **Painel (`features/dashboard`):** os cartões "Agendamentos de hoje" e "Próximos agendamentos" passam a ler `list` da unidade ativa (hoje; e de amanhã a 7 dias), para quem tem `appointments.read`. Sem a permissão, os cartões não aparecem. Tire os dados fictícios deles.
- **Aplicação (`features/applications/flow.tsx`):** na escolha do lote, o lote com `reserved: true` vem primeiro (a API já ordena) e leva o selo **Reservado para esta dose**. Escolher outro lote continua pedindo o motivo, como hoje.

## 7. Navegação, auditoria e mock

- **`config/navigation.ts`:** o item "Agendamentos" leva à agenda; "Novo agendamento" passa a exigir `appointments.manage`; se o menu tiver subitens, "Pendências" e "Grade da unidade" (este com `appointments.settings`).
- **`features/admin/audit-changes.ts`:** rótulos dos campos de `appointment.*` (os nomes estão em `.ai/architecture/M07-agendamentos.md`, seção 3.9). Os rótulos das ações vêm de `AUDIT_ACTION_LABELS`.
- **`mocks/appointments/data.ts`:** `createAppointmentsMock(session)` que implementa `AppointmentsData` com as mesmas regras da API (grade e exceções, horários e vagas, encaixe, uma dose em um agendamento ativo, transições, chegada só no dia, falta só depois do horário, pendências) e uma função de teste que "processa a fila" (marca a confirmação como enviada, simulada).
- **Nos testes**, troque a fachada no próprio arquivo, como as aplicações fazem: `vi.mock("@/features/appointments/data", …)`.

## 8. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Testes de componente** (em `apps/web/tests/appointments/**` e nos outros diretórios do escopo):
- agenda do dia e da semana, com as ações só para quem tem `appointments.manage` e o Aplicador sem ações;
- novo agendamento com dose comprada e com vacina a vender, horário sem vaga com encaixe, dia fechado e os avisos depois de criar;
- remarcar (mostra o novo horário) e cancelar com o motivo;
- chegada e falta, com o `detail` do `appointment.invalid_transition`;
- detalhe com as mensagens (selo de simulação), os contatos e "Vender as doses";
- pendências com o filtro por motivo, o contato sem texto livre e a oposição;
- grade com períodos inválidos recusados, a prévia, a exceção e o aviso dos horários afetados;
- os cartões do painel e o selo do lote reservado na aplicação.

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 9. Critérios de aceite

- A Recepção agenda, remarca, cancela, registra a chegada, a falta e o contato; o Aplicador vê a lista do dia; o Gerente cuida da grade.
- Os horários aparecem e saem sempre no fuso da unidade.
- A venda na chegada sai pela venda do M05.
- Nenhum texto livre no contato; nenhum dado de saúde fora das telas da agenda.
- Telas acessíveis, utilizáveis em 768 px e em português.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
