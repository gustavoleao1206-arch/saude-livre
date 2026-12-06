# ADR-0041 — Faltas e ocupação à vista (melhoria A5)

- **Situação:** aceita (06/12/2026).
- **Origem:** a melhoria A5 da análise do eAgenda (`docs/analises/eagenda-agendamento.md`, seção 6).
- **Escolha do proprietário (06/12/2026):** na pergunta E2 ("Quais melhorias sem custo entram, e em que ordem?"),
  **"A5 e A2 (Recomendado)"**. A A5 vem primeiro; a A2 (agendar o esquema inteiro) tem decisão própria.

## Contexto

A agenda do M07a já marca a falta (AG5: a dose volta a pendente, sem multa nem bloqueio), e o REL-05 já tem a taxa de
falta. Faltavam três coisas que o eAgenda mostra e que reduzem a dose esquecida:
- ver, ao agendar, se a pessoa costuma faltar;
- transformar a falta num contato da recepção, em vez de deixá-la só no histórico;
- medir a ocupação da grade e a confirmação, para a gerência ajustar as vagas.

A falta entra na lista no dia seguinte, como a análise propôs ("Faltou ontem: remarcar").

## Decisão

1. **As faltas da pessoa (`GET /appointments/attendance`, `appointments.manage`).**
   - Conta as faltas e as presenças (chegou ou atendido) dos últimos 12 meses (365 dias até hoje), **em toda a rede**:
     o cadastro é da rede, e a falta numa unidade importa para a outra.
   - Devolve só números e o dia da última falta. Nenhum horário, unidade ou vacina.
   - A leitura é auditada (`appointment.attendance_viewed`) **sem a contagem** no registro, como a das próximas doses.
   - A tela de agendar mostra o texto de `attendanceNote` ("Faltou N vezes nos últimos 12 meses"). Não bloqueia nem muda
     nada (AG5), e o número não vai para mensagem, calendário nem URL.
2. **"Faltou: remarcar" na lista de pendências (motivo `no_show`).**
   - A falta entra do dia seguinte até 7 dias depois do horário (`APPOINTMENT_NO_SHOW_FOLLOW_UP_DAYS`).
   - **Sai sozinha** quando a pessoa tem outro horário **depois** do que faltou, em qualquer unidade, que não foi
     cancelado nem remarcado. Se esse também virar falta, é ele que entra.
   - **Sai também pelo contato da recepção** registrado depois da falta com um resultado que encerra:
     `NO_SHOW_RESOLVING_OUTCOMES`. "Não atendeu" mantém a falta na lista, para tentar de novo.
   - Todo item da lista traz as faltas da pessoa (`attendance`), para a recepção priorizar.
3. **O contato sobre a falta, sem migração.**
   - `POST /appointments/:id/contacts` passa a aceitar o horário `no_show`, só com `NO_SHOW_CONTACT_OUTCOMES`: não
     atendeu, "cancelou", contato errado e não quer mais mensagens. "Confirmou" responde
     `appointment.invalid_transition`.
   - Na falta, o código `cancelled` quer dizer **"Não quer remarcar"** e não muda o horário. O rótulo vem de
     `contactOutcomeLabel(outcome, status)`.
   - **Por quê:** a restrição `appointment_contacts_outcome_check` só aceita os cinco códigos de hoje. Um código novo
     pediria uma migração, e migração no ar pede o backup do proprietário antes. O sentido é o mesmo (a pessoa não quer
     o horário), e o rótulo depende do horário.
4. **A ocupação da grade e a taxa de confirmação.**
   - **Vagas oferecidas** = os horários do dia pela grade e pela exceção da data × as vagas por horário
     (`dayCapacity`).
   - **Vagas usadas** = os horários que ocupam vaga: todos menos cancelado e remarcado. Com encaixe, a ocupação pode
     passar de 100%.
   - **Confirmados** = das vagas usadas, os que têm `confirmed_at` (WhatsApp, telefone, balcão).
   - **Ocupação** = usadas ÷ oferecidas; **taxa de confirmação** = confirmados ÷ usadas. Em %, com uma casa.
   - **A capacidade usa a grade e as exceções de hoje**, também nos dias passados, porque a grade não guarda histórico.
     O REL-05 avisa isso na descrição.
   - **Onde aparece:**
     - `GET /appointments/occupancy` (`appointments.read`, até 31 dias) alimenta o cartão do painel;
     - o REL-05 ganha cinco colunas: Confirmados, Taxa de confirmação, Vagas oferecidas, Vagas usadas e Ocupação da
       grade. O dia, a semana, o mês ou a unidade sem horário mas com vagas oferecidas também aparecem, com a ocupação
       zero.
5. **A origem do agendamento fica para depois.** A coluna `appointments.origin` existe, mas só aceita `reception`
   (todos os horários de hoje são do balcão). A divisão por origem entra no REL-05 junto com o agendamento pelo próprio
   paciente (C1), quando houver mais de uma.

## Consequências

- Nenhuma migração, nenhum serviço pago, nenhuma dependência nova.
- **Contratos 0.46.0:**
  - `AppointmentAttendance`, `AppointmentPatientAttendance` e `AppointmentOccupancy`;
  - o motivo `no_show`, os campos `attendance` e `noShowFrom` da lista de pendências;
  - `NO_SHOW_CONTACT_OUTCOMES`, `attendanceNote`, `dayCapacity` e `ratePercent`;
  - a ação de auditoria `appointment.attendance_viewed`;
  - as cinco colunas do REL-05.
- As telas vêm na T-0071 (Codex).
- **LGPD:** só contagens; a leitura por pessoa fica auditada; nada em URL além do `patientId` que a tela de agendar
  já usa.
