# Autenticação fictícia — T-0002

> **Desde a C-04a**, o app chama a API real (`features/auth/data.ts` e `features/profile/data.ts`). Este mock vale **só para testes** (Vitest): `@/mocks/auth/data` tem os mesmos nomes e assinaturas das camadas reais e é usado diretamente ou por `vi.mock(...)`. Os E2E com mocks usam outra peça, a API fictícia HTTP de `e2e/support/fake-api.ts`.

Todas as chamadas passam por `mocks/auth/data.ts`, com latência de 250 ms. Entradas e respostas são validadas pelos contratos 0.2.0. Não há fetch, cookies de autenticação, armazenamento persistente, dados reais ou envio de e-mail. Estado restrito à memória do módulo no navegador; recarregar a página reinicia a demonstração. Navegue pelos botões para preservar o fluxo.

| E-mail fictício | Senha inicial | Fluxo |
| --- | --- | --- |
| mfa@example.test | AcessoDemo123! | MFA → dashboard |
| novo@example.test | Provisoria123! | Nova senha → cadastro MFA → códigos → dashboard |
| opcional@example.test | AcessoDemo123! | Dashboard; MFA opcional em Meu perfil (pede a senha atual) |
| desativado@example.test | AcessoDemo123! | `auth.account_disabled` após conferir a senha |

- TOTP fictício: `123456`; `000000` gera `auth.mfa_invalid`.
- Recuperação pré-cadastrada: `ABCDE-12345`, uso único. O novo cadastro emite 10 códigos `DEMO0-12345` a `DEMO9-12345`, exibidos somente na resposta de confirmação; confirmar novamente retorna `auth.mfa_already_enrolled`.
- Qualquer senha errada, inclusive e-mail inexistente: `auth.invalid_credentials`. A quinta falha bloqueia por 30 segundos (`auth.account_locked`, `retryAfterSeconds`), conforme o cenário solicitado na T-0002. **Simplificação de demonstração:** a arquitetura real prevê atraso progressivo a partir da quinta falha e bloqueio de 15 minutos na décima, só da origem (IP ou dispositivo confiável) das tentativas.
- Cadastro do MFA numa sessão completa (contratos 0.2.2): sem `currentPassword` → `auth.password_confirmation_required`; senha errada → `auth.current_password_invalid`. No passo `mfa_enrollment_required` do login, a senha não é pedida.
- Nova senha `senha12345678`: `auth.password_too_common`; repetir `Provisoria123!`: `auth.password_reused`. Use, por exemplo, `Minha frase nova 2026!` para concluir.
- MFA lembrado dispensa nova verificação até **mais de 4 horas** de inatividade, com renovação em chamadas autenticadas e teto de 7 dias. Desmarcar remove a confiança atual. Sem cookies reais, vale somente nesta memória. Os testes controlam o relógio para cobrir os limites.
- Trocar senha encerra outras sessões e remove todos os dispositivos. Encerrar outras sessões remove também os outros dispositivos confiáveis. Encerrar a atual retorna ao login. Logout remove a sessão atual e preserva o dispositivo confiável.
- Para a ativação opcional do MFA, entre com `opcional@example.test`; `getProfile()` devolve o contexto da conta ativa (a ponte `getProfile(fallback)` da T-0002 foi removida na C-04a).
- O segredo e os códigos são fixtures públicas de teste, não credenciais utilizáveis. QR gerado localmente; a confirmação usa o código fixo, não TOTP real. Não usar este mock como segurança ou em produção.
- `resetAuthMock()` reinicia os cenários isoladamente nos testes. Nenhum dado sensível vai ao console, localStorage ou sessionStorage. A área de transferência e o arquivo .txt só recebem códigos por ação explícita.
