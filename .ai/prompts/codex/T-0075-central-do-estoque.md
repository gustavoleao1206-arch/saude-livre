# T-0075 — Central do estoque: painel, estoque atual, lotes e vencimentos, mínimo/ideal/máximo

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0075.json`.
- **Contratos 0.50.0.** O novo é `packages/contracts/src/stock-center.ts`. Leia o arquivo e o teste ao lado
  (`stock-center.test.ts`): importe, não edite. Leia também `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`
  (as regras de cada número estão lá).

## O pedido

Pedido do proprietário (08/12/2026): "analisar, modernizar e aprimorar integralmente o módulo de estoque de vacinas",
começando pela etapa 1: nova interface, painel, estoque por unidade, lotes, validade, físico/reservado/disponível e FEFO.
O pedido quer uma central "visualmente moderna, limpa, intuitiva, responsiva e de alto padrão", com indicadores
clicáveis, filtros e listas que levam direto ao problema. **Nada fictício:** todo número vem da API.

## O que já está pronto (do Claude)

- **A fachada** `useStock().stock` (`apps/web/src/features/stock/data.ts`) ganhou:
  - `stock.center({ unitId?, periodDays? })` → `C.StockCenter`;
  - `stock.centerLots({ unitId?, vaccineId?, band?, periodDays? })` → `C.StockCenterLotList`;
  - `stock.minimums` e `stock.updateMinimums` agora com `idealDoses` e `maxDoses`.
- **O mock** (`src/mocks/supplies/stock-center.ts`) calcula a central do mesmo estado fictício do estoque. Nos testes de
  tela, `src/test/setup.ts` já troca a fachada por ele. Os lotes DEMO vêm do saldo inicial e ficam **sem custo** (contados
  em `unknownCostDoses`): é o estado real de quem implantou com saldo inicial sem custo, mostre-o assim.
- **`C.StockCenter`:**
  - `scope`: `units` (as unidades da consulta), `consolidated` (mais de uma), `periodDays`, `from`, `to`,
    `financial` (o usuário vê valores), `generatedAt`;
  - `kpis.quantity`: `vaccines`, `physical`, `available`, `reserved`, `quarantine`, `inTransit`, `expired`,
    `expiringSoon`, `out`, `critical`, `low`, `excess` (os quatro últimos contam linhas unidade × vacina);
  - `kpis.money` (**`null` sem `financial`**): `costValue`, `saleValue`, `immobilizedValue`, `grossProfit`,
    `weightedMarginPct`, `contributionMarginPct` (sempre `null` nesta etapa), `reservedValue`, `expiringValue`,
    `quarantineValue`, `expiredValue`, `lossValue`, `unknownCostDoses`, `unpricedDoses`;
  - `kpis.management`: `turnover`, `coverageDays`, `ruptureSoon`, `topOutflow`, `bottomOutflow`, `noMovement`,
    `pendingPurchaseOrders`, `pendingPurchaseDoses`, `pendingTransfers`, `lossDoses`, `lossIndexPct`;
  - `rows` (unidade × vacina) e `vaccines` (consolidado por vacina, vazio com uma unidade só): `C.StockCenterRow`, com
    as doses de cada situação, `inTransit`, `transferRequested`, `onOrder`, `minimum`, `ideal`, `maximum`,
    `outflowDoses`, `monthlyOutflow`, `coverageDays`, `ruptureOn`, `nextExpiry`, `lastOutflowAt`, `lastEntryAt`,
    `level`, `flags` e `money` (`null` sem `financial`);
  - `expiryBands`: as 8 faixas (`C.STOCK_EXPIRY_BANDS`) com doses, lotes e valores;
  - `units`: a comparação das unidades.
- **`C.StockCenterLot`:** unidade, `lot` (`StockLotRef`), `band`, `daysToExpiry`, as doses de cada situação,
  `blockOrigins`, `origin` (`kind` em `C.STOCK_LOT_ORIGINS`, nota, fornecedor, quem recebeu), `ledger` (recebido,
  aplicado, transferido, perdido, ajustado, devolvido), `monthlyOutflow`, `riskDoses` (doses que não saem antes de vencer
  pela saída média) e `money`.
- **Rótulos prontos:** `C.STOCK_LEVEL_LABELS`, `C.STOCK_FLAG_LABELS`, `C.STOCK_SITUATION_LABELS`,
  `C.STOCK_EXPIRY_BAND_LABELS`, `C.STOCK_LOT_ORIGIN_LABELS`, `C.STOCK_BLOCK_ORIGIN_LABELS`,
  `C.STOCK_CENTER_PERIODS` e `C.STOCK_CENTER_RULES` (os limites, para o texto de ajuda).

**Regra de ouro:** a tela **não recalcula** indicador nenhum. Ela formata, filtra a lista que veio e soma só para mostrar
um total de colunas que a própria API já devolve por linha (por exemplo, o rodapé de uma tabela).

## O que fazer

### 1. A navegação do estoque (`shared.tsx`, seção 3 do pedido)

Reorganize `stockLinks` em grupos, mantendo os rótulos que já existem (os testes ponta a ponta usam "Aprovações",
"Bloqueios" e "Inventários"):
- **Visão:** "Visão geral" (`/estoque`), "Estoque atual" (`/estoque/atual`, novo), "Lotes e vencimentos"
  (`/estoque/lotes`, novo).
- **Entradas e saídas:** "Recebimentos", "Transferências", "Saldo inicial" (com `stock.receive`, como hoje).
- **Controle:** "Aprovações", "Bloqueios", "Recolhimentos", "Inventários", "Cadeia de frio".
- **Configurações:** "Mínimo, ideal e máximo" (`/estoque/minimos`).
- A `nav` continua com `aria-label="Estoque"`. Marque o link da página atual com `aria-current="page"`.
- No celular, os grupos viram uma lista rolável na horizontal **dentro da própria nav** (a página não rola de lado) ou
  um seletor; escolha o que ficar melhor.

### 2. Visão geral = o painel (`overview.tsx` ou `center/dashboard.tsx`; seção 4)

**Filtros no alto**, num cartão:
- **Unidade:** "Todas as unidades" (só quando o usuário lê o estoque em mais de uma: use `scope.units` de uma consulta
  sem `unitId`, ou `session.units`) e cada unidade. **Padrão:** a unidade ativa.
- **Período:** 30, 90, 180 ou 365 dias (`C.STOCK_CENTER_PERIODS`; padrão 90), explicando "saída média dos últimos N dias".
- "Atualizado às HH:MM" (de `generatedAt`, no fuso da unidade) e o botão **"Atualizar"**.
- **Recarga automática:** a cada 60 segundos e quando a aba volta a ficar visível (`visibilitychange`). Pare o intervalo
  ao sair da página. Sem piscar a tela: mantenha os dados antigos enquanto carrega e mostre um indicador discreto.
- Os filtros ficam na URL (`?unidade=<id>&periodo=90`), para o link ser compartilhável. **Só ids e números.**

**Os indicadores**, em três grupos (`KpiCard` de `components/ds/kpi-card.tsx` ou equivalente). **Cada cartão é um link**
para a lista já filtrada:

| Grupo | Cartão | Leva a |
|---|---|---|
| Quantidades | Vacinas ativas | `/catalogo` |
| | Doses físicas | `/estoque/atual` |
| | Disponíveis · Reservadas · Em quarentena · Vencidas | `/estoque/atual?situacao=…` (`quarantine`, `expired`) ou `/estoque/lotes` |
| | Em trânsito | `/estoque/transferencias` |
| | Vencem em até 30 dias | `/estoque/lotes?faixa=d0_7,d8_15,d16_30` |
| | Sem estoque · Críticas · Baixas · Excesso | `/estoque/atual?situacao=out` (e `critical`, `low`, `excess`) |
| Valores (só com `money`) | Valor em estoque (custo) · Valor de venda · Capital imobilizado · Lucro bruto potencial | `/estoque/atual` |
| | Margem bruta ponderada | `/estoque/atual` |
| | Margem de contribuição | sem link: "Aguardando tributos e taxas" (o valor vem `null`) |
| | Reservado · A vencer · Em quarentena · Vencido · Perdas no período | a lista correspondente |
| Gestão | Giro no período · Cobertura média (dias) · Risco de ruptura em 15 dias · Sem movimentação | `/estoque/atual?situacao=…` (`no_movement`; ruptura: ordene pela data de ruptura) |
| | Pedidos de compra pendentes (e doses) | `/compras` |
| | Transferências pendentes | `/estoque/transferencias` |
| | Perdas (doses e índice %) | `/estoque/bloqueios` |

- Valor `null` (sem saída, sem venda) mostra "—" com uma dica do porquê ("sem saída no período"), nunca zero.
- **Sem custo e sem preço:** quando `unknownCostDoses > 0` ou `unpricedDoses > 0`, um aviso discreto no grupo Valores
  ("120 doses sem custo de entrada não entram no valor" e "40 doses sem preço de venda vigente"), com link para
  `/estoque/lotes` e `/vendas/precos` (ou a página de preços que já existir).
- **Sem `financial`:** o grupo Valores não aparece (nem cartões vazios, nem "R$").

**Os gráficos** (`components/ui/chart.tsx` com `recharts`, e `ChartCard` de `components/ds`):
- **Validade:** barras com as doses por faixa (`expiryBands`), da vencida à de mais de 180 dias, cada barra levando a
  `/estoque/lotes?faixa=<faixa>`. Com `financial`, o valor de custo na dica.
- **Mais e menos saída:** barras horizontais (`topOutflow` e `bottomOutflow`).
- **Comparativo de unidades** (só com `scope.consolidated`): físico, disponível e saída por unidade (`units`), e uma
  tabela com giro, "precisam repor" (`needsRestock`) e os valores.
- Cada gráfico tem a alternativa em texto (uma tabela visível em telas pequenas ou um resumo para leitores de tela).
  Cores do tema (variáveis CSS), legíveis no claro e no escuro; nada de informação só pela cor.

**Os alertas:** a lista de `stock.alerts({ unitId })` que existe hoje (com `alertHref`) fica no painel, abaixo dos
gráficos, com o título "Alertas". Com "Todas as unidades", mostre os alertas da unidade ativa e diga isso.

### 3. Estoque atual (`/estoque/atual`, novo; seções 5, 6 e 7)

- **Filtros:** busca pelo nome da vacina, unidade (como no painel), período, **situação** (múltipla, com
  `C.STOCK_SITUATION_LABELS`: os níveis e as marcas) e, com mais de uma unidade, **"Por unidade" / "Consolidado por
  vacina"** (`rows` × `vaccines`). Tudo na URL (`?situacao=critical,low&unidade=…&visao=consolidado&periodo=90`).
- **A tabela** (`DataTable` de `components/ds` ou `components/ui/table`), com ordenação pelas colunas numéricas:
  - Vacina (e os fabricantes em letra menor); Unidade (na visão por unidade com mais de uma);
  - Físico · Disponível · Reservado · Quarentena · Vencido · Em trânsito · Pedido de compra (`onOrder`);
  - Mínimo / Ideal / Máximo (em "20 / 30 / 60", com "—" no que não existe);
  - Saída mensal · Cobertura (dias) · Ruptura prevista (data; "—" sem saída);
  - Próximo vencimento (lote, data e dias);
  - **Situação:** o selo do nível (`level`) e os selos das marcas (`flags`), com texto (não só cor). Sugestão de cores:
    sem estoque e crítico em vermelho, baixo em âmbar, saudável em verde, excesso em azul; vencido e quarentena com ícone.
  - Com `financial`: Custo médio · Último custo · Preço · Margem bruta (%) · Valor em estoque. "—" no que vier `null`; na
    visão consolidada, preço `null` com preços diferentes entre unidades: "varia por unidade".
- **Ao clicar na linha** (ou Enter), abre o **painel lateral** (`components/ui/sheet.tsx`) com:
  - o resumo da linha (todas as doses, níveis, cobertura, ruptura, última saída e última entrada, fornecedores);
  - os lotes da vacina na unidade (`stock.centerLots({ unitId, vaccineId })`), em ordem de validade, com faixa e risco;
  - os valores (com `financial`);
  - atalhos: "Ver lotes" (`/estoque/lotes?vacina=<id>&unidade=<id>`), "Pedir transferência"
    (`/estoque/transferencias/pedir`), "Sugestão de compra" (`/compras/sugestao`) e "Ajustar mínimo, ideal e máximo"
    (`/estoque/minimos`).
- **Celular:** a tabela vira cartões (vacina, situação, físico/disponível, cobertura, próximo vencimento), com o mesmo
  painel lateral ocupando a tela.
- **Vazio:** "Nenhuma vacina nesta seleção" com o botão para limpar os filtros.

### 4. Lotes e vencimentos (`/estoque/lotes`, novo; seções 8 a 11)

- **As faixas** no alto (`expiryBands` do `stock.center`), como botões de filtro com doses, lotes e (com `financial`)
  valor; várias faixas ao mesmo tempo (`?faixa=d0_7,d8_15`). O filtro por faixa é na tela, sobre a lista que veio.
- **A lista de lotes** (`stock.centerLots`), em ordem de validade. Cada lote é um `article` com o título
  **"<vacina> · <lote>"** (`h3`; os testes ponta a ponta procuram esse título) e:
  - apresentação, fabricante, validade (dd/mm/aaaa) e dias; o selo da faixa;
  - físico, disponível, reservado, quarentena e vencido (só os que não forem zero, além de físico e disponível);
  - as origens dos bloqueios (`C.STOCK_BLOCK_ORIGIN_LABELS`) e "Em recolhimento" quando houver `recall`;
  - **a origem:** "Recebido de <fornecedor> · NF <número> de <data> · por <nome> em <data>", "Saldo inicial",
    "Transferência" ou "Origem não registrada";
  - **a razão do lote:** recebido, aplicado, transferido (saída e entrada), perdido, ajustado e devolvido (só os que não
    forem zero);
  - **o risco:** "N doses podem vencer antes do uso (saída média de X doses/mês)" quando `riskDoses > 0`, em destaque;
    com `financial`, o valor em risco;
  - com `financial`: custo unitário, valor em estoque e valor de venda.
- **As ações do lote** (perda, bloqueio, correção de validade…): reutilize `LotActions` (não edite o arquivo). Ele pede um
  `C.StockBalance` da **unidade ativa**: carregue `stock.balances({ unitId: unidadeAtiva, includeEmpty: "false" })`
  (todas as páginas, como a visão geral faz hoje) e mostre `LotActions` nos lotes da unidade ativa, casando por
  `lot.id`. Lotes de outras unidades ficam só para leitura, com a frase "Para agir neste lote, troque para a unidade
  <nome>". Depois de uma ação, recarregue as duas consultas.
- **Filtros:** unidade (padrão: a ativa), vacina, faixa e "Só com risco de vencer". Tudo na URL.
- **Saem da visão geral e vêm para cá, sem mudar o comportamento:**
  - os **frascos abertos** (`OpenVials`, a seção com `id="frascos-abertos"`; o alerta de frasco vencido passa a levar a
    `/estoque/lotes#frascos-abertos`);
  - as **movimentações** (o razão com os filtros de lote, tipo e período; o `?lote=<id>` que hoje abre a visão geral com o
    lote escolhido passa a valer aqui).
- **`alertHref`:** mova para `center/alert-href.ts` (ou mantenha em `overview.tsx`) e atualize o import em
  `features/notifications/items.tsx`. Os destinos: lote → `/estoque/lotes#<id>`; saldo → `/estoque/lotes#<id>`;
  frasco aberto → `/estoque/lotes#frascos-abertos`; vacina (abaixo do mínimo) → `/estoque/atual?vacina=<id>`; o resto
  como hoje. O `id` de cada `article` de lote é o `lot.id` (como hoje), para o `#<id>` funcionar.
- `/estoque?lote=<id>` (links antigos): redirecione para `/estoque/lotes?lote=<id>`.

### 5. Mínimo, ideal e máximo (`operations.tsx`, `MinimumsPage`; seção 25)

- Título "Mínimo, ideal e máximo". Para cada vacina, três campos de número: **Mínimo**, **Ideal** e **Máximo**
  (`label` "<vacina> — mínimo em doses", "… — ideal em doses", "… — máximo em doses").
- A validação é a do contrato (`C.StockMinimumsUpdateRequestSchema`): mostre as mensagens no campo
  (`minimums.N.idealDoses`, `minimums.N.maxDoses`). Vacina sem mínimo não vai na lista (como hoje); com ideal ou máximo
  e sem mínimo, peça o mínimo.
- **Nunca perca o que já existe:** o "remover" de uma linha zera só aquela vacina e manda as outras com os três valores
  atuais (hoje ele manda só o mínimo: com o contrato novo, isso apagaria o ideal e o máximo das outras).
- Texto de ajuda curto com as regras do nível (`C.STOCK_CENTER_RULES`): crítico abaixo de metade do mínimo ou com
  cobertura menor que 7 dias; baixo abaixo do mínimo; excesso acima do máximo.

### 6. A página inicial (`dashboard.tsx`)

- O bloco "Lotes vencendo em 30 dias" deixa de ser "Ainda sem dados": com `stock.read` na unidade ativa, mostre
  `kpis.quantity.expiringSoon` doses e quantos lotes (soma de `lots` das faixas `d0_7`, `d8_15` e `d16_30` do
  `stock.center({ unitId: unidadeAtiva, periodDays: "90" })`), com link para
  `/estoque/lotes?faixa=d0_7,d8_15,d16_30`. Sem `stock.read`, o bloco não aparece.
- Os outros blocos "Ainda sem dados" ficam como estão. Se quiser, ponha o cartão novo em `stock-expiring.tsx`.
- **Sem "R$" na página inicial** (o teste atual confere): o cartão mostra só doses e lotes.

## Estados, permissões e formatação

- **Carregando:** esqueleto nos cartões e na tabela. **Erro:** `ErrorState` com "Tentar de novo". **Sem permissão:** a
  página do estoque já trata (`StockPage`).
- **Permissão:** a tela não decide se mostra valores pelas permissões da sessão: usa `scope.financial` e `money` da
  resposta. Editar mínimos continua com `stock.settings.manage`.
- **Números:** pt-BR (`1.234 doses`); dinheiro com `formatMoney` ("R$ 1.234,56"); percentual com uma casa ("60,0 %");
  datas dd/mm/aaaa; cobertura em dias com uma casa no máximo.
- **Sem dado pessoal** em URL, `console` ou storage. Nomes de quem recebeu aparecem só na tela.

## Acessibilidade e responsividade

- Teclado em tudo (cartões-link, linhas da tabela, filtros, painel lateral com foco preso e Esc para fechar).
- Selos com texto; gráficos com alternativa em texto; contraste AA no claro e no escuro.
- **375, 768 e 1440 px sem rolagem lateral da página.** Tabelas largas rolam dentro do próprio contêiner (com
  `tabIndex=0` e rótulo) ou viram cartões no celular.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0075.json` (`allowed`). Componentes novos em `apps/web/src/features/stock/center/`.
- **Proibidos:** fachadas (`features/*/data.ts`), `lot-actions.tsx`, mocks, `src/lib`, `components/ui`, `public`, `e2e`,
  `tests/api`, `tests/supplies/data.test.ts` e `packages`. Se precisar de algo da API ou do mock, escreva em "Pedidos ao
  Claude" no handoff e siga com o que existe.

## Testes

- Testes de tela novos em `apps/web/tests/stock/center-*.test.tsx` (com o mock da fachada), cobrindo pelo menos:
  - o painel: os cartões de quantidade com os números do mock; um cartão leva ao link filtrado; o grupo Valores aparece
    para o administrador e **não aparece** para o perfil "aplicador" (sem "R$" na página);
  - a troca de período chama a API com o período novo;
  - o estoque atual: o filtro de situação, a busca, a visão consolidada e o painel lateral com os lotes;
  - lotes e vencimentos: o filtro de faixa, o risco, a origem, as ações só na unidade ativa e a seção
    `#frascos-abertos`;
  - mínimo, ideal e máximo: a mensagem de ideal abaixo do mínimo e o remover que preserva as outras vacinas
    (`apps/web/tests/stock/minimums.test.tsx`);
  - a página inicial com o cartão de lotes vencendo.
- Atualize os testes de tela que quebrarem (`tests/supplies/*screens.test.tsx`, `tests/dashboard/screens.test.tsx`,
  `src/features/dashboard/dashboard.test.tsx`).
- Os testes ponta a ponta (`e2e/**`) são do Claude: ele atualiza os caminhos depois da revisão. Mantenha o título
  "<vacina> · <lote>" nos lotes, o `LotActions` com os mesmos rótulos e a seção `#frascos-abertos`.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0075-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- como cada indicador leva à lista filtrada;
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
