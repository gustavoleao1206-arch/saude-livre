-- =====================================================================
-- C-10 (13/11/2026): o estorno de um recebimento (M04 2.4.6) devolve o pedido de compra à situação
-- anterior (recebido → recebido em parte, enviado ou aprovado). Só muda a função do gatilho; as
-- transições de quem usa a tela continuam as de PURCHASE_ORDER_TRANSITIONS.
-- =====================================================================
CREATE OR REPLACE FUNCTION "purchase_orders_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pedidos de compra não são excluídos (use o cancelamento)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'purchase_orders_draft_on_insert: pedido nasce como rascunho' USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_draft_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.unit_id IS DISTINCT FROM OLD.unit_id OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'purchase_orders_identity_immutable: número, unidade, CNPJ comprador e criação do pedido não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    ok := (OLD.status, NEW.status) IN (
      ('draft', 'submitted'), ('submitted', 'approved'), ('submitted', 'draft'), ('approved', 'sent'),
      ('draft', 'cancelled'), ('submitted', 'cancelled'), ('approved', 'cancelled'), ('sent', 'cancelled'),
      ('approved', 'partially_received'), ('approved', 'received'), ('sent', 'partially_received'),
      ('sent', 'received'), ('partially_received', 'received'), ('partially_received', 'closed'),
      -- C-10: o estorno de um recebimento devolve o pedido à situação anterior.
      ('received', 'partially_received'), ('received', 'sent'), ('received', 'approved'),
      ('partially_received', 'sent'), ('partially_received', 'approved'));
    IF NOT ok THEN
      RAISE EXCEPTION 'purchase_orders_invalid_transition: transição de pedido inválida: % → %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_invalid_transition';
    END IF;
  ELSIF OLD.status <> 'draft' AND (NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.total IS DISTINCT FROM OLD.total
        OR NEW.notes IS DISTINCT FROM OLD.notes OR NEW.expected_on IS DISTINCT FROM OLD.expected_on) THEN
    RAISE EXCEPTION 'purchase_orders_edit_only_draft: o pedido só é editado no rascunho'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_edit_only_draft';
  END IF;
  -- Os autores só crescem (quem editou continua impedido de aprovar).
  IF NOT (OLD.editor_ids <@ NEW.editor_ids) THEN
    RAISE EXCEPTION 'purchase_orders_editors_append_only: a lista de quem editou o pedido não diminui'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'purchase_orders_editors_append_only';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;
