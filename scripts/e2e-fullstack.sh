#!/usr/bin/env bash
# E2E de ponta a ponta local: banco semeado do zero (dados fictícios) + API real + web + Playwright
# (e2e/fluxo-real.spec.ts e, depois dele, e2e/admin-real.spec.ts, que continua com a conta do
# administrador — o estado vai num arquivo 0600 na mesma pasta temporária das credenciais).
# APAGA os dados de tenant do banco do .env (sl_dev).
#
#   pnpm test:e2e:fullstack                    → web :3190, API :3390
#   WEB_PORT=3203 E2E_API_PORT=3334 pnpm test:e2e:fullstack
#   CI=1 pnpm test:e2e:fullstack               → build de produção do web + API em produção
#
# As portas precisam estar livres (o Playwright reaproveitaria um servidor de outra configuração).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# Sem carregar o .env aqui: a API e os comandos do banco o leem sozinhos (segredos não vão ao web).

export WEB_PORT="${WEB_PORT:-3190}"
API_PORT="${E2E_API_PORT:-3390}"
for port in "$WEB_PORT" "$API_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Porta $port ocupada: libere-a ou escolha outra (WEB_PORT / E2E_API_PORT)." >&2
    exit 1
  fi
done

WORK="$(mktemp -d)"
CREDENTIALS="$WORK/credenciais.txt"
API_PID=""
cleanup() {
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

bash scripts/e2e-seed.sh "$CREDENTIALS"

echo "==> API real em :$API_PORT (log: $WORK/api.log)"
pnpm --filter @sl/api build >/dev/null
# Com CI=1 o web roda o build de produção (cookies __Host-): a API precisa estar em produção também.
API_NODE_ENV="$([ -n "${CI:-}" ] && echo production || echo development)"
# (ADR-0022) Nenhum teste chama a Receita de verdade: em produção (CI=1) a consulta do CNPJ fica desligada; em
# desenvolvimento, simulada.
CNPJ_PROVIDER="${CNPJ_LOOKUP_PROVIDER:-$([ -n "${CI:-}" ] && echo disabled || echo simulated)}"
# (ADR-0039) Nem o CEP vai à BrasilAPI ou ao ViaCEP de verdade: em produção (CI=1) a consulta fica desligada (a tela
# avisa e o endereço é digitado à mão); em desenvolvimento, simulada.
CEP_PROVIDER="${CEP_LOOKUP_PROVIDER:-$([ -n "${CI:-}" ] && echo disabled || echo simulated)}"
# TRUST_PROXY=loopback (a configuração de produção com web e API no mesmo host): a API, só em
# 127.0.0.1, confia apenas no salto do web, que repassa um único IP confiável (o teste faz o papel
# do proxy de borda; ver e2e/support/env.ts, TRUSTED_PROXY_HOPS).
# (ADR-0035) A redefinição de senha por e-mail: fora de produção, o envio simulado grava cada mensagem em
# $WORK/mail (o spec abre o link de lá); em produção (CI=1) o simulado é recusado e o e-mail fica desligado.
MAIL_ENV=()
if [ "$API_NODE_ENV" != production ]; then
  export E2E_MAIL_OUTBOX_DIR="$WORK/mail"
  MAIL_ENV=(MAIL_PROVIDER=simulated MAIL_OUTBOX_DIR="$E2E_MAIL_OUTBOX_DIR")
fi
(cd apps/api && exec env ${MAIL_ENV[@]+"${MAIL_ENV[@]}"} NODE_ENV="$API_NODE_ENV" CNPJ_LOOKUP_PROVIDER="$CNPJ_PROVIDER" CEP_LOOKUP_PROVIDER="$CEP_PROVIDER" API_PORT="$API_PORT" APP_ORIGIN="http://localhost:$WEB_PORT" TRUST_PROXY=loopback \
  node dist/main.js >"$WORK/api.log" 2>&1) &
API_PID=$!
for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$API_PORT/api/v1/health" >/dev/null 2>&1 && break
  kill -0 "$API_PID" 2>/dev/null || { cat "$WORK/api.log" >&2; exit 1; }
  sleep 1
done

echo "==> Playwright (E2E_FULLSTACK=1, web :$WEB_PORT)"
E2E_FULLSTACK=1 E2E_CREDENTIALS_FILE="$CREDENTIALS" API_INTERNAL_URL="http://127.0.0.1:$API_PORT" \
  pnpm --filter @sl/web test:e2e "$@" || { echo "--- log da API ---" >&2; tail -50 "$WORK/api.log" >&2; exit 1; }
