# ADR-0008 — Identificação do tenant no login (e-mail global + funções SECURITY DEFINER)

- **Status:** proposto (06/11/2026) — aguarda aprovação do M01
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
- **Consequências:** um mesmo e-mail não pode existir em duas redes (aceitável até o SaaS, M15).
