#!/usr/bin/env bash
# Entrada do container de produção (PID 1, root). Ver infra/production/README.md.
#
# 1. Aplica as migrações e o catálogo de permissões (idempotente) com o papel sl_owner, pela
#    DATABASE_MIGRATION_URL — os mesmos passos da CI (db:deploy e db:seed) —, já como o
#    usuário `node`, antes de existir qualquer processo do app. As migrações esperam a vez
#    das operações longas da plataforma (deploy-gate, ADR-0034).
# 2. Troca este processo (`exec env -u`) pelo supervisor, cujo ambiente NÃO tem mais a
#    DATABASE_MIGRATION_URL. O supervisor (root) sobe a API como `node` e o web como `slweb`.
#
# Quem ainda recebe a DATABASE_MIGRATION_URL: os processos que o Docker cria por fora (health
# check e `docker exec`), que rodam como root — os usuários do app não leem o ambiente deles.
#
# Falha em qualquer passo derruba o container: o Coolify mantém a versão anterior no ar.
set -Eeuo pipefail

: "${DATABASE_URL:?DATABASE_URL ausente}"
: "${DATABASE_MIGRATION_URL:?DATABASE_MIGRATION_URL ausente}"

# PID 1 sem trap ignora o SIGTERM: repassa a parada ao passo em andamento (migração ou seed),
# para não deixá-lo ser morto com SIGKILL no fim do prazo de parada.
filho=""
encerrar() {
  if [ -n "$filho" ]; then
    kill -TERM "$filho" 2>/dev/null || true
    wait "$filho" 2>/dev/null || true
  fi
  exit 143
}
trap encerrar TERM INT
rodar() {
  "$@" &
  filho=$!
  wait "$filho"
}

como_node=(env HOME=/home/node setpriv --reuid=node --regid=node --init-groups --no-new-privs
  --inh-caps=-all --bounding-set=-all --)
cd /app/apps/api

# O banco pode demorar a aceitar conexões (reinício do pg18): até 12 tentativas, 5 s entre elas.
for tentativa in $(seq 1 12); do
  echo "[start] migrações (prisma migrate deploy, papel sl_owner), tentativa ${tentativa}"
  # ADR-0034: o deploy-gate espera a exportação, o encerramento ou a eliminação da plataforma em curso terminar (uma
  # migração presa atrás deles falharia e ficaria marcada como falha). Sem a vez no prazo, sai com 75 sem tocar no banco.
  codigo=0
  rodar "${como_node[@]}" ./node_modules/.bin/tsx src/scripts/deploy-gate.ts ./node_modules/.bin/prisma migrate deploy \
    || codigo=$?
  if [ "$codigo" -eq 0 ]; then
    break
  fi
  if [ "$codigo" -eq 75 ]; then
    echo "[start] a operação da plataforma em curso não terminou no prazo; o container não sobe" >&2
    exit 1
  fi
  if [ "$tentativa" -eq 12 ]; then
    echo "[start] migrações falharam; o container não sobe" >&2
    exit 1
  fi
  sleep 5
done

echo "[start] catálogo de permissões (seed idempotente)"
rodar "${como_node[@]}" ./node_modules/.bin/tsx src/scripts/seed-permissions.ts
filho=""

echo "[start] subindo API (127.0.0.1:3333, usuário node) e web (0.0.0.0:3100, usuário slweb)"
exec env -u DATABASE_MIGRATION_URL /bin/bash /app/infra/production/supervise.sh
