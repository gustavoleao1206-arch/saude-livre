-- ADR-0067, item 27 (decisão do proprietário, 23/12/2026): quem lançou ou alterou o rascunho não ativa o contrato.
--
-- Só acréscimo. `editor_ids` guarda quem alterou o rascunho, como em `purchase_orders`. Os contratos já ativos não mudam:
-- a regra vale na passagem de rascunho para ativo. `updated_by` cobre o rascunho alterado antes desta migração.

ALTER TABLE "company_contracts"
  ADD COLUMN "editor_ids" uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  ADD CONSTRAINT "company_contracts_editor_ids_check" CHECK (array_position("editor_ids", NULL) IS NULL);

CREATE FUNCTION "company_contracts_activation_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- A lista só cresce, e só no rascunho.
  IF NOT (OLD.editor_ids <@ NEW.editor_ids)
     OR (OLD.status <> 'draft' AND NEW.editor_ids IS DISTINCT FROM OLD.editor_ids) THEN
    RAISE EXCEPTION 'commerce_identity_immutable: quem alterou o rascunho do contrato não sai da lista'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'commerce_identity_immutable';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'active'
     AND (NEW.activated_by IS NOT DISTINCT FROM OLD.created_by
       OR NEW.activated_by IS NOT DISTINCT FROM OLD.updated_by
       OR NEW.activated_by = ANY (NEW.editor_ids)) THEN
    RAISE EXCEPTION 'contract_self_approval: quem lançou ou alterou o contrato não ativa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_self_approval';
  END IF;
  RETURN NEW;
END
$$;
-- Depois de `company_contracts_guard` (ordem alfabética): transição, preço e empresa são conferidos antes.
CREATE TRIGGER "company_contracts_guard_activation" BEFORE UPDATE ON "company_contracts"
  FOR EACH ROW EXECUTE FUNCTION "company_contracts_activation_guard"();

ALTER FUNCTION "company_contracts_activation_guard"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "company_contracts_activation_guard"() FROM PUBLIC, sl_app, sl_readonly;
