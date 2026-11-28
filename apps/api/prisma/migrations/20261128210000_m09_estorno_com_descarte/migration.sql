-- M09 Pacotes, C-26 (pedido de 28/11/2026, teste 10): estorno da aplicação com o produto descartado. Lançamento feito
-- por engano quando o produto foi descartado: a pessoa recupera a dose contratada (a dose volta a "a aplicar") e o lote
-- registra a perda física. No razão, a devolução da dose (application_reversal, +1) e logo a perda (loss, -1); a
-- aplicação aponta a perda. A guarda (20261122000100_m08_guarda_tenant) passa a conferir esse movimento.

ALTER TABLE "vaccine_applications" ADD COLUMN "reversal_loss_movement_id" UUID;
ALTER TABLE "vaccine_applications"
  ADD CONSTRAINT "vaccine_applications_reversal_loss_key" UNIQUE ("tenant_id", "reversal_loss_movement_id"),
  ADD CONSTRAINT "vaccine_applications_reversal_loss_fkey" FOREIGN KEY ("tenant_id", "reversal_loss_movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "vaccine_applications_reversal_loss_check"
    CHECK ("reversal_loss_movement_id" IS NULL OR "reversed_at" IS NOT NULL);
COMMENT ON COLUMN "vaccine_applications"."reversal_loss_movement_id" IS
  'M09 (C-26): perda física do produto descartado no estorno; nulo = a dose voltou ao estoque.';
GRANT UPDATE ("reversal_loss_movement_id") ON "vaccine_applications" TO sl_app;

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
  -- Linha de outro tenant: o RLS recusa (WITH CHECK) sem a guarda se adiantar, como nas guardas do M06.
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Quem aplica é quem está na sessão, com o registro profissional em vigor.
    SELECT EXISTS (
      SELECT 1 FROM public.professional_registries r
       WHERE r.tenant_id = NEW.tenant_id AND r.user_id = NEW.applied_by
         AND (r.council, r.number, r.uf) = (NEW.vaccinator_council, NEW.vaccinator_number, NEW.vaccinator_uf))
      INTO v_ok;
    IF NEW.applied_by IS DISTINCT FROM v_user OR NOT v_ok THEN
      RAISE EXCEPTION 'application_context: vacinador sem registro profissional ou fora da sessão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    -- O direito de dose: pendente (ou reservado), da mesma pessoa e da mesma vacina.
    SELECT EXISTS (
      SELECT 1 FROM public.dose_entitlements e
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.status IN ('pending', 'reserved')
         AND e.beneficiary_person_id = NEW.patient_person_id AND e.vaccine_id = NEW.vaccine_id)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_context: direito de dose indisponível para esta pessoa e vacina'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    -- O lote é da apresentação, que é da vacina; o movimento é o consumo de uma dose desse lote na unidade.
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
    IF NEW.reversed_at IS NOT NULL OR NEW.reversal_loss_movement_id IS NOT NULL THEN
      RAISE EXCEPTION 'application_context: a aplicação nasce sem estorno'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: só o estorno, uma vez, por quem está na sessão, com a devolução da dose ao mesmo lote.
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
  -- M09 (C-26): produto descartado — a perda física de uma dose do mesmo lote e unidade, por quem estorna.
  IF NEW.reversal_loss_movement_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.stock_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.reversal_loss_movement_id AND m.kind = 'loss'
         AND m.lot_id = NEW.lot_id AND m.unit_id = NEW.unit_id AND m.on_hand_delta = -1 AND m.recorded_by = v_user)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_immutable: o descarte é a perda de uma dose do mesmo lote e unidade, por quem estorna'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_immutable';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
