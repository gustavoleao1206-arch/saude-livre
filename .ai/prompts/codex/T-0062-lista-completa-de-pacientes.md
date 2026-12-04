# T-0062 — A lista completa de pacientes na página Pacientes

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar; ele prevalece sobre este prompt.

## 1. Identificação

| | |
|---|---|
| **Tarefa** | T-0062 |
| **Worktree** | `saude-livre-worktrees/codex-T-0062` |
| **Branch** | `feature/codex-T-0062-lista-completa-de-pacientes` |
| **Base** | `feature/claude-lista-pacientes-tela` (o backend e a fachada do ADR-0036, contratos 0.38.0) |
| **Escopo** | `.ai/scope/T-0062.json` |
| **Revisor** | Claude |

**Regras:**
- Trabalhe só nos caminhos `allowed`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA, responsivo em 375, 768 e 1440 px, tema claro e escuro.
- É tela de dado pessoal: nenhum nome, CPF ou outro documento em URL, `localStorage`, `sessionStorage` ou `console`.

## 2. Leitura obrigatória

- `.ai/decisions/ADR-0036-lista-completa-de-pacientes.md`: as regras desta tarefa vêm de lá.
- **A fachada, do Claude** (importe, não edite), em `features/patients/data.ts`:
  - `list(query: C.PatientListQuery): Promise<C.PatientPage>`, ou seja, `GET /patients`;
  - a query tem `page` (a partir de 1), `pageSize` (25, 50 ou 100; padrão 50), `registeredUnitId`, `initial` (A–Z) e
    `status` (`active`, `inactive` ou `all`; padrão `active`);
  - a resposta traz `items` (o mesmo `PatientListItem` da busca), `total`, `page` e `pageSize`;
  - os erros chegam como `ProblemError`: `access.forbidden`, `patient.usage_limit_reached` (429, com
    `retryAfterSeconds`) e `validation_failed` (a unidade de fora, no campo `registeredUnitId`).
- **Os contratos, só leitura** (`packages/contracts/src/patients.ts`): `PatientListQuerySchema`, `PatientPageSchema`,
  `PATIENT_LIST_PAGE_SIZES`, `PATIENT_LIST_DEFAULT_PAGE_SIZE` e `PATIENT_LIST_INITIALS`.
- **O que já existe e deve ser reaproveitado:**
  - `features/patients/search.tsx`: `PatientsPage` e `PatientSearch`, com a busca e os últimos abertos;
  - `features/patients/shared.tsx`: `PatientPage`, `PatientError` (já mostra a espera do limite), `PersonList`,
    `usePatients` e `selectClass`;
  - `components/ds/pagination.tsx`, `components/ds/empty-state.tsx` e `components/ds/status-badge.tsx`;
  - `lib/format.ts`, para o número com separador de milhar e as datas.

## 3. A página Pacientes (`PatientsPage`)

**Com `session.permissions.includes("patients.list")`:**
- Duas abas: **"Todos os pacientes"** (a padrão) e **"Buscar"**.
- A aba "Buscar" é o `PatientSearch` de hoje, com a busca e os "Últimos cadastros abertos", sem mudança.
- A aba "Todos os pacientes" é um componente novo em `features/patients/full-list.tsx` (seção 4).

**Sem `patients.list`:** a página fica exatamente como hoje, só com o `PatientSearch` e sem abas.

O botão "Novo cadastro" continua igual.

## 4. "Todos os pacientes" (`full-list.tsx`)

**Total:**
- No alto, em destaque: "{total} pacientes", com separador de milhar (por exemplo, "2.364 pacientes"). Use "1
  paciente" no singular.
- Com algum filtro diferente do padrão, acrescente "com estes filtros".

**Filtros**, numa barra acima da tabela:
- **"Unidade do cadastro":** um select com "Todas as unidades" e as unidades de `session.units`, pelo nome. Ele vai em
  `registeredUnitId`.
- **"Situação":** "Ativos" (padrão), "Inativos" e "Todos". Vai em `status`.
- **"Inicial":** um grupo de botões, "Todas" e as letras A a Z de `PATIENT_LIST_INITIALS`, com `aria-pressed` na
  escolhida. Vai em `initial`. Em 375 px, o grupo rola na horizontal ou quebra em linhas, sem estourar a página.
- **"Por página":** 25, 50 (padrão) e 100.
- Trocar qualquer filtro volta para a página 1.

**Tabela**, a partir de 768 px:
- **Nome:** o `displayName`, como link para `/pacientes/{id}`.
- **Nascimento:** a data e a idade ("12/03/2019 · 7 anos"), ou "—". Use "Menor" num selo quando `isMinor`.
- **CPF:** o `cpfHint`, ou "Sem CPF".
- **Unidade do cadastro:** `registeredUnitName`.
- **Situação:** um selo "Ativo" ou "Inativo".
- **Pendências:** um selo "Pendências" quando `hasPendingIssues`.
- Abaixo de 768 px, cada linha vira um cartão com os mesmos dados. Siga `PersonList` ou o padrão de cartões do
  financeiro.

**Páginas:**
- Mostre "Página {page} de {páginas}" (as páginas são `ceil(total / pageSize)`, no mínimo 1).
- Os botões são "Página anterior" e "Próxima página". Pode usar `components/ds/pagination.tsx`, que conta a partir de 0,
  enquanto a API conta a partir de 1.
- Ao trocar de página, leve o foco ao título da lista e role para o topo dela.

**Estado na URL:**
- Guarde a aba, a página e os filtros na URL da tela, com `useSearchParams` e `router.replace` (como em
  `features/appointments/list.tsx` ou `features/admin/users.tsx`). Use as chaves `aba`, `pagina`, `tamanho`, `unidade`,
  `inicial` e `situacao`.
- Assim, voltar de um cadastro aberto traz a mesma página.
- Valide o que vier da URL: um valor desconhecido volta ao padrão.
- Só esses valores vão na URL. Nunca nome, CPF ou outro termo.

**Carregamento, vazio e erro:**
- **Carregando:** esqueleto da tabela, com `aria-busy` e o total anterior mantido.
- **Vazio:** "Nenhum paciente com estes filtros" e o botão "Limpar filtros". Sem filtros, use "Nenhum paciente
  cadastrado".
- **Erro:** `PatientError`, com "Tentar novamente".
- **Respostas fora de ordem:** descarte a resposta de um pedido antigo, como o `sequence` do `PatientSearch`.
- Não peça a lista de novo sem necessidade, porque cada página conta uma busca no limite por hora. Uma troca de filtro
  é um pedido; renderizar de novo não é.

## 5. Testes (Vitest)

**Onde:** um arquivo novo, `tests/patients/full-list.test.tsx`. Ajuste `tests/patients/screens.test.tsx` só se a
página Pacientes mudar algo que ele testa. Use o mock `@/mocks/patients/data`, como os testes de pacientes que já
existem (veja `tests/patients/screens.test.tsx`). O perfil `admin` do mock tem `patients.list`; a `recepcao` não tem.

**Cubra:**
- as abas com e sem a permissão (a `recepcao` vê a tela de hoje, sem abas);
- o total com separador de milhar e o singular;
- a ordem que vem da API e as páginas (anterior, próxima, "Página X de Y");
- cada filtro chegando à `list()` com a página 1;
- a URL com só os valores permitidos, e um valor inválido na URL voltando ao padrão;
- o estado vazio e o "Limpar filtros";
- o 429 com a espera;
- os rótulos e o foco.

**Comandos:**

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**O E2E é do Claude:** não rode nem edite `e2e/**`. Mantenha exatos os rótulos: "Todos os pacientes", "Buscar",
"Unidade do cadastro", "Todas as unidades", "Situação", "Ativos", "Inativos", "Todos", "Inicial", "Todas", "Por
página", "Página anterior", "Próxima página", "Nenhum paciente com estes filtros", "Limpar filtros" e o texto
"{total} pacientes".

**Relatório:** escreva `.ai/handoffs/T-0062-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
