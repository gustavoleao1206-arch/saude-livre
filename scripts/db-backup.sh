#!/usr/bin/env bash
# Backup do banco de DESENVOLVIMENTO (sl_dev) para fora do repositório.
#   pnpm db:backup            → ~/Backups/saude-livre-crm/sl_dev-AAAAMMDD-HHMMSS.dump
# Mantém os 14 backups mais recentes. Restaure com: pnpm db:restore <arquivo>
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${SL_BACKUP_DIR:-$HOME/Backups/saude-livre-crm}"
mkdir -p "$DEST"; chmod 700 "$DEST"
FILE="$DEST/sl_dev-$(date +%Y%m%d-%H%M%S).dump"
docker compose --env-file "$ROOT/.env" -f "$ROOT/infra/docker/compose.dev.yml" exec -T postgres \
  pg_dump -U postgres -d sl_dev -Fc --no-owner > "$FILE"
chmod 600 "$FILE"
ls -1t "$DEST"/sl_dev-*.dump | tail -n +15 | xargs -r rm -f
echo "Backup salvo em $FILE ($(du -h "$FILE" | cut -f1))"
