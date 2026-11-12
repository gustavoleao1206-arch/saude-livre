#!/usr/bin/env bash
# Prepara o banco para o E2E de ponta a ponta (e2e/fluxo-real.spec.ts + e2e/admin-real.spec.ts) com dados FICTÍCIOS:
# APAGA todos os dados de tenant e os contadores de login, grava o catálogo de permissões e roda
# o `admin:bootstrap --demo`, com a senha provisória do administrador num arquivo NOVO (0600).
#
#   bash scripts/e2e-seed.sh <arquivo-de-credenciais>
#
# Usa DATABASE_MIGRATION_URL (ambiente ou .env da raiz). Só aceita bancos *_dev ou *_test.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CREDENTIALS="${1:?Uso: bash scripts/e2e-seed.sh <arquivo-de-credenciais> (arquivo novo)}"

if [ -z "${DATABASE_MIGRATION_URL:-}" ] && [ -f "$ROOT/.env" ]; then
  set -a; . "$ROOT/.env"; set +a
fi
: "${DATABASE_MIGRATION_URL:?DATABASE_MIGRATION_URL ausente}"

DB="$(node -e 'console.log(decodeURIComponent(new URL(process.argv[1]).pathname.slice(1)))' "$DATABASE_MIGRATION_URL")"
case "$DB" in
  *_dev | *_test) ;;
  *) echo "Recusado: '$DB' não é banco de desenvolvimento/teste (*_dev ou *_test)." >&2; exit 1 ;;
esac

echo "==> Zerando os dados de tenant de '$DB' (dados fictícios)"
# Mesmas tabelas de apps/api/test/support/db.ts (TRUNCATE ignora RLS; papel dono das tabelas).
(cd "$ROOT/apps/api" && node --input-type=module -e '
  import pg from "pg";
  const client = new pg.Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
  await client.connect();
  await client.query(`TRUNCATE tenants, legal_entities, units, users, roles, role_permissions, memberships,
    sessions, trusted_devices, mfa_totp, mfa_recovery_codes, audit_events, idempotency_keys, login_attempts`);
  await client.end();
')

echo "==> Catálogo de permissões"
pnpm --dir "$ROOT" --filter @sl/api db:seed

echo "==> Rede de demonstração + administrador (senha provisória em $CREDENTIALS)"
pnpm --dir "$ROOT" --filter @sl/api admin:bootstrap --demo --non-interactive --credentials-file "$CREDENTIALS"
