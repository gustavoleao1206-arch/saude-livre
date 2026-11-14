-- C-11 (M04 2.4.10, controle duplo do inventário): TODAS as pessoas que contaram.
--
-- A contagem de um lote pode ser substituída por outra pessoa. Antes, só a última pessoa de cada
-- lote ficava em `stock_inventory_counts.counted_by`, e quem contou primeiro e teve a contagem
-- substituída podia aprovar o inventário. Agora `counter_ids` guarda todas as pessoas que contaram.
-- Só cresce (gatilho), e o gatilho recusa a aprovação por qualquer uma delas.
ALTER TABLE "stock_inventories" ADD COLUMN "counter_ids" UUID[] NOT NULL DEFAULT '{}';

-- Inventários existentes: quem aparece nas contagens (o gatilho de versão fica de fora só aqui).
ALTER TABLE "stock_inventories" DISABLE TRIGGER "stock_inventories_guard";
UPDATE "stock_inventories" i
   SET "counter_ids" = coalesce((SELECT array_agg(DISTINCT c."counted_by") FROM "stock_inventory_counts" c
                                  WHERE c."tenant_id" = i."tenant_id" AND c."inventory_id" = i."id"), '{}');
ALTER TABLE "stock_inventories" ENABLE TRIGGER "stock_inventories_guard";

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
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at OR NEW.opened_by IS DISTINCT FROM OLD.opened_by THEN
    RAISE EXCEPTION 'stock_inventories_identity_immutable: unidade e abertura do inventário não mudam'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_identity_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND (OLD.status, NEW.status) NOT IN (
       ('open', 'submitted'), ('open', 'cancelled'), ('submitted', 'approved'), ('submitted', 'cancelled')) THEN
    RAISE EXCEPTION 'stock_inventories_invalid_transition: transição de inventário inválida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_invalid_transition';
  END IF;
  -- Quem contou (agora ou numa contagem que outra pessoa substituiu) nunca sai da lista.
  IF NOT (OLD.counter_ids <@ NEW.counter_ids) THEN
    RAISE EXCEPTION 'stock_inventories_counters_append_only: quem contou não sai da lista do inventário'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_counters_append_only';
  END IF;
  IF NEW.status = 'approved' AND OLD.status <> 'approved' AND (NEW.approved_by = ANY (NEW.counter_ids) OR EXISTS (
       SELECT 1 FROM public.stock_inventory_counts c
        WHERE c.tenant_id = NEW.tenant_id AND c.inventory_id = NEW.id AND c.counted_by = NEW.approved_by)) THEN
    RAISE EXCEPTION 'stock_inventories_approver_not_counter: quem contou não aprova o inventário'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_inventories_approver_not_counter';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'supplies_version_increment: a versão deve subir de 1 em 1 a cada alteração'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'supplies_version_increment';
  END IF;
  RETURN NEW;
END
$$;
