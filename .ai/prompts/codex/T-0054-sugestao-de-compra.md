# T-0054 — Sugestão de compra (M14b)

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar; ele prevalece sobre este prompt.

## 1. Identificação

| | |
|---|---|
| **Tarefa** | T-0054 |
| **Worktree** | `saude-livre-worktrees/codex-T-0054` |
| **Branch** | `feature/codex-T-0054-sugestao-de-compra` |
| **Base** | o `develop` do dia |
| **Escopo** | `.ai/scope/T-0054.json` |
| **Revisor** | Claude |

**Regras:**
- Trabalhe só nos caminhos `allowed`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA.
- **Não rode antes de 02/12/2026, às 12h54.**

## 2. Leitura obrigatória

- **`.ai/architecture/M14-automacoes-ia.md`**, seção 9.2: a conta da sugestão.
- **A fachada `apps/web/src/features/purchases/suggestions-data.ts`.** É do Claude: importe, não edite. Ela traz:
  - `createPurchaseSuggestionsData(session).list({ unitId, coverageDays })`;
  - `suggestionDraft({ unitId, supplierId, lines, notes?, expectedOn? })`: monta e valida o rascunho com as mensagens do contrato. Só leva as linhas com embalagem;
  - `draftDoses(packs, dosesPerPack)`;
  - os testes, em `suggestions-data.test.ts`.
- **A fachada de pedidos `features/purchases/data.ts`:** `createPurchasesData(session).create(...)` cria o rascunho.
- **A de fornecedores `features/suppliers/data.ts`:** `list({ status: "active", q })` para escolher o fornecedor.
- **Os contratos, só leitura:**
  - `packages/contracts/src/purchase-suggestions.ts`: `PurchaseSuggestion`, `PURCHASE_SUGGESTION_DEFAULT_COVERAGE_DAYS` e `PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS`;
  - em `purchases.ts`, `PurchaseOrderCreateRequest` e `UnitPriceSchema`.
- **Uma página protegida que já existe**, como `app/(app)/compras/novo/page.tsx`, para o padrão de `requireSession()`.
- **Next.js 16:** `apps/web/node_modules/next/dist/docs/` antes de criar a rota.

## 3. A página `/compras/sugestao` ("Sugestão de compra")

- **Quem vê:** só com `purchases.write` na unidade ativa. Sem a permissão, mostre a página de acesso negado de sempre.
- **Na lista de pedidos** (`features/purchases/list.tsx`), entra o botão **"Sugestão de compra"** ao lado de "Novo pedido", com a mesma regra.
- **Cabeçalho:**
  - a unidade ativa;
  - o campo **"Cobertura (dias)"**, de 7 a 180, que começa em 30, com os atalhos 15, 30, 60 e 90;
  - o erro do contrato aparece no campo.
- **A tabela, uma linha por vacina:**
  - colunas: "Vacina", "Usadas (90 dias)", "Necessidade na cobertura", "Agendadas", "Vendidas sem agendamento", "Mínimo", "Disponível", "Pedidos em aberto", "Transferências a chegar" e **"Sugestão (doses)"**;
  - linhas com sugestão zero ficam no fim, com o texto "Sem compra nesta cobertura";
  - em telas estreitas, a tabela vira cartões, sem rolagem horizontal da página.
- **"Como calculamos":** cada linha abre a conta em texto, com os números da linha. Por exemplo:
  > "Necessidade na cobertura (45) + agendadas (10) + vendidas sem agendamento (5) + mínimo (20) − disponível (30) − pedidos em aberto (10) − transferências a chegar (0) = 40 doses."

  Explique também a necessidade: "o consumo médio por dia dos últimos 90 dias × a cobertura, arredondado para cima". A conta nunca fica negativa, e a tela diz isso.
- **As embalagens:** abaixo de cada vacina com sugestão, uma linha por apresentação (`products`), com:
  - nome comercial, fabricante e doses por embalagem;
  - o campo **"Embalagens"**, preenchido com `suggestedPacks` e editável (0 tira a linha);
  - o campo **"Preço da embalagem (R$)"**, obrigatório para a linha entrar;
  - "= N doses", com `draftDoses`.
- **O rascunho:**
  - escolha do **"Fornecedor"** (só os ativos, com busca);
  - **"Previsão de entrega"** e **"Observações"**, opcionais;
  - o botão **"Criar rascunho do pedido"**;
  - antes de criar, a tela mostra o total de itens e de doses e avisa: **"O pedido nasce como rascunho e segue as alçadas de aprovação de sempre. Nada é aprovado nem enviado sozinho."**;
  - ao criar, vai para o detalhe do pedido (`/compras/[id]`);
  - os erros do contrato e da API, como `supplier.inactive`, `catalog.product_inactive` e o limite de 50 itens, aparecem no campo ou no topo, sem perder o que foi digitado.
- **Estados:**
  - carregando, sem salto de layout;
  - erro, com "Tentar de novo";
  - unidade sem nenhuma vacina com consumo, estoque ou agendamento: "Ainda não há dados para sugerir compras nesta unidade".
- **A URL:** pode guardar `coverageDays`. Nada de preço nem de fornecedor.

## 4. Testes (Vitest, em `tests/supplies/suggestions/**`)

Troque a fachada com `vi.mock("@/features/purchases/suggestions-data", …)`, e a de pedidos e a de fornecedores do mesmo jeito. Cubra:
- **O botão e a página:** só com `purchases.write`.
- **A cobertura:** mudar chama `list` com o valor, e fora de 7 a 180 mostra o erro.
- **A tabela:** os números e o "Como calculamos" com a conta da linha, em texto.
- **O rascunho:**
  - só as linhas com embalagem e preço;
  - a mensagem de alçadas;
  - `create` chamado com o corpo certo;
  - a navegação ao pedido criado;
  - o erro da API exibido sem perder o formulário.
- **Acessibilidade:** rótulos, `caption` da tabela e foco no erro.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**O E2E é do Claude:** não rode nem edite `e2e/**`. Mantenha exatos os rótulos desta tarefa:
- "Sugestão de compra" e "Cobertura (dias)";
- os nomes das colunas;
- "Como calculamos", "Embalagens" e "Preço da embalagem (R$)";
- "Fornecedor", "Previsão de entrega" e "Observações";
- "Criar rascunho do pedido".

**Relatório:** escreva `.ai/handoffs/T-0054-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
