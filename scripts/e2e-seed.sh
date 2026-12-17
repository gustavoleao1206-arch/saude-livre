#!/usr/bin/env bash
# Prepara o banco para o E2E de ponta a ponta (e2e/fluxo-real.spec.ts + e2e/admin-real.spec.ts) com dados FICTÍCIOS:
# APAGA todos os dados de tenant e os contadores de login, grava o catálogo de permissões e roda
# o `admin:bootstrap --demo`, com a senha provisória do administrador num arquivo NOVO (0600).
#
#   bash scripts/e2e-seed.sh <arquivo-de-credenciais>
#
# Usa DATABASE_MIGRATION_URL (ambiente ou .env da raiz). Só aceita bancos *_dev ou *_test.
# Para só zerar o banco de desenvolvimento (sem a rede de demonstração): pnpm db:reset:dev.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CREDENTIALS="${1:?Uso: bash scripts/e2e-seed.sh <arquivo-de-credenciais> (arquivo novo)}"
# shellcheck source=lib/tenant-data.sh
. "$ROOT/scripts/lib/tenant-data.sh"

sl_load_env "$ROOT"

DB="$(sl_db_url_part "$DATABASE_MIGRATION_URL" name)"
case "$DB" in
  *_dev | *_test) ;;
  *) echo "Recusado: '$DB' não é banco de desenvolvimento/teste (*_dev ou *_test)." >&2; exit 1 ;;
esac

echo "==> Zerando os dados de tenant de '$DB' (dados fictícios)"
sl_wipe_tenant_data "$ROOT"

echo "==> Catálogo de permissões"
pnpm --dir "$ROOT" --filter @sl/api db:seed

echo "==> Rede de demonstração + administrador (senha provisória em $CREDENTIALS)"
bootstrap=(--demo --non-interactive --credentials-file "$CREDENTIALS")
if [[ "${SALES_DESK_UNITS:-}" == "*" && -n "${CCA_EVIDENCE:-}" ]]; then
  bootstrap+=(--admin-name "Marina Exemplo")
fi
pnpm --dir "$ROOT" --filter @sl/api admin:bootstrap "${bootstrap[@]}"
