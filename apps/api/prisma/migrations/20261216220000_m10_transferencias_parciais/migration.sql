-- M10. O histórico anterior permanece intacto. Novos recebimentos registram
-- versão e temperatura junto ao vínculo imutável com o movimento de entrada.
BEGIN;

ALTER TABLE "stock_transfers"
  ADD COLUMN "approved_at" TIMESTAMPTZ(6),
  ADD COLUMN "approved_by" UUID,
  ADD CONSTRAINT "stock_transfers_approved_by_fkey" FOREIGN KEY ("tenant_id", "approved_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "stock_transfers_approval_check" CHECK (
    (("approved_at" IS NULL) = ("approved_by" IS NULL))
    AND ("approved_at" IS NULL OR "requested_at" IS NOT NULL));
GRANT UPDATE ("approved_at", "approved_by") ON "stock_transfers" TO sl_app;

ALTER TABLE "stock_transfer_movements"
  ADD COLUMN "arrival_temperature" NUMERIC(4, 1),
  ADD COLUMN "receipt_version" INTEGER,
  ADD CONSTRAINT "stock_transfer_movements_receipt_check" CHECK (
    ("arrival_temperature" IS NULL AND "receipt_version" IS NULL)
    OR ("role" = 'receipt' AND "arrival_temperature" IS NOT NULL AND "arrival_temperature" BETWEEN -90 AND 60
        AND "receipt_version" IS NOT NULL AND "receipt_version" > 1));

-- Um único crédito por lote em cada versão de chegada. O índice parcial não
-- alcança vínculos antigos, nem os bloqueios gerados junto da entrada.
CREATE UNIQUE INDEX "stock_transfer_movements_receipt_version_key"
  ON "stock_transfer_movements" ("tenant_id", "line_id", "receipt_version")
  WHERE "receipt_version" IS NOT NULL;

-- Uma parcela válida pode ter entrado antes do vencimento do restante.
ALTER TABLE "stock_transfer_lines"
  DROP CONSTRAINT "stock_transfer_lines_doses_check",
  ADD CONSTRAINT "stock_transfer_lines_doses_check" CHECK (
    "doses_sent" BETWEEN 1 AND 100000
    AND (("doses_counted" IS NULL) = ("doses_received" IS NULL))
    AND ("doses_counted" IS NULL OR "doses_counted" BETWEEN 0 AND "doses_sent")
    AND ("doses_received" IS NULL OR "doses_received" BETWEEN 0 AND "doses_counted")
    AND (NOT "expired_in_transit" OR ("doses_received" IS NOT NULL AND "doses_received" < "doses_sent"))
    AND ("expired_in_transit" OR "doses_received" IS NULL OR "doses_received" = "doses_counted"));

CREATE OR REPLACE FUNCTION "stock_transfers_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock_transfers não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Nasce pedida ou já enviada, com os CNPJs que as unidades têm agora.
    SELECT EXISTS (
      SELECT 1 FROM public.units f JOIN public.units t ON t.tenant_id = f.tenant_id
       WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.from_unit_id AND t.id = NEW.to_unit_id
         AND f.legal_entity_id = NEW.from_legal_entity_id AND t.legal_entity_id = NEW.to_legal_entity_id)
      INTO v_ok;
    IF NOT v_ok OR NEW.status NOT IN ('requested', 'in_transit') OR NEW.version <> 1 OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock_transfer_state: a transferência nasce pedida ou enviada, com os CNPJs das unidades'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.number, NEW.from_unit_id, NEW.to_unit_id, NEW.from_legal_entity_id,
      NEW.to_legal_entity_id, NEW.request_note, NEW.requested_at, NEW.requested_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.number, OLD.from_unit_id, OLD.to_unit_id, OLD.from_legal_entity_id,
      OLD.to_legal_entity_id, OLD.request_note, OLD.requested_at, OLD.requested_by, OLD.created_at)
     OR NEW.version <> OLD.version + 1
     OR NOT (
       (OLD.status = 'requested' AND NEW.status IN ('in_transit', 'rejected', 'cancelled'))
       OR (OLD.status = 'requested' AND NEW.status = 'requested' AND OLD.approved_at IS NULL AND NEW.approved_at IS NOT NULL)
       OR (OLD.status = 'in_transit' AND NEW.status IN ('in_transit', 'received', 'discrepancy', 'cancelled'))
       OR (OLD.status = 'discrepancy' AND NEW.status = 'resolved'))
     -- A aprovação tem seu próprio passo. Nenhum carimbo anterior muda.
     OR (NEW.status <> 'requested' AND
         (NEW.approved_at, NEW.approved_by) IS DISTINCT FROM (OLD.approved_at, OLD.approved_by))
     OR (OLD.dispatched_at IS NOT NULL AND (NEW.dispatched_at, NEW.dispatched_by, NEW.dispatch_temperature,
         NEW.nfe_key, NEW.dispatch_note) IS DISTINCT FROM (OLD.dispatched_at, OLD.dispatched_by,
         OLD.dispatch_temperature, OLD.nfe_key, OLD.dispatch_note))
     OR (OLD.received_at IS NOT NULL AND (NEW.received_at, NEW.received_by, NEW.arrival_temperature,
         NEW.arrival_out_of_range) IS DISTINCT FROM (OLD.received_at, OLD.received_by, OLD.arrival_temperature,
         OLD.arrival_out_of_range)) THEN
    RAISE EXCEPTION 'stock_transfer_state: transição de situação não permitida'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  -- Um cancelamento integral não pode repor na origem algo já creditado no destino.
  IF NEW.status = 'cancelled' AND EXISTS (
      SELECT 1 FROM public.stock_transfer_lines l WHERE l.tenant_id = NEW.tenant_id
        AND l.transfer_id = NEW.id AND l.doses_received > 0) THEN
    RAISE EXCEPTION 'stock_transfer_state: o envio já foi recebido em parte'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  IF OLD.status = 'in_transit' AND NEW.status IN ('in_transit', 'received', 'discrepancy')
    AND EXISTS (
      SELECT 1 FROM public.stock_transfer_lines l WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id
       AND l.doses_received IS DISTINCT FROM coalesce((
         SELECT sum(m.on_hand_delta) FROM public.stock_transfer_movements x
           JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
          WHERE x.tenant_id = l.tenant_id AND x.line_id = l.id AND x.role = 'receipt'), 0)) THEN
    RAISE EXCEPTION 'stock_transfer_state: a contagem acumulada deve conferir com o razão'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  IF OLD.status = 'in_transit' AND NEW.status = 'in_transit' AND (
    NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
      JOIN public.stock_transfer_movements x ON x.tenant_id = l.tenant_id AND x.line_id = l.id
      WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND x.receipt_version = NEW.version)
    OR NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
      WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND l.doses_received < l.doses_sent)) THEN
    RAISE EXCEPTION 'stock_transfer_state: a parcela exige entrada e saldo remanescente'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  IF NEW.status = 'resolved' AND EXISTS (
    SELECT 1 FROM public.stock_transfer_lines l
      JOIN public.stock_transfer_movements x ON x.tenant_id = l.tenant_id AND x.line_id = l.id
      JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
      WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id
        AND x.role = 'receipt' AND m.recorded_by = NEW.resolved_by) THEN
    RAISE EXCEPTION 'stock_transfer_state: quem recebeu uma parcela não resolve a diferença'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  -- Toda linha foi contada antes de a transferência sair do trânsito, e resolvida antes de fechar a diferença.
  IF NEW.status IN ('received', 'discrepancy') THEN
    SELECT NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
                        WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND l.doses_counted IS NULL)
           AND EXISTS (SELECT 1 FROM public.stock_transfer_lines l WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id)
           AND (NEW.status = 'discrepancy') = EXISTS (
             SELECT 1 FROM public.stock_transfer_lines l
              WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id AND l.doses_received < l.doses_sent)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'stock_transfer_state: o recebimento conta todos os lotes, e a diferença decide a situação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
  ELSIF NEW.status = 'resolved' THEN
    SELECT NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines l
                        WHERE l.tenant_id = NEW.tenant_id AND l.transfer_id = NEW.id
                          AND l.doses_received < l.doses_sent AND l.resolution IS NULL)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'stock_transfer_state: cada lote com diferença precisa de um destino'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "stock_transfer_lines_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock_transfer_lines não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT t.status INTO v_status FROM public.stock_transfers t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.transfer_id;
  IF TG_OP = 'INSERT' THEN
    -- As linhas entram no envio (a transferência já está em trânsito), sem contagem nem destino.
    IF v_status IS DISTINCT FROM 'in_transit' OR NEW.doses_counted IS NOT NULL OR NEW.resolution IS NOT NULL
       OR NEW.expired_in_transit THEN
      RAISE EXCEPTION 'stock_transfer_state: as linhas entram no envio'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.transfer_id, NEW.lot_id, NEW.doses_sent, NEW.short_expiry)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.transfer_id, OLD.lot_id, OLD.doses_sent, OLD.short_expiry)
     -- A contagem só cresce em trânsito; o destino da diferença, uma vez, na diferença.
     OR ((NEW.doses_counted, NEW.doses_received, NEW.expired_in_transit)
           IS DISTINCT FROM (OLD.doses_counted, OLD.doses_received, OLD.expired_in_transit)
         AND (v_status <> 'in_transit' OR OLD.expired_in_transit
           OR NEW.doses_counted IS NULL OR NEW.doses_received IS NULL
           OR NEW.doses_counted < coalesce(OLD.doses_counted, 0)
           OR NEW.doses_received < coalesce(OLD.doses_received, 0)
           OR (NEW.expired_in_transit AND NEW.doses_received <> coalesce(OLD.doses_received, 0))
           OR (OLD.doses_received IS NOT NULL AND NEW.doses_received IS DISTINCT FROM coalesce((
             SELECT sum(m.on_hand_delta) FROM public.stock_transfer_movements x
               JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
              WHERE x.tenant_id = NEW.tenant_id AND x.line_id = NEW.id AND x.role = 'receipt'), 0))))
     OR (NEW.resolution IS DISTINCT FROM OLD.resolution AND (OLD.resolution IS NOT NULL OR v_status <> 'discrepancy')) THEN
    RAISE EXCEPTION 'stock_transfer_state: a contagem é cumulativa e o destino da diferença é único'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_state';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "stock_transfer_movements_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'stock_transfer_movements é só de inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.stock_movements m
      JOIN public.stock_transfer_lines l ON l.tenant_id = m.tenant_id AND l.id = NEW.line_id
      JOIN public.stock_transfers t ON t.tenant_id = l.tenant_id AND t.id = l.transfer_id
     WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.movement_id AND m.lot_id = l.lot_id
       AND CASE NEW.role
         WHEN 'dispatch' THEN m.kind = 'transfer_out' AND m.unit_id = t.from_unit_id
         WHEN 'receipt' THEN m.kind = 'transfer_in' AND m.unit_id = t.to_unit_id
           -- Sem versão, conserva-se a regra anterior do vínculo. O cabeçalho
           -- continua proibindo o expedidor de confirmar a chegada. Uma linha
           -- iniciada em parcelas só aceita a próxima versão, com autor distinto.
           AND ((NEW.receipt_version IS NULL AND NOT EXISTS (
                  SELECT 1 FROM public.stock_transfer_movements x
                   WHERE x.tenant_id = NEW.tenant_id AND x.line_id = NEW.line_id AND x.receipt_version IS NOT NULL))
             OR (NEW.receipt_version = t.version + 1 AND t.status = 'in_transit'
                 AND m.recorded_by <> t.dispatched_by))
         WHEN 'found' THEN m.kind = 'transfer_in' AND m.unit_id = t.to_unit_id
         WHEN 'returned' THEN m.kind = 'transfer_in' AND m.unit_id = t.from_unit_id
         WHEN 'cancel_return' THEN m.kind = 'transfer_in' AND m.unit_id = t.from_unit_id
         WHEN 'block' THEN m.kind = 'block' AND m.unit_id = t.to_unit_id
         ELSE false END)
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'stock_transfer_movement_context: o movimento não confere com a linha da transferência'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_movement_context';
  END IF;
  RETURN NEW;
END
$$;

COMMIT;
