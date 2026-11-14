# T-0010 — Ajustes de tela e do mock da revisão final da Etapa 3

## Contexto

A Etapa 3 (M03 fornecedores e compras, M04 estoque) está integrada.
- As telas da T-0008 e da T-0009 falam com a API real pelas fachadas do Claude.
- Nos testes de componente, `src/test/setup.ts` troca as fachadas pela API fictícia em memória `src/mocks/supplies/*`.
- Nos E2E com mocks, a mesma API fictícia responde por HTTP (`e2e/support/fake-supplies-api.ts`, do Claude).

Uma revisão independente final achou os pontos abaixo. O Claude já corrigiu a API (commit `f26e7f0`, regras em `.ai/contracts/CHANGELOG.md`, 0.4.3, "Revisão final independente"). Esta tarefa:
- ajusta as telas;
- deixa o mock **igual à API** nas regras novas.

**Escopo:** `.ai/scope/T-0010.json` (o da T-0009, mais `features/purchases/shared.tsx` e `tests/supplies/**`). Sem commits, sem rede e sem dependências novas. As fachadas, `src/lib/**` e `e2e/support/**` são do Claude: só importe.

**Leia antes:**
- `packages/contracts/src/stock.ts` (`StockRequest`, `StockBlock`, `StockNetworkSummaryList`, `StockAlert`);
- o CHANGELOG 0.4.3;
- a API de referência:
  - `apps/api/src/modules/stock/stock-ops.service.ts` (`endRecall`, `releaseBlock`, `decide`/`execute` da correção de validade);
  - `inventories.service.ts` (`adjustOut`);
  - `receipts.service.ts` (total com recusas);
  - `cold-chain.service.ts` (`recordReading` com correção);
  - `stock-alerts.service.ts`;
  - `stock-reads.service.ts` (`networkSummary`).

## 1. Telas

1. **(ALTA) Aprovações: quem aprova vê o que está aprovando** (`features/stock/operations.tsx`, cartão da fila).
   - **Correção de validade:** "Validade atual X → nova Y" (`newExpiresOn`). Não mostre a quantidade de doses, que nessa linha é só preenchimento. Avise: "Vale para o lote em toda a rede".
   - **Devolução:** a chave da NF de devolução (`returnInvoiceKey`), formatada, e o fornecedor.
   - **Perda:** o motivo (`lossReason`, pelo rótulo do contrato).
   - **Estorno:** o número da nota do recebimento, com link para o detalhe.
   - **Saldo inicial:** apresentação, lote, validade e doses de cada linha.
   - **Teste:** cada tipo mostra os seus dados, e a correção de validade não mostra doses.
2. **Erros com o `detail`.**
   - **Onde:** `features/purchases/shared.tsx` (`SupplyError`, usado também pelas telas de estoque).
   - **Problema:** hoje a tela mostra só o texto do catálogo. Quando o Problem traz `detail`, ele não aparece. Exemplos:
     - "O lote tem saldo em unidades em que você não aprova ajustes: a correção vale para a rede inteira.";
     - "Já há um pedido de estorno pendente";
     - "A soma dos itens é R$ …".
   - **Correção:** mostre o `detail` abaixo da mensagem.
   - **Teste:** um erro com `detail`.
3. **Cadeia de frio: bloquear por excursão a partir da leitura fora da faixa.**
   - **Onde:** no histórico do equipamento (`features/stock/cold-chain.tsx`).
   - **Correção:** cada leitura fora da faixa, ainda sem correção, oferece **Bloquear lotes por excursão**, o mesmo diálogo de hoje. Assim, quem chega depois (o Gerente, que tem `stock.quality.release`) não depende da oferta que some ao recarregar.
   - **Teste:** recarregar a página e bloquear a partir da leitura.
4. **Liberar bloqueio de lote em recolhimento.** O botão já fica escondido. Confirme que o descarte continua e que a mensagem `stock.lot_recalled` aparece se a API recusar.

## 2. Mock igual à API (regras novas da revisão)

Em `src/mocks/supplies/{stock,stock-state,stock-receipts,cold-chain}.ts`:

1. **Encerrar recolhimento:** cada dose do recolhimento só vai ao disponível se nada mais a segura.
   - **Outro recolhimento ativo do mesmo lote** (por vacina e por fabricante podem coexistir): as doses passam a um bloqueio novo dele.
   - **A entrada chegou fora da faixa ou de fornecedor em quarentena** (bloqueio com `receiptId`): voltam a um bloqueio de qualidade (`arrival_temperature` ou `quarantine`).
   - **Vencidos:** continuam bloqueados, como hoje.
2. **Correção de validade aprovada:**
   - lote com recolhimento ativo → `stock.lot_recalled`;
   - quem aprova precisa de `stock.adjust` em **todas** as unidades com saldo do lote. Senão: `access.forbidden`, com o `detail` acima.
3. **Inventário aprovado com falta:** a falta sai primeiro do disponível e depois dos bloqueios ativos do lote (o mais antigo primeiro). O lote com todas as doses bloqueadas aprova o ajuste.
4. **Recebimento com recusas:** a soma dos itens não pode passar do total da nota mais a tolerância (`stock.invoice_total_mismatch`). Sem recusas, a regra de hoje continua.
5. **Correção de leitura de temperatura:** pode vir depois das 24 h, desde que `measuredAt` seja o da leitura corrigida. No formulário de correção, o horário vem fixo da leitura original, sem edição.
6. **Visão da rede:** a unidade com mínimo e sem saldo aparece com 0 e `belowMinimum: true`.
7. **Alertas:** `receipt_without_order` e `receipt_price_above_order` só para quem tem `stock.adjust` na unidade.
   - `receipt_without_order` inclui recebimentos com item de **bonificação**, com a mensagem "NF N recebida com bonificação ou doação".
8. **`stock.conversion_invalid`:** o erro vai em `items.N.lots.0.doses`. A tela mostra no primeiro lote do item.

**Testes Vitest** (`tests/stock/**`): um caso para cada item da seção 2, conferindo também saldo = razão e bloqueios.

## 3. Comandos e relatório

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
WEB_PORT=3210 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre; o Claude roda fora
```

Relatório em `.ai/handoffs/T-0010-codex.md`: resumo, arquivos, o que foi feito por item, o resultado de cada comando, desvios e solicitações ao Claude.
