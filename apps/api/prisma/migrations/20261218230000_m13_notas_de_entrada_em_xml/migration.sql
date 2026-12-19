-- ADR-0054 (Lucro Real, etapa 3, parte 3.1): notas de entrada em XML e transferência Matriz → Filial com a NF-e conferida.
--
-- Só acrescenta: três tabelas, duas colunas vazias no recebimento e a função `same_company`. Nenhuma linha existente muda.
-- Três travas do ADR-0030 são trocadas: entre estabelecimentos da mesma empresa, a transferência exige o XML da nota em vez
-- da chave da rede, e nenhuma linha de acerto é lançada. Entre empresas diferentes, tudo continua como estava.
BEGIN;

-- =====================================================================
-- 1. A mesma empresa: a mesma raiz de CNPJ (oito primeiras posições)
-- =====================================================================
CREATE FUNCTION "same_company"(p_tenant uuid, p_a uuid, p_b uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((
    SELECT left(a.cnpj, 8) = left(b.cnpj, 8)
      FROM public.legal_entities a JOIN public.legal_entities b ON b.tenant_id = a.tenant_id
     WHERE a.tenant_id = p_tenant AND a.id = p_a AND b.id = p_b), false)
$$;
REVOKE ALL ON FUNCTION "same_company"(uuid, uuid, uuid) FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "same_company"(uuid, uuid, uuid) TO sl_app;

-- =====================================================================
-- 2. A nota (cabeçalho), com o XML cifrado. Só inclusão.
-- =====================================================================
CREATE TABLE "nfe_documents" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  -- O CNPJ da rede que é o destinatário da nota.
  "legal_entity_id" UUID NOT NULL,
  -- purchase: o emitente é de fora · transfer: o emitente também é um CNPJ da rede
  "kind" TEXT NOT NULL,
  "issuer_legal_entity_id" UUID,
  "access_key" CHAR(44) NOT NULL,
  "number" INTEGER NOT NULL,
  "series" INTEGER NOT NULL,
  "issued_on" DATE NOT NULL,
  "operation" TEXT NOT NULL,
  "issuer_cnpj" CHAR(14) NOT NULL,
  "issuer_name" TEXT NOT NULL,
  "issuer_state" CHAR(2),
  "issuer_state_registration" TEXT,
  "issuer_tax_regime" TEXT,
  "recipient_cnpj" CHAR(14) NOT NULL,
  "authorized_at" TIMESTAMPTZ(6),
  "total" NUMERIC(14, 2) NOT NULL,
  "products_total" NUMERIC(14, 2) NOT NULL,
  "discount_total" NUMERIC(14, 2),
  "freight_total" NUMERIC(14, 2),
  "insurance_total" NUMERIC(14, 2),
  "other_total" NUMERIC(14, 2),
  "icms_total" NUMERIC(14, 2),
  "icms_st_total" NUMERIC(14, 2),
  "ipi_total" NUMERIC(14, 2),
  "pis_total" NUMERIC(14, 2),
  "cofins_total" NUMERIC(14, 2),
  "ibs_total" NUMERIC(14, 2),
  "cbs_total" NUMERIC(14, 2),
  "xml_sealed" BYTEA NOT NULL,
  -- SHA-256 do arquivo: reconhece o mesmo arquivo sem abrir o cifrado.
  "xml_sha256" CHAR(64) NOT NULL,
  "unit_id" UUID NOT NULL,
  "stored_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "stored_by" UUID NOT NULL,
  CONSTRAINT "nfe_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "nfe_documents_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "nfe_documents_access_key_key" UNIQUE ("tenant_id", "access_key"),
  CONSTRAINT "nfe_documents_kind_check" CHECK (
    ("kind" = 'purchase' AND "issuer_legal_entity_id" IS NULL)
    OR ("kind" = 'transfer' AND "issuer_legal_entity_id" IS NOT NULL AND "issuer_legal_entity_id" <> "legal_entity_id")),
  -- A chave tem o dígito certo e diz o mesmo que o cabeçalho (emitente, modelo 55, série e número).
  CONSTRAINT "nfe_documents_access_key_check" CHECK (
    "nfe_access_key_valid"("access_key")
    AND substr("access_key", 7, 14) = "issuer_cnpj" AND substr("access_key", 21, 2) = '55'
    AND substr("access_key", 23, 3)::integer = "series" AND substr("access_key", 26, 9)::integer = "number"),
  CONSTRAINT "nfe_documents_text_check" CHECK (
    char_length("operation") BETWEEN 1 AND 120 AND char_length("issuer_name") BETWEEN 1 AND 200
    AND ("issuer_state" IS NULL OR "issuer_state" ~ '^[A-Z]{2}$')
    AND ("issuer_state_registration" IS NULL OR char_length("issuer_state_registration") BETWEEN 1 AND 20)
    AND ("issuer_tax_regime" IS NULL OR "issuer_tax_regime" ~ '^[1-9]$')
    AND "xml_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "nfe_documents_values_check" CHECK (
    "number" >= 1 AND "series" >= 0 AND "total" >= 0 AND "products_total" >= 0
    AND least("discount_total", "freight_total", "insurance_total", "other_total", "icms_total", "icms_st_total",
              "ipi_total", "pis_total", "cofins_total", "ibs_total", "cbs_total", 0) >= 0),
  CONSTRAINT "nfe_documents_legal_entity_fkey" FOREIGN KEY ("tenant_id", "legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "nfe_documents_issuer_entity_fkey" FOREIGN KEY ("tenant_id", "issuer_legal_entity_id")
    REFERENCES "legal_entities" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "nfe_documents_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "nfe_documents_stored_by_fkey" FOREIGN KEY ("tenant_id", "stored_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "nfe_documents_list_idx" ON "nfe_documents" ("tenant_id", "legal_entity_id", "issued_on" DESC, "id" DESC);
CREATE INDEX "nfe_documents_issuer_entity_idx" ON "nfe_documents" ("tenant_id", "issuer_legal_entity_id")
  WHERE "issuer_legal_entity_id" IS NOT NULL;
CREATE INDEX "nfe_documents_unit_idx" ON "nfe_documents" ("tenant_id", "unit_id");
CREATE INDEX "nfe_documents_stored_by_idx" ON "nfe_documents" ("tenant_id", "stored_by");

-- =====================================================================
-- 3. Os itens, com os impostos destacados. O que a nota não traz fica vazio, nunca zero.
-- =====================================================================
CREATE TABLE "nfe_document_items" (
  "tenant_id" UUID NOT NULL,
  "document_id" UUID NOT NULL,
  "item_number" INTEGER NOT NULL,
  "supplier_code" TEXT,
  "gtin" TEXT,
  "description" TEXT NOT NULL,
  "anvisa_code" TEXT,
  "ncm" TEXT,
  "cest" TEXT,
  "cfop" TEXT,
  "unit" TEXT NOT NULL,
  "quantity" NUMERIC(15, 4) NOT NULL,
  "unit_price" NUMERIC(21, 10) NOT NULL,
  "product_value" NUMERIC(14, 2) NOT NULL,
  "discount" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "freight" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "insurance" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "other_expenses" NUMERIC(14, 2) NOT NULL DEFAULT 0,
  "icms_code" TEXT,
  "icms_base" NUMERIC(14, 2),
  "icms_rate" NUMERIC(7, 4),
  "icms_amount" NUMERIC(14, 2),
  "icms_st_amount" NUMERIC(14, 2),
  "ipi_code" TEXT,
  "ipi_base" NUMERIC(14, 2),
  "ipi_rate" NUMERIC(7, 4),
  "ipi_amount" NUMERIC(14, 2),
  "pis_code" TEXT,
  "pis_base" NUMERIC(14, 2),
  "pis_rate" NUMERIC(7, 4),
  "pis_amount" NUMERIC(14, 2),
  "cofins_code" TEXT,
  "cofins_base" NUMERIC(14, 2),
  "cofins_rate" NUMERIC(7, 4),
  "cofins_amount" NUMERIC(14, 2),
  "ibs_cbs_code" TEXT,
  "tax_class_code" TEXT,
  "ibs_cbs_base" NUMERIC(14, 2),
  "ibs_amount" NUMERIC(14, 2),
  "cbs_amount" NUMERIC(14, 2),
  -- [{"lotNumber", "quantity", "manufacturedOn", "expiresOn"}], do grupo `rastro`.
  "lots" JSONB NOT NULL DEFAULT '[]',
  CONSTRAINT "nfe_document_items_pkey" PRIMARY KEY ("tenant_id", "document_id", "item_number"),
  CONSTRAINT "nfe_document_items_text_check" CHECK (
    "item_number" BETWEEN 1 AND 9999 AND char_length("description") BETWEEN 1 AND 500 AND char_length("unit") BETWEEN 1 AND 10
    AND ("ncm" IS NULL OR "ncm" ~ '^[0-9]{8}$') AND ("cest" IS NULL OR "cest" ~ '^[0-9]{7}$')
    AND ("cfop" IS NULL OR "cfop" ~ '^[0-9]{4}$')
    AND ("tax_class_code" IS NULL OR "tax_class_code" ~ '^[0-9]{6}$')),
  CONSTRAINT "nfe_document_items_values_check" CHECK (
    "quantity" > 0 AND "unit_price" >= 0
    AND least("product_value", "discount", "freight", "insurance", "other_expenses", "icms_base", "icms_rate",
              "icms_amount", "icms_st_amount", "ipi_base", "ipi_rate", "ipi_amount", "pis_base", "pis_rate", "pis_amount",
              "cofins_base", "cofins_rate", "cofins_amount", "ibs_cbs_base", "ibs_amount", "cbs_amount") >= 0),
  CONSTRAINT "nfe_document_items_lots_check" CHECK (jsonb_typeof("lots") = 'array'),
  CONSTRAINT "nfe_document_items_document_fkey" FOREIGN KEY ("tenant_id", "document_id")
    REFERENCES "nfe_documents" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- O destinatário e o emitente conferem com os CNPJs da rede, e a nota não muda nem sai.
CREATE FUNCTION "nfe_documents_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'nfe_documents é só de inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.legal_entities e
                  WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.legal_entity_id AND e.cnpj = NEW.recipient_cnpj)
     OR NEW.issuer_legal_entity_id IS DISTINCT FROM (
       SELECT e.id FROM public.legal_entities e WHERE e.tenant_id = NEW.tenant_id AND e.cnpj = NEW.issuer_cnpj)
     OR NOT EXISTS (SELECT 1 FROM public.units u
                     WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.unit_id
                       AND u.legal_entity_id IN (NEW.legal_entity_id, NEW.issuer_legal_entity_id)) THEN
    RAISE EXCEPTION 'nfe_document_parties: emitente, destinatário ou unidade não conferem com os CNPJs da rede'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'nfe_document_parties';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "nfe_documents_guard" BEFORE INSERT OR UPDATE ON "nfe_documents"
  FOR EACH ROW EXECUTE FUNCTION "nfe_documents_guard"();
CREATE TRIGGER "nfe_documents_guard_on_delete" BEFORE DELETE ON "nfe_documents"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "nfe_documents_guard"();

-- Os itens entram na mesma transação da nota; depois, nada muda.
CREATE FUNCTION "nfe_document_items_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'nfe_document_items é só de inclusão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Outra rede: quem recusa é o RLS.
  IF current_user = 'sl_app' AND NEW.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
     AND NOT EXISTS (
       SELECT 1 FROM public.nfe_documents d
        WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.document_id AND d.stored_at = now()) THEN
    RAISE EXCEPTION 'nfe_document_items: os itens entram junto com a nota' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "nfe_document_items_guard" BEFORE INSERT OR UPDATE ON "nfe_document_items"
  FOR EACH ROW EXECUTE FUNCTION "nfe_document_items_guard"();
CREATE TRIGGER "nfe_document_items_guard_on_delete" BEFORE DELETE ON "nfe_document_items"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "nfe_document_items_guard"();

-- =====================================================================
-- 4. Recebimento: o motivo da compra na Filial e o item da nota
-- =====================================================================
ALTER TABLE "stock_receipts"
  ADD COLUMN "branch_reason" TEXT,
  ADD CONSTRAINT "stock_receipts_branch_reason_check" CHECK (
    "branch_reason" IS NULL OR char_length("branch_reason") BETWEEN 3 AND 500);
ALTER TABLE "stock_receipt_items"
  ADD COLUMN "invoice_item_number" INTEGER,
  ADD CONSTRAINT "stock_receipt_items_invoice_item_check" CHECK (
    "invoice_item_number" IS NULL OR "invoice_item_number" BETWEEN 1 AND 9999);

-- =====================================================================
-- 5. Pendência fiscal da transferência: abre uma vez por tipo e encerra uma vez
-- =====================================================================
CREATE TABLE "stock_transfer_fiscal_issues" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "transfer_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "doses" INTEGER NOT NULL,
  "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "opened_by" UUID NOT NULL,
  "resolved_at" TIMESTAMPTZ(6),
  "resolved_by" UUID,
  "resolution" TEXT,
  "resolution_key" CHAR(44),
  "resolution_note" TEXT,
  CONSTRAINT "stock_transfer_fiscal_issues_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_transfer_fiscal_issues_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "stock_transfer_fiscal_issues_kind_key" UNIQUE ("tenant_id", "transfer_id", "kind"),
  CONSTRAINT "stock_transfer_fiscal_issues_check" CHECK (
    "kind" IN ('cancelled', 'returned', 'lost') AND "doses" >= 1
    AND num_nonnulls("resolved_at", "resolved_by", "resolution") IN (0, 3)
    AND ("resolution" IS NULL OR "resolution" IN ('note_cancelled', 'return_note', 'loss_note', 'other', 'reused'))
    AND ("resolution" IS NOT NULL OR num_nonnulls("resolution_key", "resolution_note") = 0)
    AND ("resolution" IS NULL OR "resolution" NOT IN ('return_note', 'loss_note') OR "resolution_key" IS NOT NULL)
    AND ("resolution" IS DISTINCT FROM 'other' OR "resolution_note" IS NOT NULL)
    AND ("resolution_key" IS NULL OR "nfe_access_key_valid"("resolution_key"))
    AND ("resolution_note" IS NULL OR char_length("resolution_note") BETWEEN 3 AND 500)),
  CONSTRAINT "stock_transfer_fiscal_issues_transfer_fkey" FOREIGN KEY ("tenant_id", "transfer_id")
    REFERENCES "stock_transfers" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_fiscal_issues_opened_by_fkey" FOREIGN KEY ("tenant_id", "opened_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_transfer_fiscal_issues_resolved_by_fkey" FOREIGN KEY ("tenant_id", "resolved_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "stock_transfer_fiscal_issues_open_idx" ON "stock_transfer_fiscal_issues" ("tenant_id", "opened_at")
  WHERE "resolved_at" IS NULL;
CREATE INDEX "stock_transfer_fiscal_issues_opened_by_idx" ON "stock_transfer_fiscal_issues" ("tenant_id", "opened_by");
CREATE INDEX "stock_transfer_fiscal_issues_resolved_by_idx" ON "stock_transfer_fiscal_issues" ("tenant_id", "resolved_by");

CREATE FUNCTION "stock_transfer_fiscal_issues_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock_transfer_fiscal_issues não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.resolved_at IS NOT NULL
     OR (NEW.tenant_id, NEW.id, NEW.transfer_id, NEW.kind, NEW.doses, NEW.opened_at, NEW.opened_by)
        IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.transfer_id, OLD.kind, OLD.doses, OLD.opened_at, OLD.opened_by) THEN
    RAISE EXCEPTION 'stock_transfer_issue_state: a pendência só é encerrada, uma vez' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'stock_transfer_issue_state';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "stock_transfer_fiscal_issues_guard" BEFORE UPDATE ON "stock_transfer_fiscal_issues"
  FOR EACH ROW EXECUTE FUNCTION "stock_transfer_fiscal_issues_guard"();
CREATE TRIGGER "stock_transfer_fiscal_issues_guard_on_delete" BEFORE DELETE ON "stock_transfer_fiscal_issues"
  FOR EACH ROW WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)
  EXECUTE FUNCTION "stock_transfer_fiscal_issues_guard"();

-- =====================================================================
-- 6. Travas do ADR-0030 trocadas (versões de 20261201100000_m10c_entre_cnpjs)
-- =====================================================================
-- Só muda: o envio na mesma empresa exige o XML guardado; entre empresas diferentes, a chave da rede, como antes.
CREATE OR REPLACE FUNCTION "stock_transfers_nfe_check"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  -- O envio entre CNPJs (ao nascer em trânsito ou ao sair do pedido).
  IF NEW.dispatched_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.dispatched_at IS NULL)
     AND NEW.from_legal_entity_id <> NEW.to_legal_entity_id THEN
    IF public.same_company(NEW.tenant_id, NEW.from_legal_entity_id, NEW.to_legal_entity_id) THEN
      -- ADR-0054: entre Matriz e Filial, o XML da nota já está guardado, da origem para o destino. Sem a chave da rede.
      IF NOT EXISTS (SELECT 1 FROM public.nfe_documents d
                      WHERE d.tenant_id = NEW.tenant_id AND d.access_key = NEW.nfe_key AND d.kind = 'transfer'
                        AND d.issuer_legal_entity_id = NEW.from_legal_entity_id
                        AND d.legal_entity_id = NEW.to_legal_entity_id) THEN
        RAISE EXCEPTION 'stock_transfer_nfe_xml: falta o XML da NF-e da origem para o destino'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_nfe_xml';
      END IF;
    ELSIF NOT public.intercompany_enabled(NEW.tenant_id) THEN
      -- Empresas diferentes: exige a chave da rede ligada (ADR-0030).
      RAISE EXCEPTION 'stock_transfer_other_entity: a transferência entre CNPJs está desligada na rede'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_other_entity';
    END IF;
  END IF;
  -- A nota de transferência é emitida pela origem: o CNPJ do emitente (posições 7 a 20) é o dela.
  IF NEW.nfe_key IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.nfe_key IS DISTINCT FROM OLD.nfe_key)
     AND NOT EXISTS (SELECT 1 FROM public.legal_entities le
                      WHERE le.tenant_id = NEW.tenant_id AND le.id = NEW.from_legal_entity_id
                        AND le.cnpj = substr(NEW.nfe_key, 7, 14)) THEN
    RAISE EXCEPTION 'stock_transfer_nfe_issuer: a chave da NF-e não é do CNPJ da origem'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_transfer_nfe_issuer';
  END IF;
  RETURN NEW;
END
$$;

-- Só muda: recusa linha de acerto nova entre estabelecimentos da mesma empresa.
CREATE OR REPLACE FUNCTION "intercompany_entries_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok boolean;
  v_tz text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'intercompany_entries é só de inclusão (corrija por estorno)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  -- O mês de competência é o do fato no fuso da unidade onde ele aconteceu: a que aplicou ou a que recebeu.
  SELECT u.timezone INTO v_tz FROM public.units u
   WHERE u.tenant_id = NEW.tenant_id AND u.id = CASE NEW.kind WHEN 'dose' THEN NEW.creditor_unit_id ELSE NEW.debtor_unit_id END;
  IF v_tz IS NULL OR NEW.competence <> date_trunc('month', NEW.occurred_at AT TIME ZONE v_tz)::date THEN
    RAISE EXCEPTION 'intercompany_entry_context: o mês de competência é o do fato, no fuso da unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_entry_context';
  END IF;
  -- ADR-0054: entre Matriz e Filial não há cobrança. Só o estorno de uma linha antiga ainda entra.
  IF NEW.reverses_entry_id IS NULL
     AND public.same_company(NEW.tenant_id, NEW.creditor_legal_entity_id, NEW.debtor_legal_entity_id) THEN
    RAISE EXCEPTION 'intercompany_entry_context: estabelecimentos da mesma empresa não têm acerto entre si'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_entry_context';
  END IF;
  IF NEW.kind = 'dose' AND NEW.reverses_entry_id IS NULL THEN
    -- A aplicação valendo, pelo movimento de consumo dela, numa unidade de outro CNPJ que não o da venda.
    SELECT EXISTS (
      SELECT 1 FROM public.vaccine_applications a
        JOIN public.units ua ON ua.tenant_id = a.tenant_id AND ua.id = a.unit_id
        JOIN public.dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
        JOIN public.sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
       WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.application_id AND a.reversed_at IS NULL
         AND a.stock_movement_id = NEW.stock_movement_id AND a.lot_id = NEW.lot_id
         AND a.unit_id = NEW.creditor_unit_id AND ua.legal_entity_id = NEW.creditor_legal_entity_id
         AND s.unit_id = NEW.debtor_unit_id AND s.legal_entity_id = NEW.debtor_legal_entity_id)
      INTO v_ok;
  ELSIF NEW.kind = 'dose' THEN
    -- O estorno: a aplicação estornada, pelo movimento do estorno, espelhando a linha original.
    SELECT EXISTS (
      SELECT 1 FROM public.intercompany_entries o
        JOIN public.vaccine_applications a ON a.tenant_id = o.tenant_id AND a.id = o.application_id
       WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.reverses_entry_id AND o.reverses_entry_id IS NULL
         AND o.kind = 'dose' AND o.application_id = NEW.application_id
         AND a.reversed_at IS NOT NULL AND a.reversal_movement_id = NEW.stock_movement_id
         AND (o.creditor_legal_entity_id, o.debtor_legal_entity_id, o.creditor_unit_id, o.debtor_unit_id, o.lot_id,
              o.unit_cost, o.fee_per_dose, -o.doses)
             = (NEW.creditor_legal_entity_id, NEW.debtor_legal_entity_id, NEW.creditor_unit_id, NEW.debtor_unit_id,
                NEW.lot_id, NEW.unit_cost, NEW.fee_per_dose, NEW.doses))
      INTO v_ok;
  ELSE
    -- A entrada no destino de uma transferência entre CNPJs (recebimento ou "encontrada"), pelas doses do movimento.
    SELECT EXISTS (
      SELECT 1 FROM public.stock_transfer_movements x
        JOIN public.stock_transfer_lines l ON l.tenant_id = x.tenant_id AND l.id = x.line_id
        JOIN public.stock_transfers t ON t.tenant_id = l.tenant_id AND t.id = l.transfer_id
        JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
       WHERE x.tenant_id = NEW.tenant_id AND x.movement_id = NEW.stock_movement_id AND x.line_id = NEW.transfer_line_id
         AND x.role IN ('receipt', 'found') AND l.lot_id = NEW.lot_id AND m.on_hand_delta = NEW.doses
         AND t.from_legal_entity_id <> t.to_legal_entity_id
         AND t.from_legal_entity_id = NEW.creditor_legal_entity_id AND t.to_legal_entity_id = NEW.debtor_legal_entity_id
         AND t.from_unit_id = NEW.creditor_unit_id AND t.to_unit_id = NEW.debtor_unit_id)
      INTO v_ok;
  END IF;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'intercompany_entry_context: a linha do acerto não confere com a aplicação ou a transferência'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'intercompany_entry_context';
  END IF;
  RETURN NEW;
END
$$;

-- Só muda: na mesma empresa, a falta da linha de acerto é o esperado.
CREATE OR REPLACE FUNCTION "intercompany_divergences"()
  RETURNS TABLE (kind text, ref_id uuid, detail text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  -- A aplicação em outro CNPJ: uma linha original; estornada, também o estorno dela.
  SELECT 'application'::text, a.id,
         format('linhas %s, estornos %s', count(o.id), count(r.id))
    FROM public.vaccine_applications a
    JOIN public.units ua ON ua.tenant_id = a.tenant_id AND ua.id = a.unit_id
    JOIN public.dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
    JOIN public.sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
    LEFT JOIN public.intercompany_entries o ON o.tenant_id = a.tenant_id AND o.application_id = a.id
                                           AND o.reverses_entry_id IS NULL
    LEFT JOIN public.intercompany_entries r ON r.tenant_id = o.tenant_id AND r.reverses_entry_id = o.id
   WHERE ua.legal_entity_id <> s.legal_entity_id
   GROUP BY a.id, a.reversed_at, a.tenant_id, ua.legal_entity_id, s.legal_entity_id
  -- ADR-0054: na mesma empresa, nenhuma linha é o esperado; a linha antiga, se houver, continua conferida.
  HAVING (count(o.id) <> 1 OR count(r.id) <> (CASE WHEN a.reversed_at IS NULL THEN 0 ELSE 1 END))
     AND NOT (count(o.id) = 0 AND public.same_company(a.tenant_id, ua.legal_entity_id, s.legal_entity_id))
  UNION ALL
  -- A entrada de transferência entre CNPJs: uma linha por movimento, com as doses dele.
  SELECT 'transfer_movement'::text, x.movement_id, format('linhas %s', count(i.id))
    FROM public.stock_transfer_movements x
    JOIN public.stock_transfer_lines l ON l.tenant_id = x.tenant_id AND l.id = x.line_id
    JOIN public.stock_transfers t ON t.tenant_id = l.tenant_id AND t.id = l.transfer_id
    JOIN public.stock_movements m ON m.tenant_id = x.tenant_id AND m.id = x.movement_id
    LEFT JOIN public.intercompany_entries i ON i.tenant_id = x.tenant_id AND i.stock_movement_id = x.movement_id
   WHERE x.role IN ('receipt', 'found') AND t.from_legal_entity_id <> t.to_legal_entity_id
   GROUP BY x.movement_id, m.on_hand_delta, t.tenant_id, t.from_legal_entity_id, t.to_legal_entity_id
  HAVING (count(i.id) <> 1 OR max(i.doses) <> m.on_hand_delta)
     AND NOT (count(i.id) = 0 AND public.same_company(t.tenant_id, t.from_legal_entity_id, t.to_legal_entity_id))
  UNION ALL
  -- O fechamento valendo: os pares somam as linhas ligadas, e nenhum título dele está cancelado.
  SELECT 'closing'::text, c.id, 'pares ou títulos não conferem com as linhas'
    FROM public.intercompany_closings c
   WHERE c.status = 'closed' AND (
     (SELECT coalesce(sum(p.entries), 0) FROM public.intercompany_closing_pairs p
       WHERE p.tenant_id = c.tenant_id AND p.closing_id = c.id)
     <> (SELECT count(*) FROM public.intercompany_closing_entries x WHERE x.tenant_id = c.tenant_id AND x.closing_id = c.id)
     OR EXISTS (SELECT 1 FROM public.finance_titles f
                 WHERE f.tenant_id = c.tenant_id AND f.intercompany_closing_id = c.id AND f.status = 'cancelled')
     OR (SELECT count(*) FROM public.finance_titles f WHERE f.tenant_id = c.tenant_id AND f.intercompany_closing_id = c.id)
        <> 2 * (SELECT count(*) FROM public.intercompany_closing_pairs p
                 WHERE p.tenant_id = c.tenant_id AND p.closing_id = c.id AND p.net_amount > 0))
$$;

-- =====================================================================
-- 7. RLS, purga (ADR-0034) e permissões
-- =====================================================================
ALTER TABLE "nfe_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "nfe_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "nfe_documents"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "nfe_documents" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "nfe_documents" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "nfe_documents" FROM sl_app, sl_readonly;
GRANT SELECT ON "nfe_documents" TO sl_readonly;
GRANT SELECT, INSERT ON "nfe_documents" TO sl_app;

ALTER TABLE "nfe_document_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "nfe_document_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "nfe_document_items"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "nfe_document_items" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "nfe_document_items" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "nfe_document_items" FROM sl_app, sl_readonly;
GRANT SELECT ON "nfe_document_items" TO sl_readonly;
GRANT SELECT, INSERT ON "nfe_document_items" TO sl_app;

ALTER TABLE "stock_transfer_fiscal_issues" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_transfer_fiscal_issues" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_transfer_fiscal_issues"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "stock_transfer_fiscal_issues" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "stock_transfer_fiscal_issues" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "stock_transfer_fiscal_issues" FROM sl_app, sl_readonly;
GRANT SELECT ON "stock_transfer_fiscal_issues" TO sl_readonly;
GRANT SELECT, INSERT ON "stock_transfer_fiscal_issues" TO sl_app;

GRANT UPDATE ("resolved_at", "resolved_by", "resolution", "resolution_key", "resolution_note")
  ON "stock_transfer_fiscal_issues" TO sl_app;

REVOKE ALL ON FUNCTION "nfe_documents_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "nfe_document_items_guard"() FROM PUBLIC, sl_app, sl_readonly;
REVOKE ALL ON FUNCTION "stock_transfer_fiscal_issues_guard"() FROM PUBLIC, sl_app, sl_readonly;

COMMIT;
