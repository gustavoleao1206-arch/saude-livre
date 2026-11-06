#!/bin/sh
# Executado UMA vez, na primeira inicialização do volume, pelo entrypoint oficial do PostgreSQL.
# Cria os papéis com privilégio mínimo e os bancos de desenvolvimento e de teste.
#
#   sl_owner    — dono do schema; usado SOMENTE por migrações (prisma migrate).
#   sl_app      — usado pela API em execução; só DML; NUNCA ignora RLS.
#   sl_readonly — leitura para relatórios/diagnóstico.
set -eu

: "${SL_OWNER_PASSWORD:?SL_OWNER_PASSWORD ausente}"
: "${SL_APP_PASSWORD:?SL_APP_PASSWORD ausente}"
: "${SL_READONLY_PASSWORD:?SL_READONLY_PASSWORD ausente}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$SL_OWNER_PASSWORD" -v app_pw="$SL_APP_PASSWORD" -v ro_pw="$SL_READONLY_PASSWORD" <<'SQL'
CREATE ROLE sl_owner    LOGIN PASSWORD :'owner_pw' CREATEDB NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
CREATE ROLE sl_app      LOGIN PASSWORD :'app_pw'   NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE sl_readonly LOGIN PASSWORD :'ro_pw'    NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

-- Limita conexões para evitar exaustão acidental em desenvolvimento.
ALTER ROLE sl_app CONNECTION LIMIT 50;
ALTER ROLE sl_readonly CONNECTION LIMIT 10;

CREATE DATABASE sl_dev  OWNER sl_owner TEMPLATE template0 ENCODING 'UTF8';
CREATE DATABASE sl_test OWNER sl_owner TEMPLATE template0 ENCODING 'UTF8';
SQL

for db in sl_dev sl_test; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" -v db="$db" <<'SQL'
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"db" TO sl_app, sl_readonly;

-- Schema public pertence ao sl_owner; ninguém mais cria objetos nele.
ALTER SCHEMA public OWNER TO sl_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO sl_app, sl_readonly;

-- Privilégios padrão para tudo que o sl_owner criar via migração.
ALTER DEFAULT PRIVILEGES FOR ROLE sl_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sl_app;
ALTER DEFAULT PRIVILEGES FOR ROLE sl_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO sl_app;
ALTER DEFAULT PRIVILEGES FOR ROLE sl_owner IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO sl_app;
ALTER DEFAULT PRIVILEGES FOR ROLE sl_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO sl_readonly;
SQL
done

echo "Saúde Livre CRM: papéis e bancos criados (sl_dev, sl_test)."
