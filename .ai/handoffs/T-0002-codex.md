# T-0002 — Autenticação e Meu perfil (M01)

## 1. Resumo do que foi entregue

Implementadas as cinco telas solicitadas sobre os contratos 0.2.0, com componentes existentes da T-0001, dados fictícios em memória e funções assíncronas centralizadas em `features/auth/data.ts` e `features/profile/data.ts`. Sem commits, rede, dependências novas ou alterações no design system, shell, contratos e arquivos do Claude.

Inclui login/ajuda pelo administrador, bloqueio com contagem regressiva, MFA com autoenvio e recuperação, troca obrigatória de senha, cadastro local de QR e códigos de recuperação, dados da conta, troca de senha, ativação opcional do MFA, sessões e dispositivos confiáveis. A navegação por status usa uma única função testada.

**Estado da validação:** lint, Prettier, 120 testes Vitest e scope guard aprovados. Typecheck falha somente em dois erros existentes em `src/lib/api/problem.ts` (fora do escopo). Playwright bloqueado pelo sandbox ao abrir a porta 3200. Aceite de tipos/E2E/axe/inspeção visual ainda depende do Claude.

## 2. Arquivos criados/alterados (lista completa)

- `.ai/handoffs/T-0002-codex.md`
- `apps/web/e2e/auth.spec.ts`
- `apps/web/src/app/(app)/meu-perfil/page.tsx`
- `apps/web/src/app/(auth)/layout.tsx`
- `apps/web/src/app/(auth)/login/mfa/cadastro/page.tsx`
- `apps/web/src/app/(auth)/login/mfa/page.tsx`
- `apps/web/src/app/(auth)/login/nova-senha/page.tsx`
- `apps/web/src/app/(auth)/login/page.tsx`
- `apps/web/src/app/login/page.tsx` — removido (placeholder)
- `apps/web/src/features/auth/components/enrollment-screen.tsx`
- `apps/web/src/features/auth/components/form-parts.tsx`
- `apps/web/src/features/auth/components/login-screen.tsx`
- `apps/web/src/features/auth/components/mfa-screen.tsx`
- `apps/web/src/features/auth/components/required-password-screen.tsx`
- `apps/web/src/features/auth/components/screens.test.tsx`
- `apps/web/src/features/auth/data.ts`
- `apps/web/src/features/auth/navigation.ts`
- `apps/web/src/features/profile/components/change-password-form.tsx`
- `apps/web/src/features/profile/components/profile-screen.test.tsx`
- `apps/web/src/features/profile/components/profile-screen.tsx`
- `apps/web/src/features/profile/data.ts`
- `apps/web/src/mocks/auth/README.md`
- `apps/web/src/mocks/auth/store.ts`
- `apps/web/tests/auth/data.test.ts`
- `apps/web/tests/auth/navigation.test.ts`

## 3. Telas e componentes

| Rota / área | Implementação | Comportamento |
| --- | --- | --- |
| `(auth)/layout` | `BrandLogo`, `ThemeMenu` e superfície com tokens existentes | Centralizado, sem sidebar, temas claro/escuro |
| `/login` | `LoginScreen` | E-mail, senha visível/oculta, loading, ajuda em Dialog, erro de catálogo, countdown de bloqueio/rate limit |
| `/login/mfa` | `MfaScreen` | Colagem com espaços, autoenvio de seis dígitos, recuperação normalizada, lembrar marcado por padrão |
| `/login/nova-senha` | `RequiredPasswordScreen` | Confirmação local, regras visíveis, força informativa, campos associados a erros |
| `/login/mfa/cadastro` | `EnrollmentScreen` | QR local, chave manual/copiar, confirmação, dez códigos uma única vez, copiar/Blob .txt, guarda obrigatória |
| `/meu-perfil` | `ProfileScreen`, `ChangePasswordForm` | Dados somente leitura, senha, estado/ativação MFA, listas e confirmações destrutivas |
| Compartilhados locais | `StepHeading`, `PasswordInput`, `RememberDevice`, `PasswordRules`, `Feedback`, `useFormFeedback` | Foco de etapa, limpeza de formulário, mensagens anunciadas e erros por campo |

## 4. Decisões de UX e justificativas

- Reutilização de `FormField`, `Input`, `Button`, `Checkbox`, `Dialog`, `Label`, `PageHeader`, logo e menu de tema. Nenhum componente compartilhado editado.
- Foco no título ao trocar de etapa, foco no campo de erro e no campo ao alternar TOTP/recuperação. Erros locais usam o `FieldError` existente (`role=alert`); erros gerais usam região viva.
- Mostrar/ocultar senha com nome acessível e estado pressionado; autocomplete de login, senha atual/nova e código de uso único.
- Autoenvio de MFA protegido contra submissões concorrentes; o botão permite repetir uma tentativa. Formato de recuperação normalizado pelo contrato.
- `rememberDevice` explícito e marcado nos dois formulários. Texto do proprietário reproduzido integralmente.
- Confirmação de senha adicionada ao esquema do contrato como regra exclusivamente de formulário. Indicador de extensão não impõe composição artificial.
- A confirmação do cadastro limpa QR/segredo/código digitado. Os códigos só existem no estado local da tela e são removidos ao continuar/sair; confirmação adicional no mock é recusada. A guarda precisa ser marcada antes de prosseguir.
- Falha de clipboard orienta a seleção manual. Download só ocorre por ação do usuário, por Blob local, com revogação da URL.
- Dados/IP parcial/horários de sessão em pt-BR; horários no fuso da unidade ativa. Listas têm estados de carga, vazio, erro e repetição.
- Dialogs destrutivos nomeiam o efeito, inclusive encerramento da sessão atual, revogação de confiança e manutenção da sessão atual em “outras”. Erro mantém o Dialog aberto; cancelar não chama a camada de dados.
- Layout fluido com quebra de texto e botões de ações em linhas flexíveis; tokens existentes fornecem cores para ambos os temas, sem texto dourado sobre branco.

## 5. Verificações executadas

Resultados finais dos comandos solicitados (06/11/2026):

| Comando | Resultado | Nº de testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | **Aprovado**, exit 0, sem erros ou avisos | — |
| `pnpm --filter @sl/web typecheck` | **Falhou**, exit 2; `next typegen` passou; somente dois erros em `src/lib/api/problem.ts`, linhas 39 e 54 | — |
| `pnpm --filter @sl/web test` | **Aprovado**, 15 arquivos; 120 passed, duração final 2,52 s | 120 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"` | **Aprovado**, “All matched files use Prettier code style!” | — |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | **Bloqueado pelo sandbox**, exit 1, `listen EPERM: operation not permitted 0.0.0.0:3200`; nenhum teste executado | 0 executados |
| `node scripts/scope-guard.mjs` | **Aprovado**, política específica T-0002 | — |
| `git diff --check` | **Aprovado** | — |

Vitest novo: quatro mapeamentos de status; cinco telas com sucesso/erro; ajuda, visibilidade, foco, bloqueio e rate limit com relógio; autoenvio e normalização; `rememberDevice` true/false; senha comum/reutilizada e confirmação; dez códigos, guarda obrigatória, copiar e ausência em novo acesso; perfil, repetição após erro, cancelar/confirmar revogações e saída da sessão atual. A camada de dados cobre o fluxo completo, recuperação de uso único, bloqueio tanto para conta existente quanto inexistente, desativação após senha correta, confiança deslizante e teto de sete dias, efeitos da troca de senha e revogações.

`e2e/auth.spec.ts`: 12 cenários definidos (dois fluxos × 375/768/1440 px × claro/escuro), com axe WCAG 2.2 AA e checagem de overflow nas cinco telas e etapas de cadastro, download e confirmação obrigatória. **Não executados** por EPERM. `e2e/smoke.spec.ts` está intacto e também não pôde ser executado. Não afirmo zero violações axe nem validação visual sem essa execução.

## 6. Desvios do escopo e motivo

Nenhum arquivo fora do escopo foi alterado. Nenhuma dependência adicionada, removida ou atualizada. Nenhum commit realizado.

A quinta tentativa inválida bloqueia por 30 segundos no mock, conforme o cenário pedido na T-0002. A arquitetura descreve atraso progressivo após cinco e bloqueio de 15 minutos após dez; essa diferença deliberada está documentada no README e precisa ser substituída pela política real da API.

## 7. Pendências e limitações

- Executar Playwright, smoke, axe e inspeção visual em 375/768/1440 nos dois temas fora do sandbox. O servidor nem iniciou aqui; não foi possível gerar screenshots úteis ou confirmar layout/CSP em navegador.
- Typecheck não está verde devido ao helper compartilhado já presente na base. Não houve suppressions, casts ou alterações fora do escopo para esconder os erros.
- Mock em memória não é autenticação real: reload reinicia dados; não há sessão persistente, cookies HttpOnly, TOTP real, auditoria, política de senha completa ou backend. A fixture e as senhas são públicas e fictícias, documentadas em `src/mocks/auth/README.md`.
- O mock dispensa o MFA até quatro horas sem atividade; depois desse intervalo, exige nova verificação. O teto de confiança é de sete dias em memória. A renovação real depende das requisições autenticadas e do cookie do backend.
- A T-0001 mantém identidade fixa no shell e seu logout existente. Não é possível integrar esse shell sem editar caminhos proibidos. `getProfile(session)` é a ponte provisória para acesso direto; o perfil usa a conta ativa quando o fluxo mock foi concluído. A rota de demonstração opcional é `/meu-perfil?profile=recepcao` em desenvolvimento.
- Contrato expõe `user.roleLabel`, não lista de vínculos; “Papéis” mostra esse rótulo disponível, sem inventar contrato novo.

## 8. Solicitações ao Claude

1. Corrigir `apps/web/src/lib/api/problem.ts:39`: `problemFromCode` exclui `status` do tipo de `extra`, mas `toProblemError` passa `{ status }`. Alinhar a montagem do fallback com esse contrato (por exemplo, aplicar o status na composição final de `Problem`).
2. Corrigir `apps/web/src/lib/api/problem.ts:54`: `problemCodeInfo()` retorna uma união em que algumas entradas não têm `field`. Fazer narrowing antes de acessá-lo (por exemplo, `"field" in info`). Nenhuma alteração nos contratos é necessária para essa correção.
3. Na C-04, substituir as funções de dados por chamadas reais, remover a ponte `getProfile(fallback)` e conectar GET /me ao SessionProvider e logout ao shell. A sessão, autorização, CSRF e cookies permanecem responsabilidade da API/integração.
4. Executar os E2E/axe/smoke e a inspeção visual após corrigir os dois erros de tipos, em ambiente que permita bind na porta 3200.

Não há solicitação de dependência nem de mudança no design system.

## 9. Riscos percebidos

- **Segurança:** fixtures não podem servir como autenticação em produção. A navegação e os estados da UI não autorizam operações. O backend deverá conferir todas as etapas, sessão, MFA, CSRF, limites e revogações.
- **Segredos:** nenhuma credencial, código ou segredo no console/localStorage/sessionStorage. Campos são limpos no sucesso e na saída. Clipboard e arquivo de recuperação são exportações explícitas; a orientação de guarda segura está na tela.
- **LGPD:** somente identidades fictícias e IPs parciais. Não há CPF nem pacientes neste fluxo.
- **Acessibilidade:** rótulos, erros associados/anunciados, foco e confirmação têm cobertura de componente. Cores/movimento reutilizam tokens e `prefers-reduced-motion` do DS. A aprovação axe e a avaliação visual/teclado no navegador seguem pendentes por impedimento ambiental.
