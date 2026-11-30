-- M14a e M14c (ADR-0025): a central de avisos é calculada na hora, pelos alertas dos módulos e com as permissões de
-- quem lê. Duas tabelas pequenas: o "visto" de cada pessoa e a configuração das rotinas prontas da rede.

-- "Visto" por pessoa. O sl_app só inclui; as marcas com mais de 90 dias são apagadas pela limpeza operacional
-- (cleanup_seen_notifications, SECURITY DEFINER, dona sl_owner).
CREATE TABLE "notification_seen" (
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "notification_key" TEXT NOT NULL,
  "seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "notification_seen_pkey" PRIMARY KEY ("tenant_id", "user_id", "notification_key"),
  CONSTRAINT "notification_seen_user_fkey" FOREIGN KEY ("tenant_id", "user_id")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "notification_seen_key_check" CHECK (
    "notification_key" ~ '^(stock|finance|sales):[a-z_]{3,60}:[0-9a-z-]{4,36}$')
);
CREATE INDEX "notification_seen_seen_at_idx" ON "notification_seen" ("seen_at");

-- Rotinas prontas da rede (catálogo fixo em @sl/contracts; a linha ausente vale o padrão do catálogo).
CREATE TABLE "notification_settings" (
  "tenant_id" UUID NOT NULL,
  "routine" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL,
  "days" INTEGER,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_by" UUID NOT NULL,
  CONSTRAINT "notification_settings_pkey" PRIMARY KEY ("tenant_id", "routine"),
  CONSTRAINT "notification_settings_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "notification_settings_updated_by_fkey" FOREIGN KEY ("tenant_id", "updated_by")
    REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "notification_settings_routine_check" CHECK ("routine" IN (
    'temperature_reading_late', 'lot_expiring', 'transfer_to_receive', 'package_dose_overdue', 'title_overdue',
    'cash_session_day_over')),
  -- Só o lote perto do vencimento tem prazo (1 a 90 dias).
  CONSTRAINT "notification_settings_days_check" CHECK (
    ("routine" = 'lot_expiring') = ("days" IS NOT NULL) AND ("days" IS NULL OR "days" BETWEEN 1 AND 90))
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_seen', 'notification_settings'] LOOP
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

REVOKE ALL ON "notification_seen", "notification_settings" FROM sl_app, sl_readonly;
GRANT SELECT ON "notification_settings" TO sl_readonly;
GRANT SELECT, INSERT ON "notification_seen" TO sl_app;
GRANT SELECT, INSERT ON "notification_settings" TO sl_app;
GRANT UPDATE ("enabled", "days", "updated_at", "updated_by") ON "notification_settings" TO sl_app;

-- Limpeza das marcas de "visto" com mais de 90 dias, em todos os tenants (a limpeza operacional chama de hora em hora).
-- SECURITY DEFINER, dona sl_owner: o sl_app não apaga marca nenhuma; a função só alcança as vencidas.
-- Com FORCE ROW LEVEL SECURITY, o dono também obedece às políticas: a política só do sl_owner abaixo deixa a função ver
-- e apagar as marcas vencidas de todas as redes.
CREATE POLICY "owner_cleanup_seen" ON "notification_seen" FOR ALL TO sl_owner
  USING ("seen_at" < now() - interval '90 days');
CREATE FUNCTION "cleanup_seen_notifications"()
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  n bigint;
BEGIN
  DELETE FROM public.notification_seen WHERE seen_at < now() - interval '90 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
ALTER FUNCTION "cleanup_seen_notifications"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "cleanup_seen_notifications"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "cleanup_seen_notifications"() TO sl_app;

COMMENT ON TABLE "notification_seen" IS
  'Aviso visto por pessoa (ADR-0025): só inclusão pelo sl_app; a limpeza apaga as marcas com mais de 90 dias.';
COMMENT ON TABLE "notification_settings" IS
  'Rotinas prontas da central de avisos, por rede (ADR-0025): liga e desliga e o prazo em dias.';
