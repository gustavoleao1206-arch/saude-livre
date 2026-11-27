-- M09 Pacotes, C-19b (ADR-0016; `.ai/architecture/M09-pacotes.md`, 3.4): a troca de vacina do pacote (P6) e o
-- cancelamento das doses do pacote com a devolução do P4.
-- - sale_requests: o tipo `package_swap`, com a dose, a vacina de antes e a nova (decidido por outra pessoa, como
--   os outros pedidos).
-- - dose_entitlements: a dose pendente de pacote troca de vacina, só pela mesma linha do cartão; o preço avulso e o
--   rateio não mudam. A guarda é a do M07a, com essa regra a mais.

ALTER TABLE "sale_requests"
  ADD COLUMN "swap_entitlement_id" UUID,
  ADD COLUMN "swap_from_vaccine_id" UUID,
  ADD COLUMN "swap_vaccine_id" UUID;
ALTER TABLE "sale_requests" ADD CONSTRAINT "sale_requests_tenant_id_swap_entitlement_id_fkey"
  FOREIGN KEY ("tenant_id", "swap_entitlement_id") REFERENCES "dose_entitlements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_requests" ADD CONSTRAINT "sale_requests_tenant_id_swap_from_vaccine_id_fkey"
  FOREIGN KEY ("tenant_id", "swap_from_vaccine_id") REFERENCES "vaccines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_requests" ADD CONSTRAINT "sale_requests_tenant_id_swap_vaccine_id_fkey"
  FOREIGN KEY ("tenant_id", "swap_vaccine_id") REFERENCES "vaccines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_requests" DROP CONSTRAINT "sale_requests_kind_check";
ALTER TABLE "sale_requests" ADD CONSTRAINT "sale_requests_kind_check"
  CHECK ("kind" IN ('discount', 'payment_correction', 'cancellation', 'package_swap'));
ALTER TABLE "sale_requests" ADD CONSTRAINT "sale_requests_swap_check" CHECK (
  ("kind" = 'package_swap') = ("swap_entitlement_id" IS NOT NULL)
  AND ("swap_entitlement_id" IS NULL) = ("swap_vaccine_id" IS NULL)
  AND ("swap_entitlement_id" IS NULL) = ("swap_from_vaccine_id" IS NULL)
  AND ("swap_vaccine_id" IS NULL OR "swap_vaccine_id" <> "swap_from_vaccine_id"));

-- A troca de vacina da dose (só por coluna; a guarda decide quando vale).
GRANT UPDATE ("vaccine_id") ON "dose_entitlements" TO sl_app;

CREATE OR REPLACE FUNCTION "dose_entitlements_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active uuid;
  v_item uuid;
  v_reserved boolean := false;
  v_old_group text;
  v_new_group text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'dose_entitlements não é excluído' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.sale_id, NEW.sale_item_id, NEW.company_id, NEW.dose_index,
      NEW.intent, NEW.sold_unit_id, NEW.created_at, NEW.package_item_position, NEW.list_price, NEW.allocated_amount)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.sale_id, OLD.sale_item_id, OLD.company_id, OLD.dose_index,
      OLD.intent, OLD.sold_unit_id, OLD.created_at, OLD.package_item_position, OLD.list_price, OLD.allocated_amount) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: o direito de dose não muda de venda, vacina nem unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  -- M09 (P6): só a dose PENDENTE de pacote troca de vacina, por outra da mesma linha do cartão (preço e rateio iguais).
  IF NEW.vaccine_id IS DISTINCT FROM OLD.vaccine_id THEN
    IF OLD.package_item_position IS NULL OR OLD.status <> 'pending' OR NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'commerce_identity_immutable: o direito de dose não muda de venda, vacina nem unidade'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
    END IF;
    SELECT v.card_group INTO v_old_group FROM public.vaccines v
     WHERE v.tenant_id = OLD.tenant_id AND v.id = OLD.vaccine_id;
    SELECT v.card_group INTO v_new_group FROM public.vaccines v
     WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.vaccine_id;
    IF v_old_group IS NULL OR v_new_group IS DISTINCT FROM v_old_group THEN
      RAISE EXCEPTION 'package_swap_other_line: a troca no pacote é pela mesma linha do cartão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'package_swap_other_line';
    END IF;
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
