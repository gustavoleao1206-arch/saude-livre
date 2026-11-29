# T-0046 — Telas do M10a e do M10b (multiunidade, 29/11/2026)

## 0. Leitura obrigatória

- `AGENTS.md`, que prevalece sobre este prompt.
- `.ai/architecture/M10-multiunidade.md`: as seções 3, 8.1, 9.1 e 9.2.
- `.ai/decisions/ADR-0024-transferencia-de-estoque-entre-unidades.md`.
- As duas fachadas desta tarefa: `apps/web/src/features/stock/transfers-data.ts` e `apps/web/src/features/sales/other-unit-data.ts`. Elas são do Claude: importe, não edite.
- `apps/web/node_modules/next/dist/docs/` antes de criar rotas novas (Next.js 16).

## 1. Identificação

- **Tarefa:** T-0046.
- **Worktree:** `saude-livre-worktrees/codex-T-0046`.
- **Branch:** `feature/codex-T-0046-telas-multiunidade`, a partir da `feature/claude-m10-m14-m15-analise`.
- **Revisor:** Claude.

## 2. Objetivo

A rede real tem duas unidades no mesmo CNPJ (Serraria e Ponta Verde). Com esta tarefa, a equipe:
- manda vacinas de uma unidade para a outra, com a temperatura da caixa;
- recebe contando sem ver o que saiu;
- resolve a diferença com outra pessoa;
- recebe no caixa de uma unidade o saldo de uma venda feita na outra.

## 3. Decisões do proprietário (29/11/2026)

- **M10-1, conferência cega:**
  - pedido opcional;
  - envio com a temperatura da caixa (2 °C a 8 °C);
  - quem recebe conta cada lote sem ver o enviado;
  - a diferença é resolvida por outra pessoa;
  - fora da faixa na chegada, as doses entram bloqueadas até o RT decidir.
- **M10-2:** a dose avulsa paga vale em qualquer unidade do mesmo CNPJ. A API já trata isso. Esta tarefa não mexe na agenda nem na sala de vacina; as recusas chegam como `dose.other_entity`, pelas telas que já existem.
- **M10-3:** o caixa de outra unidade do mesmo CNPJ acha a venda pelo número e por quem paga, vê só o resumo e recebe na própria sessão.
- **M10-6:** entre CNPJs diferentes, o envio exige a chave da NF-e de transferência (44 posições).

## 4. Telas

### 4.1 Transferências (`/estoque/transferencias`), com `stock.read`

- **Acesso:** um link "Transferências" na navegação interna do estoque (`features/stock/shared.tsx`, onde ficam Recebimentos, Bloqueios e as outras), visível com `stock.read`.
- **Lista** (`list`, com a unidade ativa), em abas:
  - "A receber" (`direction: 'incoming'`, `open: 'true'`);
  - "Enviadas" (`direction: 'outgoing'`);
  - "Todas".
- **Colunas:**
  - número;
  - origem → destino;
  - situação (`STOCK_TRANSFER_STATUS_LABELS`, com cor por situação e texto, nunca só cor);
  - lotes e doses (a soma de `dosesSent`; em branco quando nulo);
  - data do envio;
  - o selo "Entre CNPJs" quando `crossEntity`.
- **Ações no topo:**
  - "Pedir vacinas", com `stock.transfer.request`;
  - "Enviar vacinas", com `stock.transfer`.

### 4.2 Pedir vacinas (`request`)

- **Origem:** escolhida em `units()`, menos a ativa. O destino é a unidade ativa.
- **Vacinas:** linhas com a apresentação e as doses (até `STOCK_TRANSFER_MAX_LINES`), mais a observação.
- **Apresentações:** use as leituras de estoque e catálogo que as telas de estoque já usam.

### 4.3 Enviar (`dispatchDirect`, ou `dispatch` de um pedido)

- **Origem:** a unidade ativa.
- **Destino:** escolhido em `units()`, menos a ativa. No envio de um pedido, o destino e as quantidades pedidas vêm do pedido e podem ser ajustados.
- **Lotes:**
  - vêm do saldo da origem, com a apresentação, o lote, a validade e o disponível, em FEFO, pelas leituras do estoque que já existem;
  - avise o lote com menos de 30 dias de validade (`STOCK_SHORT_EXPIRY_DAYS`);
  - a API recusa o que vence em menos de `STOCK_TRANSFER_MIN_DAYS_TO_EXPIRY` dias (`stock.transfer_lot_short_expiry`).
- **Temperatura da caixa:** em °C, com 1 casa decimal. Fora de `STOCK_TRANSFER_TEMPERATURE_RANGE` (use `isTransferTemperatureInRange`), mostre o aviso antes de enviar. A API recusa com `stock.transfer_temperature`.
- **Chave da NF-e de transferência:**
  - o campo só aparece e é obrigatório quando o `legalEntityId` do destino difere do da origem;
  - aceita a chave com espaços;
  - ajuda: "A NF-e de transferência é emitida fora do sistema, pelo ERP ou pelo contador."
- **Confirmação:** um resumo com o destino, os lotes, as doses e a temperatura.

### 4.4 Detalhe (`get`), com as ações pelo `transfer.can`

- **Cabeçalho:** número, situação, origem → destino, CNPJs (selo), chave da NF-e, temperaturas de saída e de chegada (com o aviso quando `arrivalOutOfRange`) e os carimbos (pedido, envio, recebimento, resolução, recusa e cancelamento, com pessoa, data e motivo).
- **Itens do pedido**, quando houver.
- **Linhas por lote:**
  - vacina, apresentação, lote, validade e enviado;
  - contado e recebido, depois do recebimento;
  - "Venceu na viagem" (`expiredInTransit`);
  - destino da diferença (`STOCK_TRANSFER_RESOLUTION_LABELS`).
- **Receber** (`can.receive`):
  - o formulário pede a contagem de **cada** lote (zero se não chegou) e a temperatura da caixa na chegada;
  - não mostre o enviado. Ele vem nulo da API, e a tela não pode deduzi-lo de outro lugar;
  - explique: "Conte sem olhar a nota. A diferença vai para outra pessoa resolver.";
  - erros: `stock.transfer_count_above_sent` ("Conte de novo"), `stock.transfer_counts_incomplete` e `stock.transfer_self` (quem enviou não recebe).
- **Resolver a diferença** (`can.resolve`):
  - para cada lote com recebido menor que o enviado, escolha "Perda em trânsito", "Encontrada no destino" ou "Ficou na origem";
  - o lote vencido na viagem só aceita a perda;
  - o motivo é obrigatório.
- **Recusar** o pedido (`can.reject`) e **cancelar** (`can.cancel`), com o motivo:
  - em trânsito, o texto diz "As doses voltam para a origem";
  - no pedido, "Desistir do pedido".
- **Conflito de versão** (`resource.version_conflict`) e `stock.transfer_state`: mensagem e recarregar.

### 4.5 Receber de outra unidade (`/vendas/outra-unidade`), com `sales.cash.operate`

- **Acesso:** link "Receber venda de outra unidade" na lista de vendas (`features/sales/list.tsx`), visível com `sales.cash.operate` na unidade ativa.
- **Busca:** a pessoa que paga (pela busca de pacientes que as telas de venda já usam) e o número da venda. Chama `find({ unitId: unidade ativa, number, personId })`.
- **Resultado:**
  - para cada venda: o número, a unidade da venda, os itens (`itemName`, quantidade e total), o total, o pago e o saldo;
  - avise que a consulta fica na auditoria;
  - nenhum CPF.
- **Receber:**
  - o `PaymentForm` de `features/sales/payment.tsx` pede a venda completa, que este caixa não lê. Monte um formulário próprio, com os mesmos campos e a mesma validação (`SalePaymentCreateRequestSchema`; o valor até o saldo), e reaproveite os pedaços que o `payment.tsx` exportar;
  - chame `pay(saleId, input)` da fachada de vendas (`createSalesData`), com a unidade ativa do caixa; a resposta é a venda completa, com o pagamento;
  - sem sessão aberta, a resposta é `cash.session_required`: mostre o link para o caixa;
  - depois do pagamento, imprima o recibo por `printPaymentReceipt(saleId, paymentId)`, com o recibo que já existe (`features/sales/receipt.tsx`). Ele sai com o nome da unidade do caixa.
- **Lista vazia:** "Nenhuma venda deste número para esta pessoa nas outras unidades do mesmo CNPJ."

### 4.6 Auditoria

Em `features/admin/audit-changes.ts`, os rótulos dos campos das ações novas:
- `stock.transfer_requested`, `_rejected`, `_dispatched`, `_cancelled`, `_received` e `_resolved`;
- `sale.viewed_from_other_unit`;
- o campo novo `saleUnitId` de `sale.payment_received`.

## 5. Identidade e acessibilidade

- Siga o design system e as telas do estoque (`features/stock/**`): cartões, tabelas, `Badge` de situação e diálogos de confirmação.
- WCAG 2.2 AA:
  - formulários com rótulo e erro ligado ao campo;
  - foco visível;
  - contraste ≥ 4,5:1;
  - situação com texto além da cor.
- Sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro. Em pt-BR, datas `dd/mm/aaaa` e temperatura com vírgula ("4,5 °C").

## 6. Contratos (somente leitura)

`@sl/contracts` 0.23.0:
- `stock-transfers.ts`:
  - `StockTransfer`, `StockTransferLine`, `StockTransferItem`, `StockTransferUnitOption`;
  - os pedidos e as constantes;
  - `STOCK_TRANSFER_STATUS_LABELS`, `STOCK_TRANSFER_RESOLUTION_LABELS`, `STOCK_TRANSFER_OPEN_STATUSES`;
- `sales.ts`: `SaleOtherUnitQuery` e `SaleOtherUnitList`, e `SalePaymentCreateRequest` (o pagamento de sempre);
- problemas em `problems.ts` (`stock.transfer_*`, `dose.other_entity`), com as mensagens prontas.

## 7. Testes de componente

Troque as fachadas no próprio arquivo de teste: `vi.mock("@/features/stock/transfers-data", …)` e `vi.mock("@/features/sales/other-unit-data", …)`. Não crie mocks em `src/mocks/**`.

Cubra:
- **lista:** as abas, a situação com texto e o selo entre CNPJs;
- **pedido:** origem sem a unidade ativa;
- **envio:** a validação da temperatura, a chave da NF-e só entre CNPJs, o aviso de validade curta e o resumo;
- **recebimento cego:** nenhum número enviado na tela; todos os lotes contados; os erros da API;
- **diferença:** as três escolhas; o lote vencido só com a perda; o motivo obrigatório;
- **ações por `can`:** cada botão aparece só com o seu `can`;
- **outra unidade:** a busca, o resultado com o saldo, a lista vazia, a sessão fechada e o pagamento chamado com a unidade ativa;
- **axe** nas telas novas (claro e escuro).

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 8. Arquivos

- **Permitidos:** os `allowed` de `.ai/scope/T-0046.json`.
- **Proibidos:**
  - os `forbidden` de `.ai/scope/T-0046.json`. Entre eles estão as fachadas, `src/lib/**`, `src/mocks/**`, as telas do caixa, do financeiro, do fiscal, da agenda e da sala de vacina, e o menu lateral (`config/navigation.ts`);
  - dependência nova;
  - `git commit`.
- Se precisar de algo fora do escopo, pare e registre em "Solicitações ao Claude".

## 9. Comandos

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

## 10. Critérios de aceite

- A transferência inteira pela tela: pedido, envio, recebimento cego, diferença resolvida por outra pessoa, recusa e cancelamento. As ações aparecem só pelo `transfer.can`.
- O enviado nunca aparece para quem vai receber, nem deduzido.
- A chave da NF-e só aparece entre CNPJs; a temperatura fora da faixa é avisada antes de enviar.
- O caixa acha a venda de outra unidade do mesmo CNPJ, vê só o resumo e recebe na própria sessão.
- Nenhum CPF nas telas novas.
- Acessível e responsivo, em pt-BR.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.

## 11. Relatório (`.ai/handoffs/T-0046-codex.md`)

- O que foi feito, por tela.
- Os arquivos alterados.
- Os comandos executados, com a saída resumida (número de testes).
- O que ficou de fora e por quê.
- "Solicitações ao Claude".
