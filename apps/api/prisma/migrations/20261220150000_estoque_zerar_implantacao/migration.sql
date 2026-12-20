-- ADR-0045, adendo de 20/12/2026: zerar o saldo inicial na implantação.
-- Decisão do proprietário: "zere o estoque da ponta verde uma vez que o estoque é ficticio e nao precisa de aprovacao da Carolina".
--
-- Quem contou continua sem aprovar o inventário, salvo quando a contagem só zera o cadastro pendente de uma unidade que ainda está
-- na implantação (nenhum movimento de lote além do saldo inicial, a mesma regra da decisão 17). A API ainda exige que seja o
-- administrador da rede (`stock-onboarding.ts`). Nenhum dado muda aqui.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION "stock_inventory_zeroes_onboarding"(p_tenant uuid, p_inventory uuid, p_unit uuid, p_scope text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p_scope = 'full'
     AND NOT EXISTS (SELECT 1 FROM public.stock_inventory_counts c WHERE c.tenant_id = p_tenant AND c.inventory_id = p_inventory)
     AND coalesce((SELECT bool_and(c.counted_doses = 0) FROM public.stock_inventory_pending_counts c
                    WHERE c.tenant_id = p_tenant AND c.inventory_id = p_inventory), false)
     AND NOT EXISTS (SELECT 1 FROM public.stock_movements m
                      WHERE m.tenant_id = p_tenant AND m.unit_id = p_unit AND m.kind <> 'opening');
$$;
REVOKE ALL ON FUNCTION "stock_inventory_zeroes_onboarding"(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "stock_inventory_zeroes_onboarding"(uuid, uuid, uuid, text) TO sl_app;

CREATE OR REPLACE FUNCTION "stock_inventories_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'inventários não são excluídos (use o cancelamento)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'stock_inventories_open_on_insert: inventário nasce aberto' USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_open_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.scope IS DISTINCT FROM OLD.scope THEN
    RAISE EXCEPTION 'stock_inventories_identity_immutable: unidade, tipo e abertura do inventário não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND (OLD.status, NEW.status) NOT IN (
       ('open', 'submitted'), ('open', 'closed'), ('open', 'cancelled'), ('submitted', 'approved'),
       ('submitted', 'cancelled')) THEN
    RAISE EXCEPTION 'stock_inventories_invalid_transition: transição de inventário inválida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_invalid_transition';
  END IF;
  -- ADR-0038: só a conferência do dia fecha sozinha, e só quando nenhuma contagem difere do esperado.
  IF NEW.status = 'closed' AND OLD.status <> 'closed' AND (NEW.scope <> 'daily' OR EXISTS (
       SELECT 1 FROM public.stock_inventory_counts c
        WHERE c.tenant_id = NEW.tenant_id AND c.inventory_id = NEW.id AND c.counted_doses <> c.expected_doses)) THEN
    RAISE EXCEPTION 'stock_inventories_close_with_difference: com diferença, a contagem vai para a aprovação'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_close_with_difference';
  END IF;
  -- Quem contou (agora ou numa contagem que outra pessoa substituiu) nunca sai da lista.
  IF NOT (OLD.counter_ids <@ NEW.counter_ids) THEN
    RAISE EXCEPTION 'stock_inventories_counters_append_only: quem contou não sai da lista do inventário'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_counters_append_only';
  END IF;
  -- ADR-0045, adendo de 20/12/2026: na implantação, quem contou aprova só a contagem que zera o cadastro pendente.
  IF NEW.status = 'approved' AND OLD.status <> 'approved' AND (NEW.approved_by = ANY (NEW.counter_ids) OR EXISTS (
       SELECT 1 FROM public.stock_inventory_counts c
        WHERE c.tenant_id = NEW.tenant_id AND c.inventory_id = NEW.id AND c.counted_by = NEW.approved_by))
     AND NOT public.stock_inventory_zeroes_onboarding(NEW.tenant_id, NEW.id, NEW.unit_id, NEW.scope) THEN
    RAISE EXCEPTION 'stock_inventories_approver_not_counter: quem contou não aprova o inventário'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_approver_not_counter';
  END IF;
  -- ADR-0038: a contagem enviada só é cancelada por quem não contou (como a aprovação).
  IF NEW.status = 'cancelled' AND OLD.status = 'submitted' AND (NEW.cancelled_by = ANY (NEW.counter_ids) OR EXISTS (
       SELECT 1 FROM public.stock_inventory_counts c
        WHERE c.tenant_id = NEW.tenant_id AND c.inventory_id = NEW.id AND c.counted_by = NEW.cancelled_by)) THEN
    RAISE EXCEPTION 'stock_inventories_approver_not_counter: quem contou não cancela a contagem enviada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_approver_not_counter';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;

COMMIT;
