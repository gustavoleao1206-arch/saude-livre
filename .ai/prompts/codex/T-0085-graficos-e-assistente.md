# T-0085 — Gráficos gerenciais e assistente sem IA do estoque

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas (o `recharts` já está no
  projeto: use o mesmo jeito de desenhar dos gráficos da etapa 4, `ChartCard` + `ChartContainer` + `recharts`, como em
  `features/stock/center/charts.tsx` e `features/stock/sanitary/losses.tsx`).
- O escopo está em `.ai/scope/T-0085.json`.
- **Contratos 0.55.0.** Leia `packages/contracts/src/stock-insights.ts` inteiro (`StockInsightsQuerySchema`,
  `StockInsightsSchema`, `STOCK_INSIGHT_MONTHS`, `STOCK_INSIGHT_FORECAST_DAYS`, `STOCK_INSIGHT_FORECAST_METHOD`,
  `STOCK_INSIGHT_HISTORY` e os rótulos, `STOCK_ASSISTANT_QUESTIONS`, `STOCK_ASSISTANT_CATALOG`,
  `STOCK_ASSISTANT_MAX_ROWS`, `StockAssistantAnswerSchema`); importe de `@sl/contracts`, não edite.
- Leia a entrada 0.55.0 de `.ai/contracts/CHANGELOG.md` (a parte de `stock-insights.ts`).

## O pedido

O proprietário aprovou em 12/12/2026 as seções 44 (gráficos e inteligência gerencial) e 45 (assistente de estoque) do
pedido do estoque, **com condições**. Elas valem como critério de aceite:

**Gráficos**
1. Só com dados que o sistema já tem (tudo vem da API pela fachada; nada inventado, nada fixo no código).
2. Nenhum pacote novo: o mesmo desenho dos gráficos da etapa 4.
3. **Cada gráfico com a tabela ao lado** (ou logo abaixo no celular), o gráfico com `role="img"` e um `aria-label`
   que diga o que ele mostra, e **o clique levando ao detalhe** (a barra, o ponto ou a linha da tabela abre a tela de
   origem com os filtros certos).
4. Valores de custo e margem só quando a API manda (`financial: true` nos gráficos; `stock.costs.read` nas margens).
   Sem permissão, a série de dinheiro não aparece (nunca como zero) e um aviso curto diz por quê. As unidades são só as
   que a pessoa vê (a API já filtra).
5. A previsão de demanda e de compras aparece **marcada como estimativa**, com o período e o método (o texto de
   `forecast.method`), sem número apresentado como certo.

**Assistente sem IA**
1. **Só a lista fechada de perguntas**: nenhum campo de texto livre.
2. Nada sai do servidor e nada vai a um provedor: a tela só chama a fachada.
3. Cada resposta mostra a **fonte, o período e a unidade** e respeita as permissões (as perguntas de custo só para quem
   tem `stock.costs.read`).
4. Nenhum nome de paciente nas respostas (a API não manda; não acrescente nada).
5. A resposta **só informa e leva à tela de origem**: não compra, não transfere, não ajusta nada. Nenhum botão de ação.
6. Na tela, diga claramente: "A pergunta livre, com inteligência artificial, depende de uma decisão do proprietário
   (decisão 4). Por enquanto, as respostas saem só desta lista." **Sem botão, sem "em breve", sem promessa.**

## O que já está pronto (do Claude), na fachada `useStock().stock` (`features/stock/data.ts`)

- **`insights({ unitId?, months?, vaccineId? })`** → `C.StockInsights`. Sem `unitId` = todas as unidades em que a
  pessoa lê o estoque (`consolidated`). `months`: "6", "12" (padrão) ou "24". `vaccineId` opcional (uma vacina só).
  - `monthKeys` ("AAAA-MM", do mais antigo ao atual), `from`, `to`, `units`, `vaccine`, `financial`, `notes` (mostre
    todas).
  - `flows[]`: `{ month, entries, outflows, byKind }` (doses; `byKind` com o saldo de cada tipo de movimento, rótulos
    em `C.STOCK_MOVEMENT_KIND_LABELS`).
  - `stock[]`: `{ month, doses, value, averageCost, dosesWithoutCost }` (no fim de cada mês; `value` e `averageCost`
    nulos sem `financial`).
  - `acquisition[]`: `{ month, receipts, doses, averageCostPerDose }` (preço médio de aquisição por dose; nulo sem
    `financial` ou sem recebimento).
  - `sales`: `{ available, rows[{ month, doses, singleDoses, packageDoses }] }` (só com `sales.read`; sem isso,
    `available: false` e uma nota).
  - `forecast`: `{ horizonDays (30), method, rows[{ vaccineId, vaccineName, dailyAverage, committed, demand, usable,
    purchaseNeed, history }] }` (`history` com os rótulos de `C.STOCK_INSIGHT_HISTORY_LABELS`).
  - Erros: `validation_failed` (`unitId`, `months`, `vaccineId`).
- **`assistantAnswer(question, { unitId? })`** → `C.StockAssistantAnswer`: `question`, `label`, `answer` (uma frase),
  `source`, `method`, `period { from, to, label }`, `units`, `generatedAt`, `href` (a tela de origem), `columns`
  (`{ key, label, type, cost }`, com `type` em "text", "integer", "money", "percent", "date"),
  `rows` (até `C.STOCK_ASSISTANT_MAX_ROWS` = 20), `truncated`, `notes`.
  - Erros: `access.forbidden` (pergunta de custo sem `stock.costs.read`), `validation_failed`.
  - O catálogo `C.STOCK_ASSISTANT_CATALOG[q]` traz `label`, `source`, `href` e `costs` (se precisa de custos).
- Para os gráficos que já existem em outras telas (só leitura para você; importe, não edite):
  - `center({ unitId?, periodDays })` → validade por faixa (`expiryBands`), distribuição por unidade (`units`), mais e
    menos saída (`topOutflow`, `bottomOutflow`); o componente `CenterCharts` de `features/stock/center/charts.tsx`
    desenha os três, se couber importar; senão, desenhe no mesmo padrão.
  - `profitability({ unitId?, periodDays })` (`stock.costs.read`) → `byMonth` (margem de contribuição por mês) e
    `rows` (por vacina: `contributionMarginPct` potencial e `realized.contributionMarginPct`).
  - `lossSummary({ unitId?, from, to })` → `byMonth` (evolução das perdas).
  - `catalog.listVaccines` para o filtro de vacina (como em `features/stock/operations.tsx`).
- Telas de detalhe (para os cliques): `/estoque/historico?unitId=…&from=…&to=…&vaccineId=…` (`unitId=0` = todas),
  `/estoque/recebimentos`, `/estoque/atual`, `/estoque/lotes`, `/estoque/rentabilidade`, `/estoque/perdas`,
  `/estoque/curva-abc`, `/compras/comparativo`, `/compras/sugestao`, `/estoque/transferencias/sugestoes`.

## O que fazer

### 1. Página `/estoque/graficos` (componentes em `features/stock/insights/`)

- Título "Gráficos do estoque" e a explicação: "Mês a mês, com o que o sistema registrou. Selecione uma barra ou uma
  linha da tabela para ver o detalhe."
- **Filtros** (na URL, só ids e códigos): unidade (a ativa, uma das que a pessoa vê ou "Todas as unidades"), período
  (6, 12 ou 24 meses) e vacina (todas ou uma).
- **Movimento e valor** (de `insights`):
  - "Entradas e saídas por mês" (barras de doses; o clique num mês abre o histórico daquele mês, com a unidade e a
    vacina do filtro);
  - "Valor do estoque e custo médio" (no fim de cada mês; com `financial: false`, só as doses e o aviso; avise também
    quando houver `dosesWithoutCost`);
  - "Preço médio de aquisição" (por dose, por mês; clique → recebimentos).
- **Vendas e previsão** (de `insights`):
  - "Vendas por mês (sazonalidade)" (avulsas e de pacote; com `sales.available: false`, a nota em vez do gráfico);
  - "Previsão para os próximos 30 dias": título com a palavra **estimativa**, a janela (de hoje até hoje + 30 dias) e o
    texto de `forecast.method` à vista (não escondido num tooltip); por vacina, a saída prevista, os utilizáveis e a
    compra estimada; clique → `/compras/sugestao`. Números com "≈" ou "cerca de", nunca como certos.
- **Margens** (só com `stock.costs.read` em alguma unidade do filtro; de `profitability`, 90 dias):
  - "Margem de contribuição por mês" (`byMonth`);
  - "Maiores e menores margens" (as 5 de cada lado pelas `rows`); clique → `/estoque/rentabilidade`.
- **Distribuição e perdas**: validade por faixa, distribuição por unidade, mais e menos saída (de `center`) e "Perdas por
  mês" (`lossSummary`, mesmo período dos meses; clique → `/estoque/perdas`).
- **Outros gráficos**: links para "Curva ABC" (`/estoque/curva-abc`), "Comparativo de fornecedores"
  (`/compras/comparativo`) e "Rentabilidade" (`/estoque/rentabilidade`), que já têm os seus.
- Rodapé com as `notes` da API e a data da geração.

### 2. Página `/estoque/assistente` (componentes em `features/stock/insights/`)

- Título "Assistente do estoque" e a explicação: "Respostas calculadas com os dados do sistema. Escolha uma pergunta da
  lista." Logo abaixo, o aviso da decisão 4 (texto no item 6 das condições), como texto informativo.
- **A lista das perguntas** (botões ou uma lista de opções; nunca campo de texto), na ordem de
  `C.STOCK_ASSISTANT_QUESTIONS`, com o `label` do catálogo. Sem `stock.costs.read`, as perguntas de custo não aparecem
  e uma linha diz: "As perguntas sobre custo aparecem só para quem vê os custos."
- Filtro de unidade (a ativa, uma das que a pessoa vê ou "Todas as unidades"). Pergunta e unidade na URL
  (`?pergunta=near_expiry&unidade=…`: o código da pergunta e o id; nada mais).
- **A resposta**: a frase (`answer`) em destaque; "Fonte: …", "Período: …" (`period.label`), "Unidades: …", "Como foi
  calculado: …" (`method`) e a hora da geração; a tabela das `rows` com as `columns` (formate por `type`: "money" em
  R$, com 2 casas, ou com as 4 casas quando o valor vier assim, que é o custo por dose; "percent" com "%"; "date"
  dd/mm/aaaa; nulo = "—"); com `truncated`, "Mostrando as 20
  primeiras. Veja tudo na tela de origem."; as `notes`; e o link "Abrir {nome da tela}" para o `href` (e mais nada).
  Se o `method` começa por "Estimativa", mostre um selo "Estimativa".
- `access.forbidden` (alguém abriu a URL de uma pergunta de custo sem permissão): a mensagem de permissão, sem a
  resposta.

### 3. Navegação (`features/stock/shared.tsx`)

- Em "Resultados", acrescente "Gráficos" (`/graficos`) e "Assistente" (`/assistente`). Não mexa no resto.

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo"; os erros de validação junto do filtro.
  **Sem permissão:** a mensagem da página (`stock.read`).
- Números pt-BR (doses inteiras; média por dia com 1 casa), datas dd/mm/aaaa, meses "nov/2026".
- **Dados pessoais:** nenhum; nada em `console` ou storage.

## Acessibilidade e responsividade

- Teclado em tudo (as perguntas, os filtros, as linhas clicáveis das tabelas). O gráfico tem `role="img"` e
  `aria-label` com o resumo (ex.: "Entradas e saídas por mês, de jun/2026 a nov/2026"); a tabela ao lado é a forma
  acessível dos mesmos números (legenda, `scope` nos cabeçalhos).
- Cores com contraste nos dois temas; a série não depende só da cor (legenda com texto).
- **375, 768 e 1440 px sem rolagem lateral da página.** Tabelas rolam no próprio contêiner (`tabIndex=0` e rótulo) ou
  viram cartões. Claro e escuro.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0085.json` (`allowed`).
- **Proibidos:** as fachadas, `features/stock/management/**`, `center/**`, `profitability/**`, `audit/**`,
  notificações, vendas, agenda, compras, os mocks, `src/lib`, `src/test`, `components/ui`, `components/ds`, `public`,
  `e2e`, `tests/api`, os testes de mock e `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Testes de tela (com o mock da fachada) em `tests/stock/insights-*.test.tsx` e `tests/stock/assistant-*.test.tsx`. O
mock já tem as regras (o teste `tests/stock/insights-mock.test.ts` mostra a massa e o relógio). Cubra pelo menos:
- gráficos: cada um com a tabela, o `role="img"` e o rótulo; o clique (na tabela) levando à URL do detalhe; os
  filtros na URL; sem custos, nada de valor nem margem e o aviso; a previsão com "estimativa", a janela e o método; o
  vazio e o erro;
- assistente: a lista fechada (e nenhum `textbox`), as perguntas de custo escondidas sem permissão, a resposta com
  fonte, período, unidade e o link da origem, o selo de estimativa, o `truncated`, o `access.forbidden`, o aviso da
  decisão 4 e que não há botão de ação (comprar, transferir, ajustar).

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0085-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- como as telas tratam as permissões (`stock.read`, `stock.costs.read`, `sales.read`) e as estimativas;
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
