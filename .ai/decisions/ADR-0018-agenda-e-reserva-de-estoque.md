# ADR-0018 — Agenda na unidade e reserva de estoque pelo razão, sem coluna nova

- **Status:** aceito (23/11/2026)
- **Contexto do pedido:** o proprietário aprovou a Fase A do M07 em 23/11/2026 (AG1 a AG7, `.ai/architecture/M07-agendamentos.md`, seção 4) e pediu a parte M07a: agenda na unidade, reserva de estoque e confirmação automática.
- **Documento:** `.ai/architecture/M07-agendamentos.md`, seção 3 (Fase B).
- **Contratos:** 0.13.0 (`appointments.ts`). O M09 passa para 0.14.0.

## Decisão

### 1. Grade por unidade, sem agenda nominal (AG1)

- Uma grade por unidade (`unit_schedule_settings`): intervalo, vagas por horário, antecedência mínima e máxima.
- Horários por dia da semana (`unit_opening_hours`), em minutos desde a meia-noite **no fuso da unidade**, trocados inteiros a cada gravação.
- Exceções por data (`unit_schedule_exceptions`): fechado ou horário especial. Os horários ativos que ficam fora vão para a lista de pendências; não são cancelados sozinhos.
- As funções puras de horário (`instantOf`, `localDateTimeOf`, `slotTimesOf`, `fefoPick`) ficam em `@sl/contracts`: a API e a tela usam as mesmas.

### 2. O agendamento e as doses (AG2)

- `appointments` guarda as marcas (confirmação, pedido de remarcação, chegada, atendimento, falta, cancelamento) com a guarda das transições no banco; termina sem dose em aberto.
- `appointment_items`: cada dose é um **direito já vendido na unidade** ou uma **vacina a vender na chegada** (direito `NULL`). A venda do M05, ao confirmar, liga o direito novo à dose "a vender" do agendamento em que a pessoa chegou hoje.
- **Uma dose em no máximo um agendamento ativo:** índice único parcial no item em aberto (regra 3).
- **Remarcar** cria outro agendamento ligado ao primeiro (`rescheduled_from_id`, único), que fica "remarcado".
- **Vaga:** contada sob uma trava consultiva do horário. Sem vaga, só com o motivo do encaixe, de uma lista fechada.

### 3. A reserva aponta o razão (AG3)

- A ADR-0010 previu `reserve` e `release` "sem migração do razão". **Isso se mantém:** nenhuma coluna nova em `stock_movements` e a mesma `stock_post`.
- `appointment_reservations` é a referência: aponta o movimento `reserve` e, no fim, o `release` ou o `consume` (cada um com chave única). Fecha uma vez.
- O lote vale **na data agendada**, conferido no banco (no fuso da unidade). O FEFO é a função pura `fefoPick` (F14 da Etapa 3).
- **Conferência:** `appointment_reservation_divergences()` compara o `reserved` de cada saldo com as reservas abertas; o job a roda, e os testes a conferem a cada fluxo.
- **Quando:** ao agendar com 7 dias ou menos, na chegada, no job de hora em hora e depois de cada entrada de estoque.
- **Travas:** o `sl_app` só lê o saldo; só a `stock_post` trava. A reserva lança num *savepoint* e, recusada, tenta o lote seguinte.
- **Bloqueio prevalece** (regra 7): o bloqueio manual libera só as reservas que faltam para caber; o recolhimento libera todas as dos lotes atingidos; a agenda tenta outro lote na mesma transação; sem lote, a dose fica sem reserva e entra no alerta.
- **A aplicação (M08)** consome a reserva (`consume` com `reserved_delta = -1`) ou, em outro lote, a libera antes.

### 4. O direito de dose acompanha (regra 5)

A guarda `dose_entitlements_guard` aceita as transições da agenda só quando coerentes com a dose em aberto e a reserva: pendente → agendado (sem reserva) ou reservado (com reserva); agendado ↔ reservado; agendado ou reservado → pendente (sem dose em aberto); a ida a aplicado sem reserva aberta. O cancelamento da venda tira a dose do agendamento antes (regra 8).

### 5. Job de hora em hora com efeito diário

`AppointmentsJobService`: falta e fim do dia (AG5), reservas a 7 dias, troca da reserva de lote que deixou de valer na data, confirmação da véspera e a conferência. Cada passo é idempotente.

### 6. Permissões (AG6)

`appointments.manage` (Recepção e Gerente) e `appointments.settings` (Gerente), de unidade e não sensíveis. Os códigos são novos: chegam ao Gerente das redes existentes pela regra do papel, no seed que os introduz. `ROLE_RULE_ROLLOUTS` não precisa de entrada (ele serve a códigos que já existiam).

## Alternativas descartadas

- **Coluna `appointment_item_id` em `stock_movements`:** mudaria a assinatura da `stock_post` e todos os chamadores, contra a ADR-0010, e perderia a história da dose que troca de lote (uma coluna por movimento não diz qual reserva foi encerrada por qual liberação).
- **Reserva só no item (`reserved_lot_id`):** sem a história e sem a prova de que cada `reserve` tem dono.
- **Travar o saldo (`FOR UPDATE`) antes de reservar:** o `sl_app` não tem esse privilégio (ADR-0010), de propósito.
- **Agenda por profissional:** AG1 recusou.
- **Cancelar sozinhos os horários de um dia que fechou:** a recepção decide com a pessoa (lista de pendências).

## Consequências

- Um `reserve` lançado sem reserva aparece na conferência, não some.
- Nenhum caminho de cancelamento da venda deixa a dose presa num agendamento.
- O impasse entre reservas em vários lotes e o recolhimento de outro lote é aceito: o banco desfaz e quem perde tenta de novo.
- Pendências: reativar as mensagens (M11); perda de dose reservada; inativação (óbito) com horário ativo. Ver a seção 3.12 do documento.
