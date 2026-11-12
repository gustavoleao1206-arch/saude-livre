#!/usr/bin/env bash
# Envia a branch atual ao GitHub e GARANTE a execução da CI.
#
#   pnpm push            → git push (nunca force) + CI
#   pnpm push --watch    → idem e aguarda o resultado (sai com erro se a CI falhar)
#
# Por quê: desde a criação do repositório (06/11/2026) os eventos de push não estão
# disparando o workflow. O script procura a execução do commit enviado e, se ela não
# aparecer em ~60 s, dispara a CI manualmente (workflow_dispatch). Quando o gatilho
# automático voltar a funcionar, nada é duplicado.
#
# Regras (CLAUDE.md §4): sem push forçado; `main` só recebe o conteúdo de `develop`
# (merge de release) com a CI de develop verde.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

WATCH="${1:-}"
fail() { echo "ERRO: $*" >&2; exit 1; }
case "$WATCH" in
  ""|--watch) ;;
  -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) fail "argumento desconhecido: $WATCH (use --watch ou --help)" ;;
esac
[ "$#" -le 1 ] || fail "argumentos demais (use --watch ou --help)"

BRANCH="$(git symbolic-ref --short HEAD)"
[ -z "$(git status --porcelain)" ] || echo "AVISO: há alterações não commitadas; elas não serão enviadas." >&2

if [ "$BRANCH" = "main" ]; then
  [ "$(git rev-parse 'HEAD^{tree}')" = "$(git rev-parse 'develop^{tree}')" ] \
    || fail "a main só recebe o conteúdo de develop (merge de release)."
fi

git push -u origin "$BRANCH"
SHA="$(git rev-parse HEAD)"

case "$BRANCH" in
  main|develop) ;;
  *) echo "Branch de feature: a CI roda no pull request. Nada a disparar."; exit 0 ;;
esac

REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
find_run() {
  gh api "repos/$REPO/actions/runs?head_sha=$SHA&branch=$BRANCH&per_page=5" \
    --jq '[.workflow_runs[] | select(.name == "CI")][0].id // empty'
}
wait_run() {
  local id=""
  for _ in $(seq 1 12); do
    id="$(find_run)"; [ -n "$id" ] && break; sleep 5
  done
  echo "$id"
}

RUN="$(wait_run)"
if [ -z "$RUN" ]; then
  echo "O push não gerou execução automática da CI — disparando manualmente."
  gh workflow run ci.yml --ref "$BRANCH"
  RUN="$(wait_run)"
fi
[ -n "$RUN" ] || fail "não encontrei a execução da CI para $SHA."

URL="https://github.com/$REPO/actions/runs/$RUN"
echo "CI ($BRANCH @ ${SHA:0:7}): $URL"

if [ "$WATCH" = "--watch" ]; then
  # Se o evento de push chegar atrasado, a execução dele cancela a disparada à mão (mesmo grupo de
  # concorrência). Nesse caso, passa a acompanhar a execução mais nova do mesmo commit.
  for _ in 1 2 3; do
    gh run watch "$RUN" --interval 30 >/dev/null 2>&1 || true
    [ "$(gh run view "$RUN" --json conclusion --jq .conclusion)" = "cancelled" ] || break
    NEWER="$(gh api "repos/$REPO/actions/runs?head_sha=$SHA&per_page=5" --jq "[.workflow_runs[] | select(.name == \"CI\" and .id != $RUN)][0].id // empty")"
    [ -n "$NEWER" ] || break
    echo "Execução $RUN cancelada por outra do mesmo commit; acompanhando $NEWER."
    RUN="$NEWER"; URL="https://github.com/$REPO/actions/runs/$RUN"
  done
  if [ "$(gh run view "$RUN" --json conclusion --jq .conclusion)" = "success" ]; then
    echo "CI verde."
  else
    echo "CI FALHOU: $URL" >&2
    gh run view "$RUN" --log-failed 2>/dev/null | tail -40 >&2 || true
    exit 1
  fi
fi
