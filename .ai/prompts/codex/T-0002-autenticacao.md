# T-0002 — Telas de autenticação e "Meu perfil" (M01)

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md` — regras e limites do seu escopo. Em conflito, o AGENTS.md prevalece.
2. `.ai/scope/T-0002.json` — **escopo desta tarefa**. Outra tarefa do Codex, a T-0003 (administração), roda **ao mesmo tempo** em outra worktree. Por isso os seus caminhos são restritos; o scope guard reprova qualquer arquivo fora deles.
3. `.ai/architecture/M01-nucleo-administrativo.md` — regras de negócio aprovadas. Seções relevantes: 2.4 (regras), 3.4–3.6 (segurança) e 4.1–4.2 (rotas de autenticação e "me").
4. `.ai/contracts/CHANGELOG.md`, entrada 0.2.0 — mapa rota → esquema.
5. Contratos (SOMENTE LEITURA) em `packages/contracts/src/`: `auth.ts`, `me.ts`, `session.ts`, `problems.ts`, `common.ts`, `locale.ts`.
6. `apps/web/src/lib/api/problem.ts` (do Claude, só importar): `ProblemError`, `problemFromCode`, `problemMessage`, `problemFieldErrors`.
7. A entrega aprovada da T-0001 (design system e App Shell): reutilize `src/components/ui`, `src/components/ds` e `src/components/shell` **sem editá-los**.
8. Documentação do Next.js 16 em `apps/web/node_modules/next/dist/docs/` (route groups, `redirect`, Server/Client Components, `useRouter`).

## 1. Identificação

- Tarefa: **T-0002**
- Worktree: `../saude-livre-worktrees/codex-T-0002` (já criada; dependências instaladas)
- Branch: `feature/codex-T-0002-autenticacao` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.** Deixe as alterações na worktree.

## 2. Objetivo

Construir todas as telas do fluxo de entrada e do autosserviço da conta, sobre os contratos 0.2.0, com uma **camada de dados mockada** que o Claude vai trocar pela API real.

**Decisões do proprietário que definem o fluxo:**
- Não há e-mail. Quem esquece a senha procura o administrador (`PASSWORD_HELP_MESSAGE`).
- O primeiro acesso usa a **senha provisória** criada pelo administrador, com troca obrigatória.
- O MFA (TOTP) é obrigatório para papéis sensíveis e opcional para os demais.
- Com "Lembrar este dispositivo", o MFA só é pedido de novo depois de **mais de 4 horas sem uso** naquele dispositivo.

## 3. Camada de dados (obrigatória)

Crie `src/features/auth/data.ts` e `src/features/profile/data.ts`. Eles concentram **todas** as chamadas, com funções `async` tipadas pelos contratos:

- `login(input: LoginRequest): Promise<AuthStatusResponse>`
- `verifyMfa(input: MfaVerifyRequest): Promise<AuthStatusResponse>`
- `startMfaEnrollment(): Promise<MfaEnrollResponse>`
- `confirmMfaEnrollment(input: MfaEnrollConfirmRequest): Promise<MfaEnrollConfirmResponse>`
- `changeRequiredPassword(input: RequiredPasswordChangeRequest): Promise<AuthStatusResponse>`
- `logout(): Promise<void>`
- `changePassword(input: ChangePasswordRequest): Promise<void>`
- `listSessions(): Promise<SessionList>`
- `revokeSession(id)`, `revokeOtherSessions()`
- `listTrustedDevices(): Promise<TrustedDeviceList>`
- `revokeTrustedDevice(id)`, `revokeAllTrustedDevices()`

Regras da camada:
- Nesta tarefa, cada função usa um **mock em memória** de `src/mocks/auth/`, com latência simulada de 200–400 ms.
- Em caso de erro, as funções lançam `ProblemError(problemFromCode(...))`. Os códigos vêm de `PROBLEM_CODES`.
- **Nenhum componente chama fetch diretamente.**

O mock deve reproduzir o fluxo real. Documente em `src/mocks/auth/README.md` (fictício):
- **Usuário com MFA cadastrado:** login → `mfa_required` → código `123456` aceito, `000000` → `auth.mfa_invalid`.
- **Usuário recém-criado:** login com a senha provisória → `password_change_required` → nova senha → se o papel exige MFA, `mfa_enrollment_required` → cadastro do MFA → `authenticated`.
- **Senha errada:** `auth.invalid_credentials`. Depois de 5 erros, `auth.account_locked`, com `retryAfterSeconds`.
- **Usuário desativado:** `auth.account_disabled`.
- **Senha comum** (ex.: `senha12345678`): `auth.password_too_common`. Repetir a senha provisória: `auth.password_reused`.

## 4. Telas

Use o route group `src/app/(auth)/` com um layout próprio: centralizado, `BrandLogo`, sem sidebar, nos temas claro e escuro. **Remova** o placeholder atual `src/app/login/page.tsx`; a rota `/login` passa a vir do grupo `(auth)`.

| Rota | Conteúdo |
|---|---|
| `/login` | E-mail e senha (com mostrar/ocultar). Botão "Entrar" com loading. Link "Esqueci a senha" abre um Dialog com `PASSWORD_HELP_MESSAGE`. Erros pelo catálogo; em `auth.account_locked`/`auth.rate_limited`, contagem regressiva a partir de `retryAfterSeconds`. Após sucesso, siga o `status`. |
| `/login/mfa` | Campo de 6 dígitos (aceita colar e ignora espaços), autoenvio ao completar e opção "Usar código de recuperação" (formato `XXXXX-XXXXX`). Checkbox **"Lembrar este dispositivo"**, marcado por padrão, com a explicação "O código será pedido de novo após 4 horas sem uso. Desmarque em computador compartilhado." Envia `rememberDevice`. |
| `/login/mfa/cadastro` | Passo 1: QR gerado no cliente a partir de `otpauthUri`, com a biblioteca `qrcode` (já instalada; gere SVG ou data URL — a CSP permite `data:` em imagens), mais o segredo em texto com botão copiar. Passo 2: confirmar com um código de 6 dígitos e "Lembrar este dispositivo". Passo 3: exibir os **10 códigos de recuperação uma única vez**, com copiar, baixar `.txt` (via Blob) e a confirmação obrigatória "Guardei os códigos em local seguro" antes de continuar. |
| `/login/nova-senha` | Troca obrigatória da senha provisória: nova senha e confirmação, regras visíveis (mínimo de 12 caracteres, evitar senhas comuns, diferente da provisória) e indicador de força apenas informativo. |
| `/meu-perfil` | Dentro do App Shell, substituindo o placeholder. Seções: Dados (nome, e-mail e papéis da sessão, somente leitura), Trocar senha, MFA (estado; se não for obrigatório e não estiver ativo, botão "Ativar MFA" que reutiliza o fluxo de cadastro), Sessões ativas (lista com dispositivo/IP parcial/última atividade, "Encerrar" em cada uma e "Encerrar todas as outras") e Dispositivos confiáveis (lista, remover um e remover todos). Confirmações destrutivas em Dialog. |

**Navegação entre passos:** é uma única função que recebe o `status` e redireciona: `authenticated` → `/dashboard`; `mfa_required` → `/login/mfa`; `mfa_enrollment_required` → `/login/mfa/cadastro`; `password_change_required` → `/login/nova-senha`. Ela precisa de teste.

## 5. Identidade, UX e acessibilidade

- Siga os tokens e componentes da T-0001: navy primário, dourado só como acento e nunca como texto sobre branco. Ambos os temas.
- **WCAG 2.2 AA:**
  - rótulos visíveis e `autocomplete` correto (`username`/`email`, `current-password`, `new-password`, `one-time-code`);
  - foco gerenciado ao trocar de passo;
  - erros anunciados (`aria-live`) e associados ao campo;
  - contraste de pelo menos 4,5:1.
- Nunca registre senhas, códigos ou segredos no console. Não os guarde em `localStorage` nem em `sessionStorage`. Limpe os campos sensíveis ao sair da tela.
- Mensagens 100% em pt-BR. Os esquemas Zod já vêm com mensagens em português.
- Formulários: React Hook Form + `zodResolver` com os esquemas dos contratos. Erros da API vão para o formulário com `problemFieldErrors(error)` → `form.setError(...)`.

## 6. Arquivos PERMITIDOS e PROIBIDOS

- **Permitidos:** exatamente os de `.ai/scope/T-0002.json`.
  - `src/app/(auth)/**`, `src/app/login/**` (para remover o placeholder), `src/app/(app)/meu-perfil/**`
  - `src/features/auth/**`, `src/features/profile/**`, `src/mocks/auth/**`
  - `e2e/auth*.spec.ts`, `tests/auth/**`
  - o seu relatório.
  - Componentes novos ficam em `src/features/auth/components/` ou `src/features/profile/components/`.
- **Proibidos:** tudo o mais. Em especial:
  - `src/components/**` (não edite o design system; se precisar mudar algo nele, peça no relatório);
  - `src/config/navigation.ts`, `src/mocks/session.ts`, `src/features/admin/**`;
  - os arquivos do Claude (`proxy.ts`, `lib/security`, `lib/api`, configs, `package.json`);
  - `packages/**` e `apps/api/**`.
- Sem dependências novas, sem rede e sem commits.

## 7. Critérios de aceite

1. As 5 telas funcionam com o mock, nos temas claro e escuro, em 375, 768 e 1440 px, sem rolagem horizontal.
2. Os 5 cenários do mock (seção 3) navegam corretamente pelos passos.
3. A contagem regressiva do bloqueio funciona, e as mensagens de erro vêm do catálogo.
4. O QR é gerado localmente, e os códigos de recuperação aparecem uma só vez, com a confirmação obrigatória.
5. "Lembrar este dispositivo" vem marcado por padrão e é enviado como `rememberDevice`.
6. "Meu perfil" lista e encerra sessões e dispositivos confiáveis e troca a senha.
7. Nenhum componente chama fetch; tudo passa por `data.ts`.
8. Lint, tipos e testes verdes; zero violações axe "serious"/"critical" nas 5 telas.
9. As verificações existentes de `e2e/smoke.spec.ts` continuam passando.
10. O scope guard aprova.

## 8. Testes obrigatórios

Execute e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"
WEB_PORT=3200 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre; o Claude executa
```

- **Vitest:** a função de navegação por status; cada tela, com sucesso e erro (credenciais inválidas, bloqueio com contagem, MFA inválido, senha comum/reutilizada); códigos de recuperação exibidos uma vez com a confirmação; "Lembrar este dispositivo" enviado.
- **Playwright:** `e2e/auth.spec.ts`, com o fluxo completo do usuário recém-criado (senha provisória → nova senha → cadastro do MFA → dashboard) e o fluxo com MFA, em 375 e 1440 px, com axe nas 5 telas.

## 9. Relatório — `.ai/handoffs/T-0002-codex.md`

1. Resumo do que foi entregue
2. Arquivos criados/alterados (lista completa)
3. Telas e componentes (tabela)
4. Decisões de UX e justificativas
5. Resultado de cada comando da seção 8 (comando | resultado | nº de testes)
6. Desvios do escopo e motivo
7. Pendências e limitações
8. Solicitações ao Claude (mudanças no design system, contratos, dependências)
9. Riscos percebidos (segurança, LGPD, acessibilidade)
