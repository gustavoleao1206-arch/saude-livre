-- ADR-0050: a chave de acesso da NFS-e no leiaute v1.02 (NT 009 v1.02, item 2.17). Os 9 números sorteados do fim dão
-- lugar à série da DPS (5) e a 4 caracteres com letras. A regra nova contém a antiga: toda chave já gravada continua
-- válida, e nenhuma linha muda. Sem ela, a primeira nota com letras na chave faria o lote inteiro da busca falhar.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "fiscal_distribution_documents"
  DROP CONSTRAINT "fiscal_distribution_documents_check",
  ADD CONSTRAINT "fiscal_distribution_documents_check" CHECK (
    "environment" IN ('homologation', 'production')
    AND "nsu" >= 1
    AND "kind" IN ('note', 'event', 'unreadable')
    AND ("access_key" IS NULL OR "access_key" ~ '^[0-9]{6}[0-9A-Z]{17}[0-9]{22}[0-9A-Z]{4}[0-9]$')
    AND ("kind" = 'unreadable' OR "access_key" IS NOT NULL)
    AND ("event_code" IS NULL OR ("kind" = 'event' AND "event_code" ~ '^[0-9]{6}$')));

COMMIT;
