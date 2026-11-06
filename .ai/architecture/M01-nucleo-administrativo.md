# Módulo 01 — Núcleo administrativo

> **Fases A (análise), B (arquitetura) e C (contratos) — PROPOSTA PARA APROVAÇÃO.**
> Nada deste documento foi implementado. A implementação (fases D–J) começa só depois do aval do proprietário sobre o escopo e as decisões da seção 5.
> Autor: Claude · 06/11/2026

## 1. Objetivo

Dar ao sistema a base sobre a qual todos os outros módulos funcionam:
- **quem é a rede**: tenant, pessoas jurídicas (CNPJs) e unidades;
- **quem são as pessoas** (usuários) e **o que cada uma pode fazer, em qual unidade** (papéis e permissões);
- **como entram com segurança**: senha, MFA e sessões;
- **registro de tudo o que acontece**: auditoria.

O shell da T-0001 deixa de usar mocks e passa a refletir a sessão real.

## 2. Fase A — Análise

### 2.1 Dentro do escopo

| # | Capacidade | Detalhe |
|---|---|---|
| 1 | Estrutura organizacional | Cadastro de **pessoas jurídicas** (CNPJ, razão social, nome fantasia) e de **unidades** (nome, código, cidade/UF, fuso, CNES opcional, CNPJ ao qual pertence). Desativação lógica, sem exclusão. |
| 2 | Usuários | Convite por e-mail, ativação, edição, desativação/reativação, redefinição de MFA pelo administrador. |
| 3 | Papéis e permissões | Catálogo fixo de permissões (códigos), papéis predefinidos e papéis personalizados por tenant. Cada vínculo atribui um papel em **uma unidade** ou na **rede inteira**. |
| 4 | Autenticação | Login com e-mail e senha (argon2id), **MFA TOTP** (app autenticador) com códigos de recuperação, sessões opacas em cookie, logout, encerrar outras sessões, troca e redefinição de senha. |
| 5 | Contexto de trabalho | `GET /me` devolve o `SessionContext` (contrato já usado pelo shell); troca de unidade ativa validada no servidor. |
| 6 | Auditoria | Registro append-only de eventos de segurança e administrativos, com tela de consulta e filtros. |
| 7 | Base técnica | RLS, FKs compostas, CSRF, limite de tentativas, `Idempotency-Key`, erros padronizados, **suíte de testes de isolamento** entre tenants e unidades. |

### 2.2 Fora do escopo

- Pacientes e qualquer dado clínico (M02 em diante).
- SSO/Google, WebAuthn/passkeys (fase futura).
- Cadastro self-service de novas redes e cobrança SaaS (M15).
- Configurações por unidade além do fuso (horários de funcionamento etc. entram com Agendamentos).

### 2.3 Papéis predefinidos (proposta)

| Papel | Escopo | Resumo das permissões | MFA |
|---|---|---|---|
| Administrador da rede | rede | tudo no M01 + todos os `*.read` | obrigatório |
| Gerente de unidade | unidade | leitura geral da unidade, gestão de usuários da unidade (sem papéis de rede) | obrigatório |
| Financeiro | rede ou unidade | `finance.*`, `reports.read` | obrigatório |
| Recepção | unidade | pacientes, agendamentos, vendas (leitura/escrita conforme os módulos) | opcional |
| Caixa | unidade | vendas e caixa | opcional |
| Aplicador (enfermagem) | unidade | agendamentos, aplicações, estoque (leitura) | opcional |
| Auditor | rede | somente leitura + `admin.audit.read` | obrigatório |

As permissões de módulos futuros entram no catálogo quando cada módulo for construído. No M01, os papéis já nascem com os códigos de leitura existentes.

### 2.4 Regras de negócio

1. Nesta fase, cada usuário pertence a **um** tenant. O **e-mail é único no sistema inteiro** (ver ADR-0008 proposto).
2. Um usuário pode ter vários vínculos (papel × unidade). A **unidade ativa** precisa ser uma em que ele tenha vínculo; vínculos de rede valem para todas as unidades.
3. **Não pode haver lock-out**: o último usuário ativo com `admin.users.manage` não pode ser desativado nem perder esse papel.
4. **CNPJ** com dígitos verificadores válidos e único por tenant. A unidade pertence a exatamente um CNPJ do mesmo tenant (FK composta).
5. **Senha:**
   - mínimo de 12 caracteres e bloqueio das senhas mais comuns (lista local);
   - sem regras artificiais de composição (NIST 800-63B);
   - troca obrigatória da senha provisória.
6. **Tentativas de login:**
   - a partir de 5 falhas, atraso progressivo;
   - com 10 falhas, bloqueio de 15 minutos e evento de auditoria;
   - a mensagem de erro é sempre genérica, sem revelar se o e-mail existe.
7. **Sessão:** expira após 30 minutos de inatividade e tem duração máxima de 12 horas (configurável por tenant). É renovada no login e quando há mudança de privilégio. Desativar um usuário revoga todas as sessões dele.
8. **MFA:**
   - obrigatório para papéis marcados como sensíveis, com cadastro forçado no primeiro login;
   - 10 códigos de recuperação de uso único, exibidos uma única vez;
   - o segredo TOTP fica **criptografado** no banco.
9. **Auditoria:**
   - eventos registrados: login (sucesso ou falha), MFA, troca e redefinição de senha, convite, ativação e desativação, mudança de papel ou vínculo, cadastro e alteração de CNPJ ou unidade, troca de unidade ativa e acesso negado (403);
   - os registros **não podem ser alterados ou apagados** pela aplicação.

### 2.5 Primeiro acesso (bootstrap)

Não haverá endpoint público de cadastro. Um comando local (`pnpm --filter @sl/api admin:bootstrap`) cria:
- o tenant;
- o primeiro CNPJ e a primeira unidade;
- o administrador, com senha provisória e MFA obrigatório no primeiro login.

O comando é idempotente: recusa rodar se já existir um tenant.

## 3. Fase B — Arquitetura

### 3.1 Modelo de dados

Todas as tabelas de tenant têm `tenant_id`, RLS ativo e FKs compostas `(tenant_id, id)`.

| Tabela | Campos principais | Observações |
|---|---|---|
| `tenants` | id, name, slug, status, session_idle_minutes, session_max_hours | |
| `legal_entities` | tenant_id, id, cnpj (14 dígitos), corporate_name, trade_name, status | único (tenant_id, cnpj) |
| `units` | tenant_id, id, legal_entity_id, name, code, city, uf, timezone, cnes, status | FK (tenant_id, legal_entity_id) |
| `users` | tenant_id, id, email (`citext`, único global), name, password_hash, status (`invited`/`active`/`disabled`), failed_attempts, locked_until, password_changed_at, must_change_password | |
| `permissions` | code (PK), description, sensitive | catálogo global, semeado por migração |
| `roles` | tenant_id, id, name, scope (`network`/`unit`), is_system, requires_mfa | |
| `role_permissions` | tenant_id, role_id, permission_code | |
| `memberships` | tenant_id, id, user_id, role_id, unit_id (nulo = rede) | único (user, role, unit) |
| `sessions` | id, tenant_id, user_id, token_hash (SHA-256), active_unit_id, mfa_verified_at, created_at, last_seen_at, idle_expires_at, expires_at, revoked_at, ip, user_agent | o token em si nunca é gravado |
| `mfa_totp` / `mfa_recovery_codes` | tenant_id, user_id, secret_ciphertext (AES-256-GCM) · code_hash, used_at | |
| `auth_tokens` | tenant_id, id, user_id, purpose (`invite`/`password_reset`), token_hash, expires_at, used_at | uso único, validade curta |
| `audit_events` | tenant_id, id (UUIDv7), occurred_at, actor_user_id, actor_session_id, unit_id, action, entity_type, entity_id, outcome, ip, user_agent, request_id, changes (JSONB **mascarado**) | `sl_app` só tem INSERT/SELECT |
| `idempotency_keys` | tenant_id, key, user_id, method, path, request_hash, status_code, response, expires_at | |

### 3.2 Isolamento (RLS) e o problema do login

Toda consulta autenticada roda numa transação com `SET LOCAL app.tenant_id` e `app.user_id`. A política RLS é `tenant_id = current_setting('app.tenant_id')::uuid`.

O login e a validação de sessão acontecem **antes** de se conhecer o tenant. Proposta (**ADR-0008**):
- **e-mail único global**;
- duas funções `SECURITY DEFINER` mínimas, auditadas e testadas, que ignoram o RLS **apenas** para:
  - (a) localizar o usuário pelo e-mail no login;
  - (b) localizar a sessão pelo hash do token.
- Ambas devolvem só o necessário (ids, hash da senha e estado). Nenhum outro caminho ignora o RLS.

Alternativa descartada: identificar o tenant pelo subdomínio. Ela complica o desenvolvimento local e não traz ganho enquanto houver uma única rede. Pode ser revista no M15 (SaaS).

### 3.3 Organização no NestJS

```
apps/api/src/core/
  auth/        SessionGuard, CsrfGuard, PasswordHasher (argon2id), Totp (RFC 6238, node:crypto), cookies
  tenancy/     TenantContext (AsyncLocalStorage) + cliente Prisma com escopo de tenant (SET LOCAL por transação)
  access/      @RequirePermission(code, { scope }) + PermissionGuard + UnitScopeGuard (X-Unit-Id)
  audit/       AuditService + interceptor de eventos administrativos
  idempotency/ interceptor para POSTs críticos
  errors/      filtro global → application/problem+json (RFC 9457)
apps/api/src/modules/
  auth/          login, MFA, logout, senha, convites
  me/            contexto da sessão, unidade ativa, sessões
  organization/  CNPJs e unidades
  identity/      usuários e vínculos
  access/        papéis e catálogo de permissões
  audit/         consulta de eventos
```

Ordem dos guards: `SessionGuard` → `CsrfGuard` (métodos que alteram estado) → `PermissionGuard` → `UnitScopeGuard`.

### 3.4 Segurança aplicada

- Cookie `__Host-sl_session`: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`. Em desenvolvimento, o nome cai para `sl_session`, porque `__Host-` exige HTTPS.
- **CSRF:** `SameSite`, verificação de `Origin` contra `APP_ORIGIN` e cabeçalho obrigatório `X-SL-Requested-With: fetch` em POST/PUT/PATCH/DELETE.
- **Limites de taxa** próprios para login, MFA e esqueci-a-senha (por IP e por e-mail), além do limite global.
- **Segredos novos no `.env`:** `SESSION_PEPPER` (HMAC do token de sessão) e `DATA_ENCRYPTION_KEY` (segredos TOTP). Ambos são gerados pelo `pnpm setup`; em produção, ficam no cofre.
- Respostas e logs **nunca** incluem hash de senha, segredo TOTP, token ou código de recuperação (teste automatizado).

### 3.5 Integração com o frontend

- `apps/web/src/proxy.ts` (Claude) redireciona para `/login` quem não tem cookie de sessão nas rotas `(app)`. A validação **real** é sempre a da API; o proxy só melhora a experiência.
- O `SessionProvider` passa a receber o `SessionContext` de `GET /api/v1/me`, buscado no servidor. Os mocks continuam valendo para os testes de componente.
- A troca de unidade chama `PUT /api/v1/me/active-unit` e revalida a página.

## 4. Fase C — Contratos de API (proposta)

Prefixo `/api/v1`. Erros em `application/problem+json`. Listas com paginação por cursor (`?cursor=&limit=` → `{ items, nextCursor }`). Esquemas Zod em `@sl/contracts` (versão 0.2.0).

### 4.1 Autenticação (públicas ou pré-autenticação)

| Método | Rota | Corpo → Resposta |
|---|---|---|
| POST | `/auth/login` | `{ email, password }` → `{ status: "authenticated" \| "mfa_required" \| "mfa_enrollment_required" \| "password_change_required" }` + cookie |
| POST | `/auth/mfa/verify` | `{ code }` ou `{ recoveryCode }` → `{ status: "authenticated" }` |
| POST | `/auth/mfa/enroll` | → `{ otpauthUri, secret }` (exibidos uma única vez) |
| POST | `/auth/mfa/enroll/confirm` | `{ code }` → `{ recoveryCodes: string[10] }` |
| POST | `/auth/logout` | → 204 |
| POST | `/auth/password/forgot` | `{ email }` → **sempre 202** |
| POST | `/auth/password/reset` | `{ token, newPassword }` → 204 |
| POST | `/auth/invitations/accept` | `{ token, name, password }` → `{ status }` |

### 4.2 Sessão do usuário (autenticadas)

| Método | Rota | Descrição |
|---|---|---|
| GET | `/me` | `SessionContext` (contrato atual de `@sl/contracts`) |
| PUT | `/me/active-unit` | `{ unitId }` → `SessionContext` |
| PUT | `/me/password` | `{ currentPassword, newPassword }` → 204 (encerra as outras sessões) |
| GET / DELETE | `/me/sessions`, `/me/sessions/:id`, `/me/sessions` (todas as outras) | sessões ativas do próprio usuário |

### 4.3 Administração

| Método | Rota | Permissão |
|---|---|---|
| GET, POST · GET, PATCH | `/legal-entities` · `/legal-entities/:id` | `admin.units.manage` |
| POST | `/legal-entities/:id/deactivate` · `/reactivate` | `admin.units.manage` |
| GET, POST · GET, PATCH | `/units` · `/units/:id` | `admin.units.manage` |
| POST | `/units/:id/deactivate` · `/reactivate` | `admin.units.manage` |
| GET, POST (convite) · GET, PATCH | `/users` · `/users/:id` | `admin.users.manage` |
| POST | `/users/:id/deactivate` · `/reactivate` · `/reset-mfa` · `/resend-invite` | `admin.users.manage` |
| GET, PUT | `/users/:id/memberships` | `admin.users.manage` (papéis de rede exigem `admin.roles.manage`) |
| GET, POST · GET, PATCH, DELETE | `/roles` · `/roles/:id` | `admin.roles.manage` (só papéis personalizados e sem uso podem ser excluídos) |
| GET | `/permissions` | `admin.roles.manage` |
| GET | `/audit-events` (filtros: ator, ação, entidade, unidade, período) | `admin.audit.read` |
| GET, PATCH | `/settings/security` (tempos de sessão, MFA) | `admin.settings.manage` |

**Novos códigos de permissão:** `admin.roles.manage` e `admin.audit.read`. Os 16 códigos atuais continuam válidos.

**Gerente de unidade:** pode gerenciar usuários **somente** com vínculo na própria unidade e sem atribuir papéis de rede. A regra vale no backend, com teste de isolamento.

## 5. Decisões que dependem do proprietário

1. **Papéis predefinidos e MFA** (tabela 2.3): confirmar a lista e para quais papéis o MFA é obrigatório (proposta: administrador, gerente, financeiro e auditor).
2. **Tempos de sessão:** 30 minutos de inatividade e máximo de 12 horas?
3. **E-mail para convite e redefinição de senha:**
   - em desenvolvimento: **Mailpit** local (Docker, gratuito);
   - em produção: exige um provedor de e-mail transacional (custo baixo, a orçar), a definir antes da homologação do M01;
   - enquanto não houver provedor, o administrador pode gerar um link de convite para entregar pessoalmente.
4. **Dados da rede para homologação:** seguir com nomes fictícios ou cadastrar os CNPJs e unidades reais? Cadastros de empresa não são dados de saúde, mas preferimos sincronizar isso com a migração.
5. **Novas dependências** (open source e gratuitas):
   - `nodemailer` (envio de e-mail, API);
   - `qrcode` (QR do MFA, web).
   - O TOTP será implementado com `node:crypto` e testado contra os vetores oficiais da RFC 6238, para evitar mais uma dependência.

## 6. Plano de execução (fases D–J)

| Tarefa | Responsável | Conteúdo | Depende de |
|---|---|---|---|
| C-01 | Claude | Migrações (tabelas, `citext`, RLS, funções de login, privilégios da auditoria), semente do catálogo de permissões e papéis, comando de bootstrap | aprovação |
| C-02 | Claude | Núcleo de autenticação: sessões, argon2id, TOTP, CSRF, limites, auditoria, erros RFC 9457 | C-01 |
| C-03 | Claude | APIs de organização, usuários, papéis e auditoria + **suíte de isolamento** (todo endpoint testado com acesso cruzado) | C-02 |
| T-0002 | Codex | Telas de autenticação (login, MFA, cadastro de MFA com QR, esqueci/redefinir senha, aceitar convite) sobre os contratos, com mocks | contratos 0.2.0 |
| T-0003 | Codex | Administração: CNPJs, unidades, usuários e vínculos, papéis, auditoria | contratos 0.2.0 |
| C-04 | Claude | Integração web ↔ API: sessão real no shell, proteção de rotas no `proxy.ts`, E2E do fluxo completo (convite → MFA → login → troca de unidade → acesso negado) | C-03, T-0002, T-0003 |
| H | Proprietário | Homologação do M01 | C-04 |

T-0002 e T-0003 podem correr em paralelo com C-01 a C-03, sem conflito de arquivos: o Codex trabalha sobre os contratos e mocks, e o Claude sobre a API.

## 7. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Custo da transação por requisição (RLS com `SET LOCAL`) | Volume baixo nesta fase; medir na C-03 e otimizar (pool, consultas agrupadas) se preciso |
| Funções `SECURITY DEFINER` mal escritas furarem o isolamento | Assinatura mínima, `search_path` fixo, testes dedicados, revisão linha a linha |
| Lock-out do administrador | Regra 2.4.3 + comando de recuperação local |
| E-mail em produção | Link de convite manual como alternativa até a contratação |
| Next 17 tornar o Cache Components obrigatório (conflito com CSP por nonce) | Acompanhar; alternativa por hash/SRI (ADR-0005) |

**Custos do M01:** zero (dependências open source e Mailpit local). O provedor de e-mail de produção será orçado à parte.
