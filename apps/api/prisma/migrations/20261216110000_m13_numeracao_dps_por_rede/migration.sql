-- M13 (ADR-0049): a cópia da numeração da DPS feita rede a rede.
--
-- A migração 20261216100000 copiou o ambiente da DPS já reservada e a numeração em uso para as sequências com comandos
-- sem a rede definida. O `sl_owner` não passa pelo RLS forçado (NOBYPASSRLS): sem `app.tenant_id`, aqueles comandos não
-- viam nenhuma linha e não gravavam nada. Esta migração faz a mesma cópia com a rede definida, uma de cada vez, só nas
-- redes que operam (`job_tenant_ids()`, ADR-0034).
--
-- Pode rodar mais de uma vez: o ambiente só é preenchido onde está vazio, e a sequência só sobe (GREATEST; a guarda do
-- banco recusa voltar). Nenhuma nota autorizada muda: o ambiente da DPS é uma coluna nova, e as colunas da nota
-- autorizada (número, chave, XML) não são tocadas.
BEGIN;

DO $$
DECLARE
  t uuid;
BEGIN
  FOR t IN SELECT x.id FROM job_tenant_ids() AS x(id) LOOP
    PERFORM set_config('app.tenant_id', t::text, true);

    -- O ambiente da DPS já reservada (só o emissor nacional reserva; o ambiente da nota é o do envio).
    UPDATE "fiscal_documents" SET "dps_environment" = "environment"
    WHERE "tenant_id" = t AND "dps_id" IS NOT NULL AND "dps_environment" IS NULL
      AND "environment" IN ('homologation', 'production');

    -- A numeração da configuração vira a sequência do ambiente e da série em uso (só sobe).
    INSERT INTO "fiscal_dps_sequences" AS q ("tenant_id", "legal_entity_id", "environment", "series", "next_number")
    SELECT s."tenant_id", s."legal_entity_id", s."national_environment", s."dps_series", s."dps_next_number"
    FROM "fiscal_settings" s
    WHERE s."tenant_id" = t AND s."national_environment" IN ('homologation', 'production') AND s."dps_series" IS NOT NULL
    ON CONFLICT ("tenant_id", "legal_entity_id", "environment", "series")
      DO UPDATE SET "next_number" = GREATEST(q."next_number", EXCLUDED."next_number");

    -- Cada série já usada numa nota continua depois do maior número usado. Nada volta.
    INSERT INTO "fiscal_dps_sequences" AS q ("tenant_id", "legal_entity_id", "environment", "series", "next_number")
    SELECT d."tenant_id", d."legal_entity_id", d."dps_environment", d."dps_series", max(d."dps_number") + 1
    FROM "fiscal_documents" d
    WHERE d."tenant_id" = t AND d."dps_environment" IS NOT NULL AND d."dps_series" IS NOT NULL
      AND d."dps_number" IS NOT NULL
    GROUP BY d."tenant_id", d."legal_entity_id", d."dps_environment", d."dps_series"
    ON CONFLICT ("tenant_id", "legal_entity_id", "environment", "series")
      DO UPDATE SET "next_number" = GREATEST(q."next_number", EXCLUDED."next_number");
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

COMMIT;
