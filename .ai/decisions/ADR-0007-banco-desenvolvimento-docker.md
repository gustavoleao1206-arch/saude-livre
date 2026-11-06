# ADR-0007 — Banco de desenvolvimento em Docker

- **Status:** aceito (06/11/2026)
- **Decisão:** PostgreSQL **18.6** (`postgres:18.6-alpine3.24`) via Docker Compose, publicado só em `127.0.0.1:5433`, volume `saude-livre-crm_pgdata`, ICU pt-BR, UTC. Bancos `sl_dev` e `sl_test`; papéis criados por `infra/docker/postgres/init/01-roles.sh` (o mesmo script roda no CI). Senhas aleatórias geradas no `.env` local pelo `pnpm setup`.
- **Motivo:** isolamento total do PostgreSQL 17 do Homebrew (porta 5432), que guarda bancos de outros projetos; reprodutibilidade entre computadores; `uuidv7()` nativo.
- **Backup:** `pnpm db:backup` (pg_dump `-Fc` em `~/Backups/saude-livre-crm`, retenção de 14 arquivos) e `pnpm db:restore` (com confirmação). Testes só no `sl_test`.
