---
id: T-0061
titulo: As telas Esqueci a senha e Redefinir senha (por e-mail)
responsavel: codex
branch: feature/codex-T-0061-redefinir-senha-por-email
worktree: ../saude-livre-worktrees/codex-T-0061
base: feature/claude-redefinicao-senha-email (o backend do ADR-0035)
prompt: .ai/prompts/codex/T-0061-redefinir-senha-por-email.md
contrato: 0.36.0 (auth.ts: ForgotPasswordRequest, ResetPasswordRequest; tenant-brand.ts: PublicBrand.passwordResetByEmail)
depende_de: [ADR-0035]
criada_em: 2026-12-02
---

# T-0061 — As telas da redefinição de senha por e-mail

## Objetivo
O proprietário pediu, em 02/12/2026, que a senha esquecida possa ser redefinida por e-mail (ADR-0035). O backend e as
fachadas são do Claude; esta tarefa faz as duas telas e o link no login.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0061.json`.

## Critérios de aceite (resumo)
- "Esqueci a senha" no login leva a `/esqueci-a-senha` quando a marca pública diz `passwordResetByEmail`; sem isso,
  continua o aviso de procurar o administrador.
- `/esqueci-a-senha` nunca revela se o e-mail tem conta.
- `/redefinir-senha` lê o token do fragmento, tira o fragmento da barra na hora e não guarda o token fora da memória.
- Sucesso volta ao login; link inválido oferece pedir outro.

## Histórico
- 2026-12-02 — criada (pending)
- 2026-12-02 — em andamento (in-progress), sobre o backend revisado do ADR-0035
- 2026-12-02 — aprovada na rodada 1 e integrada (completed); parecer em `.ai/reports/T-0061-review.md`
