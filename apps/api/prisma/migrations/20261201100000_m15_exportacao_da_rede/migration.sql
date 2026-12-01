-- M15a e M15c (ADR-0027): exportação completa da rede, pedida pelo administrador dela no sistema, gerada pela plataforma
-- num comando no servidor, cifrada (ZIP AES-256) e baixada pelo administrador no sistema. A senha vai por outro canal e
-- não fica gravada em lugar nenhum. O arquivo fica no banco, em pedaços, só até a entrega ou o vencimento.

CREATE TABLE "tenant_exports" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT uuidv7(),
  -- requested: pedida, esperando a plataforma; ready: pronta para baixar; delivered: o administrador confirmou o
  -- recebimento; expired: venceu sem confirmação; canceled: cancelada pela rede.
  "status" TEXT NOT NULL DEFAULT 'requested',
  "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "requested_by" UUID NOT NULL,
  -- Prazo do passo atual: para a plataforma gerar (30 dias) e, pronta, para baixar (72 horas).
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "ready_at" TIMESTAMPTZ(6),
  "file_name" TEXT,
  "file_size" BIGINT,
  "file_sha256" TEXT,
  "chunk_count" INTEGER,
  "table_count" INTEGER,
  "row_count" BIGINT,
  "downloads" INTEGER NOT NULL DEFAULT 0,
  "last_download_at" TIMESTAMPTZ(6),
  "delivered_at" TIMESTAMPTZ(6),
  "delivered_by" UUID,
  "canceled_at" TIMESTAMPTZ(6),
  "canceled_by" UUID,
  "expired_at" TIMESTAMPTZ(6),
  CONSTRAINT "tenant_exports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tenant_exports_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "tenant_exports_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "tenant_exports_requested_by_fkey" FOREIGN KEY ("tenant_id", "requested_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "tenant_exports_delivered_by_fkey" FOREIGN KEY ("tenant_id", "delivered_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "tenant_exports_canceled_by_fkey" FOREIGN KEY ("tenant_id", "canceled_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "tenant_exports_status_check" CHECK ("status" IN ('requested', 'ready', 'delivered', 'expired', 'canceled')),
  -- O arquivo existe a partir de "pronta", com nome, tamanho e resumo SHA-256.
  CONSTRAINT "tenant_exports_file_check" CHECK (
    ("ready_at" IS NULL) = ("file_name" IS NULL)
    AND ("ready_at" IS NULL) = ("file_size" IS NULL)
    AND ("ready_at" IS NULL) = ("file_sha256" IS NULL)
    AND ("ready_at" IS NULL) = ("chunk_count" IS NULL)
    AND ("ready_at" IS NULL) = ("table_count" IS NULL)
    AND ("ready_at" IS NULL) = ("row_count" IS NULL)
    AND ("status" <> 'requested' OR "ready_at" IS NULL)
    AND ("status" NOT IN ('ready', 'delivered') OR "ready_at" IS NOT NULL)
    AND ("file_name" IS NULL OR "file_name" ~ '^[a-z0-9][a-z0-9.-]{0,120}\.zip$')
    AND ("file_sha256" IS NULL OR "file_sha256" ~ '^[0-9a-f]{64}$')
    AND ("file_size" IS NULL OR "file_size" > 0)
    AND ("chunk_count" IS NULL OR "chunk_count" > 0)),
  CONSTRAINT "tenant_exports_closing_check" CHECK (
    ("status" = 'delivered') = ("delivered_at" IS NOT NULL)
    AND ("delivered_at" IS NULL) = ("delivered_by" IS NULL)
    AND ("status" = 'canceled') = ("canceled_at" IS NOT NULL)
    AND ("canceled_at" IS NULL) = ("canceled_by" IS NULL)
    AND ("status" = 'expired') = ("expired_at" IS NOT NULL)
    AND ("status" <> 'delivered' OR "downloads" > 0)),
  CONSTRAINT "tenant_exports_downloads_check" CHECK (
    "downloads" BETWEEN 0 AND 5 AND ("downloads" = 0) = ("last_download_at" IS NULL))
);
-- Uma exportação aberta (pedida ou pronta) por rede de cada vez.
CREATE UNIQUE INDEX "tenant_exports_one_open_idx" ON "tenant_exports" ("tenant_id")
  WHERE "status" IN ('requested', 'ready');
CREATE INDEX "tenant_exports_tenant_requested_idx" ON "tenant_exports" ("tenant_id", "requested_at" DESC);

-- O ZIP cifrado em pedaços de até 1 MiB (o cabeçalho de cada arquivo do ZIP fica num pedaço próprio, reescrito no fim
-- com os tamanhos). Só o comando da plataforma grava; o sl_app lê para entregar e apaga na entrega ou no cancelamento.
CREATE TABLE "tenant_export_chunks" (
  "tenant_id" UUID NOT NULL,
  "export_id" UUID NOT NULL,
  "seq" INTEGER NOT NULL,
  "data" BYTEA NOT NULL,
  CONSTRAINT "tenant_export_chunks_pkey" PRIMARY KEY ("export_id", "seq"),
  CONSTRAINT "tenant_export_chunks_export_fkey" FOREIGN KEY ("tenant_id", "export_id")
    REFERENCES "tenant_exports" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "tenant_export_chunks_seq_check" CHECK ("seq" >= 0),
  CONSTRAINT "tenant_export_chunks_size_check" CHECK (octet_length("data") BETWEEN 1 AND 1048576 + 65536)
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_exports', 'tenant_export_chunks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I '
      'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;

-- Privilégio mínimo: o sl_app pede, cancela, entrega e confirma; nunca grava o arquivo. O sl_readonly não vê nada.
REVOKE ALL ON "tenant_exports", "tenant_export_chunks" FROM sl_app, sl_readonly;
-- O pedido nasce só com a rede, quem pediu, a hora e o prazo: os demais campos ficam com os padrões ("pedida").
GRANT SELECT ON "tenant_exports" TO sl_app;
GRANT INSERT ("tenant_id", "requested_by", "requested_at", "expires_at") ON "tenant_exports" TO sl_app;
GRANT UPDATE ("status", "downloads", "last_download_at", "delivered_at", "delivered_by", "canceled_at", "canceled_by")
  ON "tenant_exports" TO sl_app;
GRANT SELECT, DELETE ON "tenant_export_chunks" TO sl_app;

-- Vencimento (a limpeza operacional chama de hora em hora): pedido sem geração em 30 dias ou arquivo pronto há 72 horas
-- sem confirmação. Apaga os pedaços e marca "vencida". SECURITY DEFINER, dona sl_owner: a política só do sl_owner deixa
-- achar as vencidas de todas as redes, e cada uma é tratada com o app.tenant_id dela (a política de sempre).
CREATE POLICY "owner_find_expired_exports" ON "tenant_exports" FOR SELECT TO sl_owner
  USING ("status" IN ('requested', 'ready') AND "expires_at" <= now());
CREATE FUNCTION "expire_tenant_exports"()
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  r record;
  n bigint := 0;
BEGIN
  FOR r IN
    SELECT e.id, e.tenant_id FROM public.tenant_exports e
    WHERE e.status IN ('requested', 'ready') AND e.expires_at <= now()
  LOOP
    PERFORM set_config('app.tenant_id', r.tenant_id::text, true);
    DELETE FROM public.tenant_export_chunks c WHERE c.export_id = r.id;
    UPDATE public.tenant_exports e SET status = 'expired', expired_at = now()
      WHERE e.id = r.id AND e.status IN ('requested', 'ready');
    n := n + 1;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN n;
END
$$;
ALTER FUNCTION "expire_tenant_exports"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "expire_tenant_exports"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "expire_tenant_exports"() TO sl_app;

COMMENT ON TABLE "tenant_exports" IS
  'Pedidos de exportação completa da rede (ADR-0027): pedido pelo administrador, gerado pela plataforma, entregue no sistema.';
COMMENT ON TABLE "tenant_export_chunks" IS
  'ZIP AES-256 da exportação em pedaços (ADR-0027): só até a confirmação do recebimento, o cancelamento ou o vencimento.';
