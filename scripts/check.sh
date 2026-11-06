#!/usr/bin/env bash
# Verificação completa antes de integrar qualquer entrega (Claude ou Codex).
#   pnpm check            → formatação, lint, tipos, testes, contratos, scope guard, segredos
#   pnpm check --e2e      → inclui E2E (Playwright)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

step "Contratos (build)";        pnpm --filter @sl/contracts build
step "Formatação (Prettier)";    pnpm format:check
step "Lint";                     pnpm lint
step "Tipos";                    pnpm typecheck
step "Testes unitários e de integração"; pnpm test
step "Contrato OpenAPI em dia";  pnpm contracts:openapi >/dev/null
git diff --quiet -- packages/contracts || { echo "ERRO: OpenAPI/tipos gerados mudaram — commite packages/contracts." >&2; exit 1; }
step "Scope guard";              node scripts/scope-guard.mjs
step "Segredos (gitleaks)"
if command -v gitleaks >/dev/null; then gitleaks git --redact --no-banner .; else echo "AVISO: gitleaks não instalado (brew install gitleaks)"; fi
step "Vulnerabilidades conhecidas (dependências de produção)"
pnpm audit --prod --audit-level high
if [ "${1:-}" = "--e2e" ]; then step "E2E (Playwright)"; pnpm test:e2e; fi
printf '\n\033[1;32mTudo certo.\033[0m\n'
