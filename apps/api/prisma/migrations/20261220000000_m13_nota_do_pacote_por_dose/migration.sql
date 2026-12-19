-- M13 (ADR-0055 §4, contratos 0.74.0): o momento da nota do pacote, por CNPJ. "No pagamento" é o que já existia e fica
-- para todos. "Em cada dose aplicada": o que não é pacote sai em uma nota no pagamento, e cada dose de pacote aplicada
-- põe na fila uma nota só dela. As vendas que já existem ficam "no pagamento", e nenhuma nota muda.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "fiscal_settings" ADD COLUMN "package_note_timing" TEXT NOT NULL DEFAULT 'payment'
  CONSTRAINT "fiscal_settings_package_note_timing_check" CHECK ("package_note_timing" IN ('payment', 'application'));

-- A escolha gravada na venda quando ela é quitada; nula enquanto ela não foi quitada. As vendas que já existem ficam "no
-- pagamento" (o padrão vale só para preenchê-las, sem reescrever a tabela nem acionar os gatilhos da venda): a nota delas
-- pode ter saído fora do sistema, e a configuração de amanhã não muda isso.
ALTER TABLE "sales" ADD COLUMN "package_note_timing" TEXT DEFAULT 'payment'
  CONSTRAINT "sales_package_note_timing_check" CHECK ("package_note_timing" IN ('payment', 'application'));
ALTER TABLE "sales" ALTER COLUMN "package_note_timing" DROP DEFAULT;

ALTER TABLE "fiscal_documents"
  ADD COLUMN "entitlement_id" UUID,
  -- O dia do serviço, quando não é o da entrada na fila (a dose aplicada).
  ADD COLUMN "competence_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "fiscal_documents_entitlement_fkey" FOREIGN KEY ("tenant_id", "entitlement_id")
    REFERENCES "dose_entitlements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Uma nota válida (ou na fila) por venda e uma por dose; a cancelada não conta (substituição).
DROP INDEX "fiscal_documents_active_sale_key";
CREATE UNIQUE INDEX "fiscal_documents_active_sale_key"
  ON "fiscal_documents" ("tenant_id", "sale_id", "kind") WHERE "status" <> 'cancelled' AND "entitlement_id" IS NULL;
CREATE UNIQUE INDEX "fiscal_documents_active_dose_key"
  ON "fiscal_documents" ("tenant_id", "entitlement_id", "kind")
  WHERE "status" <> 'cancelled' AND "entitlement_id" IS NOT NULL;
CREATE INDEX "fiscal_documents_entitlement_idx"
  ON "fiscal_documents" ("tenant_id", "entitlement_id") WHERE "entitlement_id" IS NOT NULL;

-- =====================================================================
-- 1. A escolha é gravada na venda quando ela é quitada, pela configuração do CNPJ naquele momento, e não muda mais.
--    Roda depois de "sales_payment_status_on_total" (ordem alfabética dos gatilhos), que recalcula a situação.
-- =====================================================================
CREATE FUNCTION "sales_package_note_timing"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.package_note_timing := OLD.package_note_timing;
  IF OLD.package_note_timing IS NULL AND NEW.payment_status IN ('paid', 'partially_refunded')
     AND OLD.payment_status NOT IN ('paid', 'partially_refunded') THEN
    -- A venda que já teve a nota no pagamento continua assim (pagamento corrigido e feito de novo).
    IF EXISTS (SELECT 1 FROM public.fiscal_documents d WHERE d.tenant_id = NEW.tenant_id AND d.sale_id = NEW.id) THEN
      NEW.package_note_timing := 'payment';
    ELSE
      SELECT f.package_note_timing INTO NEW.package_note_timing FROM public.fiscal_settings f
       WHERE f.tenant_id = NEW.tenant_id AND f.legal_entity_id = NEW.legal_entity_id;
      NEW.package_note_timing := coalesce(NEW.package_note_timing, 'payment');
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sales_payment_status_then_note_timing" BEFORE UPDATE ON "sales"
  FOR EACH ROW EXECUTE FUNCTION "sales_package_note_timing"();

-- O valor da nota da venda: o total ou, com a nota do pacote por dose, só o que não é pacote.
CREATE FUNCTION "sale_note_amount"(p_tenant uuid, p_sale uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.total - CASE WHEN s.package_note_timing = 'application' THEN
           coalesce((SELECT sum(i.total) FROM public.sale_items i
                      WHERE i.tenant_id = s.tenant_id AND i.sale_id = s.id AND i.item_kind = 'package'), 0) ELSE 0 END
    FROM public.sales s WHERE s.tenant_id = p_tenant AND s.id = p_sale
$$;

-- =====================================================================
-- 2. Guarda da nota: a dose também não muda; o reenvio da que não saiu passa a usar o valor e o dia atuais.
-- =====================================================================
CREATE OR REPLACE FUNCTION "fiscal_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_resnapshot boolean;
  v_reserve boolean;
  v_store boolean;
  v_freeze boolean;
  v_revalue boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_documents não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.number IS NOT NULL OR NEW.attempts <> 0 OR NEW.dps_id IS NOT NULL
       OR NEW.nfse_xml_sealed IS NOT NULL OR NEW.snapshot_id IS NOT NULL OR NEW.dps_environment IS NOT NULL THEN
      RAISE EXCEPTION 'fiscal_document_context: a nota nasce na fila' USING ERRCODE = 'check_violation',
        CONSTRAINT = 'fiscal_document_context';
    END IF;
    -- A nota da dose é de uma dose de pacote desta venda.
    IF NEW.entitlement_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.dose_entitlements e
          WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.sale_id = NEW.sale_id
            AND e.package_item_position IS NOT NULL) THEN
      RAISE EXCEPTION 'fiscal_document_context: a nota por dose é de uma dose de pacote da venda'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_document_context';
    END IF;
    RETURN NEW;
  END IF;
  v_resnapshot := OLD.status = 'rejected' AND NEW.status = 'queued';
  -- ADR-0055 §4: o reenvio de uma nota que não saiu usa o valor e o dia atuais. A consulta de uma DPS que pode ter sido
  -- aceita conserva os dois.
  v_revalue := v_resnapshot AND OLD.rejection_code IS DISTINCT FROM 'NFSE-CONFERIR';
  -- C-21c: o emissor nacional reserva a série, o número, o Id e o ambiente da DPS uma vez, com a nota em processing.
  v_reserve := OLD.status = 'processing' AND NEW.status = 'processing' AND OLD.dps_id IS NULL
    AND NEW.dps_id IS NOT NULL AND NEW.dps_series IS NOT NULL AND NEW.dps_number IS NOT NULL
    AND NEW.dps_environment IS NOT NULL;
  -- ADR-0049: o retrato, uma vez, em processing (e os tributos dele).
  v_freeze := OLD.status = 'processing' AND NEW.status = 'processing' AND OLD.snapshot_id IS NULL
    AND NEW.snapshot_id IS NOT NULL AND NOT v_reserve;
  -- XML da NFS-e (cifrado): gravado uma vez, na autorização ou depois (sob demanda), e nunca trocado.
  v_store := OLD.nfse_xml_sealed IS NULL AND NEW.nfse_xml_sealed IS NOT NULL AND NEW.nfse_xml_stored_at IS NOT NULL
    AND NEW.status IN ('authorized', 'cancelled');
  IF (NEW.tenant_id, NEW.id, NEW.kind, NEW.sale_id, NEW.unit_id, NEW.legal_entity_id, NEW.taker_kind,
      NEW.taker_person_id, NEW.taker_company_id, NEW.taker_name, NEW.created_at, NEW.entitlement_id)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.kind, OLD.sale_id, OLD.unit_id, OLD.legal_entity_id, OLD.taker_kind,
      OLD.taker_person_id, OLD.taker_company_id, OLD.taker_name, OLD.created_at, OLD.entitlement_id)
     OR (NOT v_revalue AND NEW.amount IS DISTINCT FROM OLD.amount)
     OR (NOT (v_revalue OR v_freeze) AND NEW.competence_at IS DISTINCT FROM OLD.competence_at)
     OR (NOT (v_resnapshot OR v_freeze) AND (NEW.iss_rate, NEW.iss_amount, NEW.cbs_rate, NEW.cbs_amount, NEW.ibs_rate,
         NEW.ibs_amount, NEW.service_code) IS DISTINCT FROM (OLD.iss_rate, OLD.iss_amount, OLD.cbs_rate,
         OLD.cbs_amount, OLD.ibs_rate, OLD.ibs_amount, OLD.service_code))
     OR NOT (
       (OLD.status, NEW.status) IN (('queued', 'processing'), ('processing', 'authorized'), ('processing', 'rejected'),
         ('processing', 'queued'), ('rejected', 'queued'), ('authorized', 'cancelled'))
       OR (OLD.status = NEW.status AND OLD.status = 'queued')
       OR v_reserve
       OR v_freeze
       OR (OLD.status = NEW.status AND OLD.status IN ('authorized', 'cancelled') AND v_store))
     OR (NOT v_store AND (NEW.nfse_xml_sealed, NEW.nfse_xml_stored_at)
         IS DISTINCT FROM (OLD.nfse_xml_sealed, OLD.nfse_xml_stored_at))
     OR (OLD.status = 'cancelled' AND (NEW.cancelled_at, NEW.cancelled_by, NEW.cancel_reason)
         IS DISTINCT FROM (OLD.cancelled_at, OLD.cancelled_by, OLD.cancel_reason))
     OR (NOT v_reserve AND (NEW.dps_series, NEW.dps_number, NEW.dps_id, NEW.dps_environment)
         IS DISTINCT FROM (OLD.dps_series, OLD.dps_number, OLD.dps_id, OLD.dps_environment))
     OR (NOT v_freeze AND NOT (v_resnapshot AND NEW.snapshot_id IS NULL)
         AND NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id)
     OR (OLD.status = 'authorized' AND (NEW.number, NEW.access_key, NEW.issued_at, NEW.environment)
         IS DISTINCT FROM (OLD.number, OLD.access_key, OLD.issued_at, OLD.environment))
     OR (NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND NEW.cancelled_by IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'fiscal_document_immutable: mudança de nota não permitida (%→%)', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fiscal_document_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- =====================================================================
-- 3. A nota da venda no pagamento (ADR-0015, F4): sem os pacotes, quando a nota deles sai por dose.
-- =====================================================================
CREATE FUNCTION "fiscal_queue_note"(p_tenant uuid, p_sale uuid, p_entitlement uuid, p_amount numeric,
  p_competence timestamptz) RETURNS boolean
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  f public.fiscal_settings%ROWTYPE;
  s record;
  d record;
  v_name text;
BEGIN
  -- Rede suspensa ou encerrada não põe nota na fila.
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = p_tenant) THEN
    RETURN false;
  END IF;
  SELECT x.unit_id, x.legal_entity_id, x.customer_kind = 'company' AS company, x.company_id, x.payer_person_id INTO s
    FROM public.sales x WHERE x.tenant_id = p_tenant AND x.id = p_sale;
  IF NOT FOUND OR p_amount IS NULL OR p_amount <= 0 THEN
    RETURN false;
  END IF;
  SELECT * INTO f FROM public.fiscal_settings x
   WHERE x.tenant_id = p_tenant AND x.legal_entity_id = s.legal_entity_id AND x.enabled;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT x.id, x.status, x.rejection_code INTO d FROM public.fiscal_documents x
   WHERE x.tenant_id = p_tenant AND x.sale_id = p_sale AND x.entitlement_id IS NOT DISTINCT FROM p_entitlement
     AND x.status <> 'cancelled' FOR UPDATE;
  IF FOUND THEN
    -- A dose estornada antes de emitir e aplicada de novo: a mesma nota volta à fila, com o valor e o dia de agora.
    IF d.status = 'rejected' AND d.rejection_code = 'DOSE-ESTORNADA' THEN
      UPDATE public.fiscal_documents x
         SET status = 'queued', amount = p_amount, competence_at = p_competence, snapshot_id = NULL,
             service_code = f.service_code, iss_rate = f.iss_rate, iss_amount = round(p_amount * f.iss_rate / 100, 2),
             cbs_rate = f.cbs_rate, cbs_amount = round(p_amount * f.cbs_rate / 100, 2),
             ibs_rate = f.ibs_rate, ibs_amount = round(p_amount * f.ibs_rate / 100, 2),
             rejection_code = NULL, rejection_message = NULL, next_attempt_at = now(), updated_at = now()
       WHERE x.id = d.id;
      RETURN true;
    END IF;
    RETURN false;
  END IF;
  -- Sem tomador, sem nota automática (o financeiro põe na fila à mão depois de corrigir a venda).
  IF (s.company AND s.company_id IS NULL) OR (NOT s.company AND s.payer_person_id IS NULL) THEN
    RETURN false;
  END IF;
  IF s.company THEN
    SELECT c.corporate_name INTO v_name FROM public.client_companies c WHERE c.tenant_id = p_tenant AND c.id = s.company_id;
  ELSE
    SELECT p.full_name INTO v_name FROM public.patients p WHERE p.tenant_id = p_tenant AND p.id = s.payer_person_id;
  END IF;
  INSERT INTO public.fiscal_documents (tenant_id, sale_id, entitlement_id, competence_at, unit_id, legal_entity_id,
    taker_kind, taker_person_id, taker_company_id, taker_name, amount, iss_rate, iss_amount, cbs_rate, cbs_amount,
    ibs_rate, ibs_amount, service_code)
  VALUES (p_tenant, p_sale, p_entitlement, p_competence, s.unit_id, s.legal_entity_id,
    CASE WHEN s.company THEN 'company' ELSE 'person' END,
    CASE WHEN s.company THEN NULL ELSE s.payer_person_id END,
    CASE WHEN s.company THEN s.company_id ELSE NULL END,
    coalesce(v_name, 'Consumidor'), p_amount,
    f.iss_rate, round(p_amount * f.iss_rate / 100, 2),
    f.cbs_rate, round(p_amount * f.cbs_rate / 100, 2),
    f.ibs_rate, round(p_amount * f.ibs_rate / 100, 2),
    f.service_code);
  RETURN true;
END
$$;

CREATE OR REPLACE FUNCTION "fiscal_enqueue_paid_sale"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Um problema fiscal nunca impede o pagamento: a falha vira aviso no log do banco (a venda fica sem nota e aparece
  -- para o financeiro pôr na fila à mão).
  BEGIN
    PERFORM public.fiscal_queue_note(NEW.tenant_id, NEW.id, NULL, public.sale_note_amount(NEW.tenant_id, NEW.id), NULL);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fiscal_enqueue_paid_sale: venda % sem nota na fila (%)', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END
$$;

-- =====================================================================
-- 4. A nota da dose de pacote aplicada, na venda quitada com essa escolha. Roda na transação de quem aplica (sl_app,
--    mesma rede pelo RLS). O estorno não precisa de gatilho: a fila confere a aplicação na hora de emitir.
-- =====================================================================
CREATE FUNCTION "fiscal_enqueue_applied_dose"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_sale uuid;
BEGIN
  -- Um problema fiscal nunca impede a vacinação: a falha vira aviso, e a dose aparece sem nota para o financeiro.
  BEGIN
    SELECT s.id INTO v_sale
      FROM public.dose_entitlements e JOIN public.sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
     WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.package_item_position IS NOT NULL
       AND s.package_note_timing = 'application' AND s.status = 'confirmed';
    IF FOUND THEN
      PERFORM public.fiscal_queue_note(NEW.tenant_id, v_sale, NEW.entitlement_id,
        (SELECT d.amount FROM public.sale_dose_amounts(NEW.tenant_id, v_sale) d
          WHERE d.entitlement_id = NEW.entitlement_id), NEW.applied_at);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fiscal_enqueue_applied_dose: dose % sem nota na fila (%)', NEW.entitlement_id, SQLERRM;
  END;
  RETURN NULL;
END
$$;
CREATE TRIGGER "vaccine_applications_fiscal_enqueue" AFTER INSERT ON "vaccine_applications"
  FOR EACH ROW EXECUTE FUNCTION "fiscal_enqueue_applied_dose"();

GRANT UPDATE ("amount", "competence_at") ON "fiscal_documents" TO sl_app;
REVOKE ALL ON FUNCTION "sales_package_note_timing"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "fiscal_enqueue_applied_dose"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "sale_note_amount"(uuid, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "sale_note_amount"(uuid, uuid) TO sl_app;
REVOKE ALL ON FUNCTION "fiscal_queue_note"(uuid, uuid, uuid, numeric, timestamptz) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "fiscal_queue_note"(uuid, uuid, uuid, numeric, timestamptz) TO sl_app;
COMMIT;
