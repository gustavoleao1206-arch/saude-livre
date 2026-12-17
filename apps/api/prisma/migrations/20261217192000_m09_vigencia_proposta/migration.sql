-- A proposta acompanha o item desde o rascunho até a aprovação. Sem reescrever contratos anteriores.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE sale_items
  ADD COLUMN package_offer_from timestamptz(6),
  ADD COLUMN package_offer_until date,
  ADD CONSTRAINT sale_items_package_offer_check CHECK (
    (package_offer_from IS NULL AND package_offer_until IS NULL) OR
    (package_offer_from IS NOT NULL AND item_kind = 'package'
      AND package_version_id IS NOT NULL AND package_term_id IS NOT NULL)
  ) NOT VALID;
COMMIT;
