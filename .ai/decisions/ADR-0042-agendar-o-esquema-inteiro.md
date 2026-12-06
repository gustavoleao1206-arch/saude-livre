# ADR-0042 — Agendar o esquema inteiro (melhoria A2)

- **Situação:** aceita (06/12/2026).
- **Origem:** a melhoria A2 da análise do eAgenda (`docs/analises/eagenda-agendamento.md`, seção 6).
- **Escolha do proprietário (06/12/2026):** na pergunta E2 ("Quais melhorias sem custo entram, e em que ordem?"),
  **"A5 e A2 (Recomendado)"**. A A5 veio primeiro (ADR-0041); esta é a A2.

## Contexto

A tela de agendar já mostra as próximas doses da pessoa (0.40.0), mas marca **uma dose por vez**. As 2ª e 3ª doses de
um esquema (HPV, meningo B, a gripe da criança na 1ª vez) e as doses seguintes de um pacote são as que mais se perdem:
a pessoa sai sem o próximo horário e não volta. O eAgenda só repete o horário toda semana (ou a cada N semanas), o que
não serve para vacina, em que os intervalos dependem da dose e da idade.

## Decisão

1. **A proposta (`GET /appointments/:id/series`, `appointments.manage`).**
   - Parte de um agendamento aberto (marcado, confirmado ou com a chegada registrada). Fora disso,
     `appointment.invalid_transition`. A unidade sem grade responde `appointment.schedule_not_configured`.
   - Para cada dose em aberto do agendamento, propõe **até 4 doses seguintes** (`APPOINTMENT_SERIES_MAX_DOSES`).
   - **A data mínima vem da situação vacinal** (`seriesNextDose`, as mesmas regras SBIm do cartão, ADR-0014):
     - conta as doses tomadas (aplicadas e externas) e as **já agendadas** da pessoa (as doses em aberto dos horários
       ativos, em qualquer unidade), na data do horário;
     - só os passos do esquema contam. A repetição (`every`: a gripe anual, o reforço de 10 em 10 anos) **não entra**,
       porque não é o "esquema inteiro" e prenderia vaga por anos;
     - a dose seguinte conta da última da linha do cartão, tomada ou agendada. A dose que já tem horário não volta, e a
       proposta segue depois dela.
   - **Sem a situação vacinal** (sem a data de nascimento, `unavailable: 'no_birth_date'`, ou vacina sem linha do
     cartão), só a **dose de pacote** segue, pelo intervalo sugerido do item do pacote (`intervalDays`), enquanto houver
     dose pendente do mesmo item da venda (`basis: 'package'`).
   - **O horário:** o primeiro dia aberto da grade com vaga, a partir de `max(dueFrom, última + 1 dia)`, até o limite
     da agenda (`maxAdvanceDays`). No dia, prefere o horário em que outra dose da proposta já caiu (vão juntas no mesmo
     agendamento, até 10 doses) e depois o mais perto do horário de origem (o mais cedo no empate). Sem vaga no prazo:
     `no_slot`; depois do prazo: `beyond_horizon`, sem o dia e a hora (a recepção marca mais tarde).
   - **Quem paga:** a dose pendente da pessoa da mesma vacina que vale na unidade e na data (a do mesmo item da venda
     primeiro, pela ordem das doses). Sem ela, a vacina fica **a vender na chegada** (AG2), como no agendamento comum.
   - A leitura é auditada (`appointment.series_plan_viewed`), **sem as datas nem as vacinas** no registro, como as
     próximas doses e as faltas.
2. **A marcação em lote (`POST /appointments/:id/series`, `appointments.manage`, `Idempotency-Key`, 201).**
   - O corpo é `{ appointments: [{ startsAt, items, overbookReason? }] }`, de 1 a 8 agendamentos
     (`APPOINTMENT_SERIES_MAX_APPOINTMENTS`), sem horário nem dose repetidos. `seriesEntries(plan.items)` monta o
     corpo a partir da proposta (junta as doses do mesmo horário e deixa de fora as sem horário).
   - **Uma transação**: cada agendamento passa pelo **mesmo caminho do agendamento comum** (grade, vaga, encaixe com
     motivo, dose pendente, reserva a 7 dias, avisos). Qualquer recusa desfaz o lote inteiro, e o erro aponta o
     agendamento: `appointments.N.startsAt`, `appointments.N.items.M.entitlementId`.
   - Cada horário tem de ser **depois** do agendamento de origem.
   - A auditoria de cada horário (`appointment.created`) ganha `seriesOf` (o id do agendamento de origem).
   - A proposta é **só uma sugestão**: a recepção pode mudar o dia e a hora de cada dose antes de marcar, e o que vale
     são as regras do agendamento comum.
3. **A reserva não muda.** O lote é reservado a 7 dias de cada data, como hoje, então marcar cedo não prende estoque.
4. **O responsável técnico** continua a validar as regras do calendário (`VACCINATION_SCHEDULE_RULES`, ADR-0014). A A2
   não cria intervalo novo: usa os mesmos do cartão e os dos pacotes já cadastrados.

## Consequências

- Nenhuma migração, nenhum serviço pago, nenhuma dependência nova.
- **Contratos 0.47.0:**
  - `seriesNextDose` (a dose seguinte do esquema pela última dose da linha, sem a repetição);
  - `AppointmentSeriesDose`, `AppointmentSeriesPlan`, `AppointmentSeriesEntry`, `AppointmentSeriesCreateRequest`,
    `AppointmentSeriesCreated`;
  - `APPOINTMENT_SERIES_BASES`, `APPOINTMENT_SERIES_STATES` (com os rótulos), `APPOINTMENT_SERIES_MAX_DOSES` (4),
    `APPOINTMENT_SERIES_MAX_APPOINTMENTS` (8) e `seriesEntries`;
  - a ação de auditoria `appointment.series_plan_viewed`.
- As telas vêm na T-0072 (Codex): a seção "Próximas doses do esquema" no resultado do agendamento e no detalhe.
- **LGPD:** nada novo sai do sistema. As datas propostas não vão para URL, mensagem nem log; a leitura por pessoa fica
  auditada.
