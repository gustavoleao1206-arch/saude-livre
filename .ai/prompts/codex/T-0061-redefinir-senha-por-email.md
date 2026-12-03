# T-0061 — As telas Esqueci a senha e Redefinir senha (por e-mail)

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar; ele prevalece sobre este prompt.

## 1. Identificação

| | |
|---|---|
| **Tarefa** | T-0061 |
| **Worktree** | `saude-livre-worktrees/codex-T-0061` |
| **Branch** | `feature/codex-T-0061-redefinir-senha-por-email` |
| **Base** | `feature/claude-redefinicao-senha-email` (o backend do ADR-0035, contratos 0.36.0) |
| **Escopo** | `.ai/scope/T-0061.json` |
| **Revisor** | Claude |

**Regras:**
- Trabalhe só nos caminhos `allowed`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA, responsivo em 375, 768 e 1440 px, tema claro e escuro.
- É tela de credencial: nada de senha, token ou e-mail em URL, `localStorage`, `sessionStorage` ou `console`.

## 2. Leitura obrigatória

- `.ai/decisions/ADR-0035-redefinicao-de-senha-por-email.md`: as regras de segurança desta tarefa vêm de lá.
- **As fachadas, do Claude** (importe, não edite), em `features/auth/data.ts`:
  - `requestPasswordReset(email)`: resolve no 202. Pode lançar `ProblemError` com `auth.password_reset_unavailable`
    (503), `auth.rate_limited` (429, com espera) ou `validation_failed`;
  - `resetPassword(token, newPassword)`: resolve no 204. Pode lançar `auth.password_reset_invalid`,
    `auth.password_too_common`, `auth.password_reused`, `auth.rate_limited` ou `validation_failed`.
- **Os contratos, só leitura** (`packages/contracts/src/auth.ts` e `tenant-brand.ts`): `ForgotPasswordRequestSchema`,
  `ResetPasswordRequestSchema`, `PASSWORD_RESET_TOKEN_MINUTES`, `PASSWORD_HELP_MESSAGE` e
  `PublicBrand.passwordResetByEmail`.
- **O que já existe e deve ser reaproveitado:** `features/auth/components/form-parts.tsx` (`StepHeading`,
  `PasswordInput`, `Feedback`, `useFormFeedback`, com a espera do `auth.rate_limited`),
  `required-password-screen.tsx` (a troca obrigatória: os campos e a ajuda da política de senha) e
  `login-screen.tsx` (o `brand` público já chega do `page.tsx`).

## 3. Login

Em `login-screen.tsx`, "Esqueci a senha":
- com `brand.passwordResetByEmail`: vira um link para `/esqueci-a-senha`;
- sem isso: continua o diálogo de hoje, com `PASSWORD_HELP_MESSAGE`.

## 4. `/esqueci-a-senha` (`app/(auth)/esqueci-a-senha/page.tsx`)

- O título "Esqueceu a senha?", o campo "E-mail" e o botão "Enviar link".
- Depois de enviar, sempre a mesma mensagem, exista ou não a conta: "Se houver uma conta com esse e-mail, enviamos um
  link para criar uma senha nova. Ele vale {PASSWORD_RESET_TOKEN_MINUTES} minutos. Confira também a caixa de spam." E
  o link "Voltar ao login".
- `auth.password_reset_unavailable`: mostra `PASSWORD_HELP_MESSAGE`, sem o formulário.
- `auth.rate_limited`: a espera, como no login.
- O e-mail digitado não vai para a URL nem para o armazenamento do navegador.

## 5. `/redefinir-senha` (`app/(auth)/redefinir-senha/page.tsx`)

- O link do e-mail é `/redefinir-senha#token=<token>`. Ao abrir:
  - leia o token do fragmento (`window.location.hash`) e **tire o fragmento da barra na hora**
    (`history.replaceState(null, "", location.pathname)`);
  - guarde o token só na memória da tela (estado ou ref), nunca no armazenamento do navegador;
  - sem token: "Link inválido ou incompleto." e o link "Pedir outro link" (para `/esqueci-a-senha`).
- O formulário: "Nova senha" e "Confirme a nova senha", com a ajuda da política de senha (como na troca obrigatória), e
  o botão "Salvar nova senha". As duas senhas iguais são conferidas na tela.
- Sucesso: "Senha alterada. Entre com a senha nova." e o botão "Ir para o login". Não entra sozinho.
- `auth.password_reset_invalid`: a mensagem do problema e o link "Pedir outro link".
- Depois de qualquer erro, os campos de senha ficam vazios.
- O foco vai para o título a cada troca de estado; as mensagens ficam em `aria-live`.

## 6. Testes (Vitest)

Ao lado das telas, em `features/auth/components/` (como `screens.test.tsx`). Troque as fachadas com `vi.mock(...)`.
Cubra:
- o link do login com e sem `passwordResetByEmail`;
- a mensagem igual depois do envio, o 503 e a espera do 429;
- o token lido do fragmento, a barra limpa (espione `history.replaceState`) e nada no `localStorage`/`sessionStorage`;
- sem token; senhas diferentes; sucesso; `auth.password_reset_invalid`; `auth.password_too_common`;
- os campos vazios depois do erro, o foco e os rótulos.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**O E2E é do Claude:** não rode nem edite `e2e/**`. Mantenha exatos os rótulos: "Esqueci a senha", "Esqueceu a
senha?", "E-mail", "Enviar link", "Voltar ao login", "Nova senha", "Confirme a nova senha", "Salvar nova senha", "Ir
para o login" e "Pedir outro link".

**Relatório:** escreva `.ai/handoffs/T-0061-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
