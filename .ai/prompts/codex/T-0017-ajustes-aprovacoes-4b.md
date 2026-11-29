# T-0017 — Ajustes da revisão da T-0014-r3

## Contexto

A T-0014 foi aprovada na rodada 3 (`.ai/reports/T-0014-review.md`). A revisão independente encontrou os pontos abaixo. O Claude publicou os **contratos 0.6.4**, com os dados de que a tela precisa (`.ai/contracts/CHANGELOG.md`, seção 0.6.4):

- `SaleRequest.customerKind`;
- `SaleRequest.invoice`, a fatura atual da venda à empresa (vazia na venda a pessoa);
- `SaleRequest.refundPlan[].receivedById`, quem recebeu o pagamento;
- `FinanceTitle.amountChangedBy` (`userId`, `name`), quem mudou o valor na conferência.

O Claude fez um ajuste mínimo, só para compilar. Implemente o comportamento de verdade e substitua o ajuste:

- **`mocks/commerce/sale-rules.ts`, função `requestBase`:**
  - `customerKind` já vem da venda;
  - `invoice` está sempre `[]`. Na venda à empresa, devolva a fatura atual, igual à de `Sale.invoice`;
  - `receivedById` já vem do pagamento.
- **`mocks/commerce/titles.ts`:** `amountChangedBy` está com o nome vazio. Use o nome da pessoa, como nos outros carimbos.
- **Semente e teste de tela:** já recebem os campos novos.

**API de referência (só leitura):**
- `apps/api/src/modules/sales/sale-views.ts` (`toRequest`);
- `sale-adjustments.service.ts` (quem recebeu não decide: `approve`, perto da linha 226);
- `finance-titles.service.ts` (`approve` e `cancel`);
- `finance-reports.service.ts` (textos dos alertas).

**Regras:**
- escopo `.ai/scope/T-0017.json`;
- sem commits, sem rede e sem dependências novas;
- arquivos do Claude só para importar.

**Relatório:** `.ai/handoffs/T-0017-codex.md`, com o que mudou e os comandos com a saída.

## 1. Fila de aprovações (`features/sales/approvals.tsx`)

1. **Sem ler vendas.** Tire `allPages(sales.list(...))` e os `sales.get` da fila.
   - O cartão do cancelamento de venda à empresa usa `request.customerKind` e `request.invoice`: a fatura atual e a fatura depois da redução.
   - Nenhuma tela da fila busca a venda para isso.
2. **Quem recebeu o pagamento não decide** (decisão 22):
   - no cancelamento com devolução, esconda "Aprovar pedido" de quem aparece em `refundPlan[].receivedById`;
   - na correção, de quem aparece em `payment.received.userId`;
   - mostre a explicação ("Você recebeu este pagamento: outra pessoa decide").

   Se a API recusar com `sale.self_approval`, mostre o `detail`.
3. **Aviso de fatura indisponível.** Hoje ele aparece também na venda a pessoa. Mostre-o só quando `customerKind` for `company` e a fatura vier vazia.
4. **Troca da forma da devolução (`RerouteAction`).** Ela lê a venda a cada linha. Leia só ao abrir a ação, sob demanda, ou use os dados da devolução e do pedido que já estão na tela.

## 2. Financeiro

1. **Confirmação do depósito com diferença** (`transfers.tsx`). Quando quem registrou o depósito informa um valor diferente:
   - não renderize o botão de enviar (hoje ele só some por CSS);
   - não deixe o Enter enviar;
   - mostre o aviso ("Outra pessoa confirma o depósito com diferença").

   No teste, confira que o botão não existe e que o Enter não chama a fachada.
2. **"Aprovar pagamento"** (`titles.tsx`). Esconda de quem mudou o valor (`amountChangedBy.userId`) e explique o motivo.
3. **"Cancelar título"** (`titles.tsx`). Alinhe à API: só quem lançou não cancela. Hoje a tela esconde também de quem conferiu.
4. **Formulário de baixa estável** (`settlements.tsx`). As linhas e a seleção mudam a cada render do pai. Estabilize com `useMemo` ou com uma chave pelos ids dos títulos. Assim a sugestão de multa e juros não sobrescreve o que a pessoa digitou. Escreva um teste: digitar, forçar uma nova renderização do pai e conferir que o valor digitado se mantém.

## 3. Mock alinhado à API

- **Alertas `refund_to_pay` e `deposit_in_transit`:** use o texto da API (`finance-reports.service.ts`).
- **`revealPaymentKey`:** recuse só quando não houver chave (`finance.invalid_transition` com o `detail` da API), como em `finance-titles.service.ts`.

## 4. Teste instável (`tests/admin/screens.test.tsx`, por volta da linha 325)

O teste "cria CNPJ e unidade e reflete o cadastro nas tabelas" falha às vezes quando a suíte inteira roda em paralelo:

```text
expect(element).toBeVisible()
Received element is not visible (element is not in the document)
```

O elemento achado por `findByText` é trocado por uma nova renderização antes da conferência. Torne o teste estável, por exemplo assim:

```ts
await waitFor(() => expect(screen.getByText("…")).toBeVisible())
```

Ou procure dentro da tabela que deve conter a linha. Não mude a tela.

## 5. Testes

Rode e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
```

- Um teste para cada item das seções 1 a 4.
- Os E2E rodam com o Claude, fora do sandbox.

## 6. Critérios de aceite

- A fila de aprovações não lê vendas.
- Os botões de decisão seguem os campos do contrato 0.6.4.
- O depósito com diferença não se envia por quem registrou.
- A baixa não perde o que foi digitado.
- O mock está alinhado à API.
- O teste da tela de CNPJ é estável.
- Lint, tipos, testes e prettier verdes.
- Nenhum arquivo fora do escopo.
