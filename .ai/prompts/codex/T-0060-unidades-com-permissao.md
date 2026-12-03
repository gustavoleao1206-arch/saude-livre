# T-0060 — As unidades com a permissão nos seletores do painel gerencial e do calendário

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar; ele prevalece sobre este prompt.

## 1. Identificação

| | |
|---|---|
| **Tarefa** | T-0060 |
| **Worktree** | `saude-livre-worktrees/codex-T-0060` |
| **Branch** | `feature/codex-T-0060-unidades-com-permissao` |
| **Base** | `feature/claude-permissoes-por-unidade` (os contratos 0.35.0) |
| **Escopo** | `.ai/scope/T-0060.json` |
| **Revisor** | Claude |

**Regras:**
- Trabalhe só nos caminhos `allowed`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA.
- Tarefa pequena: mude só o necessário, sem reescrever as telas.

## 2. O que mudou nos contratos (só leitura)

`packages/contracts/src/session.ts`, 0.35.0: cada unidade de `SessionContext.units` agora pode trazer
`permissions`, a lista das permissões efetivas **nela** (os vínculos da unidade sem as `networkOnly`, mais os de rede),
com a mesma regra de `session.permissions` para a unidade ativa. A API sempre envia o campo; ele é opcional no
esquema só para os dados fictícios dos testes.

Hoje os dois seletores abaixo só oferecem a unidade ativa a quem não tem a permissão de rede, porque a sessão não
dizia nada das outras unidades. A API já confere cada unidade pedida (`requireUnit` e `unitsWith`).

## 3. A função única

Crie `apps/web/src/lib/session/unit-permissions.ts`:

```ts
import type { PermissionCode, SessionContext, SessionUnit } from "@sl/contracts";

/** As permissões efetivas numa unidade. Sem `unit.permissions` (dados fictícios antigos): as da sessão só para a ativa. */
export function unitPermissions(session: SessionContext, unit: SessionUnit): readonly PermissionCode[];

/** As unidades em que a pessoa tem a permissão: a de rede vale em todas; senão, a de cada unidade. */
export function unitsWithPermission(session: SessionContext, code: PermissionCode): SessionUnit[];
```

- A ordem é a de `session.units`.
- Sem `unit.permissions`: a regra de hoje (a rede, ou só a unidade ativa com `session.permissions`). Nunca deduza
  permissões de uma unidade que não é a ativa.
- Só leitura da sessão: nada em URL, `localStorage` ou `console`.

## 4. Painel gerencial (T-0053)

`features/dashboard/management-shared.ts`: `managementUnits(session)` passa a ser
`unitsWithPermission(session, MANAGEMENT_PERMISSION)`.

- `canReadManagement` **não muda**: a seção continua só com a permissão na unidade ativa ou de rede, porque a API
  confere a permissão na unidade ativa (o cabeçalho `X-Unit-Id`) antes de olhar a unidade pedida.
- O seletor "Unidade" (`management-filters.tsx`) oferece as unidades de `managementUnits`, com "Rede" ou "Todas as
  minhas unidades" como hoje. O filtro da URL (`readFilters`) já só aceita uma unidade da lista: mantenha.
- `src/mocks/dashboard-management/**` usa `managementUnits`: confira que continua certo.

## 5. Meu perfil → Calendários (T-0058)

`features/profile/calendars/feed-manager.tsx`: `calendarUnits(session)` passa a ser
`unitsWithPermission(session, "appointments.read")`, e o comentário acima dela deixa de dizer que a sessão só informa a
unidade ativa.

- A seção (`profile-calendars.tsx`) continua só com `appointments.read` na unidade ativa ou de rede, pela mesma razão
  do painel: a lista e a geração dos links passam pela permissão da unidade ativa. Se hoje ela usa
  `calendarUnits(session).length`, troque por essa regra.
- A unidade inicial do seletor continua a ativa.
- Tire o aviso "Para conferir o acesso em outra unidade, selecione-a no seletor de unidade do sistema." (as outras
  unidades com a permissão já aparecem no seletor).
- A página "Calendários assinados" do administrador (`network`) não muda.

## 6. Testes (Vitest)

- `tests/lib/unit-permissions.test.ts`:
  - com a permissão de rede, todas as unidades;
  - o Gerente com a permissão em MCZ e REC (por `unit.permissions`) e sem ela em SSA: MCZ e REC, na ordem da sessão,
    com a ativa sendo qualquer uma das três;
  - sem `unit.permissions`: só a ativa, e nenhuma se a ativa não tem a permissão.
- `tests/dashboard/**`: o seletor "Unidade" do painel mostra MCZ e REC para esse Gerente com MCZ ativa, e a seção
  some se a ativa (SSA) não tem a permissão, mesmo com ela em outra unidade.
- `tests/profile/calendars/**`: o seletor de unidade do link mostra as unidades com `appointments.read`, o aviso
  antigo não aparece, e gerar o link de REC com MCZ ativa chama `create` com o id de REC.
- Ajuste os testes existentes que dependiam da regra antiga, sem perder o que eles conferem.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**O E2E é do Claude:** não rode nem edite `e2e/**`. Mantenha exatos os rótulos: "Unidade", "Rede", "Todas as minhas
unidades", "Calendários" e "Gerar link de assinatura".

**Relatório:** escreva `.ai/handoffs/T-0060-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
