# SAÚDE LIVRE CRM — Diagnóstico Inicial (Missão 1)

- **Data:** 06/11/2026
- **Autor:** Claude Code (arquiteto principal / tech lead)
- **Status:** aguardando aprovação do proprietário
- **Escopo desta missão:** somente diagnóstico e proposta. Nada foi instalado, configurado ou implementado. Este é o único arquivo criado; na configuração inicial ele será movido para `.ai/reports/`.

---

## 1. Diagnóstico do ambiente

Verificado em 06/11/2026, somente com comandos de leitura.

| Item | Situação | Observação |
|---|---|---|
| Máquina | ✅ | macOS 26.7.3, Apple M4 Pro, 24 GB RAM, 249 GB livres |
| Git | ✅ | 2.54.0 (Apple Git-157) |
| Node.js / npm | ⚠️ | Node **26.5.0** (Homebrew) / npm 11.17.0. A linha 26 virou LTS "Lithium" em 28/10/2026 (26.13.0); a versão instalada é anterior a essa promoção. Recomendo atualizar para 26.13.x. |
| pnpm / corepack | ❌ | Ausentes (o corepack deixou de vir com o Node a partir da versão 25). |
| Docker | ⚠️ | Docker Desktop instalado (CLI 29.6.1, Compose v5.3.0), mas o **daemon está parado**. |
| PostgreSQL local | ✅ (compartilhado) | 17.11 via Homebrew, serviço ativo na porta **5432**, com os bancos `crm_gazeta`, `crm_gazeta_test` e `crm_juridico`. **Não serão tocados.** |
| GitHub CLI | ⚠️ | 2.97.0. Duas contas autenticadas: **gustavoleao1206-arch** (ativa, escopos `repo, read:org, gist`, **sem `workflow`**) e **luisthiagoleaoamorim84-png** (escopos incluem `workflow`). Sem o escopo `workflow` não é possível enviar arquivos `.github/workflows` (CI). |
| Codex Desktop | ✅ | `ChatGPT.app` (bundle `com.openai.codex`), versão 26.1021.31345. CLI embutida: **codex-cli 0.164.0-alpha.11.1** em `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex` (fora do PATH). Login presente. Modelo padrão do config: `gpt-5.6-sol` (esforço `low`); `gpt-6-astra` disponível. |
| Claude Desktop | ✅ | 4.23118.0. CLI `claude` fora do PATH (não é necessária). |
| Python | — | 3.9.6 do sistema; não é usado pelo projeto. |
| Pasta do projeto | ✅ | `CRM SAUDE LIVRE/` vazia e sem Git. |
| Portas ocupadas | — | 5432 (PostgreSQL Homebrew), 54321 (CleanMyMac). Portas 3100, 3333 e 5433 estão livres. |

**Versões estáveis no npm hoje:** Next.js 16.4.5 · NestJS 12.4.0 · Tailwind 4.3.4 · Prisma **7.10.1** (a tag `latest` aponta para 8.0.0-rc.30, um release candidate, que **não** será usado) · TypeScript 7.0.2 (compilador nativo; veja o risco na seção 3.4).

**Aproveitamento do CRM Gazeta:** a pasta vizinha usa Next 16, Prisma 7, Tailwind 4, Vitest e Playwright, com um protocolo Claude/Codex já testado. Reaproveito as lições, mas **nenhum código será copiado** e os projetos ficam totalmente isolados (repositório, banco e segredos separados).

---

## 2. Integração Claude ↔ Codex

### 2.1 Mecanismos avaliados (versões instaladas)

| Mecanismo | Disponível? | Avaliação |
|---|---|---|
| `codex exec` (CLI oficial, não interativa) | ✅ | Flags verificadas: `-C <dir>`, `-s read-only\|workspace-write`, `-m <modelo>`, `-c chave=valor`, `--json` (log de eventos), `-o <arquivo>` (última mensagem), `--output-schema`, `--worktree`. **Canal principal recomendado**: documentado, auditável e sem automação de interface. |
| `codex queue --thread <id> --message` | ✅ (experimental) | Enfileira uma mensagem numa sessão existente do app, que o proprietário acompanha visualmente. Canal opcional, a validar. |
| `codex review` | ✅ | Revisão não interativa. Opcional, como segunda opinião em diffs críticos. |
| Codex como servidor MCP | ❌ | Não existe `mcp-server` nesta versão; `codex mcp` só gerencia servidores externos. Descartado. |
| Claude como servidor MCP do Codex | — | Possível em tese, mas desnecessário e com mais superfície de ataque. Descartado. |
| Automação da interface do app (computer-use) | Tecnicamente sim | Foi usada no CRM Gazeta, mas é **frágil** e contraria a diretriz. Fica apenas como contingência, com autorização explícita. |
| Arquivos + Git + worktrees | ✅ | **Fonte da verdade**, qualquer que seja o canal de execução. |
| `AGENTS.md` / `CLAUDE.md` | ✅ nativos | O Codex lê os `AGENTS.md` em cascata, da raiz até o diretório de trabalho; o Claude lê o `CLAUDE.md`. |

Não existe comunicação automática entre os dois aplicativos. A integração proposta é **Claude chamando a CLI oficial do Codex**, com tudo registrado em arquivos e no Git.

### 2.2 Protocolo proposto

1. O Claude cria a tarefa `.ai/tasks/pending/T-NNNN-*.md` e o prompt `.ai/prompts/codex/T-NNNN.md`.
2. O Claude cria a worktree isolada: `git worktree add ../saude-livre-worktrees/codex-T-NNNN -b feature/codex-T-NNNN develop`.
3. A tarefa passa para `in-progress/`, com responsável, branch e lista de arquivos (funciona como trava).
4. Execução por um dos modos abaixo.
   - **Modo A (recomendado):** `scripts/codex-task.sh T-NNNN`, que executa:
     ```bash
     "$CODEX_BIN" exec \
       -C "$WORKTREE" -s workspace-write \
       -m gpt-6-astra -c model_reasoning_effort="high" \
       --json -o "$REPO/.ai/handoffs/T-NNNN-codex-final.md" \
       "$(cat "$REPO/.ai/prompts/codex/T-NNNN.md")" > "$LOGS/T-NNNN.jsonl"
     ```
     A sandbox `workspace-write` limita a escrita à worktree e bloqueia a rede. Na prática, o Codex **não consegue instalar dependências**, o que é desejável.
   - **Modo B (visual):** o proprietário cola o prompt no Codex Desktop (ou o Claude usa `codex queue`) e acompanha a execução no app.
5. O Codex grava o relatório em `.ai/handoffs/T-NNNN-codex.md` e faz commits **somente na sua branch**, sem push.
6. O Claude roda o **scope guard** (o diff da branch `feature/codex-*` só pode tocar a lista de arquivos permitidos), depois lint, tipos, testes, E2E, acessibilidade e revisão de segurança. O parecer vai para `.ai/reports/T-NNNN-review.md`.
7. Resultado: **aprovado** (merge em `develop`, tarefa em `completed/`) ou **correções** (novo prompt incremental, tarefa volta para `in-progress/`).

**Regra de concorrência:** o Codex nunca trabalha na árvore principal, e o Claude não edita `apps/web` enquanto uma tarefa do Codex estiver em `in-progress/`.

**A validar no piloto (T-0001):**
- se as sessões de `exec` aparecem no app;
- como o `exec` trata comandos que pedem aprovação (o esperado é negar);
- estabilidade das flags, já que a CLI é alpha. O script confere `codex --version` antes de rodar.

---

## 3. Arquitetura proposta

### 3.1 Decisão

Um **monólito modular** num monorepo **pnpm workspaces**, com dois aplicativos e pacotes compartilhados:

- `apps/web`: **Next.js 16 + React 19 + Tailwind 4 + shadcn/ui** (responsabilidade do Codex).
- `apps/api`: **NestJS 12, REST, OpenAPI 3.1, Prisma 7** (responsabilidade do Claude).
- `packages/contracts`: esquemas **Zod** e tipos TypeScript, que geram o OpenAPI e o cliente tipado do frontend (responsabilidade do Claude; o Codex só lê).
- **PostgreSQL 18** via Docker Compose, com **Row-Level Security**.

**Por que separar o NestJS em vez de usar o Next.js full-stack (como no CRM Gazeta):**
1. Cria uma fronteira física de arquivos entre os agentes, verificável pelo scope guard.
2. O domínio é transacional (estoque, caixa, financeiro, reservas) e se beneficia de módulos, injeção de dependência, guards e interceptors.
3. O contrato OpenAPI é versionado.
4. A mesma API servirá integrações futuras (WhatsApp, NFS-e, app móvel, RNDS).

O custo é ter dois processos, compensado com um proxy de mesma origem: o Next reescreve `/api/*` para o Nest, os cookies continuam first-party e não é preciso CORS.

### 3.2 Stack

| Camada | Escolha | Observação |
|---|---|---|
| Runtime | Node 26 LTS (fixado com `.nvmrc` e `engines`) | |
| Pacotes | pnpm (workspaces) | Bloqueia scripts de instalação por padrão (allowlist `onlyBuiltDependencies`) e permite atraso mínimo para versões novas, o que protege a cadeia de suprimentos. |
| Frontend | Next.js 16.4, React 19, Tailwind 4.3, shadcn/ui, lucide, TanStack Table, TanStack Query, React Hook Form + Zod, Recharts (via chart do shadcn), next-themes, date-fns pt-BR, sonner | Fontes via `next/font` (embutidas no build, sem CDN em execução). |
| Backend | NestJS 12.4, pino (com redação de dados pessoais), helmet, throttler, argon2id | |
| Contratos | Zod em `packages/contracts`, gerando OpenAPI e o cliente `openapi-fetch` | A integração Zod→OpenAPI no Nest será validada no setup (ADR-0003). |
| ORM | Prisma 7.10.x (estável) com adapter `pg` | Operações críticas de estoque usam SQL tipado com `FOR UPDATE`. |
| Banco | PostgreSQL 18 (Docker, porta 5433) | `uuidv7()` nativo e RLS. Isolado do PostgreSQL 17 do Homebrew. |
| Testes | Vitest, Testing Library, Playwright, @axe-core/playwright, testes de API com banco de teste dedicado | |
| Qualidade | ESLint 9 (flat), regras de fronteira entre módulos, Prettier, gitleaks, `pnpm audit` | |
| CI | GitHub Actions (ubuntu) | lint, tipos, testes, scope guard e varredura de segredos. |

### 3.3 Organização do backend

Cada módulo de negócio fica em `apps/api/src/modules/<modulo>/` com as camadas `domain/` (regras puras), `application/` (casos de uso e transações), `infrastructure/` (Prisma, integrações) e `http/` (controllers e DTOs vindos dos contratos). Um módulo só importa outro pela sua API pública (`index.ts`), regra verificada no lint. Recursos transversais ficam em `apps/api/src/core/`: auth, tenancy, audit, idempotency, errors e config.

### 3.4 Riscos técnicos a validar no setup

- **TypeScript 7 e decorators do NestJS:** confirmar o suporte a `experimentalDecorators` e `emitDecoratorMetadata`. Se não houver, fixar a última versão 5.x/6.x compatível (ADR).
- **Prisma com RLS:** confirmar `set_config('app.tenant_id', …, true)` dentro de transações interativas com o adapter `pg`.
- **CLI do Codex em versão alpha:** flags podem mudar com atualizações do app.

---

## 4. Estrutura de pastas

```
saude-livre-crm/
├─ AGENTS.md                  # regras do Codex (escopo frontend)
├─ CLAUDE.md                  # regras de gestão do projeto
├─ ARCHITECTURE.md
├─ ROADMAP.md
├─ DEVELOPMENT_STATUS.md
├─ README.md                  # instalação em qualquer computador
├─ .env.example               # sem valores reais
├─ .nvmrc  .gitignore  .gitleaks.toml
├─ package.json  pnpm-workspace.yaml  pnpm-lock.yaml
├─ .ai/
│  ├─ architecture/           # diagramas e notas de domínio
│  ├─ decisions/              # ADR-0001-*.md …
│  ├─ contracts/              # changelog de contratos e versões do OpenAPI
│  ├─ prompts/codex/          # T-NNNN.md (prompts autossuficientes)
│  ├─ tasks/{pending,in-progress,review,completed}/
│  ├─ handoffs/               # relatórios do Codex
│  └─ reports/                # revisões do Claude, diagnósticos, auditorias
├─ apps/
│  ├─ web/                    # Next.js — Codex
│  │  ├─ AGENTS.md            # regras específicas do frontend
│  │  ├─ src/app/(auth)/  src/app/(app)/  src/app/dev/
│  │  ├─ src/components/{ui,ds,shell}/
│  │  ├─ src/features/<modulo>/
│  │  ├─ src/config/  src/hooks/  src/mocks/
│  │  ├─ src/lib/api/         # cliente gerado — SOMENTE Claude
│  │  ├─ src/proxy.ts         # (Next 16) headers/CSP — SOMENTE Claude
│  │  └─ tests/  e2e/
│  └─ api/                    # NestJS — Claude
│     ├─ AGENTS.md            # "Codex: proibido editar"
│     ├─ prisma/{schema.prisma,migrations/,seed/}
│     ├─ src/core/{auth,tenancy,audit,idempotency,config}/
│     ├─ src/modules/<modulo>/{domain,application,infrastructure,http}/
│     └─ test/{integration,isolation}/
├─ packages/
│  ├─ contracts/              # Zod + tipos + openapi.json — Claude
│  └─ config/                 # tsconfig/eslint compartilhados — Claude
├─ infra/
│  └─ docker/compose.dev.yml  # postgres 18 (5433); mailpit depois
├─ scripts/
│  ├─ setup.sh  dev.sh  check.sh
│  ├─ codex-task.sh           # executa tarefa do Codex (Modo A)
│  ├─ scope-guard.mjs         # bloqueia arquivos fora do escopo
│  └─ db-backup.sh  db-restore.sh
└─ .github/
   ├─ workflows/ci.yml
   └─ CODEOWNERS
```

As worktrees do Codex ficam **fora** do repositório, em `../saude-livre-worktrees/`.

**Portas de desenvolvimento:** web 3100, api 3333, PostgreSQL 5433.

---

## 5. Estratégia de banco de dados

**Multiempresa (isolamento em três camadas).** Banco e schema compartilhados, com `tenant_id` em toda tabela de tenant.
- **Camada 1:** o tenant vem sempre da sessão no servidor, nunca do cliente.
- **Camada 2:** guards do NestJS conferem a permissão e o vínculo com a unidade.
- **Camada 3:** **RLS do PostgreSQL** com `SET LOCAL app.tenant_id` em cada transação.

O papel de aplicação (`sl_app`) **não é dono das tabelas e não tem `BYPASSRLS`**. As migrações rodam com `sl_owner`, e relatórios usam `sl_readonly`.

**Hierarquia:** `Tenant → LegalEntity (CNPJ) → Unit (clínica)`. Estoque, caixa e financeiro levam `unit_id`. O acesso é dado por `UserUnitMembership (user, unit, role)`, mais papéis de nível tenant para gestão consolidada. As permissões são códigos (`stock.lot.receive`, `sales.create` …) agrupados em papéis por tenant.

**Estoque (livro-razão imutável):**
- `StockMovement` só aceita inclusão: ENTRY, RESERVE, RELEASE, CONSUME, LOSS, BLOCK, UNBLOCK, TRANSFER_OUT, TRANSFER_IN, ADJUST.
- `StockBalance (unit, lot)` guarda `on_hand`, `reserved` e `blocked`, com `CHECK (on_hand >= 0 AND reserved >= 0 AND blocked >= 0 AND reserved + blocked <= on_hand)`. O disponível é `on_hand − reserved − blocked`.
- As linhas de saldo são travadas com `SELECT … FOR UPDATE`, sempre em ordem determinística para evitar deadlock.
- **FEFO:** escolhe o lote não vencido, não bloqueado e com saldo, com a validade mais próxima. Para reservas futuras, o lote precisa estar válido **na data agendada**.
- Lote vencido ou bloqueado nunca pode ser consumido (regra no domínio e constraint ou trigger no banco).

**Vendas, pacotes e aplicações (eventos distintos):** `Sale` (unidade de venda), `Payment` (unidade de recebimento), `DoseEntitlement` (direito a dose, uma linha por dose contratada), `Appointment` (unidade agendada), `Reservation` (lote e unidade executora) e `Application` (registro clínico: unidade executora, lote, profissional, data e hora).
- Estados da dose: `PENDENTE → AGENDADA → RESERVADA → APLICADA | CANCELADA | EXPIRADA`.
- A venda antecipada cria direitos, **sem baixa de estoque**. A baixa acontece só no CONSUME, na unidade executora.
- Venda na unidade A e aplicação na B: uma única venda, com o consumo registrado em B. O financeiro distingue venda, recebimento e aplicação, e o **repasse entre unidades** é uma regra de negócio pendente.

**Convenções:**
- IDs em UUIDv7; `timestamptz` em UTC, com fuso por unidade.
- Valores em `numeric(14,2)` com Decimal, nunca float.
- `version` para lock otimista.
- Exclusão lógica em cadastros. Razão, financeiro e clínico **nunca** são apagados: correções são feitas por estorno.

**Idempotência:** o header `Idempotency-Key` é obrigatório nos POSTs de venda, pagamento, aplicação e movimento de estoque. A tabela `idempotency_keys` guarda o hash da requisição e a resposta.

**Migrações:**
- `prisma migrate` com revisão de SQL e padrão expand/contract.
- `migrate reset` só no banco de teste dedicado (`sl_test`).
- Dados de desenvolvimento **apenas sintéticos** (seed pt-BR).

**Backup em desenvolvimento:** `scripts/db-backup.sh` faz `pg_dump -Fc` para `~/Backups/saude-livre/`, fora do Git, e o restore está documentado. O volume do Docker é nomeado. Produção terá estratégia própria (pgBackRest ou WAL-G, criptografado e com restauração testada) numa fase futura.

---

## 6. Política de segurança

**Autenticação**
- Senhas com argon2id e política baseada no NIST 800-63B (comprimento mínimo e bloqueio de senhas comuns).
- **Sessão opaca** no servidor: token aleatório de 256 bits, guardado só como hash, em cookie `__Host-sl_session` com `Secure`, `HttpOnly`, `SameSite=Lax` e `Path=/`.
- Expiração por inatividade e expiração absoluta. A sessão é renovada no login e quando os privilégios mudam, e é possível encerrar todas as sessões.
- **MFA TOTP obrigatório** para administrador e financeiro; WebAuthn numa fase futura.
- Limite de tentativas e atraso progressivo no login. Tokens de redefinição de senha são de uso único e têm validade curta.
- Nada de JWT em `localStorage`.

**Autorização**
- RBAC por tenant e unidade, verificado **no backend** em toda requisição.
- A unidade ativa (`X-Unit-Id`) é validada contra os vínculos do usuário.
- Verificação por objeto contra IDOR.
- O frontend só oculta elementos por UX; isso **não** é tratado como controle de segurança.

**Proteção web**
- CSRF: `SameSite`, verificação de `Origin` nas requisições que alteram estado e um header customizado obrigatório.
- CSP com nonce, HSTS, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy` e `Permissions-Policy`, configurados no `proxy.ts` e no Nest.

**Dados sensíveis (LGPD art. 11, dados de saúde)**
- Dados clínicos ficam separados dos cadastrais: aplicações e anamnese exigem permissões clínicas, e o módulo comercial **não** as enxerga.
- CPF criptografado em nível de aplicação (AES-256-GCM) com índice cego HMAC para busca e unicidade (ADR).
- Mascaramento na interface (`***.456.789-**`).
- Logs sem dados pessoais (redação no pino).
- Registro de **quem consultou** cada prontuário.

**Auditoria**
- `audit_log` só aceita inclusão: o papel `sl_app` tem apenas INSERT e SELECT.
- Cada registro guarda ator, tenant, unidade, ação, entidade, diff com campos sensíveis mascarados, IP, user-agent e request_id.

**Consistência**
- Transações atômicas, locks de linha nos saldos, constraints no banco como última barreira, idempotência e lock otimista.

**Segredos**
- `.env` local fora do Git e `.env.example` sem valores.
- gitleaks no pre-commit e no CI.
- Em produção, o cofre do provedor de hospedagem. Nunca segredos em prompts do Codex.

**Cadeia de suprimentos**
- Lockfile versionado, allowlist de scripts de build do pnpm, atraso mínimo para versões recém-publicadas e `pnpm audit` no CI.
- Novas dependências só com aprovação do Claude, e dependências estruturais só com aprovação do proprietário.

**Testes de segurança obrigatórios**
- Suíte de **isolamento entre tenants e unidades**: todo endpoint é testado com acesso cruzado e deve responder 404 ou 403.
- Testes de permissão por papel e testes de concorrência no estoque (reservas simultâneas não podem gerar saldo negativo).

**Conformidade (validar com assessoria):**
- LGPD: RIPD antes da produção, encarregado (DPO), registro de consentimento de marketing separado e com histórico, fluxo de direitos do titular, política de retenção e plano de incidentes (Resolução CD/ANPD nº 15/2024).
- Normas sanitárias de serviços de vacinação (ANVISA, RDC 197/2017) e eventual envio de dados à RNDS/SI-PNI.
- Regras de publicidade em saúde dos conselhos profissionais.

---

## 7. Governança entre agentes

| | Claude Code | Codex Desktop |
|---|---|---|
| Escopo | Arquitetura, banco, API, autenticação, autorização, segurança, LGPD, regras de negócio, contratos, infraestrutura, CI, Git e documentação | Design system, layout, componentes, telas, gráficos, responsividade, acessibilidade, microinterações e testes de interface |
| Pode editar | Todo o repositório, exceto `apps/web` enquanto houver tarefa do Codex em andamento | Somente a lista de arquivos permitidos de cada prompt (em geral `apps/web/src/{app,components,features,hooks,mocks,config}` e os testes do web) |
| Proibido | — | Arquivos de `apps/api/**` e `packages/**`, `prisma`, `infra`, `.github`, `scripts`, todo `package.json`, o lockfile, `tsconfig`, `next.config.ts`, `proxy.ts`, `.env*`, o cliente gerado em `src/lib/api/` e os documentos de governança |
| Branch | `feature/claude-*` | `feature/codex-*` (em worktree própria) |
| Integra | Sim, após revisão | Não (sem push nem merge) |

**Branches**
- `main` é a versão estável, que recebe merge de `develop` após homologação.
- `develop` é a branch de integração.
- O fluxo é sempre via branches de feature. Sem push forçado e sem apagar branches compartilhadas.

**Controles automáticos**
- `scope-guard.mjs` roda no pre-push e no CI.
- `CODEOWNERS`.
- Checklist de revisão do Claude: contrato, segurança, permissões, LGPD, acessibilidade e responsividade.

**Limitação:** no GitHub Free, a proteção de branch **não é aplicada** em repositórios privados. Ela fica garantida pelos hooks e pelo CI, a menos que o proprietário assine GitHub Pro ou Team.

**Documentos**
- `CLAUDE.md`: gestão, fluxo de tarefas, critérios de qualidade e regras de segurança.
- `AGENTS.md` (raiz e por app): escopo do Codex, arquivos proibidos, como ler o prompt e formato do relatório.
- `ARCHITECTURE.md`: o desenho completo.
- `ROADMAP.md`: módulos e marcos.
- `DEVELOPMENT_STATUS.md`: o que está pronto, em andamento e bloqueado.

Os cinco documentos serão mantidos consistentes pelo Claude.

**Definição de pronto:** os 10 critérios da seção 17 do briefing. Nenhum teste é declarado aprovado sem a saída do comando.

---

## 8. Roadmap modular

Cada módulo passa pelas fases A a J e **só começa com aprovação do proprietário**.

| Ordem | Entrega | Módulos | Observação |
|---|---|---|---|
| 0 | **Fundação** | — | Repositório, monorepo, CI, Docker, protocolo `.ai`, design system e App Shell (T-0001), esqueleto da API |
| 1 | Núcleo | 01 Núcleo administrativo (+ base de 10 Multiunidade) | Tenants, CNPJs, unidades, usuários, papéis e permissões, login com MFA, sessões, auditoria, seletor de unidade |
| 2 | Pessoas | 02 Pacientes e clientes | Responsável legal (menores), deduplicação por CPF, consentimentos |
| 3 | Suprimentos | 03 Fornecedores e compras + 04 Estoque de vacinas | Pedido → NF → recebimento → lotes e validade → saldo; perdas, bloqueios, FEFO |
| 4 | Comercial | 05 Vendas e caixa + 06 Financeiro (base) | Fluxos A e B, pagamentos, caixa por unidade, contas a receber e a pagar |
| 5 | Clínico | 07 Agendamentos + 08 Registro de aplicações | Reserva, consumo FEFO, registro clínico |
| 6 | Pacotes | 09 Pacotes de vacinação | Direitos por dose, agendamento parcial, cancelamentos |
| 7 | Rede | 10 Gestão multiunidade (avançado) | Transferências, aplicação em outra unidade, repasses, consolidação |
| 8 | Gestão | 12 Dashboard e relatórios | |
| ★ | **Marco de substituição do ERP** | Migração | Inventário do SuaERPWeb em paralelo desde a etapa 2; virada por unidade após as etapas 1 a 6 homologadas |
| 9 | Relacionamento | 11 CRM comercial | Leads, funil, campanhas (com LGPD e regras de publicidade) |
| 10 | Fiscal | 13 Fiscal e contábil | NFS-e e integração contábil (com o contador) |
| 11 | Inteligência | 14 Automações e IA | |
| 12 | Plataforma | 15 Administração SaaS | |

**Migração do SuaERPWeb.** Não presumo acesso interno ao sistema do fornecedor. A sequência é:
1. Inventário de funcionalidades e telas com o proprietário.
2. Pedido formal ao fornecedor das exportações (CSV/XLSX) e confirmação contratual da portabilidade.
3. Mapa de correspondência de campos.
4. Scripts de importação para staging com validação.
5. Execuções de teste com dados anonimizados.
6. Reconciliação de saldos, como estoque por lote e direitos de pacote.
7. Operação paralela.
8. Virada por unidade.
9. Rollback: manter o ERP antigo em modo leitura durante a janela acordada.

---

## 9. Plano de implementação — Configuração inicial (Fase 0)

Executado **somente após a autorização**.

1. Criar o repositório Git local em `CRM SAUDE LIVRE/` (ou renomear a pasta para `saude-livre-crm`; veja as decisões), com `main` e `develop`.
2. Escrever os documentos de governança (CLAUDE.md, AGENTS.md, ARCHITECTURE.md, ROADMAP.md, DEVELOPMENT_STATUS.md, README.md, .env.example), a estrutura `.ai/` e os ADRs 0001 a 0006 (monólito modular, monorepo pnpm, contratos Zod/OpenAPI, multi-tenant com RLS, sessões opacas, protocolo Claude/Codex).
3. Montar o monorepo com pnpm, `packages/config` e `packages/contracts`, incluindo o tipo `SessionContext` exigido pela T-0001.
4. Criar `infra/docker/compose.dev.yml` com PostgreSQL 18 na porta 5433, os papéis `sl_owner`, `sl_app` e `sl_readonly` e o banco de teste.
5. Criar o esqueleto `apps/api` (NestJS com `/health`, Prisma configurado, logger, helmet e config validada), **sem modelos de domínio**, que pertencem ao Módulo 01.
6. Criar o esqueleto `apps/web` (Next 16, Tailwind 4, shadcn/ui com os primitivos gerados, dependências aprovadas, proxy de `/api`, headers de segurança e Vitest/Playwright configurados).
7. Criar os scripts `setup.sh`, `dev.sh`, `check.sh`, `codex-task.sh`, `scope-guard.mjs` e `db-backup.sh`, além dos hooks (gitleaks e scope guard).
8. Configurar o CI no GitHub Actions.
9. Criar o repositório privado no GitHub, com a conta escolhida, e enviar `main` e `develop`.
10. Registrar a T-0001, criar a worktree e executar o **piloto do Codex**, com autorização específica. Em seguida, revisar e apresentar o resultado.

---

## 10. Primeiro prompt para o Codex — T-0001

> O arquivo final ficará em `.ai/prompts/codex/T-0001-app-shell.md`. Os caminhos e as dependências pressupõem a Fase 0 concluída.

```markdown
# T-0001 — Design System base e App Shell do SAÚDE LIVRE CRM

## 0. Leitura obrigatória antes de começar
1. AGENTS.md (raiz) e apps/web/AGENTS.md — regras e limites do seu escopo.
2. packages/contracts/src/session.ts — tipos (SOMENTE LEITURA).
3. Documentação do Next.js 16 em node_modules/next/dist/docs (APIs mudaram; ex.: middleware agora é proxy).
4. Este prompt inteiro. Em caso de conflito, AGENTS.md prevalece.

## 1. Identificação
- Tarefa: T-0001
- Worktree: ../saude-livre-worktrees/codex-T-0001 (já criada)
- Branch: feature/codex-T-0001-app-shell (base: develop)
- Responsável: Codex (frontend) · Revisor: Claude Code
- Modelo esperado: gpt-6-astra, esforço alto

## 2. Objetivo
Construir o Design System base (tokens claro/escuro + componentes reutilizáveis)
e o layout administrativo (App Shell) do SAÚDE LIVRE CRM, com:
(a) um Dashboard de demonstração em /dashboard e
(b) uma vitrine de componentes em /dev/design-system,
usando EXCLUSIVAMENTE dados mockados e tipados. Não há backend nesta tarefa.

## 3. Contexto do produto
Sistema de gestão para uma rede de clínicas de vacinação com várias unidades
(filiais) e mais de uma pessoa jurídica. Perfis: recepção, caixa, aplicador
(enfermagem), gerente de unidade, financeiro e administrador.
Uso: desktop na recepção/caixa, tablet na sala de aplicação, celular para gestores.
Idioma: pt-BR em 100% da interface. Moeda BRL. Datas dd/mm/aaaa.
Referências de EXPERIÊNCIA (não de visual): ERPs modernos, dashboards SaaS
profissionais, sistemas de gestão clínica. Não copie interfaces protegidas.

## 4. Telas e componentes

### 4.1 App Shell — apps/web/src/components/shell/
- Sidebar recolhível: expandida 264px, recolhida 72px (somente ícones + tooltip).
  Estado persistido em cookie `sl_sidebar` (evita flash no SSR).
  Navegação definida em apps/web/src/config/navigation.ts, grupos:
  Visão geral (Dashboard) · Atendimento (Pacientes, Agendamentos, Aplicações) ·
  Comercial (Vendas e caixa, Pacotes, CRM) · Suprimentos (Estoque de vacinas,
  Compras, Fornecedores) · Gestão (Financeiro, Relatórios, Fiscal) ·
  Administração (Unidades, Usuários e permissões, Configurações).
  Tipo do item: { id, label, href, icon, permission?: PermissionCode,
  status: 'available' | 'soon', badge?: number }.
  Itens 'soon' aparecem desabilitados com selo "Em breve".
  Itens cuja permission não está em session.permissions não são renderizados.
- Abaixo de 1024px: a sidebar vira drawer (Sheet) com botão de menu, foco preso
  e devolvido ao gatilho ao fechar.
- Topbar:
  - Seletor de unidade: combobox com busca, unidades agrupadas por
    legalEntityName, exibindo nome + cidade/UF; a troca passa por um
    ActiveUnitProvider (nesta tarefa: atualiza o estado do mock e exibe
    o toast "Unidade alterada para {nome}").
  - Pesquisa global: campo que abre uma Command Palette (Ctrl/⌘+K) com os grupos
    Navegação, Ações rápidas (Nova venda, Novo agendamento, Novo paciente →
    rotas placeholder) e Pacientes (mock: nome + CPF MASCARADO ***.456.789-**;
    nunca exiba o CPF completo).
  - Notificações: sino com contador, popover com NotificationItem[], ação
    "Marcar todas como lidas" (mock) e estado vazio.
  - Tema: claro / escuro / sistema (next-themes), sem flash na carga.
  - Menu do usuário: nome, e-mail, papel na unidade ativa, "Meu perfil", "Sair"
    (Sair apenas navega para /login placeholder — NÃO implemente autenticação).
- PageHeader (título, descrição, ações) e Breadcrumbs.

### 4.2 Dashboard demo — apps/web/src/app/(app)/dashboard
- 4 KpiCards: Vendas do dia (BRL), Aplicações do dia, Agendamentos de hoje,
  Lotes vencendo em 30 dias — com variação % e sparkline opcional.
- Gráfico de área: vendas dos últimos 30 dias.
- Gráfico de barras: aplicações por vacina (top 8).
- DataTable "Próximos agendamentos".
- Card "Alertas de estoque" (vacina, lote, validade, disponível) com StatusBadge.
- Dados em apps/web/src/mocks/dashboard.ts (tipados, fictícios).
- Estados via query string (somente dev): ?state=loading (skeletons),
  ?state=empty (EmptyState), ?state=error (ErrorState com "Tentar novamente").

### 4.3 Vitrine — apps/web/src/app/dev/design-system
Retorne notFound() quando NODE_ENV === 'production'.
Exiba todos os componentes abaixo, em todas as variantes e nos dois temas:
- Primitivos (src/components/ui, já gerados pelo shadcn — customize):
  Button (primary, secondary, outline, ghost, destructive, link; sm/md/lg/icon;
  loading), Input, Textarea, Select, Combobox, Checkbox, RadioGroup, Switch,
  DatePicker pt-BR, Label, Card, Badge, Avatar, Tooltip, Dialog, Sheet, Popover,
  DropdownMenu, Tabs, Toast (sonner), Alert, Skeleton, Calendar (mês).
- Compostos (src/components/ds):
  FormField (label + ajuda + erro, integrado ao React Hook Form),
  StatusBadge (tons success/warning/danger/info/neutral + rótulos de domínio:
  Disponível, Reservado, Bloqueado, Vencido, Agendado, Aplicado, Cancelado,
  Pendente), EmptyState, ErrorState, KpiCard, ChartCard, PageHeader,
  Pagination, DataTable (TanStack Table: ordenação, busca, filtro por coluna,
  paginação, seleção de linhas, visibilidade de colunas, densidade
  confortável/compacta, toolbar de ações, estados de carregamento e vazio).
- Formulário demonstrativo "Cadastro de paciente (demo)" em src/features/demo:
  nome, data de nascimento, CPF (máscara + dígitos verificadores), telefone
  (máscara), e-mail e responsável legal (exibido se menor de 18 anos).
  Validação Zod local e apenas demonstrativa; o envio só exibe um toast.

## 5. Identidade visual
Tokens no Tailwind v4 (@theme) em apps/web/src/app/globals.css:
- Primária navy #1E2D5A · Acento dourado #C4962A · Branco #FFFFFF ·
  Fundo claro #F5F7FA. Gere escalas 50–950 de navy e dourado, neutros e tons
  semânticos (success, warning, danger, info) para os dois temas.
- CONTRASTE (obrigatório):
  navy sobre branco ≈ 13:1 (ok) · navy sobre dourado ≈ 4,9:1 (ok) ·
  dourado sobre branco ≈ 2,7:1 → PROIBIDO para texto; o dourado é acento
  (indicadores, bordas, ícones, destaques com texto navy).
  Botão primário: fundo navy, texto branco.
- Tema escuro: superfícies derivadas do navy, acento dourado preservado e
  todos os pares texto/fundo ≥ 4,5:1 (texto) e ≥ 3:1 (componentes de UI).
- Tipografia: Inter via next/font (provisória) e tabular-nums em valores.
- Raio de 10px em cards e 8px em controles; grade de 4px; sombras sutis.
- Ícones lucide-react com traço 1.75.
- Logo: componente <BrandLogo> com monograma "SL" + "SAÚDE LIVRE CRM"
  (placeholder; o logo oficial será fornecido depois).

## 6. Contratos e tipos (fornecidos — NÃO editar)
packages/contracts/src/session.ts exporta:
  PermissionCode, SessionUnit { id, name, city, uf, legalEntityId, legalEntityName },
  SessionContext { user { id, name, email, avatarUrl, roleLabel }, tenant { id, name },
  units: SessionUnit[], activeUnitId, permissions: PermissionCode[] },
  NotificationKind ('stock_low' | 'lot_expiring' | 'appointment' | 'finance' | 'system'),
  NotificationItem { id, kind, title, description, createdAt, readAt, href }.
Crie SessionProvider/useSession() e ActiveUnitProvider em apps/web/src/lib/session/
consumindo getMockSession() de apps/web/src/mocks/session.ts. O Claude trocará
a fonte pelo backend depois — mantenha a fonte de dados isolada atrás dessa interface.

## 7. Permissões
Códigos usados no menu: dashboard.view, patients.read, appointments.read,
applications.read, sales.read, packages.read, crm.read, stock.read,
purchases.read, suppliers.read, finance.read, reports.read, fiscal.read,
admin.units.manage, admin.users.manage, admin.settings.manage.
Perfis de mock selecionáveis por ?profile= (somente dev):
- admin: todos os códigos;
- recepcao: dashboard, patients, appointments, sales;
- aplicador: dashboard, appointments, applications, stock.read.
Ocultar no frontend é apenas UX; não crie lógica de "segurança" no cliente.

## 8. Regras de UX, validação e acessibilidade
- Formatação com Intl pt-BR (BRL, datas, números) em apps/web/src/lib/format.ts.
- WCAG 2.2 AA: teclado completo, foco visível, roles/aria corretos, alvos
  ≥ 24px (ideal 44px em toque), respeito a prefers-reduced-motion.
- Microinterações de 150–200ms, sem bloquear a interação.
- Responsivo a partir de 360px de largura; sem rolagem horizontal da página.
- Nenhum texto em inglês na interface. Nenhum dado real (nomes e CPFs fictícios).

## 9. Dependências
Já instaladas pelo Claude em apps/web: next, react, tailwindcss, shadcn/ui
(primitivos gerados), lucide-react, @tanstack/react-table, @tanstack/react-query,
react-hook-form, @hookform/resolvers, zod, recharts, next-themes, date-fns, sonner,
cmdk, vitest, @testing-library/react, @playwright/test, @axe-core/playwright.
NÃO adicione, remova ou atualize dependências e NÃO edite package.json ou lockfile.
Se precisar de algo, pare e registre em "Solicitações ao Claude" no relatório.

## 10. Arquivos PERMITIDOS
- apps/web/src/app/** (exceto apps/web/src/app/api/**)
- apps/web/src/components/**
- apps/web/src/features/**
- apps/web/src/config/navigation.ts
- apps/web/src/hooks/**
- apps/web/src/lib/format.ts, apps/web/src/lib/utils.ts, apps/web/src/lib/session/**
- apps/web/src/mocks/**
- apps/web/public/brand/**
- apps/web/tests/**, apps/web/e2e/**
- .ai/handoffs/T-0001-codex.md (seu relatório)

## 11. Arquivos e ações PROIBIDOS
- apps/api/**, packages/**, infra/**, scripts/**, .github/**
- qualquer package.json, pnpm-lock.yaml, pnpm-workspace.yaml, tsconfig*.json,
  configuração do ESLint, next.config.ts, apps/web/src/proxy.ts, .env*,
  apps/web/src/app/api/**, apps/web/src/lib/api/**
- AGENTS.md, CLAUDE.md, ARCHITECTURE.md, ROADMAP.md, DEVELOPMENT_STATUS.md,
  .ai/** (exceto o seu relatório)
- git push, merge, rebase, reset --hard, troca ou exclusão de branches.
  Faça commits atômicos (Conventional Commits, ex.: "feat(web): app shell")
  SOMENTE na branch da tarefa.
- Instalar pacotes, acessar a rede, usar dados reais ou colocar segredos no código.

## 12. Critérios de aceite
1. O shell funciona em 375, 768, 1024 e 1440px, nos temas claro e escuro, sem
   rolagem horizontal.
2. A sidebar recolhe e expande, persiste o estado e vira drawer abaixo de 1024px.
3. O seletor de unidade lista as unidades agrupadas por CNPJ e troca a unidade ativa.
4. Ctrl/⌘+K abre a palette; a navegação por teclado funciona; o CPF aparece
   sempre mascarado.
5. As notificações exibem o contador, a lista, "marcar todas como lidas" e o
   estado vazio.
6. O menu respeita os perfis admin, recepcao e aplicador.
7. O dashboard exibe KPIs, os 2 gráficos, a tabela, os alertas e os estados
   loading/empty/error.
8. A vitrine exibe todos os componentes da seção 4.3 nos dois temas.
9. Nenhum par texto/fundo abaixo de 4,5:1; nenhum texto dourado sobre branco.
10. Zero erros de lint e tipos; testes verdes; zero violações axe "serious" ou
    "critical" em /dashboard e /dev/design-system.
11. Nenhum arquivo fora da lista permitida foi alterado
    (o scope guard do Claude vai verificar).

## 13. Testes obrigatórios (execute e cole o resumo da saída)
- pnpm --filter web lint
- pnpm --filter web typecheck
- pnpm --filter web test        (Vitest + Testing Library)
  Cobrir no mínimo: recolher/expandir e persistência da sidebar; filtro de menu
  por permissão; troca de unidade; abertura da palette por atalho; tema;
  DataTable (ordenar, filtrar, paginar); FormField exibindo erro; StatusBadge
  com mapa de tons.
- pnpm --filter web test:e2e    (Playwright)
  Smoke de /dashboard e /dev/design-system em 375x812, 768x1024 e 1440x900,
  nos temas claro e escuro, com capturas em apps/web/e2e/__screenshots__/T-0001/,
  e checagem axe nas duas rotas.
Não declare um teste como aprovado sem tê-lo executado.

## 14. Relatório de entrega — .ai/handoffs/T-0001-codex.md
1. Resumo do que foi entregue
2. Arquivos criados/alterados (lista completa)
3. Componentes (tabela: componente | caminho | variantes | testes)
4. Decisões de design e justificativas
5. Resultado de cada comando da seção 13 (comando | resultado | nº de testes)
6. Capturas de tela (caminhos)
7. Desvios do escopo (se houver) e o motivo
8. Limitações e pendências conhecidas
9. Solicitações ao Claude (dependências, contratos, endpoints, ajustes de config)
10. Riscos percebidos (segurança, LGPD, acessibilidade, desempenho)
```

---

## 11. Custos e dependências externas

| Item | Custo | Quando |
|---|---|---|
| Git, Node, pnpm, PostgreSQL, Next.js, NestJS, Prisma, Tailwind, shadcn/ui | Gratuito (open source) | Fase 0 |
| GitHub privado (plano Free) | Gratuito: repositórios privados ilimitados e 2.000 min/mês de Actions em Linux | Fase 0 |
| GitHub Pro ou Team, para proteção de branch aplicada em repositório privado | ~US$ 4/mês (Pro) ou US$ 4/usuário/mês (Team) | Opcional |
| Docker Desktop | Gratuito para empresas com menos de 250 funcionários **e** menos de US$ 10 mi de receita anual; acima disso, assinatura paga | Fase 0 (confirmar elegibilidade) |
| Claude e ChatGPT/Codex | Já assinados; o uso consome a cota dos planos (o `codex exec` usa a mesma cota do app) | Contínuo |
| Hospedagem de produção (VPS no Brasil), backup externo S3 compatível, domínio | A orçar; centavos por GB no armazenamento; TLS gratuito com Let's Encrypt | Antes da homologação |
| E-mail transacional, WhatsApp Business API (cobrança por conversa + provedor), SMS | A orçar | Módulos 07 e 11 |
| Emissor de NFS-e (API) e certificado digital A1 | A orçar (por volume e anual) | Módulo 13 |
| Monitoramento de erros e DAST (ex.: Sentry, StackHawk) | Há planos gratuitos; opcional | Pré-produção |

**A Fase 0 não tem custo adicional** se a licença gratuita do Docker Desktop se aplicar. Nenhum serviço pago será contratado sem autorização.

---

## 12. Pendências e decisões que exigem aprovação

1. **Arquitetura:** monólito modular com Next.js 16 + NestJS 12 + PostgreSQL 18/Prisma 7, em monorepo pnpm.
2. **Ferramentas locais (instalação):**
   - (a) instalar o **pnpm** via Homebrew;
   - (b) atualizar o **Node 26.5.0 para 26.13.x LTS** via `brew upgrade node`, o que afeta os outros projetos que usam o Node do Homebrew. O risco é baixo, por ser a mesma versão principal.
3. **Docker Desktop:** iniciar o Docker e usá-lo para o PostgreSQL do projeto (porta 5433, isolado do PostgreSQL do Homebrew). Confirmar a elegibilidade da licença gratuita.
4. **GitHub:**
   - qual conta ou organização será dona do repositório privado (sugestão: uma organização da Saúde Livre, para que a propriedade fique com a empresa);
   - nome do repositório (`saude-livre-crm`);
   - qual conta o Claude usará para o push. A conta ativa não tem o escopo `workflow`, necessário para o CI.
5. **Proteção de branch:** aceitar os controles locais e de CI no GitHub Free, ou assinar Pro ou Team.
6. **Integração com o Codex:**
   - Modo A (`codex exec`, recomendado) ou Modo B (manual pelo app);
   - modelo `gpt-6-astra`, com esforço alto;
   - autorização para o piloto da T-0001.
7. **Pasta:** manter `CRM SAUDE LIVRE` como raiz do repositório ou renomear para `saude-livre-crm` (sem espaços, o que evita problemas em scripts).
8. **Marca:** a paleta informada é idêntica à usada no CRM Gazeta/Leão Amorim. Confirmar se é a da Saúde Livre e enviar o logo oficial e a tipografia, se houver.
9. **Escopo do MVP** e ordem dos módulos (seção 8).
10. **Regra de negócio:** repasse financeiro entre unidades (venda em A e aplicação em B).
11. **Regulatório:** indicar o responsável técnico e a assessoria jurídica para RDC 197/2017, RNDS/SI-PNI, retenção de registros, publicidade em saúde e RIPD/LGPD.
12. **Migração:** obter do fornecedor do SuaERPWeb as exportações disponíveis e verificar no contrato a portabilidade dos dados.
13. **Dados de desenvolvimento:** apenas sintéticos. Dados reais, mesmo anonimizados, só com controles e autorização específica.
14. **Produção (futuro):** reutilizar a VPS Hostinger/Coolify existente ou ter um ambiente separado. Recomendo **ambiente separado**, por se tratar de dados de saúde.
