---
id: T-0059
titulo: 'Telas da Administração SaaS — escolha da rede no login, marca da rede (login, barra e impressos), configuração da marca, exportação da rede e aviso dos limites (M15)'
responsavel: codex
branch: feature/codex-T-0059-administracao-saas
worktree: ../saude-livre-worktrees/codex-T-0059
base: develop (o do dia; a base antiga já foi juntada)
prompt: .ai/prompts/codex/T-0059-telas-administracao-saas.md
contrato: "@sl/contracts 0.30.4 provisório (tenant-exports.ts, tenant-brand.ts, tenant-limits.ts, auth.ts: LoginResponse e SelectLoginTenantRequest, session.ts: brand e demonstration)"
escopo: .ai/scope/T-0059.json
depende_de: []
criada_em: 2026-12-01
---

# T-0059 (antes T-M15) — Telas da Administração SaaS

## Objetivo
Decisões M15-1 a M15-4 do proprietário (29/11/2026). A API está pronta na `feature/claude-m15-saas`:
- exportação: ADR-0027;
- e-mail por rede: ADR-0028;
- marca: ADR-0029;
- limites: ADR-0031.

As fachadas do web estão prontas: `features/auth/data.ts`, `features/admin/saas-data.ts` e `lib/api/public-brand.ts`.
Ver o prompt.

## Base
A worktree parte do `develop` do dia (c9ea6e1), que já tem o M15.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0059.json`.

## Histórico
- 2026-12-01 — criada (pending), com o backend do M15 pronto (blocos de 01/12).
- 2026-12-01 — a base passa a ser o `develop` do dia: a `feature/claude-m15-saas` já entrou nele. Ordem combinada com o proprietário: T-0059, depois T-0057, depois T-0053, T-0055, T-0056 e T-0054, e a T-0058 depois da T-0053.
- 2026-12-02 — recebe o número T-0059 (os scripts só aceitam T-NNNN) e entra em andamento (worktree `codex-T-0059`).
- 2026-12-02 — aprovada na rodada 1 e integrada ao `develop` (parecer em `.ai/reports/T-0059-review.md`).
