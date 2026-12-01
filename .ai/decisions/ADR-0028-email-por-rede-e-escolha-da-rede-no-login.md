# ADR-0028 — E-mail único por rede e escolha da rede depois da senha (M15b)

- **Status:** proposto (01/12/2026, Fase B do M15, terceiro bloco; decisão M15-2 do proprietário). Revê o ADR-0008. O
  número pode mudar na junção.
- **Contexto:**
  - o ADR-0008 fez o e-mail único no sistema inteiro, aceitável enquanto havia uma rede só;
  - consequências: a mesma pessoa não usa o mesmo e-mail em duas redes, e o administrador de uma rede descobre que um
    e-mail existe em **alguma** outra (`409 identity.email_duplicate`);
  - a decisão M15-2 pede o e-mail único por rede, com a rede escolhida depois da senha. Quem não sabe a senha não pode
    descobrir em quais redes o e-mail existe.

## Decisão

1. **Unicidade por rede.** `users (tenant_id, email)` único (citext), mais um índice só do e-mail para o login. O
   `identity.email_duplicate` passa a valer só dentro da rede: a exceção documentada da suíte de isolamento acaba.
2. **Busca do login.** `auth_find_users_by_email(email)` (SECURITY DEFINER, dona `sl_owner`, só para o `sl_app`)
   substitui a `auth_find_user_by_email`. Devolve só id, rede, resumo da senha e situação de cada conta com o e-mail.
   - **Teto de 5 contas** por e-mail: as de uso mais recente.
   - As colunas antigas de contagem saem, como a revisão final do M01 previa.
3. **Conferência da senha.** O argon2id roda uma vez por conta, em paralelo. Sem conta, roda uma vez com o resumo
   fictício.
   - Medido: cerca de 9 ms por conferência e 17 ms para 5 em paralelo, muito abaixo do piso de 400 ms das falhas. A
     resposta de falha sai no mesmo instante e igual para nenhuma, uma ou cinco contas.
   - **Nenhuma confere:** a mesma recusa de hoje (`auth.invalid_credentials`). Cada rede registra a falha da própria
     conta na auditoria.
   - **Uma confere:** entra direto, como hoje: conta desativada, rede suspensa, senha provisória vencida, MFA e
     dispositivo confiável, tudo da conta.
   - **Mais de uma confere:** a resposta é `status: "tenant_selection_required"`, com o id e o nome de **só** essas
     redes, sem abrir sessão. Cada uma registra a senha conferida com o passo pendente (`auth.password_verified`, S5).
4. **A escolha** (`POST /auth/login/tenant { tenantId }`) vale só para o login que conferiu a senha. Ela fica num
   cookie `HttpOnly` de 2 minutos (`__Host-sl_login_choice` em produção), cifrado e autenticado com AES-256-GCM, com
   subchave própria da `DATA_ENCRYPTION_KEY`. O cookie leva:
   - as contas que conferiram;
   - o e-mail digitado;
   - a origem da tentativa.

   Nada fica gravado no servidor: nenhuma tabela liga contas de redes diferentes. A rede escolhida precisa estar no
   cookie; fora dele, adulterado ou vencido, a resposta é `auth.login_choice_expired`, sem dizer o motivo. Escolhida a
   rede, o login segue exatamente o caminho de "uma confere", e o cookie some.
5. **Contadores** (S1 do M01), continuam por e-mail e por e-mail × origem, para todas as redes do e-mail. Dez falhas
   trancam aquela origem para o e-mail inteiro.
   - A marca `login_attempts.user_id` só fica quando o e-mail tem **uma** conta. Com mais de uma, a marca é apagada.
   - Assim, a nova senha provisória dada pelo administrador de uma rede não zera os contadores que protegem a conta da
     outra rede. Nesse caso, o bloqueio de 15 minutos da origem vence sozinho.
6. **MFA, sessões e dispositivo confiável** continuam por conta: cada rede com a própria senha, o próprio MFA e as
   próprias regras de sessão.
   - O cookie de dispositivo confiável é um só no navegador. Lembrar o dispositivo numa rede substitui o da outra, que
     volta a pedir o código: é o lado seguro.
7. **`admin:recover`:** com o e-mail em mais de uma rede, exige `--tenant <identificador>`. Sem ele, lista as redes e
   não grava nada.

## Riscos aceitos

- **O tempo da resposta certa** cresce com o número de contas que conferem. Só quem já sabe a senha o observa, e a
  lista das redes já mostra a mesma coisa.
- **O teto de 5 contas:** a sexta conta com o mesmo e-mail não entra pela senha. Para empurrar a conta de alguém para
  fora, seria preciso controlar outras 5 redes com o mesmo e-mail, e as redes são criadas pela equipe da plataforma
  (M15-1).
- **A escolha pode ser repetida** com o mesmo cookie dentro dos 2 minutos, para abrir a outra rede da lista. Quem tem o
  cookie já conferiu a senha das duas. O cookie é `HttpOnly`, `SameSite=Lax` e só trafega em HTTPS.

## Consequências

- Contratos 0.30.2 (provisório):
  - `LoginResponse`, que é o `AuthStatusResponse` mais `tenant_selection_required` e a lista `tenants`;
  - `SelectLoginTenantRequest`;
  - o problema `auth.login_choice_expired`;
  - a nova mensagem de `identity.email_duplicate` ("nesta rede").
- **Web:** o repasse leva também o cookie da escolha (`apiCookieHeader`). A tela de escolha da rede é do Codex.
- **Testes:**
  - `test/isolation/same-email.e2e.test.ts`, com o mesmo e-mail em três redes e senhas diferentes;
  - a suíte de isolamento troca a exceção documentada pela prova de que o e-mail de outra rede é aceito como
    qualquer outro;
  - a matriz de RLS troca a unicidade global pela unicidade por rede.
