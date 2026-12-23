#!/usr/bin/env bash
# Supervisor do container (root, chamado pelo start.sh já sem a credencial do sl_owner).
#
# - API: usuário `node`, com o ambiente do container (DATABASE_URL e as 3 chaves); escuta em
#   API_HOST:API_PORT (produção: 127.0.0.1:3333, nunca na rede do Docker).
# - Web: usuário `slweb`, com ambiente MÍNIMO (só o que o web lê): não vê as chaves nem a URL
#   do banco, e por ser outro usuário também não lê o ambiente do processo da API.
# - Ambos sem capabilities e com no_new_privs.
# - keepAliveTimeout do web acima dos 90 s em que o Traefik reaproveita conexões ociosas (sem
#   isso, um POST pode pegar uma conexão que o Node acabou de fechar e receber 502 da borda).
# - Se qualquer um dos dois terminar, o outro é encerrado e o container sai com erro; o
#   Docker (restart unless-stopped) sobe o container inteiro de novo.
# - SIGTERM/SIGINT (parada ou novo deploy) são repassados aos dois, que encerram limpo.
set -uo pipefail

sem_privilegio=(setpriv --init-groups --no-new-privs --inh-caps=-all --bounding-set=-all)

cd /app/apps/api
HOME=/home/node "${sem_privilegio[@]}" --reuid=node --regid=node -- \
  node --max-old-space-size=384 dist/main.js &
api=$!

cd /app/apps/web
env -i PATH="$PATH" HOME=/tmp NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 \
  API_INTERNAL_URL="${API_INTERNAL_URL:-http://127.0.0.1:3333}" \
  STOCK_CENTRAL_UNITS="${STOCK_CENTRAL_UNITS:-}" \
  STOCK_REDESIGN_UNITS="${STOCK_REDESIGN_UNITS:-}" \
  RECEIVING_REDESIGN_UNITS="${RECEIVING_REDESIGN_UNITS:-}" \
  SALES_DESK_UNITS="${SALES_DESK_UNITS:-}" \
  SALES_PDV_UNITS="${SALES_PDV_UNITS:-}" \
  PACKAGE_WORKSPACE_UNITS="${PACKAGE_WORKSPACE_UNITS:-}" \
  CATALOG_WORKSPACE_UNITS="${CATALOG_WORKSPACE_UNITS:-}" \
  PRICES_REDESIGN_UNITS="${PRICES_REDESIGN_UNITS:-}" \
  FINANCE_REDESIGN_UNITS="${FINANCE_REDESIGN_UNITS:-}" \
  BOLETO_LINKING_UNITS="${BOLETO_LINKING_UNITS:-}" \
  PATIENTS_REDESIGN_UNITS="${PATIENTS_REDESIGN_UNITS:-}" \
  PATIENTS_LIST_REDESIGN_UNITS="${PATIENTS_LIST_REDESIGN_UNITS:-}" \
  OFFICIAL_RECORDS_REDESIGN_UNITS="${OFFICIAL_RECORDS_REDESIGN_UNITS:-}" \
  OFFICIAL_RECORDS_MATRIX_UNITS="${OFFICIAL_RECORDS_MATRIX_UNITS:-}" \
  COMPANIES_REDESIGN_UNITS="${COMPANIES_REDESIGN_UNITS:-}" \
  VACCINATION_CENTER_UNITS="${VACCINATION_CENTER_UNITS:-}" \
  VACCINATION_ROOM_REDESIGN_UNITS="${VACCINATION_ROOM_REDESIGN_UNITS:-}" \
  WEB_TRUSTED_PROXY_HOPS="${WEB_TRUSTED_PROXY_HOPS:-1}" \
  "${sem_privilegio[@]}" --reuid=slweb --regid=slweb -- \
  node --max-old-space-size=512 node_modules/next/dist/bin/next start --hostname 0.0.0.0 --port 3100 \
  --keepAliveTimeout 95000 &
web=$!

parar() {
  kill -TERM "$api" "$web" 2>/dev/null || true
}
trap parar TERM INT

wait -n "$api" "$web"
codigo=$?
parar
wait "$api" "$web" 2>/dev/null || true
if [ "$codigo" -eq 0 ]; then
  # Saída "limpa" de um dos dois sem pedido de parada ainda é falha do conjunto.
  codigo=1
fi
exit "$codigo"
