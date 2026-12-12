-- ADR-0045, etapa 4 (contratos 0.54.0): gestão sanitária do estoque.
-- Só acrescenta: tabelas novas, colunas que aceitam vazio e os motivos de perda ampliados. Nenhum saldo muda nesta
-- migração (a rotina do vencido, na API, só bloqueia; o físico continua até o descarte).

-- =====================================================================
-- 1. Motivos de perda (seção 36)
-- =====================================================================
ALTER TABLE "stock_requests" DROP CONSTRAINT "stock_requests_loss_reason_check";
ALTER TABLE "stock_requests" ADD CONSTRAINT "stock_requests_loss_reason_check" CHECK ("loss_reason" IS NULL OR "loss_reason" IN (
  'expired', 'broken', 'temperature_excursion', 'opened_vial_expired', 'quality_deviation', 'other',
  'damage', 'conservation_failure', 'transport_failure', 'missing', 'technical_loss', 'authorized_disposal'));

-- =====================================================================
-- 2. Cadastro completo do equipamento (seção 37)
-- =====================================================================
ALTER TABLE "cold_equipments"
  ADD COLUMN "manufacturer" TEXT,
  ADD COLUMN "model" TEXT,
  ADD COLUMN "serial_number" TEXT,
  ADD COLUMN "capacity_liters" DECIMAL(6, 1),
  ADD COLUMN "location" TEXT,
  ADD COLUMN "installed_on" DATE,
  ADD COLUMN "technical_responsible" TEXT,
  ADD COLUMN "backup_power" TEXT,
  ADD COLUMN "contingency_plan" TEXT,
  ADD CONSTRAINT "cold_equipments_manufacturer_check" CHECK ("manufacturer" IS NULL OR length("manufacturer") BETWEEN 2 AND 80),
  ADD CONSTRAINT "cold_equipments_model_check" CHECK ("model" IS NULL OR length("model") BETWEEN 1 AND 80),
  ADD CONSTRAINT "cold_equipments_serial_check" CHECK ("serial_number" IS NULL OR length("serial_number") BETWEEN 1 AND 60),
  ADD CONSTRAINT "cold_equipments_capacity_check" CHECK ("capacity_liters" IS NULL OR "capacity_liters" > 0),
  ADD CONSTRAINT "cold_equipments_location_check" CHECK ("location" IS NULL OR length("location") BETWEEN 2 AND 120),
  ADD CONSTRAINT "cold_equipments_responsible_check" CHECK (
    "technical_responsible" IS NULL OR length("technical_responsible") BETWEEN 2 AND 120),
  ADD CONSTRAINT "cold_equipments_backup_power_check" CHECK (
    "backup_power" IS NULL OR "backup_power" IN ('none', 'ups', 'generator', 'battery', 'other')),
  ADD CONSTRAINT "cold_equipments_contingency_check" CHECK (
    "contingency_plan" IS NULL OR length("contingency_plan") BETWEEN 3 AND 2000);

-- =====================================================================
-- 3. Quarentena sanitária no bloqueio (seção 38)
-- =====================================================================
-- O motivo é só da quarentena; o equipamento e a leitura, quando informados, são da mesma unidade (conferido na API e
-- pela chave da leitura, que aponta o equipamento).
ALTER TABLE "stock_blocks"
  ADD COLUMN "quarantine_reason" TEXT,
  ADD COLUMN "equipment_id" UUID,
  ADD COLUMN "reading_id" UUID,
  ADD CONSTRAINT "stock_blocks_quarantine_reason_check" CHECK ("quarantine_reason" IS NULL OR (
    "origin" = 'quarantine' AND "quarantine_reason" IN ('temperature_excursion', 'suspected_compromise', 'damage',
      'transport_problem', 'receipt_divergence', 'suspected_irregularity', 'technical_determination', 'other'))),
  ADD CONSTRAINT "stock_blocks_reading_needs_equipment_check" CHECK ("reading_id" IS NULL OR "equipment_id" IS NOT NULL),
  ADD CONSTRAINT "stock_blocks_equipment_fkey" FOREIGN KEY ("tenant_id", "equipment_id")
    REFERENCES "cold_equipments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "stock_blocks_reading_fkey" FOREIGN KEY ("tenant_id", "reading_id")
    REFERENCES "temperature_readings" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "stock_blocks_equipment_idx" ON "stock_blocks" ("tenant_id", "equipment_id") WHERE "equipment_id" IS NOT NULL;
CREATE INDEX "stock_blocks_reading_idx" ON "stock_blocks" ("tenant_id", "reading_id") WHERE "reading_id" IS NOT NULL;

-- A avaliação técnica (só inclusão): liberar ou descartar as doses de um bloqueio de qualidade, com a justificativa e
-- a referência do documento. O descarte aponta a perda lançada ou o pedido de perda.
CREATE TABLE "stock_block_evaluations" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "block_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "decision" TEXT NOT NULL,
  "doses" INTEGER NOT NULL,
  "justification" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "loss_reason" TEXT,
  "movement_id" UUID,
  "request_id" UUID,
  "evaluated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "evaluated_by" UUID NOT NULL,
  CONSTRAINT "stock_block_evaluations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_block_evaluations_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_block_evaluations_decision_check" CHECK ("decision" IN ('release', 'discard')),
  CONSTRAINT "stock_block_evaluations_doses_check" CHECK ("doses" >= 1),
  CONSTRAINT "stock_block_evaluations_justification_check" CHECK (length("justification") BETWEEN 10 AND 2000),
  CONSTRAINT "stock_block_evaluations_evidence_check" CHECK (length("evidence") BETWEEN 3 AND 300),
  CONSTRAINT "stock_block_evaluations_loss_check" CHECK (
    ("decision" = 'release' AND "loss_reason" IS NULL AND "movement_id" IS NOT NULL AND "request_id" IS NULL)
    OR ("decision" = 'discard' AND "loss_reason" IS NOT NULL AND ("movement_id" IS NULL) <> ("request_id" IS NULL))),
  CONSTRAINT "stock_block_evaluations_block_fkey" FOREIGN KEY ("tenant_id", "block_id")
    REFERENCES "stock_blocks" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_block_evaluations_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_block_evaluations_movement_fkey" FOREIGN KEY ("tenant_id", "movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_block_evaluations_request_fkey" FOREIGN KEY ("tenant_id", "request_id")
    REFERENCES "stock_requests" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_block_evaluations_evaluated_by_fkey" FOREIGN KEY ("evaluated_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_block_evaluations_block_idx" ON "stock_block_evaluations" ("tenant_id", "block_id", "evaluated_at");
CREATE INDEX "stock_block_evaluations_unit_idx" ON "stock_block_evaluations" ("tenant_id", "unit_id", "evaluated_at");
CREATE INDEX "stock_block_evaluations_movement_idx" ON "stock_block_evaluations" ("tenant_id", "movement_id")
  WHERE "movement_id" IS NOT NULL;
CREATE INDEX "stock_block_evaluations_request_idx" ON "stock_block_evaluations" ("tenant_id", "request_id")
  WHERE "request_id" IS NOT NULL;

-- Os itens de agendamento cujas reservas o bloqueio liberou (seções 10 e 38). Só inclusão.
CREATE TABLE "stock_block_appointment_items" (
  "tenant_id" UUID NOT NULL,
  "block_id" UUID NOT NULL,
  "item_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_block_appointment_items_pkey" PRIMARY KEY ("tenant_id", "block_id", "item_id"),
  CONSTRAINT "stock_block_appointment_items_block_fkey" FOREIGN KEY ("tenant_id", "block_id")
    REFERENCES "stock_blocks" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_block_appointment_items_item_fkey" FOREIGN KEY ("tenant_id", "item_id")
    REFERENCES "appointment_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_block_appointment_items_item_idx" ON "stock_block_appointment_items" ("tenant_id", "item_id");

-- =====================================================================
-- 4. Rede de frio: ocorrências do equipamento e lote no equipamento (seção 37)
-- =====================================================================
CREATE TABLE "cold_equipment_events" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "equipment_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "started_at" TIMESTAMPTZ(6) NOT NULL,
  "ended_at" TIMESTAMPTZ(6),
  "description" TEXT NOT NULL,
  "next_due_on" DATE,
  "reference" TEXT,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "recorded_by" UUID NOT NULL,
  CONSTRAINT "cold_equipment_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "cold_equipment_events_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "cold_equipment_events_kind_check" CHECK ("kind" IN ('maintenance', 'calibration', 'power_failure',
    'door_opening', 'emergency_transfer', 'battery_check', 'occurrence')),
  CONSTRAINT "cold_equipment_events_period_check" CHECK ("ended_at" IS NULL OR "ended_at" >= "started_at"),
  CONSTRAINT "cold_equipment_events_description_check" CHECK (length("description") BETWEEN 3 AND 1000),
  CONSTRAINT "cold_equipment_events_due_check" CHECK ("next_due_on" IS NULL OR "kind" IN ('maintenance', 'calibration')),
  CONSTRAINT "cold_equipment_events_reference_check" CHECK ("reference" IS NULL OR length("reference") BETWEEN 1 AND 120),
  CONSTRAINT "cold_equipment_events_equipment_fkey" FOREIGN KEY ("tenant_id", "equipment_id")
    REFERENCES "cold_equipments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "cold_equipment_events_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "cold_equipment_events_recorded_by_fkey" FOREIGN KEY ("recorded_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "cold_equipment_events_equipment_idx" ON "cold_equipment_events" ("tenant_id", "equipment_id", "started_at" DESC);
CREATE INDEX "cold_equipment_events_unit_idx" ON "cold_equipment_events" ("tenant_id", "unit_id", "started_at");

-- Onde o lote fica guardado na unidade (um equipamento por unidade × lote). Sem linha, vale o equipamento informado
-- no recebimento mais recente do lote na unidade.
CREATE TABLE "stock_lot_locations" (
  "tenant_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "lot_id" UUID NOT NULL,
  "equipment_id" UUID NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "stock_lot_locations_pkey" PRIMARY KEY ("tenant_id", "unit_id", "lot_id"),
  CONSTRAINT "stock_lot_locations_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_lot_locations_lot_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_lot_locations_equipment_fkey" FOREIGN KEY ("tenant_id", "equipment_id")
    REFERENCES "cold_equipments" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_lot_locations_updated_by_fkey" FOREIGN KEY ("updated_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_lot_locations_equipment_idx" ON "stock_lot_locations" ("tenant_id", "equipment_id");
CREATE INDEX "stock_lot_locations_lot_idx" ON "stock_lot_locations" ("tenant_id", "lot_id");

-- =====================================================================
-- 5. Descartes (seção 36)
-- =====================================================================
CREATE TABLE "stock_disposals" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "destination" TEXT NOT NULL,
  "company_name" TEXT,
  "company_document" TEXT,
  "manifest_number" TEXT,
  "disposed_on" DATE NOT NULL,
  "note" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_by" UUID,
  "cancel_reason" TEXT,
  CONSTRAINT "stock_disposals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_disposals_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_disposals_destination_check" CHECK ("destination" IN ('healthcare_waste_collection',
    'return_to_manufacturer', 'health_authority', 'other')),
  CONSTRAINT "stock_disposals_company_check" CHECK ("company_name" IS NULL OR length("company_name") BETWEEN 2 AND 120),
  CONSTRAINT "stock_disposals_document_check" CHECK ("company_document" IS NULL OR "company_document" ~ '^[0-9A-Z]{12}[0-9]{2}$'),
  CONSTRAINT "stock_disposals_manifest_check" CHECK ("manifest_number" IS NULL OR length("manifest_number") BETWEEN 1 AND 60),
  CONSTRAINT "stock_disposals_note_check" CHECK ("note" IS NULL OR length("note") BETWEEN 3 AND 1000),
  CONSTRAINT "stock_disposals_collection_company_check" CHECK (
    "destination" <> 'healthcare_waste_collection' OR "company_name" IS NOT NULL),
  CONSTRAINT "stock_disposals_cancelled_check" CHECK (
    ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL) AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)),
  CONSTRAINT "stock_disposals_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_disposals_created_by_fkey" FOREIGN KEY ("created_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_disposals_cancelled_by_fkey" FOREIGN KEY ("cancelled_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_disposals_unit_idx" ON "stock_disposals" ("tenant_id", "unit_id", "disposed_on" DESC);

-- Cada perda (movimento `loss`) entra em um descarte ativo só; cancelar o descarte desliga os itens.
CREATE TABLE "stock_disposal_items" (
  "tenant_id" UUID NOT NULL,
  "disposal_id" UUID NOT NULL,
  "movement_id" UUID NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "stock_disposal_items_pkey" PRIMARY KEY ("tenant_id", "disposal_id", "movement_id"),
  CONSTRAINT "stock_disposal_items_disposal_fkey" FOREIGN KEY ("tenant_id", "disposal_id")
    REFERENCES "stock_disposals" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_disposal_items_movement_fkey" FOREIGN KEY ("tenant_id", "movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "stock_disposal_items_active_movement_key" ON "stock_disposal_items" ("tenant_id", "movement_id")
  WHERE "active";
CREATE INDEX "stock_disposal_items_movement_idx" ON "stock_disposal_items" ("tenant_id", "movement_id");

-- O item nasce ativo; só pode ser desligado (nunca religado), e só com o descarte cancelado.
CREATE FUNCTION "stock_disposal_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.active THEN
      RAISE EXCEPTION 'stock_disposal_items_active_on_insert: o item nasce ativo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_disposal_items_active_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.disposal_id IS DISTINCT FROM OLD.disposal_id
     OR NEW.movement_id IS DISTINCT FROM OLD.movement_id OR (NEW.active AND NOT OLD.active) THEN
    RAISE EXCEPTION 'stock_disposal_items_immutable: o item do descarte só se desliga'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_disposal_items_immutable';
  END IF;
  IF NOT NEW.active AND NOT EXISTS (
       SELECT 1 FROM public.stock_disposals d
        WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.disposal_id AND d.cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'stock_disposal_items_not_cancelled: o item só se desliga com o descarte cancelado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_disposal_items_not_cancelled';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "stock_disposal_items_guard" BEFORE INSERT OR UPDATE ON "stock_disposal_items"
  FOR EACH ROW EXECUTE FUNCTION "stock_disposal_items_guard"();

-- O descarte só se cancela (uma vez): os dados do registro não mudam.
CREATE FUNCTION "stock_disposals_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock_disposals_active_on_insert: o descarte nasce ativo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_disposals_active_on_insert';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.cancelled_at IS NOT NULL
     OR (to_jsonb(NEW) - ARRAY['cancelled_at', 'cancelled_by', 'cancel_reason'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['cancelled_at', 'cancelled_by', 'cancel_reason']) THEN
    RAISE EXCEPTION 'stock_disposals_immutable: o descarte só se cancela, uma vez'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_disposals_immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "stock_disposals_guard" BEFORE INSERT OR UPDATE ON "stock_disposals"
  FOR EACH ROW EXECUTE FUNCTION "stock_disposals_guard"();

-- =====================================================================
-- 6. Arquivos (descarte, avaliação técnica e ocorrência do equipamento)
-- =====================================================================
-- Guardados no banco, como o logo da marca. O tipo é o conferido pela assinatura do conteúdo, na API. Só inclusão.
CREATE TABLE "stock_attachments" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "owner_type" TEXT NOT NULL,
  "owner_id" UUID NOT NULL,
  "file_name" TEXT NOT NULL,
  "content_type" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "data" BYTEA NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL,
  CONSTRAINT "stock_attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_attachments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_attachments_owner_check" CHECK ("owner_type" IN ('disposal', 'block_evaluation', 'equipment_event')),
  CONSTRAINT "stock_attachments_file_name_check" CHECK (length("file_name") BETWEEN 1 AND 120 AND "file_name" !~ '[/\\]'),
  CONSTRAINT "stock_attachments_type_check" CHECK ("content_type" IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT "stock_attachments_size_check" CHECK ("size_bytes" BETWEEN 1 AND 5242880 AND octet_length("data") = "size_bytes"),
  CONSTRAINT "stock_attachments_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_attachments_created_by_fkey" FOREIGN KEY ("created_by")
    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_attachments_owner_idx" ON "stock_attachments" ("tenant_id", "owner_type", "owner_id");

-- =====================================================================
-- 7. RLS, purga (ADR-0034) e permissões
-- =====================================================================
-- (comandos estáticos, um por tabela: a conferência das migrações de dados não aceita SQL dinâmico que grava)
ALTER TABLE "stock_block_evaluations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_block_evaluations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_block_evaluations"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_block_evaluations" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_block_evaluations" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_block_evaluations" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_block_evaluations" TO sl_readonly;

ALTER TABLE "stock_block_appointment_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_block_appointment_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_block_appointment_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_block_appointment_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_block_appointment_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_block_appointment_items" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_block_appointment_items" TO sl_readonly;

ALTER TABLE "cold_equipment_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cold_equipment_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cold_equipment_events"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "cold_equipment_events" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "cold_equipment_events" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "cold_equipment_events" FROM sl_app, sl_readonly;
GRANT SELECT ON "cold_equipment_events" TO sl_readonly;

ALTER TABLE "stock_lot_locations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_lot_locations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_lot_locations"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_lot_locations" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_lot_locations" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_lot_locations" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_lot_locations" TO sl_readonly;

ALTER TABLE "stock_disposals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_disposals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_disposals"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_disposals" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_disposals" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_disposals" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_disposals" TO sl_readonly;

ALTER TABLE "stock_disposal_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_disposal_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_disposal_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_disposal_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_disposal_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_disposal_items" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_disposal_items" TO sl_readonly;

ALTER TABLE "stock_attachments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_attachments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_attachments"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_attachments" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_attachments" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_attachments" FROM sl_app, sl_readonly;
-- Os arquivos não entram na leitura do sl_readonly (só os metadados importam a relatórios fora da API).
GRANT SELECT ("tenant_id", "id", "unit_id", "owner_type", "owner_id", "file_name", "content_type", "size_bytes",
              "sha256", "created_at", "created_by") ON "stock_attachments" TO sl_readonly;

-- Só inclusão: avaliação, itens afetados, ocorrências e arquivos. O lote no equipamento muda (o vínculo é o estado
-- atual; a auditoria guarda o antes e o depois). O descarte só se cancela e o item só se desliga.
GRANT SELECT, INSERT ON "stock_block_evaluations" TO sl_app;
GRANT SELECT, INSERT ON "stock_block_appointment_items" TO sl_app;
GRANT SELECT, INSERT ON "cold_equipment_events" TO sl_app;
GRANT SELECT, INSERT ON "stock_lot_locations" TO sl_app;
GRANT UPDATE ("equipment_id", "updated_at", "updated_by") ON "stock_lot_locations" TO sl_app;
GRANT SELECT, INSERT ON "stock_disposals" TO sl_app;
GRANT UPDATE ("cancelled_at", "cancelled_by", "cancel_reason") ON "stock_disposals" TO sl_app;
GRANT SELECT, INSERT ON "stock_disposal_items" TO sl_app;
GRANT UPDATE ("active") ON "stock_disposal_items" TO sl_app;
GRANT SELECT, INSERT ON "stock_attachments" TO sl_app;

REVOKE ALL ON FUNCTION "stock_disposal_items_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_disposals_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMENT ON TABLE "stock_block_evaluations" IS
  'ADR-0045 etapa 4: avaliação técnica de bloqueio de qualidade (liberar ou descartar), com justificativa e documento.';
COMMENT ON TABLE "stock_block_appointment_items" IS
  'ADR-0045 etapa 4: itens de agendamento cujas reservas o bloqueio liberou.';
COMMENT ON TABLE "cold_equipment_events" IS
  'ADR-0045 etapa 4: ocorrências do equipamento de conservação (manutenção, calibração, falha de energia, porta).';
COMMENT ON TABLE "stock_lot_locations" IS 'ADR-0045 etapa 4: equipamento onde o lote fica guardado na unidade.';
COMMENT ON TABLE "stock_disposals" IS 'ADR-0045 etapa 4: destinação final das perdas físicas, com empresa e manifesto.';
COMMENT ON TABLE "stock_disposal_items" IS 'ADR-0045 etapa 4: perdas (movimentos) de cada descarte.';
COMMENT ON TABLE "stock_attachments" IS
  'ADR-0045 etapa 4: arquivos (PDF ou imagem, até 5 MB) do descarte, da avaliação técnica e da ocorrência.';
