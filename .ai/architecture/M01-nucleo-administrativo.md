# Módulo 01 — Núcleo administrativo

> **Fases A (análise), B (arquitetura) e C (contratos) — ✅ APROVADAS pelo proprietário em 06/11/2026, com ajustes.** O texto abaixo já incorpora as respostas reais do proprietário (registro completo na seção 5):
> - **Papéis e MFA:** lista de papéis aprovada; MFA **obrigatório para administrador, gerente, financeiro e auditor**, com **dispositivo confiável de 4 h** (o MFA só é pedido de novo depois de mais de 4 horas sem acesso naquele dispositivo).
> - **Sessão:** expira com **30 minutos** de inatividade; duração máxima de **12 horas**.
> - **E-mail: recusado.** *(Revisto em 02/12/2026 só para a redefinição de senha: o proprietário pediu que a senha esquecida possa ser redefinida por e-mail — ADR-0035. Convites e alertas continuam sem e-mail.)* Não há convite, recuperação de senha nem qualquer envio de e-mail. O administrador cria o usuário no painel e o sistema gera uma **senha provisória** (exibida uma única vez, válida por **72 horas**, troca obrigatória no primeiro acesso). Mailpit e provedor de e-mail saem do escopo.
> - **Dados:** **fictícios** até o proprietário enviar os cadastros reais. **Administrador inicial: Luis Thiago Leão Amorim** (nome padrão do bootstrap; o e-mail é digitado na execução e não fica no repositório).
> - **Dependências:** `qrcode` **aprovada** (QR do MFA, web). `nodemailer` foi aprovada, mas é **desnecessária** sem e-mail e não será instalada. *(02/12/2026: instalada na 10.6.0 para a redefinição de senha, ADR-0035.)*
> - Ajuste técnico na implementação: hash de senha com `@node-rs/argon2` (argon2id, binários pré-compilados com proveniência, sem script de instalação) em vez de `argon2`.
>
> **Contratos `@sl/contracts` 0.2.0** revisados após revisão adversária (06/11/2026): catálogo de códigos de erro, permissões só de rede, regras de contenção entre administradores, rotas que faltavam, opções para selects, CNPJ alfanumérico, mensagens em português e serialização das respostas. Mapa completo rota → esquema na seção 4 e em `.ai/contracts/CHANGELOG.md`.
>
> Autor: Claude · 06/11/2026

## 1. Objetivo

Dar ao sistema a base sobre a qual todos os outros módulos funcionam:
- **quem é a rede**: tenant, pessoas jurídicas (CNPJs) e unidades;
- **quem são as pessoas** (usuários) e **o que cada uma pode fazer, em qual unidade** (papéis e permissões);
- **como entram com segurança**: senha, MFA, dispositivo confiável e sessões;
- **registro de tudo o que acontece**: auditoria.

O shell da T-0001 deixa de usar mocks e passa a refletir a sessão real.

## 2. Fase A — Análise

### 2.1 Dentro do escopo

| # | Capacidade | Detalhe |
|---|---|---|
| 1 | Estrutura organizacional | Cadastro de **pessoas jurídicas** (CNPJ numérico ou alfanumérico, razão social, nome fantasia) e de **unidades** (nome, código, cidade/UF, fuso, CNES opcional, CNPJ ao qual pertence). Desativação lógica, sem exclusão. |
| 2 | Usuários | Cadastro pelo administrador com **senha provisória** exibida uma vez, edição (nome e e-mail), desativação/reativação, **nova senha provisória** e **redefinição de MFA** pelo administrador. Sem convite e sem e-mail. |
| 3 | Papéis e permissões | Catálogo fixo de permissões (códigos, com marcação de sensíveis e **só de rede**), papéis predefinidos e papéis personalizados por tenant. Cada vínculo atribui um papel em **uma unidade** ou na **rede inteira**. |
| 4 | Autenticação | Login com e-mail e senha (argon2id), troca obrigatória da senha provisória, **MFA TOTP** (app autenticador) com códigos de recuperação e **dispositivo confiável**, sessões opacas em cookie, logout, encerrar outras sessões, troca de senha pelo próprio usuário. |
| 5 | Contexto de trabalho | `GET /me` devolve o `SessionContext`; troca de unidade ativa validada no servidor; Meu perfil (senha, MFA opcional, sessões e dispositivos confiáveis). |
| 6 | Auditoria | Registro append-only de eventos de segurança e administrativos, com tela de consulta e filtros. |
| 7 | Base técnica | RLS, FKs compostas, CSRF, limite de tentativas, `Idempotency-Key`, erros padronizados com catálogo de códigos, serialização das respostas pelo contrato, **suíte de testes de isolamento** entre tenants, unidades e níveis de administrador. |

### 2.2 Fora do escopo

- Pacientes e qualquer dado clínico (M02 em diante).
- **Qualquer envio de e-mail** (convite, recuperação de senha, alertas) — decisão do proprietário.
- SSO/Google, WebAuthn/passkeys (fase futura).
- Cadastro self-service de novas redes e cobrança SaaS (M15).
- Configurações por unidade além do fuso (horários de funcionamento etc. entram com Agendamentos).

### 2.3 Papéis predefinidos (aprovados)

| Papel | Escopo | Resumo das permissões | MFA |
|---|---|---|---|
| Administrador da rede | rede | tudo no M01 + todos os `*.read` | obrigatório |
| Gerente de unidade | unidade | leitura geral da unidade + `admin.users.manage` **na própria unidade** (sem papéis de rede; regras de contenção da seção 3.6) | obrigatório |
| Financeiro | rede (papel do sistema; por unidade, papel personalizado — seção 5.1) | `finance.*`, `reports.read` | obrigatório |
| Recepção | unidade | pacientes, agendamentos, vendas (leitura/escrita conforme os módulos) | opcional |
| Caixa | unidade | vendas e caixa | opcional |
| Aplicador (enfermagem) | unidade | agendamentos, aplicações, estoque (leitura) | opcional |
| Auditor | rede | somente leitura + `admin.audit.read` | obrigatório |

- **MFA obrigatório** = o papel tem alguma permissão `sensitive` (calculado, `Role.requiresMfa`).
- **MFA opcional** = o usuário pode ativá-lo por conta própria em Meu perfil (`POST /auth/mfa/enroll` com sessão completa). Uma vez ativado, só o administrador o remove (`reset-mfa`).
- **Permissões só de rede** (`networkOnly`): `admin.units.manage`, `admin.roles.manage`, `admin.audit.read` e `admin.settings.manage`. Agem sobre o tenant inteiro, por isso só papéis de rede podem tê-las. `admin.users.manage` **não** é só de rede (é a do Gerente).

As permissões de módulos futuros entram no catálogo quando cada módulo for construído. No M01, os papéis já nascem com os códigos de leitura existentes.

### 2.4 Regras de negócio

1. Nesta fase, cada usuário pertence a **um** tenant. O **e-mail é único no sistema inteiro** (ADR-0008).
2. Um usuário pode ter vários vínculos (papel × unidade). A **unidade ativa** precisa ser uma em que ele tenha vínculo; vínculos de rede valem para todas as unidades.
3. **Não pode haver lock-out:** o último usuário ativo com `admin.users.manage` **e** `admin.roles.manage` em vínculo de rede (administrador da rede) não pode ser desativado, perder esses vínculos nem ter o MFA redefinido por outra pessoa (`access.last_admin`). *(Revisão da M01-final, rodada 2:)* pelo mesmo motivo, mudar as permissões de um papel não pode tirar de **todos** os administradores ativos uma permissão que algum deles tinha — só quem tem a permissão na rede a inclui num papel ou concede (3.6.2), e ela não voltaria pelo painel (`access.last_admin`); o comando de recuperação devolve ao papel de administrador todas as permissões padrão dele.
4. **CNPJ** com dígitos verificadores válidos — numérico ou **alfanumérico** (IN RFB nº 2.229/2024, emitido desde julho de 2026: 12 posições `[0-9A-Z]`, 2 DVs numéricos, valor de cada caractere = ASCII − 48, mesmos pesos) — e único por tenant. A entrada aceita máscara (`.`, `/`, `-`, espaços) e minúsculas; qualquer outro caractere invalida o valor. Gravado normalizado (14 caracteres, maiúsculas). A unidade pertence a exatamente um CNPJ do mesmo tenant (FK composta).
5. **Senha:**
   - mínimo de 12 caracteres e bloqueio das senhas mais comuns (lista local, `auth.password_too_common`);
   - sem regras artificiais de composição (NIST 800-63B);
   - **senha provisória** gerada pelo sistema na criação do usuário e no reset pelo administrador: exibida uma única vez a quem executou a ação (entrega pessoal), válida por **72 h** (`auth.temporary_password_expired`), troca obrigatória no primeiro acesso;
   - a senha nova não pode ser igual à provisória nem à atual (`auth.password_reused`; a API compara com o hash gravado).
6. **Tentativas de login** *(revisão final de segurança, 11/11/2026 — S1/S7; antes o bloqueio era global na conta, e um anônimo que soubesse só o e-mail mantinha o titular bloqueado indefinidamente)*:
   - a contagem é por **e-mail informado × origem**. A origem é o **dispositivo confiável válido** do titular (cookie secreto, preso ao usuário) ou, sem ele, o **IP** (IPv4 inteiro; IPv6 agrupado pelo prefixo /64, porque o cliente escolhe livremente os 64 bits finais);
   - por origem: a partir de 5 falhas, atraso progressivo; com **10 falhas, bloqueio de 15 minutos daquela origem** (`auth.account_locked`, com o horário de liberação) e evento de auditoria (`auth.account_locked`, `changes.scope` = `ip` ou `device`);
   - de todas as origens, a contagem por e-mail só **atrasa** (1, 2, 4, 8 s a partir de 5 falhas), **nunca bloqueia** a conta; com o dispositivo confiável válido, só vale o atraso da própria origem;
   - **dispositivo confiável válido + senha certa entram mesmo com o IP bloqueado** (auditado: `changes.ipLocked` em `auth.mfa_trusted_device_used`); senha errada com o dispositivo conta só naquele dispositivo;
   - a contagem é feita pelo **e-mail informado**, exista ou não a conta, e a mensagem de erro é sempre genérica (`auth.invalid_credentials`), sem revelar se o e-mail existe;
   - as mesmas regras e o mesmo armazenamento persistente nos dois casos (`login_attempts`, global, só com HMACs do e-mail e da origem; `user_id` nas linhas de conta real); a contagem zera depois de 24 h sem falhas; a tentativa da origem é reservada sob lock de linha antes de conferir a senha (requisições simultâneas de uma origem não passam de 10 avaliações) e um acerto nunca apaga um bloqueio vigente; toda falha (401/423) responde com o mesmo piso de tempo;
   - só a **primeira recusa** de cada janela de bloqueio é auditada (`auth.login_failed`, `reason: account_locked`) — a trilha é imutável (S7);
   - não há limite por e-mail de qualquer IP (o antigo 20/min era outra forma de travar o login de alguém); ficam os limites por IP e por sessão (3.4);
   - a senha **atual** numa sessão aberta (`PUT /me/password`, cadastro do MFA) conta **na sessão**, não no login: reserva sob lock, atraso progressivo e, na 10ª errada, a sessão é encerrada (`auth.session_expired` com `detail`). **O bloqueio do login nunca recusa uma operação de sessão já autenticada**;
   - o código de MFA tem contagem própria de falhas seguidas (item 8);
   - a nova senha provisória (e o `admin:recover`) libera os bloqueios do login de todas as origens;
   - `auth.account_disabled` e `auth.temporary_password_expired` só são respondidos **depois** de a senha conferir.
7. **Sessão:** expira após 30 minutos de inatividade e tem duração máxima de 12 horas (configurável por tenant, com inatividade ≤ duração máxima). *(Revisão final, S6:)* reduzir esses prazos em Configurações vale **já** para as sessões completas abertas (`expires_at` cai para `created_at` + novo máximo e `idle_expires_at` para `last_seen_at` + nova inatividade, quando ficam menores). O token é renovado no login e sempre que o privilégio sobe (passo do login cumprido); o rebaixamento a um passo pendente mantém o token (item 8). Desativar um usuário, mudar o e-mail dele, gerar nova senha provisória ou redefinir o MFA dele revoga todas as sessões e dispositivos confiáveis dele (reset de MFA incluído na revisão da C-02: uma sessão aberta — inclusive roubada — não pode cadastrar o novo autenticador no lugar do titular).
8. **MFA:**
   - obrigatório para papéis com permissão sensível, com cadastro forçado no primeiro acesso;
   - a exigência é reavaliada a cada requisição: sessão completa sem MFA cumprido nela (`sessions.mfa_verified_at`: código, cadastro ou dispositivo confiável) de quem passou a ter papel sensível volta ao passo do MFA, sem as permissões e com os prazos da pré-autenticação; *(pendências finais, 11/11/2026)* o token **não** muda nesse rebaixamento (a recusa costuma sair num `GET /me` do servidor do web, que não repassa `Set-Cookie`), e é trocado quando o MFA é cumprido;
   - **dispositivo confiável:** depois de um MFA bem-sucedido, um cookie próprio (`HttpOnly`, token guardado só como hash, preso ao usuário) dispensa o MFA enquanto o usuário não passar mais de `mfaReauthIdleHours` (padrão 4 h) sem acessar naquele dispositivo; janela deslizante renovada a cada acesso; teto absoluto de 7 dias. O usuário pode desmarcar "lembrar este dispositivo" (`rememberDevice: false`) em computador compartilhado. Revogado na troca de senha, na nova senha provisória, no reset de MFA, na mudança de e-mail, na desativação, em "encerrar outras sessões" e pela lista de dispositivos em Meu perfil;
   - 10 códigos de recuperação de uso único, exibidos uma única vez;
   - o segredo TOTP fica **criptografado** no banco;
   - `POST /auth/mfa/enroll` recusa quem já tem MFA (`auth.mfa_already_enrolled`): só o `reset-mfa` do administrador reabre o cadastro, para que uma sessão roubada não troque o app autenticador;
   - *(revisão final de segurança, S2)* quem cadastra o autenticador **prova a senha atual** (`currentPassword`; `sessions.password_verified_at`): dispensada só na sessão pré-auth do primeiro acesso (passo `mfa_enrollment_required`) com a senha conferida há até 10 minutos. Sessão completa (MFA opcional), sessão rebaixada ao passo do cadastro (o rebaixamento limpa `password_verified_at`) e substituição de um cadastro não confirmado de **outra** sessão exigem a senha (`auth.password_confirmation_required`). Só a sessão que iniciou o cadastro confirma; **a confirmação encerra as outras sessões e revoga os dispositivos confiáveis anteriores** do usuário;
   - *(S8)* códigos errados **seguidos** (não zeram com o tempo nem com novo login; zeram com o código certo ou o reset do MFA): a cada 10, bloqueio que dobra (15, 30, 60, 120 min); na 50ª, o MFA fica bloqueado (`auth.mfa_locked`, evento `auth.mfa_locked`) até o administrador redefini-lo (`reset-mfa`; o último administrador usa o `admin:recover`). A nova senha provisória libera a janela temporária, não o teto; o dispositivo confiável válido continua dispensando o código.
9. **Ordem dos passos do login** (a API devolve sempre o próximo pendente em `AuthStatusResponse.status`):
   1. senha conferida → se o usuário **já tem MFA** e o dispositivo não é confiável: `mfa_required`;
   2. se a senha é provisória: `password_change_required`;
   3. se algum papel exige MFA e ainda não há cadastro: `mfa_enrollment_required`;
   4. `authenticated`.

   O MFA vem antes da troca quando já está cadastrado: quem só conhece a senha provisória (inclusive quem a gerou) não consegue trocá-la no lugar do titular.
10. **Auditoria:**
    - eventos registrados: login (sucesso ou falha), **senha conferida com passo pendente** (`auth.password_verified`, revisão final S5 — a sessão aguardando o MFA também aparece em Meu perfil para o titular encerrar), bloqueio (só a primeira recusa de cada janela), MFA (cadastro, verificação, falha, bloqueio do MFA, código de recuperação, uso e revogação de dispositivo confiável), troca de senha, nova senha provisória pelo administrador, criação de usuário, mudança de e-mail, ativação e desativação, mudança de papel ou vínculo, cadastro e alteração de CNPJ ou unidade, troca de unidade ativa, configurações e acesso negado (403);
    - o identificador da requisição (`request_id`) é sempre gerado pela API (o do cliente é ignorado, e o web o descarta; S4);
    - cada evento grava o **nome da unidade** e um **rótulo de exibição do alvo** (já mascarado) no momento do evento, para a tela não depender de consultas que o auditor não pode fazer;
    - os registros **não podem ser alterados ou apagados** pela aplicação.

### 2.5 Primeiro acesso (bootstrap)

Não há endpoint público de cadastro. Um comando local (`pnpm --filter @sl/api admin:bootstrap`) cria:
- o tenant;
- o primeiro CNPJ e a primeira unidade (dados fictícios);
- o administrador da rede — nome padrão **Luis Thiago Leão Amorim**; o e-mail é digitado na execução e não fica no repositório —, com **senha provisória exibida uma única vez no terminal** (72 h) e MFA obrigatório no primeiro acesso.

O comando é idempotente: recusa rodar se já existir um tenant. Um comando local de recuperação (mesmo padrão) resolve lock-out do administrador.

## 3. Fase B — Arquitetura

### 3.1 Modelo de dados

Todas as tabelas de tenant têm `tenant_id`, RLS ativo e FKs compostas `(tenant_id, id)`.

| Tabela | Campos principais | Observações |
|---|---|---|
| `tenants` | id, name, slug, status, session_idle_minutes, session_max_hours, mfa_reauth_idle_hours | check `session_idle_minutes <= session_max_hours * 60` |
| `legal_entities` | tenant_id, id, cnpj (`char(14)`, `[0-9A-Z]{12}[0-9]{2}`), corporate_name, trade_name, status | único (tenant_id, cnpj) |
| `units` | tenant_id, id, legal_entity_id, name, code, city, uf, timezone, cnes, status | FK (tenant_id, legal_entity_id); único (tenant_id, code) |
| `users` | tenant_id, id, email (`citext`, único global), name, password_hash, status (`active`/`disabled`), must_change_password, temporary_password_expires_at, mfa_failed_attempts, mfa_locked_until, mfa_last_failed_at, password_changed_at | `failed_attempts`/`locked_until`/`last_failed_at`: legado sem uso desde a revisão final (contagem do MFA em `mfa_*`) |
| `login_attempts` | key_hash (HMAC do e-mail ou do e-mail + origem), failed_attempts, locked_until, last_failed_at, lock_refusals, user_id | **global, sem tenant e sem RLS**: falhas de senha no login por e-mail (só atraso) e por e-mail × origem (bloqueio), iguais para conta real e e-mail sem conta; `user_id` (sem FK) só para liberar os bloqueios da conta |
| `permissions` | code (PK), description, sensitive, network_only | catálogo global, semeado a partir de `PERMISSION_CATALOG` |
| `roles` | tenant_id, id, name, scope (`network`/`unit`), is_system, requires_mfa | único (tenant_id, nome normalizado NFC e sem diferenciar maiúsculas) |
| `role_permissions` | tenant_id, role_id, permission_code | PK (tenant_id, role_id, permission_code); trigger recusa permissão `network_only` em papel `unit` |
| `memberships` | tenant_id, id, user_id, role_id, unit_id (nulo = rede) | único (user, role, unit); check de coerência com o escopo do papel |
| `sessions` | id, tenant_id, user_id, token_hash (HMAC), active_unit_id, auth_step (passo pendente ou nulo), mfa_verified_at, password_verified_at, password_failed_attempts, created_at, last_seen_at, idle_expires_at, expires_at, revoked_at, ip, user_agent | o token em si nunca é gravado; sessão pré-autenticação tem validade curta |
| `trusted_devices` | tenant_id, id, user_id, token_hash (HMAC), created_at, last_used_at, expires_at (teto de 7 dias), revoked_at, user_agent | preso ao usuário; o token em si nunca é gravado |
| `mfa_totp` / `mfa_recovery_codes` | tenant_id, user_id, secret_ciphertext (AES-256-GCM), enrolling_session_id · code_hash, used_at | `enrolling_session_id`: sessão que iniciou o cadastro pendente (só ela confirma) |
| `audit_events` | tenant_id, id (UUIDv7), occurred_at, actor_user_id, actor_session_id, unit_id, unit_name, action, entity_type, entity_id, entity_label, outcome, ip, user_agent, request_id, changes (JSONB **mascarado**) | `sl_app` só tem INSERT/SELECT |
| `idempotency_keys` | tenant_id, key, user_id, method, path, request_hash, status_code, response, expires_at | resposta com senha provisória **não** é guardada (ver 3.4) |

### 3.2 Isolamento (RLS) e o problema do login

Toda consulta autenticada roda numa transação com `SET LOCAL app.tenant_id` e `app.user_id`. A política RLS é `tenant_id = current_setting('app.tenant_id')::uuid`.

O login e a validação de sessão acontecem **antes** de se conhecer o tenant (**ADR-0008**):
- **e-mail único global**;
- funções `SECURITY DEFINER` mínimas, auditadas e testadas, que ignoram o RLS **apenas** para:
  - (a) localizar o usuário pelo e-mail no login;
  - (b) localizar a sessão pelo hash do token (e, no mesmo padrão, o dispositivo confiável pelo hash).
- Devolvem só o necessário (ids, hash da senha e estado). Nenhum outro caminho ignora o RLS.

Alternativa descartada: identificar o tenant pelo subdomínio. Ela complica o desenvolvimento local e não traz ganho enquanto houver uma única rede. Pode ser revista no M15 (SaaS).

### 3.3 Organização no NestJS

```
apps/api/src/core/
  auth/        SessionGuard, CsrfGuard, PasswordHasher (argon2id), Totp (RFC 6238, node:crypto), cookies, dispositivo confiável
  tenancy/     TenantContext (AsyncLocalStorage) + cliente Prisma com escopo de tenant (SET LOCAL por transação)
  access/      @RequirePermission(code) + PermissionGuard + UnitScopeGuard (X-Unit-Id) + regras de contenção (3.6)
  audit/       AuditService + interceptor de eventos administrativos
  idempotency/ interceptor para POSTs críticos
  errors/      filtro global → application/problem+json (RFC 9457) com PROBLEM_CODES
  serialization/ StandardSchemaSerializerInterceptor global (respostas pelo esquema do contrato)
apps/api/src/modules/
  auth/          login, troca obrigatória de senha, MFA, logout
  me/            contexto da sessão, unidade ativa, senha, sessões, dispositivos confiáveis
  organization/  CNPJs e unidades
  identity/      usuários e vínculos
  access/        papéis e catálogo de permissões
  lookups/       opções para selects (papéis atribuíveis, usuários)
  audit/         consulta de eventos
```

Ordem dos guards: `SessionGuard` → `CsrfGuard` (métodos que alteram estado) → `PermissionGuard` → `UnitScopeGuard`.

### 3.4 Segurança aplicada

- Cookie de sessão `__Host-sl_session` e de dispositivo confiável `__Host-sl_mfa_trust`: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, sem `Domain`. Em desenvolvimento e testes, os nomes caem para `sl_session`/`sl_mfa_trust` (sem `Secure`), porque `__Host-` exige HTTPS. (Nome do cookie do dispositivo ajustado na C-02.) *(Revisão final, S9:)* `__Host-`/`Secure` também valem quando `APP_ORIGIN` é HTTPS; sem `NODE_ENV` a API só sobe com `APP_ORIGIN` HTTP de loopback (desenvolvimento local), origem HTTPS exige `NODE_ENV=production` e produção exige HTTPS fora de loopback; o OpenAPI nunca é exposto em produção nem com origem HTTPS.
- **CSRF:** `SameSite`, verificação de `Origin` contra `APP_ORIGIN` e cabeçalho obrigatório `X-SL-Requested-With: fetch` em POST/PUT/PATCH/DELETE (`auth.csrf_failed`).
- **Limites de taxa** próprios para login, MFA e troca obrigatória de senha (por IP — IPv6 pelo /64 — e por rota; verificação do MFA e troca de senha também por sessão), além do limite global (`auth.rate_limited`, com `Retry-After`). *(Revisão final, S1:)* saiu o limite por e-mail de qualquer IP — como o antigo bloqueio global, deixava qualquer um travar o login de alguém só com o e-mail; a força bruta distribuída fica com o bloqueio por e-mail × origem e o atraso da contagem por e-mail (2.4.6).
- **Erros do body-parser** (corpo grande demais, `Content-Encoding` ou charset não suportados) respondem 413/415 `validation_failed` com `detail`, sem virar 500 nem pilha no log (revisão final, S9).
- **Segredos no `.env`:** `SESSION_PEPPER` (HMAC dos tokens de sessão e de dispositivo confiável) e `DATA_ENCRYPTION_KEY` (segredos TOTP). Gerados pelo `pnpm setup`; em produção, ficam no cofre.
- **Serialização pelo contrato (impede vazamento):** toda rota declara o esquema de resposta de `@sl/contracts` e a API serializa a saída por ele, com o `StandardSchemaSerializerInterceptor` do `@nestjs/common` registrado globalmente e `@SerializeOptions({ schema })` em cada rota (além de `@ApiOkResponse({ standardSchema })` para o OpenAPI). Os esquemas são `z.object` comuns, que **descartam campos desconhecidos**: um `return { ...linhaDoBanco }` não expõe `password_hash`, `secret_ciphertext`, `failed_attempts` etc. Regras:
  - datas são convertidas para texto ISO antes de retornar (o esquema espera `string`);
  - saída que não valida vira 500 `internal_error`, sem corpo de detalhe, e é registrada em log (sem os dados);
  - `AuditEvent.changes` é um registro livre: a API mascara explicitamente (lista de campos permitidos por ação, `AUDIT_CHANGE_FIELDS` em `apps/api/src/core/audit/masking.ts`; campo fora da lista e chave sensível viram `[oculto]`, e-mails são mascarados também dentro de texto) antes de gravar;
  - logs sem query string (só o caminho da URL) e sem chaves sensíveis no primeiro nível;
  - teste automatizado: respostas e logs **nunca** incluem hash de senha, segredo TOTP, token, código de recuperação ou senha provisória (fora das duas respostas que a entregam).
- **Senha provisória e idempotência:** `POST /users` e `POST /users/:id/reset-password` aceitam `Idempotency-Key`, mas a tabela guarda só o status; uma repetição com a mesma chave responde `conflict.idempotency` em vez de reenviar a senha.
- **Parâmetros de rota** (`:id`) validados com `UuidSchema` (`@Param('id', { schema: UuidSchema })`). Registro de outro tenant ou de unidade sem acesso responde `resource.not_found` (404), não 403.
- **UUIDs na forma canônica** (revisão da M01-final): o pipe de validação converte para minúsculas todo campo declarado como UUID no esquema (rota, corpo, query), e o `X-Unit-Id` também; as regras comparam e gravam o id vindo do banco. Sem isso, `/users/<PRÓPRIO-ID-EM-MAIÚSCULAS>` contornava as regras 3.6.3 e 2.4.3 (o Postgres acha a linha em qualquer caixa, mas a regra compara texto).
- **Cursores das listas por nome** (revisão da M01-final): guardam a posição `(nome, id)` cifrada com AES-256-GCM (chave derivada do `DATA_ENCRYPTION_KEY` por HKDF) e presa à lista, ao tenant e ao usuário — o nome (dado pessoal) não vai em claro para a URL, o cursor não é forjável e renomear um item entre as páginas não faz a lista saltar registros.
- **Filtros de texto** (`q`, `entityId`) rejeitam caracteres de controle no contrato; o backend escapa `%` e `_` do ILIKE.

### 3.5 Integração com o frontend

- `apps/web/src/proxy.ts` (Claude) redireciona para `/login` quem não tem cookie de sessão nas rotas `(app)`. A validação **real** é sempre a da API; o proxy só melhora a experiência. *(Revisão da C-04a:)* cada página do grupo `(app)` chama `await requireSession()` (GET `/me`); o layout não protege as páginas, pois não roda de novo numa navegação no cliente. `GET /me` com 403 `access.forbidden` (sem unidade ativa acessível) leva a `/sem-acesso`. O IP do cliente chega à API pelo web (ADR-0005, itens 5 e 7).
- O `SessionProvider` passa a receber o `SessionContext` de `GET /api/v1/me`, buscado no servidor. Os mocks continuam valendo para os testes de componente.
- A troca de unidade chama `PUT /api/v1/me/active-unit` e revalida a página.
- O web trata erros pelo `Problem.code` (catálogo `PROBLEM_CODES`, mensagens pt-BR prontas). Só redireciona para o login em `auth.unauthenticated` e `auth.session_expired` *(22/12/2026: no navegador, `auth.unauthenticated` é antes conferido com o cookie atual, porque o pedido pode ter saído antes da troca do token; ADR-0005, item 6)*; `errors[].path` (com pontos, ex.: `memberships.0.unitId`) vai para o `setError` do formulário.
- Os formulários usam os mesmos esquemas da API (`zodResolver`); importar `@sl/contracts` configura as mensagens do Zod em português.
- Selects das telas de administração usam `/lookups/*` e `SessionContext.units` (seção 4.4); o shell pode avisar antes da expiração com `SessionContext.session.idleExpiresAt`.
- *(C-04b:)* as telas de administração chamam a API pela fachada `apps/web/src/features/admin/data.ts` (cliente do navegador): corpos e filtros validados pelo contrato antes da rede, `X-Unit-Id` com a unidade ativa da sessão que a tela recebeu, `Idempotency-Key` (UUID por envio) nos POSTs de criação e na nova senha provisória, e a senha provisória só na resposta exibida uma vez (nada em log, URL, armazenamento ou cache). A área é decidida pela sessão (sem a permissão, nada é buscado) e um 403 `access.forbidden` da API troca a página inteira por "sem acesso". E2E com a API real em `apps/web/e2e/admin-real.spec.ts`.

### 3.6 Regras de autorização no backend (com teste de isolamento)

Cada regra abaixo tem teste na suíte de isolamento (C-03), com acesso cruzado entre tenants, entre unidades e entre níveis de administrador. Recusa → 403 com o código indicado e evento `auth.access_denied`.

1. **Permissões só de rede:** uma permissão `networkOnly` só conta a partir de **vínculo de rede**. O `PermissionGuard` calcula as permissões efetivas na unidade ativa como (vínculos daquela unidade sem as `networkOnly`) ∪ (vínculos de rede). O mesmo cálculo alimenta `SessionContext.permissions`. Criar papel de unidade com permissão `networkOnly` é recusado no contrato; o `PATCH /roles/:id` repete a checagem com o escopo gravado (`access.network_only_permission`), e o banco tem a mesma trava.
2. **Concessão:** quem gerencia vínculos (`PUT /users/:id/memberships`, `POST /users`) só concede papéis cujas permissões estejam **contidas nas suas permissões efetivas naquela unidade** (para papel de rede: nas suas permissões de rede) — `access.cannot_grant_permission`. Papéis de rede só podem ser concedidos por quem tem `admin.users.manage` em vínculo de rede. Em `POST`/`PATCH /roles`, só entram permissões que o operador tem na rede e, para mudar as permissões de um papel existente (incluir **ou** retirar), ele precisa ter na rede **todas as permissões atuais do papel** *(revisão da M01-final, rodada 2: retirar também mexe no acesso de quem tem o papel; sem isso, quem gerencia papéis rebaixava o papel do administrador e contornava a regra 4)*.
3. **Próprios vínculos:** ninguém altera os próprios vínculos (`access.cannot_edit_own_memberships`). As ações de escrita em `/users/:id` (editar, nova senha provisória, reset de MFA, desativar/reativar) também não valem sobre a própria conta (`access.cannot_manage_target`); o próprio usuário usa as rotas `/me`.
4. **Contenção sobre o alvo:** só é possível editar, gerar nova senha provisória, resetar o MFA, desativar/reativar ou trocar vínculos de um usuário cujas **permissões efetivas sejam subconjunto das do operador** (unidade a unidade) e cujos **vínculos estejam todos em unidades que o operador gerencia** (onde ele tem `admin.users.manage`) — `access.cannot_manage_target`.
5. **Usuários de rede:** usuário com **qualquer** vínculo de rede só é gerido por quem tem `admin.users.manage` em vínculo de rede.
6. **Leitura:** quem só tem `admin.users.manage` de unidade lista e vê apenas usuários com vínculo nas unidades que gerencia; os demais respondem `resource.not_found`. (Decisão de 06/11/2026, após a suíte de isolamento: o usuário visível aparece **inteiro** — `GET /users/:id` e `GET /users/:id/memberships` mostram também os vínculos dele em unidades que o gerente não gerencia e os de rede, com papel e nome da unidade. É dado do mesmo tenant e é o que explica ao gerente por que as regras 4 e 5 o impedem de gerir aquela conta; `User.mfaRequired` já depende de todos os vínculos.)
7. **Último administrador:** regra 2.4.3 (`access.last_admin`).
8. **Unidade ativa:** `PUT /me/active-unit` e o cabeçalho `X-Unit-Id` só aceitam unidades ativas com vínculo (`access.unit_not_allowed`).

## 4. Fase C — Contratos de API (`@sl/contracts` 0.2.0)

Prefixo `/api/v1`. Erros em `application/problem+json` (`Problem`, com `code` do catálogo `PROBLEM_CODES`). Listas com paginação por cursor (`?cursor=&limit=` → `{ items, nextCursor }`). Convenções dos esquemas:
- transforms só em esquemas de **request**; respostas usam validações simples, para o OpenAPI de saída funcionar em todas;
- os padrões (`pattern`) publicados no OpenAPI de entrada descrevem o texto **aceito** (e-mail com `format`, códigos em minúsculas, CNPJ/CNES com máscara);
- esquemas de corpo e de resposta têm `.meta({ id })`; esquemas de **query** não têm (o `@nestjs/swagger` só expande parâmetros de objeto inline);
- texto livre rejeita caracteres de controle, invisíveis e de direção (bidi) e é normalizado em NFC; descrições aceitam várias linhas; campo opcional deixado em branco no formulário (`''`) vira `null`.

"Sessão pré-auth" = cookie emitido pelo login enquanto há passo pendente. "Rede" = a permissão precisa vir de vínculo de rede (`networkOnly`).

### 4.1 Autenticação (públicas ou pré-autenticação)

| Método | Rota | Acesso | Request | Response |
|---|---|---|---|---|
| POST | `/auth/login` | pública (limite por IP e por e-mail) | `LoginRequest` | `AuthStatusResponse` + cookie de sessão (completa ou pré-auth) |
| POST | `/auth/mfa/verify` | sessão pré-auth no passo `mfa_required` | `MfaVerifyRequest` (`code` **ou** `recoveryCode`, `rememberDevice` padrão `true`) | `AuthStatusResponse` (+ cookie de dispositivo confiável se `rememberDevice`) |
| POST | `/auth/password/change-required` | sessão pré-auth no passo `password_change_required` | `RequiredPasswordChangeRequest` | `AuthStatusResponse` |
| POST | `/auth/mfa/enroll` | sessão pré-auth no passo `mfa_enrollment_required` **ou** sessão completa sem MFA (ativar MFA opcional) | `MfaEnrollRequest` opcional (0.2.2: `currentPassword`, exigida fora do primeiro acesso — 2.4.8) | `MfaEnrollResponse` |
| POST | `/auth/mfa/enroll/confirm` | idem | `MfaEnrollConfirmRequest` (`code`, `rememberDevice`) | `MfaEnrollConfirmResponse` (`status` + 10 `recoveryCodes`) |
| POST | `/auth/logout` | qualquer sessão | — | 204 |

Em sessão pré-auth, as rotas autenticadas respondem 403 com o código do passo pendente (`auth.mfa_required`, `auth.password_change_required`, `auth.mfa_enrollment_required`); o web leva o usuário à tela do passo. Não há rotas de convite nem de recuperação por e-mail; a tela de login exibe `PASSWORD_HELP_MESSAGE`.

### 4.2 Sessão do usuário (autenticadas, sessão completa)

| Método | Rota | Request | Response |
|---|---|---|---|
| GET | `/me` | — | `SessionContext` |
| PUT | `/me/active-unit` | `ChangeActiveUnitRequest` | `SessionContext` |
| PUT | `/me/password` | `ChangePasswordRequest` | 204 (encerra as outras sessões e revoga os dispositivos confiáveis) |
| GET | `/me/sessions` | — | `SessionList` (0.2.2: inclui as sessões aguardando um passo do login, com `pendingStep`) |
| DELETE | `/me/sessions/:id` | — | 204 |
| DELETE | `/me/sessions` | — | 204 (encerra todas as outras e revoga os outros dispositivos confiáveis) |
| GET | `/me/trusted-devices` | — | `TrustedDeviceList` |
| DELETE | `/me/trusted-devices/:id` | — | 204 |
| DELETE | `/me/trusted-devices` | — | 204 (todos, inclusive o atual) |

`SessionContext` (0.2.0) acrescenta, sem quebrar o shell: `user.mfaEnrolled`, `user.mfaRequired`, `user.mustChangePassword`, `units[].code`, `units[].timezone` e `session.{ expiresAt, idleExpiresAt }`.

### 4.3 Administração

| Método | Rota | Permissão | Request | Response |
|---|---|---|---|---|
| GET | `/legal-entities` | `admin.units.manage` (rede) | query `LegalEntityListQuery` | `LegalEntityPage` |
| POST | `/legal-entities` | `admin.units.manage` (rede) | `CreateLegalEntityRequest` | 201 `LegalEntity` |
| GET | `/legal-entities/:id` | `admin.units.manage` (rede) | — | `LegalEntity` |
| PATCH | `/legal-entities/:id` | `admin.units.manage` (rede) | `UpdateLegalEntityRequest` | `LegalEntity` |
| POST | `/legal-entities/:id/deactivate` · `/reactivate` | `admin.units.manage` (rede) | — | `LegalEntity` |
| GET | `/units` | `admin.units.manage` (rede) | query `UnitListQuery` | `UnitPage` |
| POST | `/units` | `admin.units.manage` (rede) | `CreateUnitRequest` | 201 `Unit` |
| GET | `/units/:id` | `admin.units.manage` (rede) | — | `Unit` |
| PATCH | `/units/:id` | `admin.units.manage` (rede) | `UpdateUnitRequest` | `Unit` |
| POST | `/units/:id/deactivate` · `/reactivate` | `admin.units.manage` (rede) | — | `Unit` |
| GET | `/users` | `admin.users.manage` (3.6.6) | query `UserListQuery` | `UserPage` |
| POST | `/users` | `admin.users.manage` (3.6.2) | `CreateUserRequest` | 201 `CreateUserResponse` (senha provisória exibida uma vez) |
| GET | `/users/:id` | `admin.users.manage` (3.6.6) | — | `User` |
| PATCH | `/users/:id` | `admin.users.manage` (3.6.3–5) | `UpdateUserRequest` (nome e/ou e-mail; mudar o e-mail revoga sessões e dispositivos) | `User` |
| POST | `/users/:id/reset-password` | `admin.users.manage` (3.6.3–5) | — (sem corpo) | `TemporaryPassword` |
| POST | `/users/:id/reset-mfa` | `admin.users.manage` (3.6.3–5, 3.6.7) | — | `User` |
| POST | `/users/:id/deactivate` · `/reactivate` | `admin.users.manage` (3.6.3–5, 3.6.7) | — | `User` |
| GET | `/users/:id/memberships` | `admin.users.manage` (3.6.6) | — | `MembershipList` |
| PUT | `/users/:id/memberships` | `admin.users.manage` (3.6.2–5, 3.6.7) | `ReplaceMembershipsRequest` | `MembershipList` |
| GET | `/roles` | `admin.roles.manage` (rede) | — | `RoleList` |
| POST | `/roles` | `admin.roles.manage` (rede) | `CreateRoleRequest` | 201 `Role` |
| GET | `/roles/:id` | `admin.roles.manage` (rede) | — | `Role` |
| PATCH | `/roles/:id` | `admin.roles.manage` (rede) | `UpdateRoleRequest` | `Role` |
| DELETE | `/roles/:id` | `admin.roles.manage` (rede) | — | 204 (só personalizados e sem uso: `role.system_immutable`, `role.in_use`) |
| GET | `/permissions` | `admin.roles.manage` (rede) | — | `PermissionList` (com `sensitive` e `networkOnly`) |
| GET | `/audit-events` | `admin.audit.read` (rede) | query `AuditEventListQuery` (ator, ação, resultado, tipo/id da entidade, unidade, período ≤ 366 dias) | `AuditEventPage` |
| GET | `/settings/security` | `admin.settings.manage` (rede) | — | `SecuritySettings` |
| PATCH | `/settings/security` | `admin.settings.manage` (rede) | `UpdateSecuritySettingsRequest` (a API revalida o resultado mesclado) | `SecuritySettings` |

**Novos códigos de permissão:** `admin.roles.manage` e `admin.audit.read`. Os 16 códigos anteriores continuam válidos. O catálogo marca `networkOnly` (seção 2.3).

### 4.4 Opções para selects (lookups)

| Método | Rota | Permissão | Request | Response |
|---|---|---|---|---|
| GET | `/lookups/assignable-roles` | `admin.users.manage` | query `AssignableRolesQuery` (`unitId` opcional) | `RoleOptionList` (`{ id, name, scope }`) |
| GET | `/lookups/assignable-roles/by-unit` (0.2.1) | `admin.users.manage` | query `AssignableRolesByUnitQuery` (`unitIds`: até 50 ids e/ou `network`, por vírgula) | `AssignableRolesByUnit` (`{ unitId \| null, roles }` por entrada, na ordem) |
| GET | `/lookups/users` | `admin.users.manage` ou `admin.audit.read` | query `UserOptionsQuery` (`q`, `limit` ≤ 50; a busca por e-mail vale só entre quem o operador gerencia — revisão final, S3) | `UserOptionList` (`{ id, name }`) |

- `assignable-roles` com `unitId` devolve os papéis de unidade que o ator pode conceder naquela unidade; sem `unitId`, os papéis de rede que ele pode conceder (vazio se ele não tiver `admin.users.manage` de rede). A lista já vem filtrada pela regra 3.6.2.
- *(0.2.1)* `assignable-roles/by-unit` faz o mesmo para várias entradas numa chamada (`network` = sem `unitId`), com a mesma regra entrada a entrada; as telas de usuários usam só ele (uma chamada de papéis por carregamento).
- As unidades disponíveis para selects e filtros vêm do `SessionContext.units`. O nome da unidade de eventos antigos vem do próprio `AuditEvent.unitName`.

### 4.5 Códigos de erro

Catálogo completo, com status e mensagem pt-BR, em `packages/contracts/src/problems.ts` (`PROBLEM_CODES`). Resumo:

| Grupo | Códigos |
|---|---|
| Genéricos | `validation_failed` (400), `resource.not_found` (404), `conflict.idempotency` (409), `internal_error` (500) |
| Autenticação | `auth.invalid_credentials`, `auth.account_locked` (423, com horário de liberação), `auth.account_disabled`, `auth.session_expired`, `auth.unauthenticated`, `auth.mfa_invalid`, `auth.mfa_required`, `auth.mfa_enrollment_required`, `auth.mfa_already_enrolled`, `auth.password_change_required`, `auth.password_too_common`, `auth.password_reused`, `auth.current_password_invalid`, `auth.temporary_password_expired`, `auth.csrf_failed`, `auth.rate_limited` (429), `auth.password_confirmation_required` (403, 0.2.2), `auth.mfa_locked` (423, 0.2.2) |
| Autorização | `access.forbidden`, `access.unit_not_allowed`, `access.cannot_manage_target`, `access.cannot_edit_own_memberships`, `access.cannot_grant_permission`, `access.last_admin`, `access.network_only_permission` |
| Cadastros | `organization.cnpj_duplicate`, `organization.unit_code_duplicate`, `organization.legal_entity_inactive`, `identity.email_duplicate`, `role.name_duplicate`, `role.in_use`, `role.system_immutable` |

## 5. Decisões do proprietário (registro da aprovação em 06/11/2026)

| # | Pergunta | Resposta do proprietário |
|---|---|---|
| 1 | Papéis predefinidos e MFA | Aprovado. MFA obrigatório para administrador, gerente, financeiro e auditor, pedido de novo só depois de **mais de 4 h sem acesso** naquele dispositivo (dispositivo confiável). |
| 2 | Tempos de sessão | Aprovado: **30 minutos** de inatividade e **12 horas** no máximo. |
| 3 | E-mail para convite e redefinição de senha | **Não** *(redefinição de senha revista em 02/12/2026: sim, por e-mail, ADR-0035)*. Sem e-mail: o administrador cria o usuário no painel com senha provisória (72 h, troca obrigatória); quem esquece a senha procura o administrador. Mailpit e provedor de e-mail descartados. |
| 4 | Dados da rede para homologação | Dados **fictícios** até o envio dos cadastros reais. Administrador inicial: **Luis Thiago Leão Amorim**. |
| 5 | Novas dependências | `qrcode` aprovada (web). `nodemailer` aprovada, mas desnecessária sem e-mail — não será instalada. O TOTP é implementado com `node:crypto` e testado contra os vetores oficiais da RFC 6238. |

### 5.1 Decisões técnicas da C-03 (registradas nas pendências finais, 11/11/2026)

Decisões tomadas pelo Claude na implementação da C-03 que estavam só no código, nos testes e no changelog dos contratos. Nenhuma muda escopo; o proprietário pode revê-las na homologação.

| # | Decisão | Por quê | Onde |
|---|---|---|---|
| 1 | A **última unidade ativa** da rede não pode ser desativada (`POST /units/:id/deactivate` → `validation_failed` com `detail`). | Sem nenhuma unidade ativa, ninguém teria contexto de trabalho (`GET /me` → `access.forbidden` para todos, inclusive o administrador). | `units.service.ts`; `test/admin/organization.e2e.test.ts` |
| 2 | Quem edita papéis (`POST`/`PATCH /roles`) só **acrescenta** permissões que tem em **vínculo de rede** (`access.cannot_grant_permission` em `permissions`). Desde a rodada 2 da revisão final, para mudar as permissões de um papel (incluir ou retirar) precisa ter na rede **todas as permissões atuais** dele. | Sem isso, quem só gerencia papéis ampliaria o próprio papel (ou rebaixaria o do administrador). O papel vale para a rede toda, então a referência é a permissão de rede. | `roles.service.ts`; `test/admin/roles.e2e.test.ts`; suíte de isolamento |
| 3 | **Nova senha provisória** (`POST /users/:id/reset-password`) também **zera o bloqueio** por tentativas (`failed_attempts` e `locked_until`). | É o caminho do administrador para quem esqueceu a senha (não há e-mail): a conta bloqueada pelas tentativas erradas do próprio titular precisa voltar com a senha nova, sem esperar os 15 minutos. | `users.service.ts`; `test/admin/users.e2e.test.ts` |
| 4 | O papel **Financeiro** do sistema é de **rede** (financeiro central). Financeiro **por unidade** exige um **papel personalizado** de unidade com as mesmas permissões (`finance.*` não são só de rede). | Um papel tem um escopo só (`roles.scope`); a rede de demonstração e a operação descrita têm financeiro central. A seção 2.3 previa "rede ou unidade": as duas formas existem, uma como papel do sistema e outra como papel personalizado. | `system-roles.ts` |
| 5 | O filtro `unitId` de `GET /users` **inclui quem tem vínculo de rede** (vale em todas as unidades). | Quem tem vínculo de rede trabalha em qualquer unidade: a lista "quem atua na unidade X" ficaria incompleta sem essas pessoas. | `users.service.ts`; `test/admin/users.e2e.test.ts` |

### 5.2 Homologação (12/11/2026)

O proprietário homologou o M01 em 12/11/2026, depois da revisão independente final (contratos 0.2.2). As decisões levadas à homologação ficam **valendo como implementadas** e podem ser revistas a qualquer momento:

| # | Decisão | Como ficou |
|---|---|---|
| 1 | MFA obrigatório ligado às permissões dos papéis | O MFA é obrigatório para quem tiver qualquer permissão sensível (`SENSITIVE_PERMISSION_CODES`), em qualquer papel, inclusive personalizado. Nos papéis do sistema isso vale hoje para administrador, gerente, financeiro e auditor. Se as permissões sensíveis forem retiradas de um papel, o MFA de quem só tem esse papel deixa de ser obrigatório. |
| 2 | Gerente | Lê tudo da unidade, inclusive financeiro e fiscal; cria outros gerentes e redefine senha e MFA na própria unidade. |
| 3 | Bloqueio do login por local (regra 2.4.6) | 10 senhas erradas bloqueiam por 15 minutos só o local de origem (IP, ou dispositivo confiável). Sem limite por e-mail: ninguém tranca a conta de outra pessoa. Recepção, Caixa e Aplicador entram só com senha (MFA opcional). |
| 4 | Limite do MFA | Bloqueios de 15, 30, 60 e 120 minutos a cada 10 códigos errados seguidos; com 50, só o reset do MFA pelo administrador libera (último administrador: `admin:recover`). |
| 5 | Decisões técnicas da C-03 (seção 5.1) | Mantidas como estão. |
| 6 | Avisos de demonstração | O rodapé "Ambiente de demonstração" e os blocos "Disponível quando o módulo… for implantado" ficam até os módulos existirem. |
| 7 | Ambiente de homologação/produção | **Em aberto.** Definir antes de qualquer uso com dados reais (local, provedor e topologia do proxy, que define o `TRUST_PROXY`). |

## 6. Plano de execução (fases D–J)

| Tarefa | Responsável | Conteúdo | Depende de |
|---|---|---|---|
| C-01 | Claude | Migrações (tabelas da 3.1, `citext`, RLS, funções de login, privilégios da auditoria, travas de `network_only`), semente do catálogo de permissões e papéis, comandos de bootstrap e de recuperação | aprovação |
| C-02 | Claude | Núcleo de autenticação: sessões, argon2id, TOTP, dispositivo confiável, troca obrigatória de senha, CSRF, limites, auditoria, erros RFC 9457 com `PROBLEM_CODES`, serialização das respostas | C-01 |
| C-03 | Claude | APIs de organização, usuários, papéis, lookups e auditoria + regras da 3.6 + **suíte de isolamento** (todo endpoint testado com acesso cruzado) | C-02 |
| T-0002 | Codex | Telas de autenticação sobre os contratos, com mocks: login (com `PASSWORD_HELP_MESSAGE`), troca obrigatória da senha provisória, verificação de MFA (com "lembrar este dispositivo"), cadastro de MFA com QR e códigos de recuperação; Meu perfil (dados, troca de senha, ativar MFA opcional, sessões e dispositivos confiáveis) | contratos 0.2.0 |
| T-0003 | Codex | Administração: CNPJs, unidades, usuários (criação com senha provisória exibida uma vez, edição, nova senha provisória, reset de MFA, desativação) e vínculos (selects por `/lookups`), papéis (editor que respeita `networkOnly`), auditoria (filtros com `/lookups/users` e `SessionContext.units`), configurações de segurança | contratos 0.2.0 |
| C-04 | Claude | Integração web ↔ API: sessão real no shell, proteção de rotas no `proxy.ts`, E2E do fluxo completo (criação pelo administrador → primeiro acesso com troca de senha → cadastro de MFA → novo login com dispositivo confiável → troca de unidade → acesso negado) | C-03, T-0002, T-0003 |
| H | Proprietário | Homologação do M01 (✅ 12/11/2026) | C-04 |

T-0002 e T-0003 podem correr em paralelo com C-01 a C-03, sem conflito de arquivos: o Codex trabalha sobre os contratos e mocks, e o Claude sobre a API.

## 7. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Custo da transação por requisição (RLS com `SET LOCAL`) | Volume baixo nesta fase; medir na C-03 e otimizar (pool, consultas agrupadas) se preciso |
| Funções `SECURITY DEFINER` mal escritas furarem o isolamento | Assinatura mínima, `search_path` fixo, testes dedicados, revisão linha a linha |
| Lock-out do administrador | Regra 2.4.3 + comando de recuperação local |
| Escalada de privilégio entre administradores (gerente sobre conta mais privilegiada) | Regras da 3.6 com teste de isolamento; `networkOnly` no catálogo, no contrato e no banco |
| Senha provisória conhecida por quem a gerou | Validade de 72 h, troca obrigatória, nova senha ≠ provisória, MFA antes da troca quando já cadastrado, auditoria de quem gerou |
| Vazamento de campos internos nas respostas | Serialização pelo esquema de resposta (3.4) + teste automatizado |
| Next 17 tornar o Cache Components obrigatório (conflito com CSP por nonce) | Acompanhar; alternativa por hash/SRI (ADR-0005) |

**Custos do M01:** zero (dependências open source; sem provedor de e-mail).
