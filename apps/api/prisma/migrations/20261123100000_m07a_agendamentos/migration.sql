-- M07a Agendamentos (23/11/2026, contratos 0.13.0, ADR-0018 e ADR-0019). Decisões AG1 a AG7 do proprietário.
-- 1. Grade da unidade: configuração, horários por dia da semana e exceções por data (AG1).
-- 2. Agendamento, doses do agendamento (direito vendido ou vacina a vender, AG2) e reservas no estoque (AG3).
--    A reserva aponta os movimentos `reserve`/`release`/`consume` do razão, sem coluna nova no razão (ADR-0010).
-- 3. Contatos da recepção e mensagens do serviço (WhatsApp, ADR-0019): só inclusão, sem o texto da mensagem.
-- 4. Direito de dose: a guarda abre as transições da agenda (regra 5), sempre coerentes com o item em aberto e a
--    reserva; a aplicação (M08) passa a aceitar a dose agendada.
-- Horários de abertura em minutos desde a meia-noite, no fuso da unidade (`units.timezone`).
BEGIN;

-- =====================================================================
-- Grade da unidade (AG1)
-- =====================================================================
CREATE TABLE "unit_schedule_settings" (
  "tenant_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "slot_minutes" INTEGER NOT NULL,
  "capacity_per_slot" INTEGER NOT NULL,
  "min_notice_minutes" INTEGER NOT NULL DEFAULT 0,
  "max_advance_days" INTEGER NOT NULL DEFAULT 90,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "unit_schedule_settings_pkey" PRIMARY KEY ("tenant_id", "unit_id"),
  CONSTRAINT "unit_schedule_settings_slot_check" CHECK ("slot_minutes" IN (5, 10, 15, 20, 30, 60)),
  CONSTRAINT "unit_schedule_settings_capacity_check" CHECK ("capacity_per_slot" BETWEEN 1 AND 50),
  CONSTRAINT "unit_schedule_settings_notice_check" CHECK ("min_notice_minutes" BETWEEN 0 AND 2880),
  CONSTRAINT "unit_schedule_settings_advance_check" CHECK ("max_advance_days" BETWEEN 1 AND 365),
  CONSTRAINT "unit_schedule_settings_version_check" CHECK ("version" >= 1),
  CONSTRAINT "unit_schedule_settings_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "unit_schedule_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- Um período por linha; a grade inteira é trocada de uma vez (DELETE + INSERT na mesma transação).
CREATE TABLE "unit_opening_hours" (
  "tenant_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "weekday" SMALLINT NOT NULL,
  "start_minute" INTEGER NOT NULL,
  "end_minute" INTEGER NOT NULL,
  CONSTRAINT "unit_opening_hours_pkey" PRIMARY KEY ("tenant_id", "unit_id", "weekday", "start_minute"),
  CONSTRAINT "unit_opening_hours_weekday_check" CHECK ("weekday" BETWEEN 1 AND 7),
  CONSTRAINT "unit_opening_hours_minutes_check" CHECK (
    "start_minute" BETWEEN 0 AND 1435 AND "end_minute" BETWEEN 5 AND 1440 AND "end_minute" > "start_minute"
    AND "start_minute" % 5 = 0 AND "end_minute" % 5 = 0),
  CONSTRAINT "unit_opening_hours_settings_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "unit_schedule_settings" ("tenant_id", "unit_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE "unit_schedule_exceptions" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "date" DATE NOT NULL,
  "kind" TEXT NOT NULL,
  "start_minute" INTEGER,
  "end_minute" INTEGER,
  "reason" TEXT NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "unit_schedule_exceptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "unit_schedule_exceptions_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "unit_schedule_exceptions_date_key" UNIQUE ("tenant_id", "unit_id", "date"),
  CONSTRAINT "unit_schedule_exceptions_kind_check" CHECK ("kind" IN ('closed', 'special_hours')),
  CONSTRAINT "unit_schedule_exceptions_hours_check" CHECK (
    ("kind" = 'closed' AND "start_minute" IS NULL AND "end_minute" IS NULL)
    OR ("kind" = 'special_hours' AND "start_minute" BETWEEN 0 AND 1435 AND "end_minute" BETWEEN 5 AND 1440
        AND "end_minute" > "start_minute" AND "start_minute" % 5 = 0 AND "end_minute" % 5 = 0)),
  CONSTRAINT "unit_schedule_exceptions_reason_check" CHECK (char_length("reason") BETWEEN 3 AND 120),
  CONSTRAINT "unit_schedule_exceptions_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "unit_schedule_exceptions_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- =====================================================================
-- Agendamento (AG2): agendado → confirmado → chegou → atendido, ou faltou, cancelado ou remarcado
-- =====================================================================
CREATE TABLE "appointments" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  -- 'home' entra com o M07b (domicílio).
  "location" TEXT NOT NULL DEFAULT 'unit',
  "starts_at" TIMESTAMPTZ(6) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'scheduled',
  -- 'chatbot' entra com o M11 modo C.
  "origin" TEXT NOT NULL DEFAULT 'reception',
  "overbook_reason" TEXT,
  "rescheduled_from_id" UUID,
  "confirmed_at" TIMESTAMPTZ(6),
  "confirmed_via" TEXT,
  "reschedule_requested_at" TIMESTAMPTZ(6),
  "arrived_at" TIMESTAMPTZ(6),
  "arrived_by" UUID,
  "completed_at" TIMESTAMPTZ(6),
  "no_show_at" TIMESTAMPTZ(6),
  -- Nulo: marcada pelo job no fim do dia.
  "no_show_by" UUID,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_by" UUID,
  "cancel_reason" TEXT,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "appointments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "appointments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  -- Uma remarcação gera um só horário novo.
  CONSTRAINT "appointments_rescheduled_from_key" UNIQUE ("tenant_id", "rescheduled_from_id"),
  CONSTRAINT "appointments_status_check" CHECK ("status" IN (
    'scheduled', 'confirmed', 'arrived', 'completed', 'no_show', 'cancelled', 'rescheduled')),
  CONSTRAINT "appointments_location_check" CHECK ("location" IN ('unit')),
  CONSTRAINT "appointments_origin_check" CHECK ("origin" IN ('reception')),
  CONSTRAINT "appointments_overbook_check" CHECK (
    "overbook_reason" IS NULL OR "overbook_reason" IN ('dose_deadline', 'travel', 'family_group', 'other')),
  CONSTRAINT "appointments_confirmed_check" CHECK (
    ("confirmed_at" IS NULL) = ("confirmed_via" IS NULL)
    AND ("confirmed_via" IS NULL OR "confirmed_via" IN ('whatsapp', 'phone_call', 'sms', 'email', 'in_person'))
    AND ("status" <> 'confirmed' OR "confirmed_at" IS NOT NULL)),
  CONSTRAINT "appointments_arrived_check" CHECK (
    ("arrived_at" IS NULL) = ("arrived_by" IS NULL)
    AND ("status" <> 'arrived' OR "arrived_at" IS NOT NULL)
    AND ("arrived_at" IS NULL OR "status" IN ('arrived', 'completed'))),
  CONSTRAINT "appointments_completed_check" CHECK (("completed_at" IS NOT NULL) = ("status" = 'completed')),
  CONSTRAINT "appointments_no_show_check" CHECK (
    ("no_show_at" IS NOT NULL) = ("status" = 'no_show') AND ("no_show_by" IS NULL OR "no_show_at" IS NOT NULL)),
  CONSTRAINT "appointments_cancelled_check" CHECK (
    ("cancelled_at" IS NOT NULL) = ("status" IN ('cancelled', 'rescheduled'))
    AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
    AND ("cancelled_by" IS NULL OR "cancelled_at" IS NOT NULL)
    AND ("cancel_reason" IS NULL OR "cancel_reason" IN (
      'patient_request', 'unit_request', 'other', 'sale_cancelled', 'rescheduled'))
    AND (("status" = 'rescheduled') = ("cancel_reason" IS NOT DISTINCT FROM 'rescheduled'))),
  CONSTRAINT "appointments_version_check" CHECK ("version" >= 1),
  CONSTRAINT "appointments_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointments_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointments_rescheduled_from_fkey" FOREIGN KEY ("tenant_id", "rescheduled_from_id")
    REFERENCES "appointments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointments_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointments_arrived_by_fkey" FOREIGN KEY ("tenant_id", "arrived_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointments_no_show_by_fkey" FOREIGN KEY ("tenant_id", "no_show_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointments_cancelled_by_fkey" FOREIGN KEY ("tenant_id", "cancelled_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "appointments_unit_starts_idx" ON "appointments" ("tenant_id", "unit_id", "starts_at");
CREATE INDEX "appointments_patient_idx" ON "appointments" ("tenant_id", "patient_id", "starts_at" DESC);
-- A vaga de cada horário conta só os ativos.
CREATE INDEX "appointments_active_slot_idx" ON "appointments" ("tenant_id", "unit_id", "starts_at")
  WHERE "status" IN ('scheduled', 'confirmed', 'arrived');

-- A dose do agendamento: um direito já vendido na unidade ou uma vacina a vender na chegada.
CREATE TABLE "appointment_items" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "appointment_id" UUID NOT NULL,
  "position" SMALLINT NOT NULL,
  "vaccine_id" UUID NOT NULL,
  -- Nulo: a vender na chegada; recebe o direito quando a venda é confirmada (M05).
  "entitlement_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'open',
  "released_reason" TEXT,
  "released_at" TIMESTAMPTZ(6),
  "application_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "appointment_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "appointment_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "appointment_items_position_key" UNIQUE ("tenant_id", "appointment_id", "position"),
  CONSTRAINT "appointment_items_position_check" CHECK ("position" BETWEEN 1 AND 10),
  CONSTRAINT "appointment_items_status_check" CHECK ("status" IN ('open', 'applied', 'released')),
  CONSTRAINT "appointment_items_released_check" CHECK (
    (("status" = 'released') = ("released_at" IS NOT NULL))
    AND (("released_at" IS NULL) = ("released_reason" IS NULL))
    AND ("released_reason" IS NULL OR "released_reason" IN (
      'cancelled', 'rescheduled', 'no_show', 'not_applied', 'sale_cancelled'))),
  CONSTRAINT "appointment_items_applied_check" CHECK (
    (("status" = 'applied') = ("application_id" IS NOT NULL))
    AND ("status" <> 'applied' OR "entitlement_id" IS NOT NULL)),
  CONSTRAINT "appointment_items_appointment_fkey" FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_items_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id")
    REFERENCES "vaccines" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_items_entitlement_fkey" FOREIGN KEY ("tenant_id", "entitlement_id")
    REFERENCES "dose_entitlements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_items_application_fkey" FOREIGN KEY ("tenant_id", "application_id")
    REFERENCES "vaccine_applications" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Regra 3: uma dose fica em no máximo um agendamento ativo (o item em aberto).
CREATE UNIQUE INDEX "appointment_items_open_entitlement_key" ON "appointment_items" ("tenant_id", "entitlement_id")
  WHERE "status" = 'open' AND "entitlement_id" IS NOT NULL;
CREATE INDEX "appointment_items_appointment_idx" ON "appointment_items" ("tenant_id", "appointment_id");

-- Reserva de uma dose no estoque (AG3): aponta os movimentos do razão (`reserve` e, no fim, `release` ou `consume`).
-- Fecha uma vez. A soma das reservas abertas de cada saldo é o `reserved` dele (`appointment_reservation_divergences`).
CREATE TABLE "appointment_reservations" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "item_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "lot_id" UUID NOT NULL,
  "reserve_movement_id" UUID NOT NULL,
  "ended_at" TIMESTAMPTZ(6),
  "end_reason" TEXT,
  "release_movement_id" UUID,
  "consume_movement_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "appointment_reservations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "appointment_reservations_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "appointment_reservations_reserve_key" UNIQUE ("tenant_id", "reserve_movement_id"),
  CONSTRAINT "appointment_reservations_release_key" UNIQUE ("tenant_id", "release_movement_id"),
  CONSTRAINT "appointment_reservations_consume_key" UNIQUE ("tenant_id", "consume_movement_id"),
  CONSTRAINT "appointment_reservations_end_check" CHECK (
    (("ended_at" IS NULL) = ("end_reason" IS NULL))
    AND ("end_reason" IS NULL OR "end_reason" IN ('released', 'blocked', 'invalid_date', 'lot_changed', 'consumed'))
    AND (("end_reason" = 'consumed') = ("consume_movement_id" IS NOT NULL))
    AND (("end_reason" IS NOT NULL AND "end_reason" <> 'consumed') = ("release_movement_id" IS NOT NULL))),
  CONSTRAINT "appointment_reservations_item_fkey" FOREIGN KEY ("tenant_id", "item_id")
    REFERENCES "appointment_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_reservations_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_reservations_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_reservations_reserve_fkey" FOREIGN KEY ("tenant_id", "reserve_movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_reservations_release_fkey" FOREIGN KEY ("tenant_id", "release_movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_reservations_consume_fkey" FOREIGN KEY ("tenant_id", "consume_movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "appointment_reservations_active_item_key" ON "appointment_reservations" ("tenant_id", "item_id")
  WHERE "ended_at" IS NULL;
CREATE INDEX "appointment_reservations_active_lot_idx" ON "appointment_reservations" ("tenant_id", "unit_id", "lot_id")
  WHERE "ended_at" IS NULL;

-- Contato da recepção pela lista de pendências (só inclusão, sem texto livre, como o `crm_contacts`).
CREATE TABLE "appointment_contacts" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "appointment_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  -- Quem atendeu: a própria pessoa ou o responsável legal.
  "contacted_person_id" UUID NOT NULL,
  "channel" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "appointment_contacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "appointment_contacts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "appointment_contacts_channel_check" CHECK ("channel" IN ('whatsapp', 'sms', 'email', 'phone_call')),
  CONSTRAINT "appointment_contacts_outcome_check" CHECK (
    "outcome" IN ('confirmed', 'cancelled', 'no_answer', 'wrong_number', 'opted_out')),
  CONSTRAINT "appointment_contacts_appointment_fkey" FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_contacts_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_contacts_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_contacts_contacted_fkey" FOREIGN KEY ("tenant_id", "contacted_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "appointment_contacts_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "appointment_contacts_appointment_idx" ON "appointment_contacts" ("tenant_id", "appointment_id", "created_at" DESC);

-- =====================================================================
-- Canal de mensagens (ADR-0019): só inclusão; a situação é o último evento. Sem o texto da mensagem.
-- =====================================================================
CREATE TABLE "outbound_messages" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "appointment_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  -- A pessoa que recebe: a própria ou, no menor, o responsável legal.
  "recipient_person_id" UUID NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'whatsapp',
  "template" TEXT NOT NULL,
  -- Não sai antes disto (8h no fuso da unidade) nem depois do início do horário.
  "not_before" TIMESTAMPTZ(6) NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  -- Nulo: posta pelo job.
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "outbound_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outbound_messages_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  -- Uma mensagem de cada modelo por agendamento (a remarcação gera um agendamento novo).
  CONSTRAINT "outbound_messages_appointment_template_key" UNIQUE ("tenant_id", "appointment_id", "template"),
  CONSTRAINT "outbound_messages_channel_check" CHECK ("channel" IN ('whatsapp')),
  CONSTRAINT "outbound_messages_template_check" CHECK (
    "template" IN ('appointment_confirmation', 'appointment_rescheduled', 'appointment_cancelled')),
  CONSTRAINT "outbound_messages_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "outbound_messages_appointment_fkey" FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "outbound_messages_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "outbound_messages_recipient_fkey" FOREIGN KEY ("tenant_id", "recipient_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "outbound_messages_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "outbound_messages_queue_idx" ON "outbound_messages" ("tenant_id", "not_before");

-- Eventos da mensagem: tentativa, enviada (com o id do provedor), nova tentativa, falha, entregue, lida, não
-- enviada e resposta (só o código da resposta, nunca o texto).
CREATE TABLE "outbound_message_events" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "message_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "attempt" SMALLINT,
  "provider" TEXT,
  "provider_message_id" TEXT,
  "error_code" TEXT,
  "next_attempt_at" TIMESTAMPTZ(6),
  "reply" TEXT,
  -- HMAC do número que recebeu (sem o número): liga o "SAIR" digitado sem resposta ao envio.
  "recipient_phone_hash" BYTEA,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "outbound_message_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outbound_message_events_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "outbound_message_events_kind_check" CHECK ("kind" IN (
    'attempt', 'sent', 'retry', 'failed', 'delivered', 'read', 'cancelled', 'reply')),
  CONSTRAINT "outbound_message_events_provider_check" CHECK ("provider" IS NULL OR "provider" IN ('simulated', 'meta')),
  CONSTRAINT "outbound_message_events_error_check" CHECK (
    "error_code" IS NULL OR "error_code" ~ '^[a-z0-9_.-]{1,40}$'),
  CONSTRAINT "outbound_message_events_reply_check" CHECK (
    ("kind" = 'reply') = ("reply" IS NOT NULL) AND ("reply" IS NULL OR "reply" IN ('confirm', 'reschedule', 'opt_out', 'other'))),
  CONSTRAINT "outbound_message_events_shape_check" CHECK (CASE "kind"
    WHEN 'attempt' THEN "attempt" BETWEEN 1 AND 10 AND "provider" IS NOT NULL
    WHEN 'sent' THEN "provider" IS NOT NULL AND char_length("provider_message_id") BETWEEN 1 AND 200
                     AND "recipient_phone_hash" IS NOT NULL
    WHEN 'retry' THEN "error_code" IS NOT NULL AND "next_attempt_at" IS NOT NULL
    WHEN 'failed' THEN "error_code" IS NOT NULL
    WHEN 'cancelled' THEN "error_code" IS NOT NULL
    WHEN 'reply' THEN char_length("provider_message_id") BETWEEN 1 AND 200
    ELSE true END),
  CONSTRAINT "outbound_message_events_message_fkey" FOREIGN KEY ("tenant_id", "message_id")
    REFERENCES "outbound_messages" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "outbound_message_events_message_idx" ON "outbound_message_events" ("tenant_id", "message_id", "created_at");
-- Um envio por id do provedor (as atualizações do webhook acham a mensagem por ele) e uma resposta por id (o WhatsApp
-- reenvia o webhook).
CREATE UNIQUE INDEX "outbound_message_events_provider_key" ON "outbound_message_events" ("kind", "provider_message_id")
  WHERE "kind" IN ('sent', 'reply');
-- Cada marca da mensagem uma vez: enviada, entregue, lida, com falha ou não enviada.
CREATE UNIQUE INDEX "outbound_message_events_once_key" ON "outbound_message_events" ("tenant_id", "message_id", "kind")
  WHERE "kind" IN ('sent', 'delivered', 'read', 'failed', 'cancelled');
CREATE INDEX "outbound_message_events_phone_idx" ON "outbound_message_events" ("recipient_phone_hash", "created_at" DESC)
  WHERE "kind" = 'sent';

-- Oposição às mensagens do serviço (regra 11): o "SAIR" do WhatsApp ou o pedido à recepção. Sem rota para
-- encerrar na v1 (vem com o M11); as colunas do encerramento já ficam.
CREATE TABLE "service_message_opt_outs" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "person_id" UUID NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'whatsapp',
  "origin" TEXT NOT NULL,
  "message_id" UUID,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "ended_at" TIMESTAMPTZ(6),
  "ended_by" UUID,
  CONSTRAINT "service_message_opt_outs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "service_message_opt_outs_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "service_message_opt_outs_channel_check" CHECK ("channel" IN ('whatsapp')),
  CONSTRAINT "service_message_opt_outs_origin_check" CHECK (
    ("origin" = 'whatsapp_reply' AND "message_id" IS NOT NULL AND "created_by" IS NULL)
    OR ("origin" = 'reception' AND "created_by" IS NOT NULL)),
  CONSTRAINT "service_message_opt_outs_ended_check" CHECK (("ended_at" IS NULL) = ("ended_by" IS NULL)),
  CONSTRAINT "service_message_opt_outs_person_fkey" FOREIGN KEY ("tenant_id", "person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "service_message_opt_outs_message_fkey" FOREIGN KEY ("tenant_id", "message_id")
    REFERENCES "outbound_messages" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "service_message_opt_outs_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "service_message_opt_outs_ended_by_fkey" FOREIGN KEY ("tenant_id", "ended_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "service_message_opt_outs_active_key" ON "service_message_opt_outs" ("tenant_id", "person_id", "channel")
  WHERE "ended_at" IS NULL;

-- =====================================================================
-- Guardas (escopadas ao sl_app; linha de outro tenant: o RLS recusa sem a guarda se adiantar)
-- =====================================================================
CREATE FUNCTION "appointments_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'appointments não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'scheduled' OR NEW.created_by IS DISTINCT FROM v_user OR NEW.version <> 1
       OR NEW.confirmed_at IS NOT NULL OR NEW.reschedule_requested_at IS NOT NULL OR NEW.arrived_at IS NOT NULL
       OR NEW.completed_at IS NOT NULL OR NEW.no_show_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'appointment_context: o agendamento nasce agendado, pela pessoa da sessão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_context';
    END IF;
    IF NEW.rescheduled_from_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.appointments a
         WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.rescheduled_from_id AND a.status = 'rescheduled'
           AND a.unit_id = NEW.unit_id AND a.patient_id = NEW.patient_id AND a.location = NEW.location)
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'appointment_context: a remarcação parte de um horário remarcado da mesma pessoa e unidade'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_context';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.tenant_id, NEW.id, NEW.unit_id, NEW.patient_id, NEW.location, NEW.starts_at, NEW.origin, NEW.overbook_reason,
      NEW.rescheduled_from_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.unit_id, OLD.patient_id, OLD.location, OLD.starts_at, OLD.origin, OLD.overbook_reason,
      OLD.rescheduled_from_id, OLD.created_by, OLD.created_at)
     OR NEW.version <> OLD.version + 1
     OR OLD.status IN ('completed', 'no_show', 'cancelled', 'rescheduled')
     -- Cada marca é gravada uma vez.
     OR (OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at, NEW.confirmed_via) IS DISTINCT FROM (OLD.confirmed_at, OLD.confirmed_via))
     OR (OLD.arrived_at IS NOT NULL AND (NEW.arrived_at, NEW.arrived_by) IS DISTINCT FROM (OLD.arrived_at, OLD.arrived_by)) THEN
    RAISE EXCEPTION 'appointment_immutable: o agendamento só muda de situação, uma vez por marca'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'scheduled' AND NEW.status IN ('confirmed', 'arrived', 'no_show', 'cancelled', 'rescheduled', 'completed'))
    OR (OLD.status = 'confirmed' AND NEW.status IN ('arrived', 'no_show', 'cancelled', 'rescheduled', 'completed'))
    OR (OLD.status = 'arrived' AND NEW.status = 'completed')
  ) THEN
    RAISE EXCEPTION 'appointment_transition: mudança de situação do agendamento não permitida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_transition';
  END IF;
  -- Quem registra a chegada, a falta ou o cancelamento é a pessoa da sessão (a falta do job e o cancelamento pelo
  -- sistema vêm sem pessoa).
  IF (NEW.arrived_at IS NOT NULL AND OLD.arrived_at IS NULL AND NEW.arrived_by IS DISTINCT FROM v_user)
     OR (NEW.no_show_at IS NOT NULL AND NEW.no_show_by IS DISTINCT FROM v_user)
     OR (NEW.cancelled_at IS NOT NULL AND NEW.cancelled_by IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'appointment_context: a marca é da pessoa da sessão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_context';
  END IF;
  -- O horário só termina sem dose em aberto (as doses são liberadas ou aplicadas antes); o atendido sem chegada é o
  -- de doses já aplicadas em outra visita.
  IF NEW.status IN ('completed', 'no_show', 'cancelled', 'rescheduled') THEN
    SELECT NOT EXISTS (
      SELECT 1 FROM public.appointment_items i
       WHERE i.tenant_id = NEW.tenant_id AND i.appointment_id = NEW.id AND i.status = 'open')
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'appointment_transition: o horário termina sem dose em aberto'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_transition';
    END IF;
    IF NEW.status = 'completed' AND NEW.arrived_at IS NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.appointment_items i
         WHERE i.tenant_id = NEW.tenant_id AND i.appointment_id = NEW.id AND i.status = 'applied')
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'appointment_transition: atendido sem chegada só com dose aplicada'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_transition';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "appointments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "appointments"
  FOR EACH ROW EXECUTE FUNCTION "appointments_guard"();

CREATE FUNCTION "appointment_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'appointment_items não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.released_at IS NOT NULL OR NEW.application_id IS NOT NULL THEN
      RAISE EXCEPTION 'appointment_item_context: a dose nasce em aberto'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_context';
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.appointments a
       WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.appointment_id AND a.status IN ('scheduled', 'confirmed'))
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'appointment_item_context: a dose entra num agendamento ativo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_context';
    END IF;
  ELSE
    IF (NEW.tenant_id, NEW.id, NEW.appointment_id, NEW.position, NEW.vaccine_id, NEW.created_at)
       IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.appointment_id, OLD.position, OLD.vaccine_id, OLD.created_at)
       OR OLD.status <> 'open'
       OR (OLD.entitlement_id IS NOT NULL AND NEW.entitlement_id IS DISTINCT FROM OLD.entitlement_id)
       OR (NEW.entitlement_id IS DISTINCT FROM OLD.entitlement_id AND NEW.status <> 'open') THEN
      RAISE EXCEPTION 'appointment_item_immutable: a dose do agendamento só recebe a venda, a aplicação ou a liberação, uma vez'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_immutable';
    END IF;
    -- Aplicada: pela aplicação valendo do mesmo direito, já aplicado.
    IF NEW.status = 'applied' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.vaccine_applications v
          JOIN public.dose_entitlements e ON e.tenant_id = v.tenant_id AND e.id = v.entitlement_id
         WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.application_id AND v.entitlement_id = NEW.entitlement_id
           AND v.reversed_at IS NULL AND e.status = 'applied')
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'appointment_item_immutable: a dose aplicada aponta a aplicação do mesmo direito'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_immutable';
      END IF;
    END IF;
    -- Liberada: sem reserva aberta (a reserva cai antes).
    IF NEW.status <> 'open' THEN
      SELECT NOT EXISTS (
        SELECT 1 FROM public.appointment_reservations r
         WHERE r.tenant_id = NEW.tenant_id AND r.item_id = NEW.id AND r.ended_at IS NULL)
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'appointment_item_immutable: a reserva da dose é encerrada antes'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_immutable';
      END IF;
    END IF;
  END IF;
  -- O direito (no INSERT ou quando a vacina é vendida na chegada): da mesma pessoa, vacina e unidade, ainda a aplicar.
  IF NEW.entitlement_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.entitlement_id IS NULL) THEN
    SELECT EXISTS (
      SELECT 1 FROM public.dose_entitlements e
        JOIN public.appointments a ON a.tenant_id = e.tenant_id AND a.id = NEW.appointment_id
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.vaccine_id = NEW.vaccine_id
         AND e.beneficiary_person_id = a.patient_id AND e.sold_unit_id = a.unit_id
         AND e.status IN ('pending', 'scheduled', 'reserved'))
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'appointment_item_context: a dose é um direito da pessoa, desta vacina, vendido nesta unidade e a aplicar'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_context';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "appointment_items_guard" BEFORE INSERT OR UPDATE OR DELETE ON "appointment_items"
  FOR EACH ROW EXECUTE FUNCTION "appointment_items_guard"();

CREATE FUNCTION "appointment_reservations_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'appointment_reservations não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Uma dose reservada deste lote, nesta unidade; a dose do agendamento em aberto, da mesma vacina e unidade; o
    -- lote vale na data agendada (no fuso da unidade).
    SELECT EXISTS (
      SELECT 1 FROM public.stock_movements m
        JOIN public.appointment_items i ON i.tenant_id = m.tenant_id AND i.id = NEW.item_id
        JOIN public.appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
        JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
        JOIN public.stock_lots l ON l.tenant_id = m.tenant_id AND l.id = NEW.lot_id
        JOIN public.vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
       WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.reserve_movement_id AND m.kind = 'reserve'
         AND m.reserved_delta = 1 AND m.lot_id = NEW.lot_id AND m.unit_id = NEW.unit_id
         AND i.status = 'open' AND a.unit_id = NEW.unit_id AND a.status IN ('scheduled', 'confirmed', 'arrived')
         AND p.vaccine_id = i.vaccine_id AND l.expires_on >= (a.starts_at AT TIME ZONE u.timezone)::date)
      INTO v_ok;
    IF NOT v_ok OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'appointment_reservation_context: a reserva é uma dose do lote que vale na data, para a dose em aberto'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_reservation_context';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.item_id, NEW.unit_id, NEW.lot_id, NEW.reserve_movement_id, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.item_id, OLD.unit_id, OLD.lot_id, OLD.reserve_movement_id, OLD.created_at)
     OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL THEN
    RAISE EXCEPTION 'appointment_reservation_immutable: a reserva só se encerra, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_reservation_immutable';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.stock_movements m
     WHERE m.tenant_id = NEW.tenant_id AND m.lot_id = NEW.lot_id AND m.unit_id = NEW.unit_id AND m.reserved_delta = -1
       AND ((NEW.end_reason = 'consumed' AND m.id = NEW.consume_movement_id AND m.kind = 'consume')
            OR (NEW.end_reason <> 'consumed' AND m.id = NEW.release_movement_id AND m.kind = 'release')))
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'appointment_reservation_immutable: o fim da reserva devolve ou consome a dose do mesmo lote'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_reservation_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "appointment_reservations_guard" BEFORE INSERT OR UPDATE OR DELETE ON "appointment_reservations"
  FOR EACH ROW EXECUTE FUNCTION "appointment_reservations_guard"();

-- Só inclusão, por quem está na sessão (o contato) ou sem pessoa (o job e o webhook).
CREATE FUNCTION "appointment_insert_only_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION '% é somente inserção (% recusado)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  -- Só o contato tem autor obrigatório (as outras tabelas não têm a coluna: o IF de dentro só roda aqui).
  IF TG_TABLE_NAME = 'appointment_contacts' THEN
    IF NEW.created_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid THEN
      RAISE EXCEPTION 'appointment_contact_context: o contato é registrado pela pessoa da sessão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_contact_context';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "appointment_contacts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "appointment_contacts"
  FOR EACH ROW EXECUTE FUNCTION "appointment_insert_only_guard"();
CREATE TRIGGER "outbound_messages_guard" BEFORE INSERT OR UPDATE OR DELETE ON "outbound_messages"
  FOR EACH ROW EXECUTE FUNCTION "appointment_insert_only_guard"();
CREATE TRIGGER "outbound_message_events_guard" BEFORE INSERT OR UPDATE OR DELETE ON "outbound_message_events"
  FOR EACH ROW EXECUTE FUNCTION "appointment_insert_only_guard"();
CREATE TRIGGER "service_message_opt_outs_guard" BEFORE INSERT OR UPDATE OR DELETE ON "service_message_opt_outs"
  FOR EACH ROW EXECUTE FUNCTION "appointment_insert_only_guard"();

-- Direito de dose (regra 5): além do cancelamento (M05) e da aplicação e do estorno (M08), as transições da agenda,
-- sempre coerentes com a dose em aberto do agendamento e a reserva dela:
--   pendente → agendado (dose em aberto, sem reserva) ou → reservado (dose em aberto, com reserva);
--   agendado ↔ reservado (com ou sem a reserva aberta);
--   agendado ou reservado → pendente (sem dose em aberto: horário cancelado, remarcado ou falta);
--   pendente, agendado ou reservado → aplicado (sem reserva aberta: ela foi consumida pela aplicação).
-- O cancelamento só vale para a dose pendente: a venda tira a dose do agendamento antes (regra 8).
CREATE OR REPLACE FUNCTION "dose_entitlements_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active uuid;
  v_item uuid;
  v_reserved boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'dose_entitlements não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.sale_item_id, NEW.vaccine_id, NEW.company_id, NEW.dose_index,
      NEW.intent, NEW.sold_unit_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.sale_item_id, OLD.vaccine_id, OLD.company_id, OLD.dose_index,
      OLD.intent, OLD.sold_unit_id, OLD.created_at) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: o direito de dose não muda de venda, vacina nem unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.application_unit_id IS DISTINCT FROM OLD.application_unit_id THEN
    SELECT a.unit_id INTO v_active FROM public.vaccine_applications a
     WHERE a.tenant_id = NEW.tenant_id AND a.entitlement_id = NEW.id AND a.reversed_at IS NULL;
    SELECT i.id INTO v_item FROM public.appointment_items i
     WHERE i.tenant_id = NEW.tenant_id AND i.entitlement_id = NEW.id AND i.status = 'open';
    IF v_item IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.appointment_reservations r
         WHERE r.tenant_id = NEW.tenant_id AND r.item_id = v_item AND r.ended_at IS NULL)
        INTO v_reserved;
    END IF;
    IF NOT (
      (OLD.status = 'pending' AND NEW.status = 'cancelled' AND NEW.application_unit_id IS NULL AND v_item IS NULL)
      OR (OLD.status IN ('pending', 'scheduled', 'reserved') AND NEW.status = 'applied' AND OLD.application_unit_id IS NULL
          AND v_active IS NOT NULL AND NEW.application_unit_id = v_active AND NOT v_reserved)
      OR (OLD.status = 'applied' AND NEW.status = 'pending' AND NEW.application_unit_id IS NULL AND v_active IS NULL)
      OR (OLD.status IN ('pending', 'reserved') AND NEW.status = 'scheduled' AND NEW.application_unit_id IS NULL
          AND v_item IS NOT NULL AND NOT v_reserved)
      OR (OLD.status IN ('pending', 'scheduled') AND NEW.status = 'reserved' AND NEW.application_unit_id IS NULL
          AND v_reserved)
      OR (OLD.status IN ('scheduled', 'reserved') AND NEW.status = 'pending' AND NEW.application_unit_id IS NULL
          AND v_item IS NULL)
    ) THEN
      RAISE EXCEPTION 'entitlement_not_cancellable: transição do direito de dose não permitida'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'entitlement_not_cancellable';
    END IF;
  END IF;
  IF NEW.beneficiary_person_id IS DISTINCT FROM OLD.beneficiary_person_id
     AND (OLD.status <> 'pending' OR NEW.status <> 'pending' OR OLD.beneficiary_person_id IS NULL
          OR NEW.beneficiary_person_id IS NULL) THEN
    RAISE EXCEPTION 'entitlement_not_cancellable: só a dose pendente da venda a pessoa troca de beneficiário'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entitlement_not_cancellable';
  END IF;
  RETURN NEW;
END
$$;

-- Aplicação (M08): a dose agendada também se aplica (pendente, agendada ou reservada). Só a condição do direito muda.
CREATE OR REPLACE FUNCTION "vaccine_applications_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'vaccine_applications não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.professional_registries r
       WHERE r.tenant_id = NEW.tenant_id AND r.user_id = NEW.applied_by
         AND (r.council, r.number, r.uf) = (NEW.vaccinator_council, NEW.vaccinator_number, NEW.vaccinator_uf))
      INTO v_ok;
    IF NEW.applied_by IS DISTINCT FROM v_user OR NOT v_ok THEN
      RAISE EXCEPTION 'application_context: vacinador sem registro profissional ou fora da sessão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.dose_entitlements e
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.status IN ('pending', 'scheduled', 'reserved')
         AND e.beneficiary_person_id = NEW.patient_person_id AND e.vaccine_id = NEW.vaccine_id)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_context: direito de dose indisponível para esta pessoa e vacina'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.stock_lots l
        JOIN public.vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
        JOIN public.stock_movements m ON m.tenant_id = l.tenant_id AND m.id = NEW.stock_movement_id
       WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.lot_id AND l.product_id = NEW.product_id
         AND p.vaccine_id = NEW.vaccine_id AND m.kind = 'consume' AND m.lot_id = NEW.lot_id
         AND m.unit_id = NEW.unit_id AND m.on_hand_delta = -1 AND m.recorded_by = NEW.applied_by)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_context: lote, apresentação ou consumo não conferem com a aplicação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    IF NEW.reversed_at IS NOT NULL THEN
      RAISE EXCEPTION 'application_context: a aplicação nasce sem estorno'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.unit_id, NEW.patient_person_id, NEW.guardian_person_id, NEW.entitlement_id,
      NEW.vaccine_id, NEW.product_id, NEW.lot_id, NEW.dose, NEW.route, NEW.site, NEW.applied_at, NEW.applied_by,
      NEW.vaccinator_council, NEW.vaccinator_number, NEW.vaccinator_uf, NEW.screening_version, NEW.alerts,
      NEW.risk_confirmation, NEW.lot_reason, NEW.stock_movement_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.unit_id, OLD.patient_person_id, OLD.guardian_person_id, OLD.entitlement_id,
      OLD.vaccine_id, OLD.product_id, OLD.lot_id, OLD.dose, OLD.route, OLD.site, OLD.applied_at, OLD.applied_by,
      OLD.vaccinator_council, OLD.vaccinator_number, OLD.vaccinator_uf, OLD.screening_version, OLD.alerts,
      OLD.risk_confirmation, OLD.lot_reason, OLD.stock_movement_id, OLD.created_at)
     OR OLD.reversed_at IS NOT NULL OR NEW.reversed_at IS NULL OR NEW.reversed_by IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'application_immutable: a aplicação só recebe o estorno, uma vez, por outra pessoa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'application_immutable';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.stock_movements m
     WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.reversal_movement_id AND m.kind = 'application_reversal'
       AND m.reverses_id = NEW.stock_movement_id AND m.lot_id = NEW.lot_id AND m.unit_id = NEW.unit_id)
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'application_immutable: o estorno precisa devolver a dose ao mesmo lote e unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'application_immutable';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION "appointments_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "appointment_items_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "appointment_reservations_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "appointment_insert_only_guard"() FROM PUBLIC, sl_app, sl_readonly;

-- =====================================================================
-- Conferência: o reservado de cada saldo é a soma das reservas abertas (job e testes). SECURITY INVOKER.
-- =====================================================================
CREATE FUNCTION "appointment_reservation_divergences"()
  RETURNS TABLE (unit_id uuid, lot_id uuid, reserved integer, open_reservations bigint)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH r AS (
    SELECT x.unit_id, x.lot_id, count(*) AS n FROM public.appointment_reservations x
     WHERE x.ended_at IS NULL GROUP BY x.unit_id, x.lot_id
  )
  SELECT coalesce(b.unit_id, r.unit_id), coalesce(b.lot_id, r.lot_id), b.reserved, coalesce(r.n, 0)
    FROM public.stock_balances b
    FULL JOIN r ON r.unit_id = b.unit_id AND r.lot_id = b.lot_id
   WHERE coalesce(b.reserved, 0) <> coalesce(r.n, 0)
$$;
REVOKE ALL ON FUNCTION "appointment_reservation_divergences"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "appointment_reservation_divergences"() TO sl_app;

-- =====================================================================
-- Webhook do WhatsApp (ADR-0019): chega sem sessão nem tenant. Estas funções devolvem SÓ o tenant e a mensagem de
-- um envio (pelo id do provedor ou, no "SAIR" digitado sem responder, pelo HMAC do número nos últimos 90 dias).
-- SECURITY DEFINER, dona sl_owner, com a política de leitura do dono só dos eventos de envio; EXECUTE só para sl_app.
-- =====================================================================
CREATE FUNCTION "outbound_message_by_provider_id"(p_provider_message_id text)
  RETURNS TABLE (tenant_id uuid, message_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT e.tenant_id, e.message_id FROM public.outbound_message_events e
   WHERE e.kind = 'sent' AND e.provider_message_id = p_provider_message_id
   LIMIT 1
$$;
ALTER FUNCTION "outbound_message_by_provider_id"(text) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "outbound_message_by_provider_id"(text) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "outbound_message_by_provider_id"(text) TO sl_app;

CREATE FUNCTION "outbound_message_by_phone_hash"(p_hash bytea, p_since timestamptz)
  RETURNS TABLE (tenant_id uuid, message_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT DISTINCT ON (e.tenant_id) e.tenant_id, e.message_id FROM public.outbound_message_events e
   WHERE e.kind = 'sent' AND e.recipient_phone_hash = p_hash AND e.created_at >= p_since
   ORDER BY e.tenant_id, e.created_at DESC
$$;
ALTER FUNCTION "outbound_message_by_phone_hash"(bytea, timestamptz) OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "outbound_message_by_phone_hash"(bytea, timestamptz) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "outbound_message_by_phone_hash"(bytea, timestamptz) TO sl_app;

-- =====================================================================
-- RLS e privilégios (privilégio mínimo; agenda e mensagens fora do sl_readonly, que lê só a grade)
-- =====================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'unit_schedule_settings', 'unit_opening_hours', 'unit_schedule_exceptions', 'appointments', 'appointment_items',
    'appointment_reservations', 'appointment_contacts', 'outbound_messages', 'outbound_message_events',
    'service_message_opt_outs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I '
      'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
CREATE POLICY "owner_webhook_lookup" ON "outbound_message_events" FOR SELECT TO sl_owner USING ("kind" = 'sent');

REVOKE ALL ON "unit_schedule_settings", "unit_opening_hours", "unit_schedule_exceptions", "appointments",
  "appointment_items", "appointment_reservations", "appointment_contacts", "outbound_messages",
  "outbound_message_events", "service_message_opt_outs" FROM sl_app, sl_readonly;
GRANT SELECT ON "unit_schedule_settings", "unit_opening_hours", "unit_schedule_exceptions" TO sl_readonly;

GRANT SELECT, INSERT ON "unit_schedule_settings" TO sl_app;
GRANT UPDATE ("slot_minutes", "capacity_per_slot", "min_notice_minutes", "max_advance_days", "version", "updated_at",
  "updated_by") ON "unit_schedule_settings" TO sl_app;
GRANT SELECT, INSERT, DELETE ON "unit_opening_hours", "unit_schedule_exceptions" TO sl_app;
GRANT SELECT, INSERT ON "appointments" TO sl_app;
GRANT UPDATE ("status", "confirmed_at", "confirmed_via", "reschedule_requested_at", "arrived_at", "arrived_by",
  "completed_at", "no_show_at", "no_show_by", "cancelled_at", "cancelled_by", "cancel_reason", "updated_at", "version")
  ON "appointments" TO sl_app;
GRANT SELECT, INSERT ON "appointment_items" TO sl_app;
GRANT UPDATE ("entitlement_id", "status", "released_reason", "released_at", "application_id") ON "appointment_items" TO sl_app;
GRANT SELECT, INSERT ON "appointment_reservations" TO sl_app;
GRANT UPDATE ("ended_at", "end_reason", "release_movement_id", "consume_movement_id") ON "appointment_reservations" TO sl_app;
GRANT SELECT, INSERT ON "appointment_contacts", "outbound_messages", "outbound_message_events",
  "service_message_opt_outs" TO sl_app;

COMMENT ON TABLE "appointments" IS
  'Agendamento na unidade (M07a, ADR-0018): situação com guarda; termina sem dose em aberto. sl_readonly sem acesso.';
COMMENT ON TABLE "appointment_reservations" IS
  'Reserva de dose do agendamento (AG3): aponta os movimentos reserve/release/consume do razão; fecha uma vez.';
COMMENT ON TABLE "outbound_messages" IS
  'Mensagem do serviço pelo WhatsApp (ADR-0019): só inclusão, sem o texto; a situação vem de outbound_message_events.';

COMMIT;
