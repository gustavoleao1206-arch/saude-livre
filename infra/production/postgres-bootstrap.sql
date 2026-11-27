-- =====================================================================================
-- SAÚDE LIVRE CRM — papéis e banco de PRODUÇÃO num PostgreSQL 18 compartilhado.
--
-- Executado UMA vez, pelo superusuário do cluster, antes do primeiro deploy. Espelha o
-- infra/docker/postgres/init/01-roles.sh (desenvolvimento), com três diferenças:
--   * sl_owner sem CREATEDB (o `migrate deploy` não usa banco sombra);
--   * sl_readonly sem LOGIN (ninguém o usa em produção; habilite quando houver relatório);
--   * um único banco (saude_livre), sem sufixo _dev/_test.
--
-- Os nomes dos papéis são OBRIGATÓRIOS: as migrações e os gatilhos citam sl_owner, sl_app e
-- sl_readonly literalmente. Senhas entram por variável do psql (nunca neste arquivo):
--
--   docker exec -i pg18 psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
--     -v owner_pw="$SENHA_SL_OWNER" -v app_pw="$SENHA_SL_APP" < postgres-bootstrap.sql
-- =====================================================================================

CREATE ROLE sl_owner LOGIN PASSWORD :'owner_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE sl_app LOGIN PASSWORD :'app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 50;
CREATE ROLE sl_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 10;

-- Migração que esbarra num lock (por exemplo, da versão anterior ainda no ar) falha em 15 s em vez
-- de pendurar o deploy.
ALTER ROLE sl_owner SET lock_timeout = '15s';

CREATE DATABASE saude_livre OWNER sl_owner TEMPLATE template0 ENCODING 'UTF8';

\connect saude_livre

-- Só os papéis do projeto conectam (o padrão do PostgreSQL dá CONNECT a PUBLIC).
REVOKE ALL ON DATABASE saude_livre FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE saude_livre TO sl_app, sl_readonly;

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
