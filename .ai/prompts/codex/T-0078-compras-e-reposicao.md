# T-0078 — Compras e reposição: sugestão de compra corrigida, cotações, comparativo de fornecedores, mínimo sugerido e sugestão de transferência

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0078.json`. **Outra tarefa do Codex (T-0079: rentabilidade, margens, simulador e curva
  ABC) corre ao mesmo tempo**: não toque em `features/stock/shared.tsx` (a navegação do estoque é dela) nem em
  `features/stock/profitability/**`.
- **Contratos 0.53.0.** Leia `packages/contracts/src/stock-intelligence.ts`, `packages/contracts/src/purchase-quotes.ts`
  e `packages/contracts/src/purchase-suggestions.ts` (importe de `@sl/contracts`; não edite).
- Leia a seção "Decisão (etapa 3…)" de `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`: as regras e as
  fórmulas de cada tela estão lá.

## O pedido

O proprietário aprovou a etapa 3 do estoque em 09/12/2026: inteligência comercial e financeira. Esta tarefa cobre a
parte de **compras e reposição**: compras inteligentes, estoque mínimo automático, previsão de ruptura, sugestão de
transferência e comparativo de fornecedores. A outra metade (custos, margens, preço, curva ABC) é a T-0079.

O pedido proíbe, entre outras coisas:
- **compra automática** sem autorização e **transferência automática** sem aprovação;
- **previsão fictícia** ou precisão artificial (mostre a conta e os dados que faltam; nunca invente);
- **contar pedido como estoque físico** disponível;
- indicador fictício, integração simulada e **botão que não faz nada**.

**Tudo que a tela mostra vem da API.** As telas só **preenchem formulários** (pedido de compra, cotação, mínimos,
pedido de transferência) e uma pessoa confirma. Nada é gravado sem um clique de confirmação.

## O que já está pronto (do Claude)

### Fachadas

**`createPurchaseSuggestionsData(session).list({ unitId, coverageDays })`** → `C.PurchaseSuggestionList`
(`features/purchases/suggestions-data.ts`, já usada pela tela de hoje). A resposta ganhou (0.53.0):
- na lista: `today` (dia na unidade) e `financial` (custos visíveis);
- em cada item:
  - `outflow` `{ d30, d60, d90, d365 }` (saída líquida: aplicações menos estornos), `historyDays`, `history`
    (`none` | `short` | `ok`), `dailyAverage` e `lastYearSamePeriod` (informação, fora da conta);
  - `demand` (a MAIOR entre `coverageNeed` e agendadas + vendidas: nunca a soma);
  - `expiringBeforeUse` (vencem antes do uso: não contam) e `usable`;
  - `transferable` (outras unidades podem mandar) e `suggestedBeforeTransfers`; `suggestedDoses` já desconta o
    transferível;
  - `ruptureOn`, `ruptureRisk` (a ruptura vem antes de um pedido feito hoje chegar) e `buyBy` (último dia para pedir);
  - `coverageAfterDays`;
  - `supplier` (último recebimento) e `leadTime` (`days`, `samples`, `basis` → `C.LEAD_TIME_BASE_LABELS`);
  - `lastCostPerDose` e `estimatedCost` (nulos sem `financial`; **não é cotação**).

**`createPurchaseQuotesData(session)`** (`features/purchases/quotes-data.ts`, nova):
- `list({ unitId?, status?, cursor?, limit? })` → `C.PurchaseQuotePage` (página de 25);
- `get(id)` → `C.PurchaseQuote`;
- `create(input: C.PurchaseQuoteCreateRequest)` → `C.PurchaseQuote` (manda a `Idempotency-Key` sozinha);
- `registerResponse(id, supplierId, input: C.PurchaseQuoteResponseRequest)` → `C.PurchaseQuote` (substitui a proposta
  anterior do fornecedor; `declined` = não cotou);
- `placeOrders(id, { version, selections: [{ itemId, supplierId }] })` → `C.PurchaseQuoteOrderResult` (gera um
  **rascunho** de pedido de compra por fornecedor; a cotação fecha);
- `cancel(id, { version, reason })` → `C.PurchaseQuote`;
- **`quoteCsv(quote)`** → texto CSV do pedido de cotação para os fornecedores (separador `;`, BOM, fórmulas
  neutralizadas, sem preço). O envio ao fornecedor é **manual** (não há canal integrado): a tela oferece baixar a
  planilha e imprimir, e diz isso.
- Erros: `purchase_quote.closed` (409: a cotação já gerou pedidos ou foi cancelada), `resource.version_conflict` (409),
  `validation_failed` com `path` (`respondBy` no passado, `selections.N.supplierId` de quem não cotou o item ou com
  proposta vencida, `prices` vazio em `responded`), `access.forbidden` (sem `purchases.write`).

**`useStock().stock`** (`features/stock/data.ts`), novas:
- `minimumSuggestions({ unitId, serviceLevel?, cycleDays?, leadTimeDays?, leadTimeOverride? })` →
  `C.StockMinimumSuggestionList` (`stock.read`). Cada item: `current` (o cadastrado), `state`
  (`C.STOCK_MINIMUM_SUGGESTION_STATE_LABELS`), `inputs` (a conta toda: histórico, μ, σ, prazo usado e de onde veio,
  validade na chegada, agendadas no ciclo), `suggested` (`safety`, `minimum`, `ideal`, `maximum`, `cappedByShelfLife`;
  nulo fora de `ok`) e `warnings` (`C.STOCK_MINIMUM_WARNING_LABELS`). Na lista: `z`, `capacityKnown: false` e `canApply`
  (pode gravar mínimos: `stock.settings.manage`).
- `transferSuggestions({ horizonDays?, vaccineId?, toUnitId? })` → `C.StockTransferSuggestionList` (`stock.read`).
  Cada item: `from`/`to` (unidade, usáveis, demanda, mínimo, saída média, ruptura; na origem `atRisk` e `surplus`; no
  destino `shortage`, `incoming`, `onOrder`), `doses`, `reasons` (`C.STOCK_TRANSFER_REASON_LABELS`), `lots` (FEFO, com
  `lotId`, `productId`, `lotNumber`, `expiresOn`, `daysToExpiry`, `doses`, `atRiskAtOrigin`), `crossEntity`,
  `avoidedPurchase` (nulo sem `financial`), `canRequest` e `canDispatch`. Na lista: `crossEntityEnabled`,
  `skippedCrossEntity` e `financial`.
- `supplierComparison({ vaccineId?, months? })` → `C.StockSupplierComparison` (`stock.costs.read`; 403 sem). Por vacina,
  os fornecedores com recebimentos no período: custo último/mínimo/médio/máximo por dose, `freightPct`, `leadTime`,
  `shelfLifeDays`, `paymentTermDays`, ocorrências (`refusals`, `priceVarianceAlerts`, `outOfRangeArrivals`, `returns`),
  `monthly` (custo médio por mês) e `bestIn` (`C.SUPPLIER_CRITERION_LABELS`). **São valores históricos dos
  recebimentos, não cotações** — a tela diz isso.

### A API fictícia (testes de tela)

O `src/test/setup.ts` já troca as fachadas pelos mocks (`src/mocks/supplies/stock-intelligence.ts` e
`src/mocks/supplies/purchase-quotes.ts`; o `README.md` da pasta explica). Na massa sintética:
- na MCZ-01 (a unidade ativa do admin), a Hepatite B sai todo dia, a Influenza a cada três dias e a Tríplice viral só
  nos últimos 20 dias (histórico insuficiente);
- o prazo de entrega vem dos pedidos aprovados que já chegaram; sem amostra, `lead_time_unknown` até a tela informar
  um prazo;
- só a MCZ-01 e a ARA-01 são do mesmo CNPJ (a transferência entre CNPJs está desligada). Para ter uma sugestão de
  transferência no teste, ponha sobra na ARA-01 e um mínimo alto na MCZ-01 — veja
  `tests/stock/intelligence-mock.test.ts` (`ensureLot`, `post`, `updateMinimums`);
- as cotações não têm semente: o teste cria a sua.

### Rótulos e regras prontos

`C.PURCHASE_QUOTE_STATUS_LABELS`, `C.PURCHASE_QUOTE_RESPONSE_STATUS_LABELS`, `C.PURCHASE_QUOTE_MAX_ITEMS`,
`C.PURCHASE_QUOTE_MAX_SUPPLIERS`, `C.LEAD_TIME_BASE_LABELS`, `C.STOCK_MINIMUM_SUGGESTION_STATE_LABELS`,
`C.STOCK_MINIMUM_WARNING_LABELS`, `C.STOCK_TRANSFER_REASON_LABELS`, `C.SUPPLIER_CRITERION_LABELS`, `C.SERVICE_LEVELS`,
`C.SERVICE_LEVEL_Z` e `C.STOCK_PLANNING_RULES`. Valide os formulários com os esquemas do contrato
(`C.PurchaseQuoteCreateRequestSchema`, `C.PurchaseQuoteResponseRequestSchema`, `C.PurchaseQuoteOrderRequestSchema`,
`C.PurchaseQuoteCancelRequestSchema`, `C.StockMinimumSuggestionQuerySchema`, `C.StockTransferSuggestionQuerySchema`,
`C.StockSupplierComparisonQuerySchema`).

## O que fazer

### 1. Sugestão de compra corrigida (`/compras/sugestao`, `features/purchases/suggestions/**`)

Mantenha o que a tela já faz (cobertura, embalagens, preço, fornecedor, criar o rascunho do pedido) e mostre os campos
novos sem poluir a tabela:
- **Na linha:** vacina; selo do histórico (`short`: "Histórico de N dias", `none`: "Sem saída em 90 dias");
  disponíveis usáveis; demanda; **sugestão**; ruptura (data, com o selo "Risco de falta antes de chegar" quando
  `ruptureRisk`) e "Pedir até" (`buyBy`).
- **Na conta expandível** (já existe; amplie): saída de 30/60/90/365 dias, média diária, o mesmo período do ano passado
  (quando vier, como informação), agendadas, vendidas sem agendamento, demanda ("a maior entre a média e o
  comprometido"), mínimo, disponíveis, vencem antes do uso, usáveis, pedidos em aberto, transferências a caminho,
  transferível de outras unidades, sugestão antes e depois da transferência, cobertura depois da compra, fornecedor do
  último recebimento e o prazo de entrega (dias, quantos pedidos, a base pelo rótulo). Sem prazo: "Prazo de entrega
  desconhecido". **Nunca preencha o que veio nulo.**
- **Custos:** último custo por dose e custo estimado só com `financial`, com a nota "pelo último recebimento; não é
  cotação".
- **Transferível > 0:** um link "Ver sugestão de transferência" para `/estoque/transferencias/sugestoes` com a vacina
  no filtro (ids na URL são permitidos; nada de dado pessoal).
- **Pedir cotação:** um segundo botão, ao lado de "Criar rascunho do pedido", que abre a criação da cotação (item 2)
  num diálogo **já preenchido** com as apresentações e embalagens das linhas preenchidas. A pessoa escolhe os
  fornecedores (vários), o prazo de resposta, o título e as observações. Criada, vai para `/compras/cotacoes/<id>`.

### 2. Cotações (`/compras/cotacoes`, `/compras/cotacoes/nova`, `/compras/cotacoes/<id>`; componentes em `features/purchases/quotes/`)

**Lista:** número, título, unidade, situação, prazo de resposta, itens, fornecedores e respostas ("2 de 3
responderam"); filtro de situação; "Carregar mais" pelo cursor; botão "Nova cotação" (só com `purchases.write`).

**Nova cotação** (página e o mesmo formulário do diálogo do item 1):
- unidade ativa;
- itens: apresentação (busca no catálogo ativo, como o formulário do pedido de compra) e embalagens;
- fornecedores: busca dos ativos, vários (até 20), sem repetir;
- prazo de resposta (data, não no passado), título e observações;
- erros do contrato no campo e no resumo focado (o padrão das telas de compras).

**Detalhe:**
- **Cabeçalho:** número, título, unidade, situação, criado por/quando; "Pedidos gerados" ou "Cancelada" com quem,
  quando e o motivo.
- **Exportar** (sempre visível): "Baixar planilha (CSV)" com `quoteCsv` (arquivo `cotacao-<número>.csv`) e "Imprimir"
  (a versão para imprimir: os itens com doses por embalagem, embalagens e doses, sem preço e sem custo; use o padrão de
  impressão do projeto, como `features/reports/print.tsx`). Diga: "O envio aos fornecedores é feito por você (e-mail
  ou WhatsApp): o sistema não envia".
- **Fornecedores:** situação de cada um, contato (e-mail e telefone do cadastro), validade da proposta (selo "Vencida"
  quando `expired`), frete, prazo de entrega, condição de pagamento e "Registrar proposta" (só com a cotação aberta).
- **Registrar proposta** (diálogo): respondeu ou "não cotou"; preço da embalagem de cada item (item em branco = não
  cotou aquele item), frete, prazo de entrega (dias), condição de pagamento, validade e observações. Mostre por item o
  total e o preço por dose enquanto digita. A versão vai junto; no 409 de versão, recarregue e avise.
- **Comparação** (grade: itens nas linhas, fornecedores nas colunas):
  - em cada célula, o preço da embalagem e o por dose; o menor preço do item destacado **com texto** ("Menor preço"),
    não só com cor;
  - a referência do último custo por dose do item, quando vier (`lastCostPerDose`), com a diferença;
  - no rodapé: soma dos itens, frete e total de cada fornecedor; "Cotou N de M itens";
  - o resumo de `comparison`: o fornecedor completo mais barato e o total dele, o total da melhor combinação e os itens
    que ninguém cotou;
  - proposta vencida fica visível, marcada e **fora da escolha**.
- **Escolher e gerar os pedidos** (só aberta e com `purchases.write`):
  - a escolha do fornecedor de cada item, entre os que cotaram aquele item com proposta válida;
  - dois atalhos que só **preenchem a escolha**: "Menor preço de cada item" e "Tudo com <fornecedor completo mais
    barato>";
  - "Gerar rascunhos dos pedidos" com confirmação que diz quantos pedidos e para quem, e que **os pedidos seguem a
    alçada de aprovação de sempre e nada é enviado ao fornecedor**;
  - depois: os pedidos gerados com link para `/compras/<id>` (número, fornecedor, total, situação).
- **Cancelar** com motivo (diálogo), só aberta.
- Fechada (pedidos gerados ou cancelada): tudo só leitura, os botões de escrita somem.

### 3. Comparativo de fornecedores (`/compras/comparativo`; componentes em `features/purchases/comparison/`)

- Filtros: vacina (todas ou uma) e meses (3 a 24, padrão 12); o período efetivo (`from`–`to`) e as unidades que
  entraram.
- Por vacina, uma tabela dos fornecedores: recebimentos, doses (e bonificadas), último custo (com a data), mínimo,
  médio, máximo, frete %, prazo de entrega (com o número de pedidos), validade na chegada, prazo de pagamento e as
  ocorrências. Os critérios de `bestIn` viram selos com texto ("Menor custo médio"…).
- A evolução do custo médio por mês (`monthly`) num gráfico pequeno (Recharts e `ChartCard`, como na central do
  estoque), com a tabela equivalente para leitor de tela.
- Uma vacina com um fornecedor só: "Só um fornecedor no período: sem comparação".
- A nota: "Valores dos recebimentos lançados (custo efetivo por dose: produto, desconto, frete, seguro, outras despesas,
  IPI e ICMS-ST). Não são cotações."
- Página com `stock.costs.read`; o 403 mostra a mensagem de sem permissão.
- Na lista de compras (`features/purchases/list.tsx`), ao lado de "Sugestão de compra", os links "Cotações" e
  "Comparativo de fornecedores".

### 4. Mínimo sugerido (`/estoque/minimos`, a `MinimumsPage` de `features/stock/operations.tsx`; componentes novos em `features/stock/replenishment/`)

Acima ou ao lado do formulário de mínimos de hoje, uma seção **"Sugestão do sistema"**:
- parâmetros: nível de serviço (90, 95 ou 99 %, com o z), ciclo de compra (7 a 90 dias, padrão 30), prazo de entrega
  informado (opcional) e "usar este prazo para todas as vacinas" (`leadTimeOverride`);
- por vacina: o cadastrado (mínimo, ideal, máximo) ao lado do sugerido, o estado e os avisos; nos estados sem
  sugestão, o motivo (e no `lead_time_unknown`, o convite a informar o prazo);
- "Ver a conta": histórico (dias, dias com saída, total), μ e σ por dia, prazo usado e de onde veio, desvio do prazo,
  validade na chegada, agendadas no ciclo e a fórmula com os números (segurança = z × √(L × σ² + μ² × σL²); mínimo =
  μ × L + segurança; ideal = segurança + μ × ciclo; máximo = mínimo + μ × ciclo, limitado pela validade);
- a nota: "A capacidade da geladeira não está cadastrada: o máximo não considera o espaço físico."
- **"Usar a sugestão"** (por vacina) e **"Usar todas as sugestões"** só **copiam os números para o formulário** de
  mínimos; a pessoa revisa e clica em "Salvar" (o `PUT /stock/minimums` de sempre). Diga isso na tela. Só com
  `canApply`; sem ele, a sugestão aparece só para leitura.

### 5. Sugestão de transferência (`/estoque/transferencias/sugestoes`; componentes em `features/stock/replenishment/`)

- Filtros: horizonte (7 a 90 dias, padrão 30), vacina e unidade de destino.
- Cada sugestão: origem → destino, vacina, doses, os motivos (rótulos), os lotes pelo FEFO (lote, validade, dias, doses,
  e quantas venceriam na origem), os dois lados (usáveis, demanda, mínimo, saída média, ruptura; sobra e doses em risco
  na origem; falta, a caminho e pedidos no destino) e a compra evitada (só com `financial`).
- `crossEntity`: o aviso "CNPJs diferentes: pede a NF-e da origem e gera o repasse entre as empresas".
- `skippedCrossEntity > 0` com a transferência entre CNPJs desligada: "N pares de unidades de CNPJs diferentes ficaram
  de fora (a transferência entre CNPJs está desligada)".
- **Ações** (só preenchem; a pessoa confirma no formulário de sempre):
  - **"Pedir estas doses"** (`canRequest`): abre `/estoque/transferencias/pedir` com a origem e os itens (apresentação e
    doses, somando os lotes por apresentação) preenchidos;
  - **"Enviar estes lotes"** (`canDispatch`): abre `/estoque/transferencias/enviar` com o destino e as linhas (lote e
    doses) preenchidos;
  - o pedido sai da unidade ativa como destino e o envio, como origem (veja `transfers/create.tsx`). Se a unidade ativa
    não for a certa, a ação fica desabilitada com o motivo: "Troque a unidade ativa para <nome> para pedir" (ou
    "enviar").
  - O preenchimento vai pela URL só com ids e números (ex.: `?de=<unitId>&itens=<productId>:<doses>,…` e
    `?para=<unitId>&lotes=<lotId>:<doses>,…`): **nada de nome de paciente nem dado pessoal**. Em `transfers/create.tsx`,
    leia esses parâmetros só para os valores iniciais; o que não existir na lista (unidade, apresentação ou lote) é
    ignorado, com um aviso.
- Na lista de transferências (`transfers/list.tsx`), um link "Sugestões de transferência".
- Sem sugestão: "Nenhuma transferência sugerida: as unidades cobrem a demanda dos próximos N dias".

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo". **Sem permissão:** a mensagem da página.
- **Valores:** a tela usa `financial` e os campos nulos da resposta, não as permissões da sessão. As ações usam
  `canApply`, `canRequest` e `canDispatch` da resposta; as das cotações, `purchases.write` (a página já pede).
- **Formatos:** números pt-BR, dinheiro com `formatMoney`, preço por dose com 4 casas como nas telas de compras,
  percentuais com 1 casa, datas dd/mm/aaaa.
- **Dados pessoais:** nada em URL, `console` ou storage.
- **Sem precisão artificial:** médias com 2 casas no máximo; prazo "≈ 7 dias (3 pedidos)"; nada de previsão onde a API
  mandou nulo.

## Acessibilidade e responsividade

- Teclado em tudo. Selos com texto. Diálogos com foco preso e Esc. A grade da comparação com cabeçalhos de linha e de
  coluna (`scope`), legível pelo leitor de tela.
- **375, 768 e 1440 px sem rolagem lateral da página.** As tabelas largas rolam no próprio contêiner (com `tabIndex=0` e
  rótulo) ou viram cartões no celular. No celular, a comparação da cotação vira um cartão por item com as propostas
  empilhadas.
- Claro e escuro.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0078.json` (`allowed`).
- **Proibidos:** as fachadas (`features/*/data.ts`, `features/purchases/*-data.ts`), `features/stock/shared.tsx` e
  `features/stock/profitability/**` (T-0079), `lot-actions.tsx`, vendas, agenda, os mocks, `src/lib`, `src/test`,
  `components/ui`, `public`, `e2e`, `tests/api`, os testes de mock e `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Escreva testes de tela (com os mocks da fachada) em `tests/supplies/quotes-*.test.tsx`,
`tests/supplies/supplier-comparison*.test.tsx`, `tests/stock/replenishment-*.test.tsx` e atualize
`tests/supplies/suggestions/**`, `tests/stock/minimums.test.tsx` e `tests/stock/transfers/**`. Cubra pelo menos:
- **sugestão de compra:** os selos de histórico e de risco, a conta com os campos novos, o custo só com `financial`, o
  link da transferência e "Pedir cotação" preenchendo o diálogo e indo para o detalhe;
- **cotações:** criar (com erro de prazo no passado); registrar duas propostas e um "não cotou"; o menor preço marcado
  com texto; os atalhos de escolha; gerar os rascunhos com a confirmação e os links dos pedidos; a cotação fechada só
  leitura; a proposta vencida fora da escolha; o 409 de versão; cancelar; o CSV baixado (troque o
  `URL.createObjectURL`) e "Imprimir" (troque o `window.print`);
- **comparativo:** a tabela, os selos `bestIn`, um fornecedor só e o 403;
- **mínimos:** a sugestão com o prazo informado, "Ver a conta", "Usar a sugestão" preenchendo o formulário **sem
  gravar** (nenhuma chamada a `updateMinimums` até "Salvar") e a leitura sem `canApply`;
- **transferências:** a sugestão com lotes e motivos, a compra evitada só com `financial`, "Pedir" e "Enviar" abrindo o
  formulário preenchido (e o desabilitado com outra unidade ativa) e o aviso dos CNPJs pulados.

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0078-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- como cada tela chega ao formulário que grava (compra, cotação, mínimos, transferência) sem gravar sozinha;
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
