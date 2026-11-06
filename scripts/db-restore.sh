#!/usr/bin/env bash
# Restaura um backup no banco de DESENVOLVIMENTO (sl_dev). Operação destrutiva para sl_dev:
# pede confirmação explícita digitando "sl_dev".
#   pnpm db:restore ~/Backups/saude-livre-crm/sl_dev-AAAAMMDD-HHMMSS.dump
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FILE="${1:-}"
[ -f "$FILE" ] || { echo "Uso: pnpm db:restore <arquivo.dump>" >&2; exit 2; }
read -r -p "Isto SUBSTITUI o conteúdo de sl_dev pelo backup $(basename "$FILE"). Digite sl_dev para confirmar: " ok
[ "$ok" = "sl_dev" ] || { echo "Cancelado."; exit 1; }
DC=(docker compose --env-file "$ROOT/.env" -f "$ROOT/infra/docker/compose.dev.yml" exec -T postgres)
"${DC[@]}" pg_restore -U postgres -d sl_dev --clean --if-exists --no-owner --role=sl_owner < "$FILE"
echo "Restaurado. Rode 'pnpm --filter @sl/api db:status' para conferir as migrações."
