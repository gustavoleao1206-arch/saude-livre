-- ADR-0065: quem contrata, quem representa e quem assume a dívida de cada pacote, e o termo enviado para assinatura.
-- Só acrescenta quatro tabelas. Nenhum registro existente muda, e nada é preenchido a partir do cadastro: um vínculo
-- financeiro antigo NÃO vira assunção de dívida. Voltar atrás é apagar as quatro tabelas (roteiro em docs/).
-- A API antiga continua funcionando com elas: a contratação sai junto com o item do rascunho (ON DELETE CASCADE).
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ------------------------------------------------------------------ as escolhas de cada pacote (o item é o contrato)
CREATE TABLE "package_contracts" (
  "tenant_id"                       uuid NOT NULL,
  "id"                              uuid NOT NULL DEFAULT uuidv7(),
  "sale_item_id"                    uuid NOT NULL,
  "contractor_person_id"            uuid,
  "legal_representative_person_id"  uuid,
  -- Nulo = o contratante responde pela dívida. Só a escolha expressa de outra pessoa preenche.
  "debt_assumed_by_person_id"       uuid,
  -- Resumos (HMAC) dos dados conferidos, por campo: mostram o que mudou depois, sem guardar o dado.
  "review"                          jsonb NOT NULL DEFAULT '{}',
  "version"                         integer NOT NULL DEFAULT 1,
  "decided_at"                      timestamptz(6) NOT NULL DEFAULT now(),
  "decided_by"                      uuid NOT NULL,
  CONSTRAINT "package_contracts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "package_contracts_version_check" CHECK ("version" >= 1),
  CONSTRAINT "package_contracts_review_check"
    CHECK (jsonb_typeof("review") = 'object' AND pg_column_size("review") <= 16384),
  -- Uma identificação só: quem contrata não aparece de novo como responsável financeiro.
  CONSTRAINT "package_contracts_one_debtor_check"
    CHECK ("debt_assumed_by_person_id" IS NULL OR "debt_assumed_by_person_id" IS DISTINCT FROM "contractor_person_id"),
  CONSTRAINT "package_contracts_item_fkey" FOREIGN KEY ("tenant_id", "sale_item_id")
    REFERENCES "sale_items" ("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "package_contracts_contractor_fkey" FOREIGN KEY ("tenant_id", "contractor_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_contracts_legal_representative_fkey" FOREIGN KEY ("tenant_id", "legal_representative_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_contracts_debt_assumed_by_fkey" FOREIGN KEY ("tenant_id", "debt_assumed_by_person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_contracts_decided_by_fkey" FOREIGN KEY ("tenant_id", "decided_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "package_contracts_tenant_id_id_key" ON "package_contracts" ("tenant_id", "id");
CREATE UNIQUE INDEX "package_contracts_item_key" ON "package_contracts" ("tenant_id", "sale_item_id");
CREATE INDEX "package_contracts_contractor_idx" ON "package_contracts" ("tenant_id", "contractor_person_id");
CREATE INDEX "package_contracts_legal_representative_idx"
  ON "package_contracts" ("tenant_id", "legal_representative_person_id");
CREATE INDEX "package_contracts_debt_assumed_by_idx" ON "package_contracts" ("tenant_id", "debt_assumed_by_person_id");
CREATE INDEX "package_contracts_decided_by_purge_idx" ON "package_contracts" ("tenant_id", "decided_by");

-- ------------------------------------------------------------------ representante da clínica e contato, por unidade
CREATE TABLE "package_term_settings" (
  "tenant_id"               uuid NOT NULL,
  "id"                      uuid NOT NULL DEFAULT uuidv7(),
  "unit_id"                 uuid NOT NULL,
  "representative_user_id"  uuid,
  "representative_role"     text,
  "contact_phone"           text,
  "contact_email"           text,
  "version"                 integer NOT NULL DEFAULT 1,
  "updated_at"              timestamptz(6) NOT NULL DEFAULT now(),
  "updated_by"              uuid NOT NULL,
  CONSTRAINT "package_term_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "package_term_settings_version_check" CHECK ("version" >= 1),
  CONSTRAINT "package_term_settings_representative_check"
    CHECK (("representative_user_id" IS NULL) = ("representative_role" IS NULL)
      AND char_length("representative_role") BETWEEN 2 AND 80),
  CONSTRAINT "package_term_settings_contact_phone_check" CHECK ("contact_phone" ~ '^\+[1-9]\d{7,14}$'),
  CONSTRAINT "package_term_settings_contact_email_check" CHECK (char_length("contact_email") <= 254),
  CONSTRAINT "package_term_settings_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_term_settings_representative_fkey" FOREIGN KEY ("tenant_id", "representative_user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_term_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "package_term_settings_tenant_id_id_key" ON "package_term_settings" ("tenant_id", "id");
CREATE UNIQUE INDEX "package_term_settings_unit_key" ON "package_term_settings" ("tenant_id", "unit_id");
CREATE INDEX "package_term_settings_representative_purge_idx"
  ON "package_term_settings" ("tenant_id", "representative_user_id");
CREATE INDEX "package_term_settings_updated_by_purge_idx" ON "package_term_settings" ("tenant_id", "updated_by");

-- ------------------------------------------------------------------ o termo enviado (o conteúdo da época, cifrado)
CREATE TABLE "package_term_documents" (
  "tenant_id"       uuid NOT NULL,
  "id"              uuid NOT NULL DEFAULT uuidv7(),
  "sale_item_id"    uuid NOT NULL,
  "unit_id"         uuid NOT NULL,
  "status"          text NOT NULL DEFAULT 'sent',
  "provider"        text NOT NULL,
  -- O documento inteiro como foi enviado (AES-256-GCM) e o SHA-256 dele com um valor aleatório guardado junto: prova
  -- que não mudou, sem servir para testar CPFs.
  "content_sealed"  bytea NOT NULL,
  "content_sha256"  char(64) NOT NULL,
  -- Os mesmos resumos por campo da contratação, para mostrar o que mudou no cadastro depois do envio.
  "review"          jsonb NOT NULL,
  "sent_at"         timestamptz(6) NOT NULL DEFAULT now(),
  "sent_by"         uuid NOT NULL,
  "signed_at"       timestamptz(6),
  "cancelled_at"    timestamptz(6),
  "cancelled_by"    uuid,
  "cancel_reason"   text,
  CONSTRAINT "package_term_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "package_term_documents_status_check" CHECK ("status" IN ('sent', 'signed', 'cancelled')),
  CONSTRAINT "package_term_documents_sha256_check" CHECK ("content_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "package_term_documents_review_check"
    CHECK (jsonb_typeof("review") = 'object' AND pg_column_size("review") <= 16384),
  CONSTRAINT "package_term_documents_size_check" CHECK (octet_length("content_sealed") <= 262144),
  CONSTRAINT "package_term_documents_signed_check" CHECK (("status" = 'signed') = ("signed_at" IS NOT NULL)),
  CONSTRAINT "package_term_documents_cancelled_check"
    CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)
      AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL)
      AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
      AND char_length("cancel_reason") BETWEEN 3 AND 300),
  CONSTRAINT "package_term_documents_item_fkey" FOREIGN KEY ("tenant_id", "sale_item_id")
    REFERENCES "sale_items" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_term_documents_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id")
    REFERENCES "units" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_term_documents_sent_by_fkey" FOREIGN KEY ("tenant_id", "sent_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_term_documents_cancelled_by_fkey" FOREIGN KEY ("tenant_id", "cancelled_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "package_term_documents_tenant_id_id_key" ON "package_term_documents" ("tenant_id", "id");
CREATE INDEX "package_term_documents_item_idx" ON "package_term_documents" ("tenant_id", "sale_item_id", "sent_at" DESC);
-- Um documento valendo por pacote: reemitir exige cancelar o anterior.
CREATE UNIQUE INDEX "package_term_documents_live_key" ON "package_term_documents" ("tenant_id", "sale_item_id")
  WHERE "status" IN ('sent', 'signed');
CREATE INDEX "package_term_documents_unit_purge_idx" ON "package_term_documents" ("tenant_id", "unit_id");
CREATE INDEX "package_term_documents_sent_by_purge_idx" ON "package_term_documents" ("tenant_id", "sent_by");
CREATE INDEX "package_term_documents_cancelled_by_purge_idx" ON "package_term_documents" ("tenant_id", "cancelled_by");

CREATE TABLE "package_term_signers" (
  "tenant_id"         uuid NOT NULL,
  "id"                uuid NOT NULL DEFAULT uuidv7(),
  "document_id"       uuid NOT NULL,
  "role"              text NOT NULL,
  "person_id"         uuid,
  "user_id"           uuid,
  "channel"           text NOT NULL,
  -- Só o destino mascarado: o completo fica no documento cifrado.
  "destination_hint"  text NOT NULL,
  "signed_at"         timestamptz(6),
  -- Comprovante do provedor (AES-256-GCM).
  "receipt_sealed"    bytea,
  CONSTRAINT "package_term_signers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "package_term_signers_role_check" CHECK ("role" IN ('contractor', 'clinic', 'financial_guardian')),
  CONSTRAINT "package_term_signers_who_check"
    CHECK (("role" = 'clinic') = ("user_id" IS NOT NULL) AND ("role" = 'clinic') = ("person_id" IS NULL)),
  CONSTRAINT "package_term_signers_channel_check" CHECK ("channel" IN ('whatsapp', 'email')),
  CONSTRAINT "package_term_signers_hint_check" CHECK (char_length("destination_hint") BETWEEN 1 AND 120),
  CONSTRAINT "package_term_signers_receipt_check" CHECK (("signed_at" IS NULL) = ("receipt_sealed" IS NULL)),
  CONSTRAINT "package_term_signers_document_fkey" FOREIGN KEY ("tenant_id", "document_id")
    REFERENCES "package_term_documents" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_term_signers_person_fkey" FOREIGN KEY ("tenant_id", "person_id")
    REFERENCES "patients" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "package_term_signers_user_fkey" FOREIGN KEY ("tenant_id", "user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "package_term_signers_tenant_id_id_key" ON "package_term_signers" ("tenant_id", "id");
CREATE UNIQUE INDEX "package_term_signers_role_key" ON "package_term_signers" ("tenant_id", "document_id", "role");
-- A mesma pessoa não recebe dois convites do mesmo documento.
CREATE UNIQUE INDEX "package_term_signers_person_key" ON "package_term_signers" ("tenant_id", "document_id", "person_id");
CREATE INDEX "package_term_signers_person_purge_idx" ON "package_term_signers" ("tenant_id", "person_id");
CREATE INDEX "package_term_signers_user_purge_idx" ON "package_term_signers" ("tenant_id", "user_id");

-- ------------------------------------------------------------------ guardas
CREATE FUNCTION package_contracts_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."id", NEW."tenant_id", NEW."sale_item_id")
       IS DISTINCT FROM (OLD."id", OLD."tenant_id", OLD."sale_item_id") THEN
    RAISE EXCEPTION 'package_contract_identity: a contratação não muda de pacote'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_contract_identity';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."version" <> OLD."version" + 1 THEN
    RAISE EXCEPTION 'package_contract_version: a versão sobe de 1 em 1'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_contract_version';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sale_items i WHERE i.tenant_id = NEW."tenant_id" AND i.id = NEW."sale_item_id"
                   AND i.item_kind = 'package') THEN
    -- Linha de outra rede: o RLS recusa (a busca só enxerga a rede da sessão).
    IF NEW."tenant_id" IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'package_contract_item: a contratação é de um item de pacote'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_contract_item';
  END IF;
  IF EXISTS (SELECT 1 FROM public.package_term_documents d WHERE d.tenant_id = NEW."tenant_id"
               AND d.sale_item_id = NEW."sale_item_id" AND d.status IN ('sent', 'signed')) THEN
    RAISE EXCEPTION 'package_contract_locked: o termo já foi enviado ou assinado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_contract_locked';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "package_contracts_guard" BEFORE INSERT OR UPDATE ON "package_contracts"
  FOR EACH ROW EXECUTE FUNCTION package_contracts_guard();

CREATE FUNCTION package_term_documents_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'sent' THEN
      RAISE EXCEPTION 'package_term_document_start: o documento nasce enviado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'package_term_document_start';
    END IF;
    RETURN NEW;
  END IF;
  -- O original não muda: só anda de enviado para assinado ou cancelado, uma vez.
  IF OLD."status" <> 'sent' OR NEW."status" = 'sent'
     OR (NEW."id", NEW."tenant_id", NEW."sale_item_id", NEW."unit_id", NEW."provider", NEW."content_sealed",
         NEW."content_sha256", NEW."review", NEW."sent_at", NEW."sent_by")
        IS DISTINCT FROM
        (OLD."id", OLD."tenant_id", OLD."sale_item_id", OLD."unit_id", OLD."provider", OLD."content_sealed",
         OLD."content_sha256", OLD."review", OLD."sent_at", OLD."sent_by") THEN
    RAISE EXCEPTION 'package_term_document_frozen: o documento enviado não muda'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_term_document_frozen';
  END IF;
  IF NEW."status" = 'signed' AND (SELECT count(*) = 0 OR count(*) FILTER (WHERE s.signed_at IS NULL) > 0
       FROM public.package_term_signers s WHERE s.tenant_id = NEW."tenant_id" AND s.document_id = NEW."id") THEN
    RAISE EXCEPTION 'package_term_document_unsigned: ainda falta assinatura'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_term_document_unsigned';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "package_term_documents_guard" BEFORE INSERT OR UPDATE ON "package_term_documents"
  FOR EACH ROW EXECUTE FUNCTION package_term_documents_guard();

CREATE FUNCTION package_term_signers_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public', 'pg_temp' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Linha de outra rede: o RLS recusa (a busca só enxerga a rede da sessão).
    IF NEW."tenant_id" IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
      RETURN NEW;
    END IF;
    -- Os signatários entram junto com o documento, na mesma transação, e ainda sem assinatura.
    IF NEW."signed_at" IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.package_term_documents d
         WHERE d.tenant_id = NEW."tenant_id" AND d.id = NEW."document_id" AND d.status = 'sent'
           AND d.xmin = pg_current_xact_id()::xid) THEN
      RAISE EXCEPTION 'package_term_signer_late: quem assina entra junto com o envio'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'package_term_signer_late';
    END IF;
    RETURN NEW;
  END IF;
  -- Quem assina não é trocado: só entra a assinatura, uma vez, com o documento ainda enviado.
  IF OLD."signed_at" IS NOT NULL
     OR (NEW."id", NEW."tenant_id", NEW."document_id", NEW."role", NEW."person_id", NEW."user_id", NEW."channel",
         NEW."destination_hint")
        IS DISTINCT FROM
        (OLD."id", OLD."tenant_id", OLD."document_id", OLD."role", OLD."person_id", OLD."user_id", OLD."channel",
         OLD."destination_hint")
     OR NOT EXISTS (SELECT 1 FROM public.package_term_documents d
          WHERE d.tenant_id = NEW."tenant_id" AND d.id = NEW."document_id" AND d.status = 'sent') THEN
    RAISE EXCEPTION 'package_term_signer_frozen: quem assina não muda depois do envio'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'package_term_signer_frozen';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "package_term_signers_guard" BEFORE INSERT OR UPDATE ON "package_term_signers"
  FOR EACH ROW EXECUTE FUNCTION package_term_signers_guard();

-- ------------------------------------------------------------------ RLS e privilégios
ALTER TABLE "package_contracts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "package_contracts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "package_contracts"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "package_contracts" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "package_contracts" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "package_contracts" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "package_contracts" TO sl_app;

ALTER TABLE "package_term_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "package_term_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "package_term_settings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "package_term_settings" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "package_term_settings" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "package_term_settings" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "package_term_settings" TO sl_app;

ALTER TABLE "package_term_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "package_term_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "package_term_documents"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "package_term_documents" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "package_term_documents" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "package_term_documents" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "package_term_documents" TO sl_app;

ALTER TABLE "package_term_signers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "package_term_signers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "package_term_signers"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_purge_read ON "package_term_signers" FOR SELECT TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
CREATE POLICY tenant_purge_delete ON "package_term_signers" FOR DELETE TO sl_owner
  USING ("tenant_id" = (SELECT tenant_purge_target()));
REVOKE ALL ON "package_term_signers" FROM sl_app, sl_readonly;
GRANT SELECT, INSERT ON "package_term_signers" TO sl_app;

GRANT UPDATE ("contractor_person_id", "legal_representative_person_id", "debt_assumed_by_person_id", "review", "version",
  "decided_at", "decided_by") ON "package_contracts" TO sl_app;
GRANT UPDATE ("representative_user_id", "representative_role", "contact_phone", "contact_email", "version",
  "updated_at", "updated_by") ON "package_term_settings" TO sl_app;
GRANT UPDATE ("status", "signed_at", "cancelled_at", "cancelled_by", "cancel_reason") ON "package_term_documents" TO sl_app;
GRANT UPDATE ("signed_at", "receipt_sealed") ON "package_term_signers" TO sl_app;

COMMIT;
