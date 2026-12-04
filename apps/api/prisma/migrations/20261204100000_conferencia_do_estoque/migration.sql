-- ADR-0038 (pedido do proprietário, 03/12/2026): a conferência do estoque físico. O banco ganha:
-- 1. o tipo da contagem (`scope`: o inventário completo ou a conferência do dia) e a situação `closed` (a conferência do
--    dia que bateu fecha sozinha, sem ajuste a aprovar);
-- 2. o frasco multidose aberto (`stock_open_vials`): aberto pela aplicação, na mesma transação da baixa; fechado pela
--    perda ou pela aprovação de um inventário;
-- 3. o frasco de onde saiu cada dose aplicada (`vaccine_applications.open_vial_id`), do mesmo lote e da mesma unidade;
-- 4. as três rotinas novas da central de avisos.
-- Só metadados e uma tabela nova: as CHECKs novas leem stock_inventories e notification_settings uma vez (pequenas).
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. O tipo da contagem e a situação `closed`
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "stock_inventories" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'full';
ALTER TABLE "stock_inventories" ADD CONSTRAINT "stock_inventories_scope_check" CHECK ("scope" IN ('full', 'daily'));
ALTER TABLE "stock_inventories" DROP CONSTRAINT "stock_inventories_status_check";
ALTER TABLE "stock_inventories" ADD CONSTRAINT "stock_inventories_status_check"
  CHECK ("status" IN ('open', 'submitted', 'approved', 'closed', 'cancelled'));
-- Só a conferência do dia fecha sozinha, e fecha no envio (sem aprovação).
ALTER TABLE "stock_inventories" ADD CONSTRAINT "stock_inventories_closed_check" CHECK (
  "status" <> 'closed' OR ("scope" = 'daily' AND "submitted_at" IS NOT NULL AND "approved_at" IS NULL));
COMMENT ON COLUMN "stock_inventories"."scope" IS
  'ADR-0038: full = inventário completo; daily = conferência do dia (exige os lotes do dia e fecha sozinha sem diferença).';
-- A guarda ganha:
-- - o fechamento direto da conferência do dia (aberto → fechado), só com todas as contagens iguais ao esperado;
-- - o tipo imutável;
-- - o cancelamento da contagem já enviada só por quem não contou (a diferença não some pela mão de quem contou).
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
  IF NEW.status = 'approved' AND OLD.status <> 'approved' AND (NEW.approved_by = ANY (NEW.counter_ids) OR EXISTS (
       SELECT 1 FROM public.stock_inventory_counts c
        WHERE c.tenant_id = NEW.tenant_id AND c.inventory_id = NEW.id AND c.counted_by = NEW.approved_by)) THEN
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

-- O lembrete do inventário completo procura o último aprovado da unidade; a conferência do dia, os enviados no dia.
CREATE INDEX "stock_inventories_unit_scope_submitted_idx"
  ON "stock_inventories" ("tenant_id", "unit_id", "scope", "submitted_at" DESC);

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. O frasco multidose aberto
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE "stock_open_vials" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "unit_id" UUID NOT NULL,
  "lot_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  -- Copiadas da apresentação na abertura (os fatores travam depois do primeiro uso, mas a cópia vale como prova).
  "doses_per_vial" INTEGER NOT NULL,
  "open_vial_hours" INTEGER NOT NULL,
  "doses_used" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "opened_by" UUID NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "closed_at" TIMESTAMPTZ(6),
  "closed_by" UUID,
  "close_reason" TEXT,
  "loss_movement_id" UUID,
  "loss_request_id" UUID,
  "inventory_id" UUID,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "stock_open_vials_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_open_vials_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  -- A aplicação aponta o frasco do mesmo lote na mesma unidade (FK composta de vaccine_applications).
  CONSTRAINT "stock_open_vials_tenant_id_id_lot_id_unit_id_key" UNIQUE ("tenant_id", "id", "lot_id", "unit_id"),
  CONSTRAINT "stock_open_vials_doses_check" CHECK (
    "doses_per_vial" BETWEEN 2 AND 50 AND "open_vial_hours" BETWEEN 1 AND 720
    AND "doses_used" BETWEEN 0 AND "doses_per_vial"),
  CONSTRAINT "stock_open_vials_expires_check" CHECK (
    "expires_at" = "opened_at" + make_interval(hours => "open_vial_hours")),
  CONSTRAINT "stock_open_vials_status_check" CHECK ("status" IN ('open', 'used_up', 'discarded')),
  -- Aberto ainda tem dose; "usado" é o que gastou todas.
  CONSTRAINT "stock_open_vials_used_check" CHECK (
    ("status" <> 'open' OR "doses_used" < "doses_per_vial")
    AND ("status" <> 'used_up' OR "doses_used" = "doses_per_vial")),
  -- Descartado guarda quando, quem, o motivo e o lançamento, o pedido ou o inventário; os outros, nada disso.
  CONSTRAINT "stock_open_vials_closed_check" CHECK (
    ("status" = 'discarded') = ("closed_at" IS NOT NULL)
    AND ("closed_at" IS NULL) = ("close_reason" IS NULL)
    AND ("closed_at" IS NULL) = ("closed_by" IS NULL)
    AND ("close_reason" IS NULL OR "close_reason" IN ('loss', 'inventory'))
    AND ("close_reason" IS DISTINCT FROM 'loss' OR num_nonnulls("loss_movement_id", "loss_request_id") = 1)
    AND ("close_reason" IS DISTINCT FROM 'inventory' OR "inventory_id" IS NOT NULL)
    AND ("close_reason" = 'loss' OR ("loss_movement_id" IS NULL AND "loss_request_id" IS NULL))
    AND ("close_reason" = 'inventory' OR "inventory_id" IS NULL)),
  CONSTRAINT "stock_open_vials_version_check" CHECK ("version" >= 1),
  CONSTRAINT "stock_open_vials_tenant_id_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_open_vials_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_open_vials_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id")
    REFERENCES "stock_lots" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_open_vials_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "vaccine_products" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_open_vials_tenant_id_opened_by_fkey" FOREIGN KEY ("tenant_id", "opened_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_open_vials_tenant_id_closed_by_fkey" FOREIGN KEY ("tenant_id", "closed_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_open_vials_tenant_id_loss_movement_id_fkey" FOREIGN KEY ("tenant_id", "loss_movement_id")
    REFERENCES "stock_movements" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_open_vials_tenant_id_loss_request_id_fkey" FOREIGN KEY ("tenant_id", "loss_request_id")
    REFERENCES "stock_requests" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_open_vials_tenant_id_inventory_id_fkey" FOREIGN KEY ("tenant_id", "inventory_id")
    REFERENCES "stock_inventories" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- A aplicação procura o frasco aberto do lote na unidade; o aviso, os abertos da unidade pelo vencimento.
CREATE INDEX "stock_open_vials_unit_lot_status_idx"
  ON "stock_open_vials" ("tenant_id", "unit_id", "lot_id", "status", "opened_at");
CREATE INDEX "stock_open_vials_unit_status_expires_idx"
  ON "stock_open_vials" ("tenant_id", "unit_id", "status", "expires_at");
-- A eliminação da rede (ADR-0034) apaga pelas chaves estrangeiras.
CREATE INDEX "stock_open_vials_lot_idx" ON "stock_open_vials" ("tenant_id", "lot_id");
CREATE INDEX "stock_open_vials_product_idx" ON "stock_open_vials" ("tenant_id", "product_id");
CREATE INDEX "stock_open_vials_opened_by_idx" ON "stock_open_vials" ("tenant_id", "opened_by");
CREATE INDEX "stock_open_vials_closed_by_idx" ON "stock_open_vials" ("tenant_id", "closed_by")
  WHERE "closed_by" IS NOT NULL;
CREATE INDEX "stock_open_vials_loss_movement_idx" ON "stock_open_vials" ("tenant_id", "loss_movement_id")
  WHERE "loss_movement_id" IS NOT NULL;
CREATE INDEX "stock_open_vials_loss_request_idx" ON "stock_open_vials" ("tenant_id", "loss_request_id")
  WHERE "loss_request_id" IS NOT NULL;
CREATE INDEX "stock_open_vials_inventory_idx" ON "stock_open_vials" ("tenant_id", "inventory_id")
  WHERE "inventory_id" IS NOT NULL;

-- O descartado não volta: as colunas que mudam são só as do uso e do fechamento (GRANT por coluna), e a guarda
-- recusa mudar o frasco já descartado.
CREATE FUNCTION "stock_open_vials_guard"() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.status = 'discarded' THEN
    RAISE EXCEPTION 'open_vial_closed: o frasco descartado não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'open_vial_closed';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION "stock_open_vials_guard"() FROM PUBLIC, sl_app, sl_readonly;
CREATE TRIGGER "stock_open_vials_guard" BEFORE UPDATE ON "stock_open_vials"
  FOR EACH ROW EXECUTE FUNCTION "stock_open_vials_guard"();

ALTER TABLE "stock_open_vials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_open_vials" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_open_vials"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- ADR-0034: o dono lê e apaga só as linhas da rede em eliminação, como em toda tabela de rede.
CREATE POLICY tenant_purge_read ON "stock_open_vials" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_open_vials" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_open_vials" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "stock_open_vials" TO sl_app;
GRANT UPDATE ("doses_used", "status", "closed_at", "closed_by", "close_reason", "loss_movement_id", "loss_request_id",
              "inventory_id", "version") ON "stock_open_vials" TO sl_app;
GRANT SELECT ON "stock_open_vials" TO sl_readonly;
COMMENT ON TABLE "stock_open_vials" IS
  'ADR-0038: frasco multidose aberto de um lote numa unidade, aberto pela aplicação (na mesma transação da baixa). '
  'Vencido = aberto com expires_at no passado: vira aviso para lançar a perda das doses que sobraram.';

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. O frasco de cada dose aplicada
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "vaccine_applications" ADD COLUMN "open_vial_id" UUID;
-- Do mesmo lote e da mesma unidade da aplicação. Nasce na inclusão; o GRANT de UPDATE (só o estorno) não o inclui.
ALTER TABLE "vaccine_applications" ADD CONSTRAINT "vaccine_applications_open_vial_fkey"
  FOREIGN KEY ("tenant_id", "open_vial_id", "lot_id", "unit_id")
  REFERENCES "stock_open_vials" ("tenant_id", "id", "lot_id", "unit_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- Com as quatro colunas da chave: a conferência dela, na eliminação da rede (ADR-0034), usa este índice.
CREATE INDEX "vaccine_applications_open_vial_idx"
  ON "vaccine_applications" ("tenant_id", "open_vial_id", "lot_id", "unit_id");
COMMENT ON COLUMN "vaccine_applications"."open_vial_id" IS
  'ADR-0038: o frasco multidose aberto de onde saiu a dose (nulo na apresentação de dose única).';

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. As rotinas novas da central de avisos (o inventário completo atrasado tem prazo: 1 a 180 dias)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_routine_check";
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_routine_check" CHECK ("routine" IN (
  'temperature_reading_late', 'lot_expiring', 'transfer_to_receive', 'package_dose_overdue', 'title_overdue',
  'cash_session_day_over', 'daily_stock_check', 'inventory_overdue', 'open_vial_expired'));
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_days_check";
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_days_check" CHECK (
  ("routine" IN ('lot_expiring', 'inventory_overdue')) = ("days" IS NOT NULL)
  AND ("days" IS NULL OR ("routine" = 'lot_expiring' AND "days" BETWEEN 1 AND 90)
       OR ("routine" = 'inventory_overdue' AND "days" BETWEEN 1 AND 180)));

COMMIT;
