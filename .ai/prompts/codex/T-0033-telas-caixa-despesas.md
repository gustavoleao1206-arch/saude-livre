# T-0033 — Telas da frente 1 do financeiro (decisões 35 a 37, 27/11/2026)

## Contexto

O proprietário pediu, em 27/11/2026, o caixa e as despesas completos: abertura e fechamento do caixa, receitas extras e o controle das despesas. A abertura, as sangrias, os suprimentos, a despesa do caixa e o fechamento cego já existem (`/vendas/caixa`, `/vendas/aprovacoes`, `/financeiro/**`). Esta tarefa faz as telas do que falta. A API e os contratos estão prontos: `.ai/architecture/M06-revisao-financeiro.md`, seção 4, e `.ai/contracts/CHANGELOG.md` (0.16.0 e 0.16.1).

**Decisões do proprietário (27/11/2026):**
- **35 — estorno no caixa aberto:** o operador **pede**, com motivo; **outra pessoa** com `sales.approve` na unidade aprova ou recusa. Vale para a despesa do caixa, a receita extra e a sangria **ainda a receber** no cofre. O suprimento ainda não entregue o operador **retira** sozinho (nenhum dinheiro saiu do cofre). Depois do fechamento não há estorno: o erro já ficou na diferença da contagem cega.
- **36 — receita extra:** no caixa (dinheiro, até o limite da unidade, categoria de receita que não é de venda, com comprovante) e, no Financeiro, a **"receita recebida"** num passo só (o título e a baixa).
- **37 — despesas:** a **despesa já paga** (débito automático, boleto pago no banco), lançada num passo só e conferida **depois** por outra pessoa; e a **despesa fixa mensal**, um modelo aprovado uma vez que gera o título de cada mês 30 dias antes do vencimento.

**Fachada `features/cash/data.ts`** (do Claude; importe, não edite). Novas em `CashData`:

| Operação | Rota | Permissão e regras |
|---|---|---|
| `income(sessionId, input)` | `POST /cash/sessions/:id/incomes` | `sales.cash.operate`, só o dono, sessão aberta e no dia. `CashIncomeCreateRequest`: valor, `categoryId` (de `options.incomeCategories`), descrição, comprovante. Até `options.cashIncomeLimit` |
| `requestReversal(sessionId, input)` | `POST /cash/sessions/:id/reversal-requests` | o dono, sessão aberta. `CashReversalRequestCreate`: `target` (`expense`, `income`, `withdrawal`), `targetId`, `reason` (3 a 300) |
| `withdrawReversal(id)` | `POST /cash/reversal-requests/:id/withdraw` | o dono retira o próprio pedido pendente |
| `cancelSupply(transferId)` | `POST /cash/transfers/:id/cancel` | o dono retira o suprimento ainda `pending_receipt` |
| `reversals(query)` | `GET /cash/reversal-requests?unitId=&status=` (cursor) | `sales.approve`: os pedidos da unidade, **menos os próprios** |
| `reversal(id)` | `GET /cash/reversal-requests/:id` | quem confere ou quem pediu |
| `approveReversal(id, { note })` | `POST /cash/reversal-requests/:id/approve` | `sales.approve`, outra pessoa; nota opcional. O estorno é lançado |
| `rejectReversal(id, { note })` | `POST /cash/reversal-requests/:id/reject` | `sales.approve`, outra pessoa; **nota obrigatória** (erro no campo `note`) |

As operações do operador devolvem a `CashSessionMine` atualizada. Ela agora traz `incomes` (`CashIncome[]`) e `reversalRequests` (`CashReversalRequest[]`); a despesa (`CashExpense`) e a receita (`CashIncome`) têm `reversed`; a transferência tem a situação `cancelled` e o carimbo `cancelled`. O relatório da sessão (`CashSessionReport`, de quem confere) também traz `incomes` e `reversalRequests`. `CashOptions` traz `incomeCategories` e `cashIncomeLimit`.

**Fachada `features/finance/data.ts`** (do Claude). Novas em `FinanceData`:

| Operação | Rota | Permissão e regras |
|---|---|---|
| `createReceivedTitle(input)` | `POST /finance/titles/received` → 201 | `finance.write` na unidade. `FinanceTitleSettledCreateRequest`: unidade, contraparte manual, categoria **de receita que não é de venda**, documento (opcional), descrição, valor, `accountId` (banco ou cofre ativo do mesmo CNPJ e da unidade), `settledOn` (até hoje). O título nasce baixado |
| `createPaidTitle(input)` | `POST /finance/titles/paid` → 201 | `finance.write`. O mesmo corpo, com categoria **de despesa**; a conta não fica negativa (`finance.insufficient_balance`). O título nasce baixado, com a marca `paid_upfront` e `postReviewed: null` |
| `postReviewTitle(id, { version })` | `POST /finance/titles/:id/post-review` | `finance.approve`, outra pessoa que não lançou (`finance.self_approval`). Só no título com `paid_upfront` e sem `postReviewed` |
| `recurringPayables(query)` | `GET /finance/recurring-payables` (cursor; `unitId`, `status`) | `finance.read` |
| `recurringPayable(id)` | `GET /finance/recurring-payables/:id` | `finance.read` |
| `createRecurringPayable(input)` | `POST /finance/recurring-payables` → 201 | `finance.write`. Nasce em **rascunho** |
| `updateRecurringPayable(id, input)` | `PATCH /finance/recurring-payables/:id` | `finance.write`; rascunho, a aprovar ou ativo. **O ativo alterado volta para "a aprovar"**; os títulos já gerados não mudam |
| `submitRecurringPayable(id, { version })` | `POST …/:id/submit` | `finance.write`; rascunho → a aprovar |
| `approveRecurringPayable(id, { version })` | `POST …/:id/approve` | `finance.approve`, outra pessoa que não criou nem alterou por último (`finance.self_approval`); a aprovar → ativo, e gera os títulos dos próximos `FINANCE_RECURRING_LEAD_DAYS` dias |
| `rejectRecurringPayable(id, { reason })` | `POST …/:id/reject` | `finance.approve`, outra pessoa; a aprovar → rascunho |
| `endRecurringPayable(id, { reason })` | `POST …/:id/end` | `finance.write`; ativo → encerrado (não gera mais; os títulos gerados ficam) |
| `cancelRecurringPayable(id, { reason })` | `POST …/:id/cancel` | `finance.write`; rascunho ou a aprovar → cancelado |

O título (`FinanceTitle`) traz `postReviewed` e `recurringPayableId`. Os alertas novos (`finance-reports.ts`) são `paid_upfront_to_review` e `recurring_to_approve`; o painel do Financeiro já tem os rótulos.

**Contratos** (de `@sl/contracts`, somente leitura): `CASH_REVERSAL_TARGET_LABELS`, `CASH_REVERSAL_STATUS_LABELS`, `CASH_TRANSFER_STATUS_LABELS` (com `cancelled`), `FINANCE_RECURRING_STATUS_LABELS`, `FINANCE_RECURRING_LEAD_DAYS`, `FINANCE_TITLE_FLAG_LABELS` (com `paid_upfront`), `SALE_INCOME_CATEGORY_KEYS`, `DEFAULT_CASH_INCOME_LIMIT`, os esquemas citados acima e as ações de auditoria novas (`cash.income`, `cash.reversal_*`, `cash.supply_cancelled`, `finance.title_post_reviewed`, `finance.recurring_*`, entidade `finance_recurring_payable`).

**Problemas novos ou usados aqui** (mostre a mensagem do catálogo; os de campo vão para o campo):

| Problema | Quando |
|---|---|
| `cash.income_over_limit` | receita extra acima do limite da unidade |
| `cash.reversal_pending` | já há pedido pendente para o lançamento; ou submeter o fechamento (ou o fechamento forçado) com pedido pendente |
| `cash.session_not_open`, `cash.session_day_over`, `cash.session_not_owner` | a sessão não está aberta, virou o dia, ou não é a minha |
| `cash.self_confirmation` | quem pediu tenta decidir o próprio pedido |
| `finance.invalid_transition` | situação que não permite a ação (o lançamento já estornado, a sangria já recebida, o modelo fora da situação) |
| `finance.self_approval` | quem lançou confere; quem criou ou alterou aprova o modelo |
| `finance.insufficient_balance` | a despesa já paga deixaria a conta negativa |
| `validation_failed` em `categoryId`, `accountId`, `settledOn`, `note`, `lastDueOn` | a categoria de venda na receita, a conta de outra unidade ou inativa, a data futura, a recusa sem nota, o fim antes do início |

## 1. Meu caixa (`/vendas/caixa`, `features/cash/session.tsx`)

- **Receita extra:** ação "Receita extra" ao lado de "Despesa" (só com a sessão aberta e no dia). Formulário: valor (mostre o limite, `R$ …`), categoria (`options.incomeCategories`, com o grupo pai quando houver), descrição e número do comprovante. Sem categorias de receita: aviso "Nenhuma categoria de receita extra cadastrada. Peça ao Financeiro."
- **Lista da sessão:** as receitas extras junto das despesas, sangrias e suprimentos, cada uma com o tipo, o valor, a descrição, a hora e a situação (estornada, com pedido pendente, recusado). O aviso de `duplicateDocument` ("Outro lançamento usa este comprovante") aparece para quem confere, não para o operador.
- **Pedir estorno:** em cada despesa e receita extra **não estornada** e em cada sangria **a receber**, o botão "Pedir estorno" abre o diálogo com o resumo do lançamento e o motivo obrigatório. Depois, a linha mostra "Estorno pedido — aguardando decisão" e o botão "Retirar pedido". Com pedido aprovado, a linha mostra "Estornado" (e a sangria "Cancelada", com o dinheiro de volta ao caixa); recusado, mostra "Estorno recusado" com a nota de quem decidiu.
- **Suprimento a receber:** o botão "Retirar pedido" (`cancelSupply`), com confirmação.
- **Fechamento:** com pedido pendente, o botão de fechar mostra antes o aviso "Há pedido de estorno aguardando decisão. Peça a quem confere para decidir ou retire o pedido." A API também recusa (`cash.reversal_pending`): trate o erro.
- Diga, ao lado do fechamento, que a sessão com despesa ou receita extra vai para a conferência.

## 2. Conferência e aprovações (`/vendas/aprovacoes`, `features/sales/approvals.tsx` e `features/cash/review.tsx`)

- **Nova seção "Estornos do caixa"** (`sales.approve`), com o contador dos pendentes: lista (`reversals`, filtro de situação, padrão "Aguardando decisão", paginação por cursor) com operador, tipo do lançamento, descrição, valor, motivo, pedido em e situação.
- **Aprovar** (nota opcional) e **Recusar** (nota obrigatória), com confirmação que mostra o valor e diz o efeito: "O valor volta ao caixa da sessão" (despesa), "O valor sai do caixa da sessão" (receita extra), "O dinheiro volta do trânsito para o caixa" (sangria).
- Esconda os botões no pedido do próprio usuário (a lista da API já não traz os próprios; o detalhe pode trazer).
- **Relatório da sessão** (`features/cash/review.tsx`): as receitas extras (com o aviso do comprovante repetido) e os pedidos de estorno com a situação; os estornados marcados.
- O fechamento forçado também é recusado com pedido pendente: mostre o aviso.

## 3. Receita recebida e despesa já paga (`/financeiro/receber` e `/financeiro/pagar`, `features/finance/titles.tsx`)

- **Receber:** ação "Receita recebida" (`finance.write`), ao lado do lançamento manual. Formulário: unidade, contraparte (os mesmos campos do lançamento manual), categoria de receita **sem as de venda** (filtre pelas chaves de `SALE_INCOME_CATEGORY_KEYS` e pelas filhas delas), documento, descrição, valor, conta que recebeu (bancos e cofres ativos da unidade escolhida) e data do recebimento (padrão hoje, no máximo hoje). Explique: "Lança o título e a baixa juntos, para o dinheiro que já entrou."
- **Pagar:** ação "Despesa já paga" com o mesmo formulário (categoria de despesa; "conta de onde saiu"). Explique: "Para débito automático ou boleto já pago. Outra pessoa confere depois."
- **Conferência posterior:** o título com `paid_upfront` mostra o selo "Conferência posterior pendente" (ou "Conferido por … em …"). No detalhe (`/financeiro/titulos/[id]`), o botão **"Conferir"** (`finance.approve`, escondido para quem lançou). A lista de títulos a pagar ganha o filtro "Conferência pendente".
- **Despesa fixa:** o título com `recurringPayableId` mostra "Despesa fixa" com o link para o modelo.
- O painel do Financeiro já mostra os alertas novos; ligue cada um à lista certa (conferência pendente e despesas fixas a aprovar).
- "Excluir" a receita recebida e a despesa já paga é o caminho que já existe: estornar a baixa (outra pessoa) e cancelar o título. Não crie botão novo para isso nesta tarefa (a frente 2 cuida do "Alterar" e "Excluir").

## 4. Despesas fixas (`/financeiro/despesas-fixas`, rota nova)

- **Lista** (`finance.read`): unidade, contraparte, categoria, descrição, valor, dia do vencimento (o dia de `firstDueOn`), próximo vencimento (`nextDueOn`), títulos gerados e situação; filtros de situação e unidade; paginação por cursor.
- **Novo e editar** (`finance.write`): unidade, contraparte, categoria de despesa, descrição, documento, valor, primeiro vencimento, último vencimento (opcional), conta prevista (opcional). No ativo, avise antes de salvar: "A alteração volta o modelo para a aprovação. Os títulos já gerados não mudam."
- **Detalhe** (`/financeiro/despesas-fixas/[id]`): os dados, a linha do tempo (criado, alterado, aprovado, recusado com o motivo, encerrado ou cancelado com o motivo) e o link para os títulos gerados.
- **Ações por situação:** rascunho — editar, enviar para aprovação, cancelar; a aprovar — aprovar e recusar (`finance.approve`, escondidos para quem criou ou alterou por último), editar, cancelar; ativo — editar, encerrar; encerrado e cancelado — nenhuma. Motivo obrigatório para recusar, encerrar e cancelar. Ao aprovar, diga que os títulos dos próximos 30 dias são gerados agora e os seguintes, todo dia, 30 dias antes do vencimento.
- **Navegação:** o item "Despesas fixas" no menu interno do Financeiro (`features/sales/shared.tsx`, onde ficam "A receber", "A pagar" e os demais), com `finance.read`.
- `page.tsx` novas seguem `apps/web/AGENTS.md` (`requireSession` e `SessionSync`).

## 5. Auditoria e mocks

- **`features/admin/audit-changes.ts`:** os rótulos dos campos novos que aparecem nas mudanças (`target`, `targetId`, `reason`, `decisionNote`, `firstDueOn`, `lastDueOn`, `expectedAccountId`, `recurringId`, `postReviewedAt`, `mode`, `cashIncomeLimit`); as ações e a entidade novas já vêm dos rótulos do contrato.
- **Mocks** (`mocks/commerce/cash.ts`, `titles.ts` e, se precisar, `finance.ts`, `settlements.ts`, `store.ts`, `seed.ts`): troque os provisórios que respondem `resource.not_found` pelas regras da API, como estão acima e na seção 4 do documento:
  - **receita extra:** sessão aberta, no dia e do dono; limite; categoria de receita ativa e não de venda; entra no saldo esperado do caixa; `duplicateDocument` quando outra receita extra da unidade tem o mesmo comprovante; a sessão com receita vai para a conferência ao fechar;
  - **pedido de estorno:** um pendente por lançamento (`cash.reversal_pending`); o já estornado e a sangria já recebida dão `finance.invalid_transition`; a decisão por outra pessoa com `sales.approve` (`cash.self_confirmation` para o próprio); a aprovação estorna (o lançamento fica `reversed: true`; a sangria fica `cancelled` e o dinheiro volta ao caixa) e só com a sessão aberta; a recusa exige a nota; submeter ou forçar o fechamento com pedido pendente dá `cash.reversal_pending`; receber no cofre a sangria com pedido pendente também;
  - **retirada do suprimento:** só o do dono, `pending_receipt` → `cancelled`;
  - **receita recebida e despesa já paga:** o título manual e a baixa juntos (use o caminho da baixa que o mock já tem, para o saldo e o extrato da conta baterem); a despesa já paga nasce `approved` com as marcas `approval_waived` e `paid_upfront`; a conferência posterior por outra pessoa;
  - **despesa fixa:** as situações e as transições acima; a aprovação gera os títulos (situação `approved`, marca `approval_waived`, descrição `"<descrição> · mm/aaaa"`, um por vencimento entre o maior de `firstDueOn` e hoje e hoje + 30 dias, sem repetir o mesmo vencimento); a alteração do ativo volta para "a aprovar";
  - **alertas:** `paid_upfront_to_review` (para `finance.approve`) e `recurring_to_approve`;
  - a auditoria do mock com as ações novas.
- Tire a exceção provisória de `tests/commerce/companies-finance.test.ts` (o conjunto `later` com os dois alertas novos): o teste passa a exigir todos os tipos de alerta, menos `ledger_divergence`, como antes.
- **Nos testes,** troque a fachada no próprio arquivo: `vi.mock("@/features/…/data", …)`.

## 6. Regras gerais

- Escopo `.ai/scope/T-0033.json`. **Fora do escopo:** as fachadas `features/*/data.ts`, `src/lib/**`, `src/test/**`, `components/ui/**`, `e2e/**`, `tests/api/**`, `packages/**`, as telas e os mocks de pacotes e do fiscal.
- Sem commits, sem rede e sem dependências novas.
- Textos em português claro, dinheiro `R$ 1.234,56`, datas no dia da unidade.
- Acessibilidade como nas telas anteriores: teclado, foco visível, contraste, `aria-live` nos avisos, tabelas com `caption`, diálogos com título e foco preso; **alvos de toque com pelo menos 24 × 24 px em 375 px** (a CI roda o axe `target-size` no build de produção e já pegou botões pequenos nas listas).
- Sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro.
- Esconder um botão é só UX: a autorização real é da API.
- **LGPD:** nada de CPF nas telas novas; a contraparte em texto pode ser uma pessoa: não ponha nome em URL nem em `title` de elemento.

## 7. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Testes de componente** (em `tests/commerce/**`):
- **caixa:** a receita extra (limite, categorias, sem categorias); pedir estorno de despesa, receita e sangria a receber; retirar o pedido; os estados "pedido", "estornado", "recusado" com a nota; retirar o suprimento; o aviso do fechamento com pedido pendente e o erro `cash.reversal_pending`;
- **conferência:** a seção de estornos com o contador; aprovar com nota opcional; recusar exige a nota; os botões escondidos no próprio pedido; o relatório com as receitas e os pedidos;
- **financeiro:** a receita recebida sem as categorias de venda; a despesa já paga e o selo; "Conferir" escondido para quem lançou; o filtro "Conferência pendente"; o título de despesa fixa com o link;
- **despesas fixas:** a lista e os filtros; criar, editar o ativo com o aviso; enviar, aprovar e recusar (escondidos para quem criou), encerrar e cancelar com motivo; o detalhe com a linha do tempo;
- **mocks:** as regras acima, inclusive as recusas por outra pessoa e a geração sem duplicar.

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 8. Critérios de aceite

- No caixa, o operador lança a receita extra e pede o estorno de despesa, receita e sangria a receber; retira o próprio pedido e o suprimento não entregue; não fecha com pedido pendente.
- Quem confere decide os estornos (nunca o próprio) e vê no relatório as receitas e os pedidos.
- No Financeiro, a receita recebida e a despesa já paga entram num passo só; a despesa já paga fica marcada até outra pessoa conferir.
- A despesa fixa tem o ciclo completo (rascunho, aprovação por outra pessoa, ativo, encerrado ou cancelado), e o ativo alterado volta para a aprovação.
- Os mocks seguem as regras da API, e a exceção provisória dos alertas sai do teste.
- Telas acessíveis, sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro, em português.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.

**Relatório:** `.ai/handoffs/T-0033-codex.md` (o que fez, arquivos, testes com a saída, pendências e dúvidas).
