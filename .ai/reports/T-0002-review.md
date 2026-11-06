# T-0002 — Revisão técnica do Claude

- **Data:** 06/11/2026 · execução única `codex exec` (worktree `codex-T-0002`)
- **Parecer:** ✅ **APROVADO** para integração em `develop`

| Verificação | Resultado |
|---|---|
| Scope guard (escopo específico `.ai/scope/T-0002.json`) | ✅ 25 arquivos, todos no escopo |
| Lint / tipos | ✅ (os 2 erros de tipo eram do utilitário do Claude `lib/api/problem.ts`, corrigido em `c09ed3f`) |
| Vitest | ✅ 120/120 (15 arquivos) |
| Prettier | ✅ |
| E2E modo desenvolvimento (executado pelo Claude) | ✅ 40/40 — fluxos de autenticação em 375/768/1440 px, claro/escuro, axe WCAG 2.2 AA, CSP, 404 |
| E2E modo produção (`CI=1`) | ✅ 39 aprovados + 1 pulado com motivo |
| Navegador | ✅ login → troca obrigatória da senha provisória → cadastro do autenticador com QR gerado localmente; foco no título a cada passo |
| Segurança | ✅ sem storage, console ou fetch direto; mocks acessados só via `data.ts`; nada de recursos externos |

## Ajuste feito na revisão
- O gitleaks (pre-commit) bloqueou uma senha **fictícia** de teste (`senha12345678`, usada para provar que senhas comuns são recusadas). Isolada numa constante com `// gitleaks:allow` na própria linha; a regra continua valendo para o resto do projeto.

## Pendências para a C-04 (Claude)
- Trocar `src/features/auth/data.ts` e `src/features/profile/data.ts` pelas chamadas reais da API e remover a ponte `getProfile(fallback)`.
- Conectar `GET /me` ao `SessionProvider` e o "Sair" do shell ao `logout()`.
