#!/usr/bin/env bash
# Configuração do ambiente de desenvolvimento do Saúde Livre CRM em um computador novo.
# Idempotente: pode ser executado mais de uma vez sem perder dados.
#
#   pnpm setup        (ou: bash scripts/setup.sh)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }

say "Verificando pré-requisitos"
command -v node >/dev/null || fail "Node.js não encontrado (necessário $(cat .nvmrc))."
command -v pnpm >/dev/null || fail "pnpm não encontrado. Instale com: npm install -g pnpm@12.15.0"
command -v docker >/dev/null || fail "Docker não encontrado. Instale o Docker Desktop."
docker info >/dev/null 2>&1 || fail "Docker não está em execução. Abra o Docker Desktop e tente novamente."
node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" = "26" ] || fail "Node $(node -v) detectado; use a linha 26 LTS ($(cat .nvmrc))."

if [ ! -f .env ]; then
  say "Criando .env com senhas aleatórias (o arquivo não vai para o Git)"
  gen() { openssl rand -hex 24; }
  su_pw="$(gen)"; owner_pw="$(gen)"; app_pw="$(gen)"; ro_pw="$(gen)"
  pepper="$(openssl rand -base64 32)"; dek="$(openssl rand -base64 32)"; bik="$(openssl rand -base64 32)"
  sed \
    -e "s|^POSTGRES_SUPERUSER_PASSWORD=.*|POSTGRES_SUPERUSER_PASSWORD=${su_pw}|" \
    -e "s|^SL_OWNER_PASSWORD=.*|SL_OWNER_PASSWORD=${owner_pw}|" \
    -e "s|^SL_APP_PASSWORD=.*|SL_APP_PASSWORD=${app_pw}|" \
    -e "s|^SL_READONLY_PASSWORD=.*|SL_READONLY_PASSWORD=${ro_pw}|" \
    -e "s|sl_app:troque-me@|sl_app:${app_pw}@|g" \
    -e "s|sl_owner:troque-me@|sl_owner:${owner_pw}@|g" \
    -e "s|^SESSION_PEPPER=.*|SESSION_PEPPER=${pepper}|" \
    -e "s|^DATA_ENCRYPTION_KEY=.*|DATA_ENCRYPTION_KEY=${dek}|" \
    -e "s|^BLIND_INDEX_KEY=.*|BLIND_INDEX_KEY=${bik}|" \
    .env.example > .env
  chmod 600 .env
else
  say ".env já existe — mantido"
fi

# Chaves acrescentadas depois do primeiro setup (o .env existente não é regravado).
if ! grep -q '^BLIND_INDEX_KEY=' .env; then
  say "Acrescentando BLIND_INDEX_KEY ao .env (índice cego dos identificadores, M02)"
  printf '\n# HMAC dos índices cegos de CPF, CNS e documento estrangeiro (M02, ADR-0009)\nBLIND_INDEX_KEY=%s\n' \
    "$(openssl rand -base64 32)" >> .env
fi

say "Instalando dependências (pnpm)"
pnpm install --frozen-lockfile

say "Subindo PostgreSQL 18 (Docker, 127.0.0.1:5433)"
pnpm db:up

say "Procurando cópias de conflito do iCloud nas migrações"
icloud_copies="$(find apps/api/prisma/migrations -mindepth 1 -maxdepth 1 -name '* 2*' -print)"
[ -z "$icloud_copies" ] || fail "Cópias do iCloud encontradas em apps/api/prisma/migrations (o Prisma as trata como migrações novas):
$icloud_copies
Confira o conteúdo e apague essas cópias antes de rodar o setup de novo."

say "Aplicando migrações nos bancos de desenvolvimento e de teste"
pnpm --filter @sl/api db:deploy
set -a; . ./.env; set +a
DATABASE_MIGRATION_URL="$DATABASE_MIGRATION_URL_TEST" pnpm --filter @sl/api db:deploy

say "Compilando contratos"
pnpm --filter @sl/contracts build

say "Semeando o catálogo de permissões (desenvolvimento e teste)"
pnpm --filter @sl/api db:seed
DATABASE_MIGRATION_URL="$DATABASE_MIGRATION_URL_TEST" pnpm --filter @sl/api db:seed

say "Instalando hooks do Git (gitleaks + scope guard)"
pnpm hooks:install

say "Instalando navegador do Playwright (testes E2E)"
pnpm --filter @sl/web exec playwright install chromium firefox

say "Pronto! Rode 'pnpm dev' — web: http://localhost:3100 · api: http://localhost:3333/api/v1/health"
echo "Primeiro acesso (banco vazio): pnpm --filter @sl/api admin:bootstrap  (ou --demo para dados fictícios)"
