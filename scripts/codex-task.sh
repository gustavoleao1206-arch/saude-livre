#!/usr/bin/env bash
# Executa uma tarefa de frontend no Codex pela CLI OFICIAL (`codex exec`), de forma auditável.
#
#   pnpm codex:task T-0001            # executa
#   pnpm codex:task T-0001 --dry-run  # só valida pré-condições e mostra o comando
#
# Pré-condições (o script verifica):
#   - tarefa em .ai/tasks/in-progress/T-NNNN-*.md com "branch:" e "worktree:" no cabeçalho;
#   - prompt versionado em .ai/prompts/codex/T-NNNN-*.md;
#   - worktree criada, na branch da tarefa e sem alterações pendentes.
#
# Garantias de segurança:
#   - sandbox "workspace-write": o Codex só escreve dentro da worktree e não acessa a rede
#     (não instala dependências, não faz push, não consegue commitar — o Claude commita
#     após a revisão);
#   - nenhum segredo é enviado no prompt;
#   - log bruto de eventos (JSONL) em .ai/logs/ (fora do Git) e relatório em .ai/handoffs/.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

RUN_ID="${1:-}"; DRY_RUN="${2:-}"
# T-NNNN executa o prompt principal; T-NNNN-rN executa a rodada de correções N.
[[ "$RUN_ID" =~ ^T-[0-9]{4}(-r[0-9]+)?$ ]] || { echo "Uso: pnpm codex:task T-NNNN[-rN] [--dry-run]" >&2; exit 2; }
TASK="${RUN_ID%%-r*}"

if [ -f .env ]; then set -a; . ./.env; set +a; fi
CODEX_BIN="${CODEX_BIN:-/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex}"
CODEX_MODEL="${CODEX_MODEL:-gpt-6-astra}"
CODEX_REASONING_EFFORT="${CODEX_REASONING_EFFORT:-high}"
EXPECTED_CODEX_PREFIX="codex-cli 0.164"

fail() { echo "ERRO: $*" >&2; exit 1; }

TASK_FILE="$(ls .ai/tasks/in-progress/${TASK}-*.md 2>/dev/null | head -1 || true)"
if [ "$RUN_ID" != "$TASK" ]; then
  PROMPT_FILE=".ai/prompts/codex/${RUN_ID}.md"; [ -f "$PROMPT_FILE" ] || PROMPT_FILE=""
else
  PROMPT_FILE="$(ls .ai/prompts/codex/${TASK}-*.md 2>/dev/null | grep -v -E -- "-r[0-9]+\.md$" | head -1 || true)"
fi
[ -n "$TASK_FILE" ] || fail "tarefa ${TASK} não está em .ai/tasks/in-progress/"
[ -n "$PROMPT_FILE" ] || fail "prompt de ${TASK} não encontrado em .ai/prompts/codex/"
git ls-files --error-unmatch "$PROMPT_FILE" >/dev/null 2>&1 || fail "o prompt precisa estar commitado (auditoria): $PROMPT_FILE"

field() { sed -n "s/^$1:[[:space:]]*//p" "$TASK_FILE" | head -1; }
BRANCH="$(field branch)"; WORKTREE_REL="$(field worktree)"
[ -n "$BRANCH" ] && [ -n "$WORKTREE_REL" ] || fail "cabeçalho da tarefa sem branch/worktree"
WORKTREE="$(cd "$ROOT" && cd "$WORKTREE_REL" 2>/dev/null && pwd)" || fail "worktree inexistente: $WORKTREE_REL"

[ "$(git -C "$WORKTREE" rev-parse --abbrev-ref HEAD)" = "$BRANCH" ] || fail "worktree não está na branch $BRANCH"
[ -z "$(git -C "$WORKTREE" status --porcelain)" ] || fail "worktree com alterações pendentes — revise antes de reexecutar"
[ -d "$WORKTREE/node_modules" ] || fail "worktree sem dependências — rode: pnpm --dir \"$WORKTREE\" install --frozen-lockfile --offline"

[ -x "$CODEX_BIN" ] || fail "CLI do Codex não encontrada em $CODEX_BIN"
VERSION="$("$CODEX_BIN" --version 2>/dev/null || true)"
[[ "$VERSION" == "$EXPECTED_CODEX_PREFIX"* ]] || echo "AVISO: versão da CLI ($VERSION) difere da validada ($EXPECTED_CODEX_PREFIX.x); confira as flags." >&2

STAMP="$(date +%Y%m%dT%H%M%S)"
mkdir -p .ai/logs
LOG=".ai/logs/${RUN_ID}-${STAMP}.jsonl"
FINAL=".ai/logs/${RUN_ID}-${STAMP}-final.md"

CMD=("$CODEX_BIN" exec
  -C "$WORKTREE"
  -s workspace-write
  -m "$CODEX_MODEL"
  -c "model_reasoning_effort=\"$CODEX_REASONING_EFFORT\""
  --json
  -o "$ROOT/$FINAL")

echo "Tarefa:   $TASK ($TASK_FILE)"
echo "Prompt:   $PROMPT_FILE ($(wc -c < "$PROMPT_FILE" | tr -d ' ') bytes, commit $(git log -1 --format=%h -- "$PROMPT_FILE"))"
echo "Worktree: $WORKTREE ($BRANCH)"
echo "Codex:    $VERSION · modelo $CODEX_MODEL · esforço $CODEX_REASONING_EFFORT"
echo "Log:      $LOG"

if [ "$DRY_RUN" = "--dry-run" ]; then
  printf 'Comando:  '; printf '%q ' "${CMD[@]}"; echo '"$(cat prompt)"'
  exit 0
fi

# Porta própria para o servidor de testes do Codex (não colide com o `pnpm dev` principal).
export WEB_PORT="${WEB_PORT:-3200}"
"${CMD[@]}" "$(cat "$PROMPT_FILE")" > "$LOG" < /dev/null
STATUS=$?

echo "Codex finalizou (código $STATUS). Última mensagem: $FINAL"
echo "Próximo passo (Claude): node scripts/scope-guard.mjs --branch $BRANCH  →  revisão em .ai/reports/${TASK}-review.md"
exit $STATUS
