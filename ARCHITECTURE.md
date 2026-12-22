# Arquitetura — SAÚDE LIVRE CRM

> Documento vivo. Decisões detalhadas em `.ai/decisions/`. Diagnóstico de origem em `.ai/reports/DIAGNOSTICO_INICIAL.md`.

## 1. Visão geral

**Monólito modular** em monorepo pnpm, com frontend e API separados por uma fronteira física de arquivos.

```
Navegador ──► apps/web (Next.js 16, :3100) ──/api/*──► apps/api (NestJS 12, :3333) ──► PostgreSQL 18 (:5433)
                 │  CSP com nonce (proxy.ts)              │  helmet, throttler, pino (redação)
                 │  cliente tipado (openapi-fetch)        │  Standard Schema (Zod) + OpenAPI
                 └──────────── @sl/contracts ─────────────┘  Prisma 7 (adapter pg), papel sl_app + RLS
```

- O navegador fala **apenas** com a origem do frontend; o route handler `src/app/api/[...path]/route.ts` repassa `/api/*` para a API (cookies first-party, sem CORS), levando só os cookies da API e o **IP confiável do cliente** (`WEB_TRUSTED_PROXY_HOPS`, ver ADR-0005). Em produção: proxy de borda → web → API, com a API alcançável só pelo web.
- A área logada é validada **em cada página** (`await requireSession()`, GET `/api/v1/me`): o layout do grupo `(app)` não protege as páginas, porque não roda de novo numa navegação no cliente.
- `@sl/contracts` é a fonte única de esquemas (Zod) e tipos. A API valida entradas com eles e gera o OpenAPI (`packages/contracts/openapi/openapi.json`), do qual saem os tipos do cliente do frontend (`@sl/contracts/openapi`).

## 2. Stack (versões fixadas)

| Camada | Tecnologia |
|---|---|
| Runtime | Node 26 LTS (26.13), pnpm 12.15 |
| Frontend | Next.js 16.4, React 19.3, Tailwind 4.3, shadcn/ui (Radix, preset Nova), lucide, TanStack Table 8 / Query 5, React Hook Form 7, Recharts 3, next-themes, sonner, date-fns 4 |
| Backend | NestJS 12.2 (ESM), Express 5, @nestjs/swagger 12, helmet 8, throttler 6, nestjs-pino 5 |
| Contratos | Zod 4.6 (Standard Schema / Standard JSON Schema), openapi-typescript 7, openapi-fetch 0.17 |
| Dados | PostgreSQL 18.6 (Docker), Prisma 7.9 (adapter `pg`) |
| Qualidade | TypeScript 6.0, ESLint 9, Prettier 3, Vitest 5, Testing Library, Playwright 1.64 + axe, gitleaks |
| CI | GitHub Actions (ações fixadas por SHA) |

## 3. Estrutura do repositório

```
apps/web        Next.js — interface + arquivos de segurança/integração
apps/api        NestJS — API, domínio, Prisma
packages/contracts  Zod + tipos + OpenAPI
packages/config     tsconfig/ESLint compartilhados
infra/docker    PostgreSQL de desenvolvimento
scripts/        setup, check, backup, hooks
.ai/            registros do projeto (tarefas, revisões, ADRs, contratos e o histórico das entregas)
```

### Backend modular

`apps/api/src/core/` (config, logging, prisma; a partir do M01: auth, tenancy, audit, idempotency) e `apps/api/src/modules/<modulo>/{domain,application,infrastructure,http}`. Um módulo só consome outro pela API pública do módulo.

### Frontend

`src/app` (rotas), `src/components/ui` (primitivos shadcn), `src/components/ds` (compostos do design system), `src/components/shell` (App Shell), `src/features/<modulo>` (telas), `src/mocks` (dados fictícios tipados), `src/lib/{api,security}` (Claude).

## 4. Multiempresa e permissões

- Hierarquia: **Tenant → LegalEntity (CNPJ) → Unit (clínica)**. Estoque, caixa e financeiro são por unidade.
- Acesso por `UserUnitMembership (user, unit, role)` + papéis de nível tenant para gestão consolidada; permissões por código (`stock.receive`, …).
- Isolamento em três camadas: tenant da sessão (servidor) → guards de permissão/unidade no Nest → **RLS** no PostgreSQL com `SET LOCAL app.tenant_id` por transação. FKs compostas `(tenant_id, id)` impedem relacionamentos entre tenants.
- Papéis de banco: `sl_owner` (migrações, dono do schema), `sl_app` (API; DML; sem BYPASSRLS), `sl_readonly` (relatórios).

## 5. Domínio (diretrizes já decididas)

- **Estoque**: livro-razão imutável (`StockMovement`: ENTRY, RESERVE, RELEASE, CONSUME, LOSS, BLOCK, UNBLOCK, TRANSFER_OUT/IN, ADJUST) + `StockBalance (unit, lot)` com `on_hand`, `reserved`, `blocked` e `CHECK` impedindo negativo; disponível = on_hand − reserved − blocked; lock `FOR UPDATE` em ordem determinística; **FEFO** entre lotes elegíveis (não vencidos na data de aplicação, não bloqueados). A nota em conferência fica em `stock_receipt_drafts`, fora do livro: não cria lote, movimento nem saldo até o recebimento ser confirmado (ADR-0061).
- **Vendas/pacotes/aplicações**: eventos distintos — `Sale` (unidade de venda), `Payment` (unidade de recebimento), `DoseEntitlement` (uma linha por dose contratada; PENDENTE → AGENDADA → RESERVADA → APLICADA | CANCELADA | EXPIRADA), `Appointment`, `Reservation`, `Application` (registro clínico, unidade executora). Venda antecipada **não** baixa estoque; a baixa ocorre no consumo, na unidade executora. `PackageContract` guarda, por pacote vendido, quem contrata, quem representa e quem assume a dívida (pagar não é assumir); `PackageTermDocument` é o termo enviado, selado e imutável (ADR-0065).
- **Agenda (M07a, ADR-0018)**: grade por unidade no fuso dela; a reserva de estoque (a 7 dias da data, no lote que vale na data, FEFO puro em `@sl/contracts`) aponta os movimentos `reserve`/`release`/`consume` do razão, sem coluna nova nele; a soma das reservas abertas confere com o `reserved` de cada saldo.
- **Mensagens do serviço (ADR-0019)**: um canal por adaptador (simulado, desligado ou o WhatsApp oficial), fila só de inclusão, sem o texto da mensagem; o webhook só existe no modo real e confere a assinatura antes de qualquer efeito.
- **Convenções**: UUIDv7, `timestamptz` UTC (fuso por unidade), `numeric(14,2)`, lock otimista (`version`), exclusão lógica em cadastros, estorno em vez de UPDATE/DELETE em razões, `Idempotency-Key` em POSTs críticos.

## 6. Segurança

Detalhes em ADR-0004 e ADR-0005. Resumo:
- Web: CSP com nonce por requisição (`script-src 'self' 'nonce-…' 'strict-dynamic'`), todas as rotas dinâmicas, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS em produção, sem `X-Powered-By`.
- API: helmet com CSP `default-src 'none'`, throttling global, validação Standard Schema, logs sem corpo de requisição e com redação de credenciais/dados pessoais, CORS desligado.
- Implementado no M01 (homologado em 12/11/2026): sessões opacas em cookie `__Host-` (hash no banco), argon2id, MFA TOTP obrigatório para administrador, gerente, financeiro e auditor (dispositivo confiável de 4 h), CSRF (SameSite + Origin + cabeçalho), auditoria append-only, testes de isolamento entre tenants.
- Cadeia de suprimentos: idade mínima de 14 dias para pacotes, política de confiança (`trustPolicy: no-downgrade`), scripts de instalação bloqueados salvo revisão, lockfile congelado no CI, gitleaks, `pnpm audit`.

## 7. Ambientes

| Ambiente | Situação |
|---|---|
| Desenvolvimento local | PostgreSQL em Docker (127.0.0.1:5433), API :3333, web :3100 |
| CI | GitHub Actions com PostgreSQL efêmero |
| Homologação | VPS compartilhada (Hostinger, Brasil; Coolify/Traefik) em https://ccasaude.com, **só com dados fictícios** — decisão do proprietário em 27/11/2026. Imagem e operação em `infra/production/` |
| Produção (dados reais) | **A definir com o proprietário** (recomendação mantida: ambiente separado da VPS atual, no Brasil, por se tratar de dados de saúde). Pré-requisitos em `infra/production/README.md` |
