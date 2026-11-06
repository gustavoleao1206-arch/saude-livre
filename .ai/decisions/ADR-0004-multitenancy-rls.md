# ADR-0004 — Multiempresa com tenant_id, FKs compostas e RLS

- **Status:** aceito (06/11/2026); implementação no Módulo 01
- **Decisão:**
  - Banco e schema compartilhados; toda tabela de negócio tem `tenant_id`; tabelas de unidade têm `unit_id`.
  - Relações entre entidades do mesmo tenant usam **FK composta `(tenant_id, id)`**, impedindo no banco vínculos entre tenants.
  - **RLS** em todas as tabelas de tenant, com política baseada em `current_setting('app.tenant_id')`, definida por `SET LOCAL` dentro de cada transação pela camada de acesso a dados da API.
  - Papéis: `sl_owner` (dono do schema; migrações), `sl_app` (API; DML; `NOBYPASSRLS`; nunca dono de tabela), `sl_readonly` (relatórios). Auditoria: `sl_app` só com INSERT/SELECT.
  - Tenant sempre da sessão no servidor; unidade ativa (`X-Unit-Id`) validada contra `UserUnitMembership`; checagem por objeto contra IDOR.
- **Testes obrigatórios:** suíte de isolamento (acesso cruzado entre tenants e unidades → 404/403) para todo endpoint; teste de que a API conecta como `sl_app` sem `BYPASSRLS` (já existe).
