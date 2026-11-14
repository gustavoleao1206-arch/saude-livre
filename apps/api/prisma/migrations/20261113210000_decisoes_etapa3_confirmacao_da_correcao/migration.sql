-- Decisão 18 do proprietário (13/11/2026): a correção de uma leitura FORA DA FAIXA precisa ser
-- confirmada por outra pessoa com `stock.quality.release`. Até lá, o alerta de temperatura continua.
--
-- A leitura continua imutável, exceto a confirmação. O papel da aplicação só atualiza as duas
-- colunas novas (GRANT por coluna). O gatilho aceita só:
-- - confirmar uma vez;
-- - uma CORREÇÃO de leitura fora da faixa;
-- - por quem não registrou a correção.
ALTER TABLE "temperature_readings"
  ADD COLUMN "confirmed_at" TIMESTAMPTZ(6),
  ADD COLUMN "confirmed_by" UUID,
  ADD CONSTRAINT "temperature_readings_confirmation_check" CHECK (("confirmed_at" IS NULL) = ("confirmed_by" IS NULL)),
  ADD CONSTRAINT "temperature_readings_confirmed_by_fkey" FOREIGN KEY ("tenant_id", "confirmed_by")
    REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

GRANT UPDATE ("confirmed_at", "confirmed_by") ON "temperature_readings" TO sl_app;

CREATE FUNCTION "temperature_readings_confirmation_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'leituras de temperatura não são excluídas' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.equipment_id, NEW.unit_id, NEW.current_c, NEW.min_c, NEW.max_c, NEW.range_min_c,
      NEW.range_max_c, NEW.out_of_range, NEW.measured_at, NEW.recorded_at, NEW.recorded_by, NEW.corrects_id,
      NEW.correction_reason)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.equipment_id, OLD.unit_id, OLD.current_c, OLD.min_c, OLD.max_c, OLD.range_min_c,
      OLD.range_max_c, OLD.out_of_range, OLD.measured_at, OLD.recorded_at, OLD.recorded_by, OLD.corrects_id,
      OLD.correction_reason) THEN
    RAISE EXCEPTION 'temperature_readings_immutable: a leitura não muda (corrija com outra leitura)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'temperature_readings_immutable';
  END IF;
  IF OLD.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'temperature_readings_confirmed_once: a correção já foi confirmada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'temperature_readings_confirmed_once';
  END IF;
  IF NEW.corrects_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.temperature_readings r
        WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.corrects_id AND r.out_of_range) THEN
    RAISE EXCEPTION 'temperature_readings_confirmation_target: só a correção de uma leitura fora da faixa é confirmada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'temperature_readings_confirmation_target';
  END IF;
  IF NEW.confirmed_by = NEW.recorded_by THEN
    RAISE EXCEPTION 'temperature_readings_confirmer_not_recorder: quem registrou a correção não a confirma'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'temperature_readings_confirmer_not_recorder';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "temperature_readings_confirmation_guard" BEFORE UPDATE OR DELETE ON "temperature_readings"
  FOR EACH ROW EXECUTE FUNCTION "temperature_readings_confirmation_guard"();
REVOKE ALL ON FUNCTION "temperature_readings_confirmation_guard"() FROM PUBLIC, sl_app, sl_readonly;
