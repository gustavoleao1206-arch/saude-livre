#!/usr/bin/env bash
# Zera o banco de DESENVOLVIMENTO para refazer o primeiro acesso do zero (homologação do M01).
#
#   pnpm db:reset:dev           → mostra o banco e pede para DIGITAR o nome dele para confirmar
#   pnpm db:reset:dev --yes     → sem pergunta: SÓ para automação documentada (nunca no dia a dia)
#   pnpm db:reset:dev --help
#
# O que faz, nesta ordem:
#   1. recusa qualquer banco cujo nome não termine em _dev (o sl_test dos testes automáticos nunca
#      é tocado) e qualquer servidor que não seja o PostgreSQL do Docker do projeto
#      (127.0.0.1:5433; o PostgreSQL do Homebrew, na 5432, nunca é tocado);
#   2. pede a confirmação (o nome do banco, digitado);
#   3. faz um backup do sl_dev (pnpm db:backup, em ~/Backups/saude-livre-crm);
#   4. APAGA todos os dados de tenant (redes, CNPJs, unidades, usuários, papéis, sessões, MFA,
#      auditoria) e os contadores de login — as mesmas tabelas que o scripts/e2e-seed.sh apaga;
#   5. semeia de novo o catálogo de permissões.
# Depois disso o banco está como logo após o `pnpm setup`: rode o admin:bootstrap (README,
# "Testar o Módulo 01 sozinho").
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/tenant-data.sh
. "$ROOT/scripts/lib/tenant-data.sh"

# Porta publicada pelo infra/docker/compose.dev.yml (127.0.0.1:5433 → 5432 do container).
DOCKER_PORT=5433

usage() {
  sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}
refuse() {
  printf '\nRecusado: %s\nNada foi apagado.\n' "$1" >&2
  exit 1
}

YES=0
for arg in "$@"; do
  case "$arg" in
    --yes) YES=1 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "Opção desconhecida: $arg (veja --help)." >&2; exit 1 ;;
  esac
done

sl_load_env "$ROOT"
DB="$(sl_db_url_part "$DATABASE_MIGRATION_URL" name)"
HOST="$(sl_db_url_part "$DATABASE_MIGRATION_URL" host)"
PORT="$(sl_db_url_part "$DATABASE_MIGRATION_URL" port)"

case "$DB" in
  *_dev) ;;
  *) refuse "o banco '$DB' não é de desenvolvimento (o nome precisa terminar em _dev)." ;;
esac
if [ -n "${DATABASE_MIGRATION_URL_TEST:-}" ] && [ "$(sl_db_url_part "$DATABASE_MIGRATION_URL_TEST" name)" = "$DB" ]; then
  refuse "o banco '$DB' é o mesmo dos testes automáticos (DATABASE_MIGRATION_URL_TEST)."
fi
case "$HOST" in
  127.0.0.1 | localhost | ::1) ;;
  *) refuse "o servidor '$HOST' não é local; só o PostgreSQL do Docker do projeto pode ser zerado." ;;
esac
[ "$PORT" = "$DOCKER_PORT" ] ||
  refuse "a porta $PORT não é a do PostgreSQL do Docker do projeto ($DOCKER_PORT); a 5432 costuma ser o PostgreSQL do Homebrew."

cat <<EOF

ATENÇÃO: isto APAGA todos os dados do banco de desenvolvimento '$DB' (127.0.0.1:$PORT, Docker):
redes, CNPJs, unidades, usuários, papéis, sessões, MFA, auditoria, pessoas (pacientes e responsáveis),
consentimentos e termos. Fica só o catálogo de permissões.
EOF

if [ "$YES" = 1 ]; then
  echo "Confirmado por --yes (automação)."
elif [ -t 0 ]; then
  printf '\nPara confirmar, digite o nome do banco (%s): ' "$DB"
  read -r typed || typed=""
  [ "$typed" = "$DB" ] || refuse "a confirmação não confere."
else
  refuse "sem terminal para confirmar. Rode num terminal ou, em automação documentada, com --yes."
fi

if [ "$DB" = "sl_dev" ]; then
  echo
  echo "==> Backup antes de apagar"
  bash "$ROOT/scripts/db-backup.sh"
else
  echo
  echo "AVISO: sem backup automático (o pnpm db:backup só cobre o sl_dev)."
fi

echo
echo "==> Apagando os dados de tenant de '$DB'"
sl_wipe_tenant_data "$ROOT"

echo
echo "==> Catálogo de permissões"
pnpm --dir "$ROOT" --filter @sl/api db:seed

cat <<'EOF'

Pronto: banco vazio. Próximo passo (README, "Testar o Módulo 01 sozinho"):
  pnpm --filter @sl/api admin:bootstrap
EOF
