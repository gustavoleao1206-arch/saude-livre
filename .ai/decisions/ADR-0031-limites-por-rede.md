# ADR-0031 — Limites operacionais por rede (M15e)

- **Status:** proposto (01/12/2026, Fase B do M15, quinto bloco). O número pode mudar na junção.
- **Contexto:** a análise do M15 (3.5) pede o número máximo de unidades e de usuários ativos por rede, gravado pela
  plataforma, com aviso ao chegar perto. É só operacional, sem cobrança.

## Decisão

1. **Onde ficam.** `tenants.max_units` e `tenants.max_active_users`: nulo é sem limite, que é o padrão, e cada um vai
   de 1 a 10.000 e de 1 a 100.000.
   - Só a plataforma grava: `platform tenant-limits --slug <rede> --units <n|none> --users <n|none>`, registrado na
     auditoria da plataforma (`tenant.limits_updated`, com o antes e o depois).
   - O comando aceita um limite abaixo do uso atual e avisa no terminal.
2. **Onde valem.** Na API, ao **criar ou reativar** uma unidade (`POST /units`, `POST /units/:id/reactivate`) e um
   usuário (`POST /users`, `POST /users/:id/reactivate`).
   - Além do limite, a resposta é `tenant.unit_limit_reached` ou `tenant.user_limit_reached` (409, com o uso no
     `detail`).
   - A conferência trava a linha da rede, e duas criações simultâneas não passam juntas do limite.
   - Desativar e baixar o limite nunca tiram o acesso de ninguém: o limite só barra o próximo.
   - O primeiro acesso, a criação da rede e o `admin:recover` não conferem limite: a recuperação precisa funcionar
     sempre.
3. **Aviso.** `GET /settings/limits` devolve, para unidades e usuários ativos:
   - o uso;
   - o limite;
   - quanto resta;
   - `near`, a partir de 80% do limite.

   Ele vale para quem gere usuários, unidades ou as configurações. O aviso aparece nas telas de usuários e unidades
   (Codex).
4. **Privilégio mínimo em `tenants`.** O `sl_app` tinha UPDATE na tabela inteira, pelos privilégios padrão. Só a
   trava de coerência da suspensão impedia a API de mudar a situação da rede, e nada impedia mudar `external` ou os
   limites.
   - Agora o UPDATE vale só para as colunas das configurações de segurança, as únicas que a API muda, e para
     `updated_at`.
   - A situação, a marca de rede externa, as referências do contrato e os limites ficam só com o papel de migração.

## Consequências

- Contratos 0.30.4 (provisório): `TenantLimits`, os problemas `tenant.unit_limit_reached` e
  `tenant.user_limit_reached`, e `TENANT_LIMIT_NEAR_RATIO`.
- A matriz de RLS passa `tenants` para a lista das tabelas sem UPDATE genérico do `sl_app`, e confere o privilégio
  por coluna.
