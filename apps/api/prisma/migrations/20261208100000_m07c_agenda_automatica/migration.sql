-- M07c (ADR-0044, contratos 0.49.0, pedido do proprietário em 08/12/2026): agenda automática, encaixe e fila.
-- 1. Tipo de atendimento (`kind`: agendamento, encaixe ou demanda espontânea) e se ele ocupa horário (`slotted`).
-- 2. Situações da fila: `in_service` (em atendimento) e `left` (saiu antes do atendimento), com quem e quando.
-- 3. O encaixe extraordinário guarda quem autorizou (`authorized_by`) e o motivo (`overbook_reason`).
-- 4. A guarda do agendamento aceita o encaixe e a demanda espontânea nascendo com a chegada, e as transições da fila.
-- 5. "Voltar ao padrão da rede": a API pode apagar a grade própria da unidade (os horários dela saem antes).
-- 6. As doses entram também no encaixe e na demanda espontânea, que nascem com a chegada.
-- Nada é apagado: os horários existentes ficam `scheduled`, ocupando horário. Só colunas com padrão constante (sem
-- reescrever a tabela) e CHECKs que leem a própria linha.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "appointments"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'scheduled',
  ADD COLUMN "slotted" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "authorized_by" UUID,
  ADD COLUMN "service_started_at" TIMESTAMPTZ(6),
  ADD COLUMN "service_started_by" UUID,
  ADD COLUMN "left_at" TIMESTAMPTZ(6),
  ADD COLUMN "left_by" UUID;

ALTER TABLE "appointments"
  DROP CONSTRAINT "appointments_status_check",
  DROP CONSTRAINT "appointments_arrived_check",
  ADD CONSTRAINT "appointments_status_check" CHECK ("status" IN (
    'scheduled', 'confirmed', 'arrived', 'completed', 'no_show', 'cancelled', 'rescheduled', 'in_service', 'left')),
  ADD CONSTRAINT "appointments_arrived_check" CHECK (
    ("arrived_at" IS NULL) = ("arrived_by" IS NULL)
    AND ("status" NOT IN ('arrived', 'in_service', 'left') OR "arrived_at" IS NOT NULL)
    AND ("arrived_at" IS NULL OR "status" IN ('arrived', 'in_service', 'completed', 'left'))),
  ADD CONSTRAINT "appointments_kind_check" CHECK ("kind" IN ('scheduled', 'fit_in', 'walk_in')),
  -- O agendamento ocupa horário; a demanda espontânea, nunca; o encaixe, no horário livre ou fora da grade.
  ADD CONSTRAINT "appointments_slotted_check" CHECK (
    ("kind" <> 'scheduled' OR "slotted") AND ("kind" <> 'walk_in' OR NOT "slotted")),
  -- O encaixe extraordinário (fora da grade) tem quem autorizou e o motivo; só ele tem quem autorizou.
  ADD CONSTRAINT "appointments_authorized_check" CHECK (
    ("authorized_by" IS NOT NULL) = ("kind" = 'fit_in' AND NOT "slotted")
    AND ("authorized_by" IS NULL OR "overbook_reason" IS NOT NULL)),
  -- Encaixe e demanda espontânea nascem com a pessoa na unidade.
  ADD CONSTRAINT "appointments_walk_in_arrived_check" CHECK ("kind" = 'scheduled' OR "arrived_at" IS NOT NULL),
  ADD CONSTRAINT "appointments_service_check" CHECK (
    ("service_started_at" IS NULL) = ("service_started_by" IS NULL)
    AND ("status" <> 'in_service' OR "service_started_at" IS NOT NULL)
    AND ("service_started_at" IS NULL OR "status" IN ('in_service', 'completed'))
    AND ("service_started_at" IS NULL OR "arrived_at" IS NOT NULL)),
  ADD CONSTRAINT "appointments_left_check" CHECK (
    ("left_at" IS NOT NULL) = ("status" = 'left') AND ("left_at" IS NULL) = ("left_by" IS NULL)),
  ADD CONSTRAINT "appointments_authorized_by_fkey" FOREIGN KEY ("tenant_id", "authorized_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "appointments_service_started_by_fkey" FOREIGN KEY ("tenant_id", "service_started_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "appointments_left_by_fkey" FOREIGN KEY ("tenant_id", "left_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE OR REPLACE FUNCTION "appointments_guard"() RETURNS trigger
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
    -- O agendamento nasce agendado; o encaixe e a demanda espontânea (M07c) nascem com a chegada, registrada pela
    -- pessoa da sessão, que também é quem autoriza o encaixe extraordinário.
    IF NEW.created_by IS DISTINCT FROM v_user OR NEW.version <> 1
       OR NEW.confirmed_at IS NOT NULL OR NEW.reschedule_requested_at IS NOT NULL
       OR NEW.completed_at IS NOT NULL OR NEW.no_show_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL
       OR NEW.service_started_at IS NOT NULL OR NEW.left_at IS NOT NULL
       OR (NEW.authorized_by IS NOT NULL AND NEW.authorized_by IS DISTINCT FROM v_user)
       OR NOT (
         (NEW.kind = 'scheduled' AND NEW.status = 'scheduled' AND NEW.arrived_at IS NULL)
         OR (NEW.kind IN ('fit_in', 'walk_in') AND NEW.status = 'arrived' AND NEW.arrived_by IS NOT DISTINCT FROM v_user
             AND NEW.rescheduled_from_id IS NULL)
       ) THEN
      RAISE EXCEPTION 'appointment_context: o agendamento nasce agendado (o encaixe, com a chegada), pela pessoa da sessão'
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
      NEW.rescheduled_from_id, NEW.created_by, NEW.created_at, NEW.kind, NEW.slotted, NEW.authorized_by)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.unit_id, OLD.patient_id, OLD.location, OLD.starts_at, OLD.origin, OLD.overbook_reason,
      OLD.rescheduled_from_id, OLD.created_by, OLD.created_at, OLD.kind, OLD.slotted, OLD.authorized_by)
     OR NEW.version <> OLD.version + 1
     OR OLD.status IN ('completed', 'no_show', 'cancelled', 'rescheduled', 'left')
     -- Cada marca é gravada uma vez.
     OR (OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at, NEW.confirmed_via) IS DISTINCT FROM (OLD.confirmed_at, OLD.confirmed_via))
     OR (OLD.arrived_at IS NOT NULL AND (NEW.arrived_at, NEW.arrived_by) IS DISTINCT FROM (OLD.arrived_at, OLD.arrived_by))
     OR (OLD.service_started_at IS NOT NULL
         AND (NEW.service_started_at, NEW.service_started_by) IS DISTINCT FROM (OLD.service_started_at, OLD.service_started_by)) THEN
    RAISE EXCEPTION 'appointment_immutable: o agendamento só muda de situação, uma vez por marca'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'scheduled' AND NEW.status IN ('confirmed', 'arrived', 'no_show', 'cancelled', 'rescheduled', 'completed'))
    OR (OLD.status = 'confirmed' AND NEW.status IN ('arrived', 'no_show', 'cancelled', 'rescheduled', 'completed'))
    OR (OLD.status = 'arrived' AND NEW.status IN ('in_service', 'completed', 'left'))
    OR (OLD.status = 'in_service' AND NEW.status = 'completed')
  ) THEN
    RAISE EXCEPTION 'appointment_transition: mudança de situação do agendamento não permitida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_transition';
  END IF;
  -- Quem registra a chegada, o início do atendimento, a saída, a falta ou o cancelamento é a pessoa da sessão (a falta
  -- do job e o cancelamento pelo sistema vêm sem pessoa).
  IF (NEW.arrived_at IS NOT NULL AND OLD.arrived_at IS NULL AND NEW.arrived_by IS DISTINCT FROM v_user)
     OR (NEW.service_started_at IS NOT NULL AND OLD.service_started_at IS NULL AND NEW.service_started_by IS DISTINCT FROM v_user)
     OR (NEW.left_at IS NOT NULL AND NEW.left_by IS DISTINCT FROM v_user)
     OR (NEW.no_show_at IS NOT NULL AND NEW.no_show_by IS DISTINCT FROM v_user)
     OR (NEW.cancelled_at IS NOT NULL AND NEW.cancelled_by IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'appointment_context: a marca é da pessoa da sessão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_context';
  END IF;
  -- O horário só termina sem dose em aberto (as doses são liberadas ou aplicadas antes); o atendido sem chegada é o
  -- de doses já aplicadas em outra visita.
  IF NEW.status IN ('completed', 'no_show', 'cancelled', 'rescheduled', 'left') THEN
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

-- As doses do encaixe e da demanda espontânea entram no atendimento que nasce com a chegada (o resto, como no M10c).
CREATE OR REPLACE FUNCTION "appointment_items_guard"() RETURNS trigger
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
    -- M07c: também no encaixe e na demanda espontânea, que nascem com a chegada (as doses entram logo depois).
    SELECT EXISTS (
      SELECT 1 FROM public.appointments a
       WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.appointment_id
         AND (a.status IN ('scheduled', 'confirmed')
              OR (a.kind IN ('fit_in', 'walk_in') AND a.status = 'arrived' AND a.version = 1)))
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
  -- O direito (no INSERT ou quando a vacina é vendida na chegada): da mesma pessoa e vacina, ainda a aplicar, vendido
  -- nesta unidade ou noutra do mesmo CNPJ da venda: a dose avulsa em qualquer uma (M10-2), a de pacote nas que a
  -- versão autoriza (M09, Q1). Com a chave da rede ligada (M10c), também nas de outro CNPJ.
  IF NEW.entitlement_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.entitlement_id IS NULL) THEN
    SELECT EXISTS (
      SELECT 1 FROM public.dose_entitlements e
        JOIN public.appointments a ON a.tenant_id = e.tenant_id AND a.id = NEW.appointment_id
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.vaccine_id = NEW.vaccine_id
         AND e.beneficiary_person_id = a.patient_id
         AND e.status IN ('pending', 'scheduled', 'reserved')
         AND (e.sold_unit_id = a.unit_id OR EXISTS (
           SELECT 1 FROM public.sale_items si
             LEFT JOIN public.vaccine_package_versions pv ON pv.tenant_id = si.tenant_id AND pv.id = si.package_version_id
             JOIN public.sales s ON s.tenant_id = si.tenant_id AND s.id = si.sale_id
             JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
            WHERE si.tenant_id = e.tenant_id AND si.id = e.sale_item_id
              -- M10c (ADR-0030): com a chave da rede ligada, também em unidade de outro CNPJ.
              AND (u.legal_entity_id = s.legal_entity_id OR public.intercompany_enabled(e.tenant_id))
              AND (si.item_kind <> 'package' OR a.unit_id = ANY (pv.unit_ids)))))
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'appointment_item_context: a dose é um direito da pessoa, desta vacina, a aplicar nesta unidade'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'appointment_item_context';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- A reserva vale também para a dose de quem está em atendimento (a venda na chegada, M07c).
CREATE OR REPLACE FUNCTION "appointment_reservations_guard"() RETURNS trigger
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
         AND i.status = 'open' AND a.unit_id = NEW.unit_id AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service')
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

-- A vaga de cada horário conta só os ativos que ocupam horário (M07c: também em atendimento).
DROP INDEX "appointments_active_slot_idx";
CREATE INDEX "appointments_active_slot_idx" ON "appointments" ("tenant_id", "unit_id", "starts_at")
  WHERE "status" IN ('scheduled', 'confirmed', 'arrived', 'in_service') AND "slotted";

GRANT UPDATE ("service_started_at", "service_started_by", "left_at", "left_by") ON "appointments" TO sl_app;
-- "Voltar ao padrão da rede" (ADR-0044): a grade própria sai inteira (os horários dela primeiro).
GRANT DELETE ON "unit_schedule_settings" TO sl_app;

COMMENT ON COLUMN "appointments"."kind" IS
  'M07c (ADR-0044): scheduled (agendamento), fit_in (encaixe) ou walk_in (demanda espontânea); não muda.';
COMMENT ON COLUMN "appointments"."slotted" IS
  'Ocupa um horário da grade? O encaixe extraordinário e a demanda espontânea, não (não contam na vaga).';

COMMIT;
