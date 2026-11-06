# T-0004 — Ajustes do design system (pedidos na T-0003)

## 0. Leitura obrigatória

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md`.
2. `.ai/scope/T-0004.json`. Ele define o escopo desta tarefa: os arquivos `data.ts` e os mocks estão **proibidos**, porque o Claude vai trocá-los pela API real.
3. `.ai/reports/T-0003-review.md`. A seção "Encaminhado para a T-0004" é o motivo desta tarefa.
4. `.ai/handoffs/T-0003-codex.md`, seção 8. São os pedidos que você mesmo fez na T-0003.

## 1. Identificação

- Tarefa: **T-0004**.
- Worktree: `../saude-livre-worktrees/codex-T-0004` (já criada, com as dependências instaladas).
- Branch: `feature/codex-T-0004-ajustes-design-system`, com base em `develop`. Ela já contém a T-0001, a T-0002 e a T-0003.
- **Não faça commits.**

## 2. O que fazer

### 2.1 `DataTable` (`src/components/ds/data-table.tsx`)

Acrescente as opções abaixo, todas **compatíveis com os usos atuais**:

- **Busca local:**
  - `search?: false | { placeholder: string; label?: string }`;
  - o padrão continua com a busca ligada, mas o placeholder "Buscar por nome, vacina…" deixa de existir: ele passa a ser **obrigatório** quando a busca está ligada, ou vira um texto neutro "Buscar…".
- **Paginação controlada pelo servidor (cursor):**
  - `pagination?: { mode: 'client' } | { mode: 'cursor'; hasNext: boolean; onNext(): void; onPrevious?(): void; hasPrevious?: boolean; pageLabel?: string }`;
  - no modo `cursor`, a tabela não pagina nem filtra localmente.
- Mantenha a acessibilidade atual: cabeçalhos, região rotulada com rolagem horizontal própria e estados de carregamento e vazio.

### 2.2 `StatusBadge`

- Aceite os rótulos administrativos:
  - Ativo;
  - Desativado;
  - Troca de senha pendente;
  - MFA ativo;
  - MFA pendente;
  - MFA obrigatório;
  - Bloqueado.
- Faça isso sem quebrar os rótulos clínicos existentes. Por exemplo, um mapa de tons extensível ou a prop `label` livre com `tone` obrigatório.
- O contraste deve continuar ≥ 4,5:1 nos dois temas.

### 2.3 `FormField`

- Suporte ao terceiro genérico do React Hook Form (`TTransformedValues`), para esquemas com `transform` ou `default` (ex.: `CreateUnitRequestSchema`, `CreateRoleRequestSchema`).
- Depois, **remova o adaptador local** que a T-0003 criou para contornar isso.

### 2.4 Aplicar nas telas de administração

- **Usuários e auditoria:**
  - **uma única busca**, a da página: `DataTable` com `search={false}`;
  - paginação por cursor real, ligada às funções que já existem em `src/features/admin/data.ts`, sem alterar esse arquivo.
- **Unidades, CNPJs e papéis:** placeholder correto (ex.: "Buscar unidade por nome ou código").
- Badges administrativos pelo `StatusBadge` novo.
- Dashboard: atualize os usos do `DataTable` e do placeholder.

## 3. Proibido

- `data.ts`, `src/mocks/**`, `src/components/ui/**` e os arquivos do Claude.
- `packages/**` e `apps/api/**`.
- Dependências novas, rede e commits.

## 4. Critérios de aceite

1. Nenhuma tela exibe duas buscas, e nenhum placeholder menciona "vacina" fora de contexto.
2. Usuários e auditoria paginam pelo cursor (`nextCursor`) e não localmente.
3. O `StatusBadge` cobre os rótulos administrativos, com contraste AA nos dois temas.
4. O adaptador de `FormField` da T-0003 foi removido, e os formulários continuam tipados de ponta a ponta.
5. Todos os testes existentes continuam verdes, e há testes novos para cada opção acrescentada.
6. Zero violações axe "serious" ou "critical", e o scope guard aprova.

## 5. Testes (cole o resumo da saída)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"
WEB_PORT=3202 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre
```

## 6. Relatório — `.ai/handoffs/T-0004-codex.md`

Resumo · arquivos · decisões · resultados dos comandos · desvios · pendências · solicitações ao Claude.
