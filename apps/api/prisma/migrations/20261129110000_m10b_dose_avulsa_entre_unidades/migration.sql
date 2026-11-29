-- M10b (decisão M10-2 do proprietário, 29/11/2026): a dose avulsa já vendida é agendada em qualquer unidade do mesmo
-- CNPJ da venda, como a dose de pacote nas unidades autorizadas (M09, Q1). A venda continua da unidade de origem; a
-- reserva e o consumo do lote são da unidade do agendamento. Só muda a conferência do direito na guarda da dose do
-- agendamento (versão de 20261128200100_m09_agenda_entre_unidades); o resto da função é o mesmo.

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
  -- O direito (no INSERT ou quando a vacina é vendida na chegada): da mesma pessoa e vacina, ainda a aplicar, vendido
  -- nesta unidade ou noutra do mesmo CNPJ da venda: a dose avulsa em qualquer uma (M10-2), a de pacote nas que a
  -- versão autoriza (M09, Q1).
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
            WHERE si.tenant_id = e.tenant_id AND si.id = e.sale_item_id AND u.legal_entity_id = s.legal_entity_id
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
