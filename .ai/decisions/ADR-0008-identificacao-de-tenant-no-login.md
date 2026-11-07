# ADR-0008 — Identificação do tenant no login (e-mail global + funções SECURITY DEFINER)

- **Status:** aceito (06/11/2026, junto com o M01)
- **Contexto:** com RLS (ADR-0004), toda leitura de tabela de tenant exige `app.tenant_id` definido. Login e validação de sessão acontecem antes de se conhecer o tenant.
- **Decisão proposta:**
  - e-mail de usuário único no sistema inteiro (`citext`);
  - duas funções `SECURITY DEFINER`, com `search_path` fixo e dono `sl_owner`:
    - `auth_find_user_by_email(email)`: devolve id, tenant_id, password_hash, status, locked_until e failed_attempts;
    - `auth_find_session(token_hash)`: devolve id, tenant_id, user_id, expirações, revoked_at e active_unit_id;
  - `EXECUTE` concedido apenas a `sl_app`;
  - nenhum outro caminho ignora o RLS;
  - testes garantem que as funções não vazam outros campos nem outros tenants.
- **Alternativas:** subdomínio por tenant (descartado por ora: complica o desenvolvimento local sem ganho enquanto houver uma rede só; pode voltar no M15); papel de banco separado com BYPASSRLS para autenticação (descartado: superfície maior).
- **Consequências:** um mesmo e-mail não pode existir em duas redes (aceitável até o SaaS, M15). Efeito colateral aceito pelo mesmo motivo: o administrador de uma rede consegue saber que um e-mail já está em uso em **alguma** outra rede (`POST /users` e `PATCH /users/:id` respondem `409 identity.email_duplicate`, sem dizer qual rede nem expor nada dela). A suíte de isolamento (`apps/api/test/isolation`) fixa esse comportamento como exceção documentada; rever junto com a identificação do tenant no M15.
- **Implementação (C-01, 06/11/2026):**
  - As tabelas de tenant têm `ENABLE` + `FORCE ROW LEVEL SECURITY`: com `FORCE`, o próprio dono (`sl_owner`) obedece às políticas. Por isso as duas funções (que rodam como `sl_owner`) dependem de uma política de leitura **exclusiva do `sl_owner`** em `users` e `sessions` (`owner_auth_lookup`, `FOR SELECT TO sl_owner`). `tenants` tem `owner_bootstrap_check`, usada só pelo comando local `admin:bootstrap` para recusar rodar com tenant existente. O `sl_app` não tem política equivalente em nenhuma tabela.
  - Política de isolamento: `tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid` — o `NULLIF` evita erro quando a variável fica `''` numa conexão reaproveitada pelo pool depois de uma transação de tenant.
  - Funções com `search_path = pg_catalog, public, pg_temp`, `EXECUTE` revogado de `PUBLIC` e `sl_readonly` e concedido só a `sl_app`; devolvem exatamente as colunas listadas acima (`auth_find_session` também devolve `auth_step`, o passo pendente do login). Testes: `apps/api/test/tenancy/auth-lookup.test.ts` e `rls-isolation.test.ts`.
  - Na API, o acesso passa por `src/core/tenancy` (`TenantContext`, `TenantDb`, `AuthLookupService`); uma regra de lint impede módulos de importar o `PrismaService` diretamente.
- **Atualização (revisão da C-02, 06/11/2026):** a contagem de falhas de login de **e-mail sem conta** saiu da memória do processo (zerava no reinício e expirava sozinha, o que revelava pelo atraso se a conta existia) para a tabela `login_attempts`: **global, sem `tenant_id` e sem RLS**, como o catálogo de permissões — não há tenant onde gravar. Não guarda dado pessoal: a chave é o HMAC-SHA256 (`SESSION_PEPPER`, finalidade `login_email`) do e-mail normalizado. `sl_app` tem só DML (sem TRUNCATE); `sl_readonly` não a lê. O acesso fica no núcleo (`UnknownEmailAttempts`, `src/core/auth`), com as mesmas regras de `users.failed_attempts` (`attempt-counter.ts`) e o mesmo padrão de lock de linha; a API apaga as linhas vencidas em lotes.
