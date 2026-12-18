# ADR-0053 — Custo médio por produto e CNPJ, gravado em cada saída do estoque

- **Situação:** aceita (18/12/2026). Etapa 2 do Lucro Real (ADR-0052). Contratos 0.67.0.
- **Pedido do proprietário (18/12/2026):** média ponderada móvel por produto e por CNPJ; cada saída grava o custo unitário
  exato na movimentação, para o custo do serviço prestado.
- **Migração:** `20261218190000_estoque_custo_medio_por_cnpj`, aditiva. Só vai ao ar com o backup e o OK dele.

## 1. Por que mudar

Até aqui, nenhuma saída guardava custo. Painel, rentabilidade, central e relatórios refaziam a conta na hora, pela média
dos recebimentos **daquele lote**. Se uma nota chegasse ou fosse estornada depois, o custo de um mês já fechado mudava. Com
o Lucro Real, o custo da dose aplicada reduz o IRPJ e a CSLL, e precisa ser um número só, que não muda.

## 2. A regra

1. **Média ponderada móvel por apresentação e por CNPJ** (RIR/2018, arts. 305 e 307). Unidades do mesmo CNPJ dividem a
   mesma média; CNPJs diferentes, matriz e filial inclusive, têm médias separadas.
2. **A entrada com custo recalcula a média.** A nota entra pelo custo de aquisição por dose.
3. **A saída leva a média do momento** e grava na própria linha do livro-razão o custo por dose, o total e a ordem. O
   livro-razão só recebe inclusão: esse custo não muda mais.
4. **O que volta leva o custo que tinha saído:** estorno de aplicação, envio cancelado e recebimento de transferência. A
   filial recebe a dose pelo valor que saiu da matriz.
5. **Ajuste de inventário para mais** entra pela média do momento.
6. **Estorno de um recebimento:** a posição volta ao valor que teria sem aquela nota. A conta é refeita a partir dela, sem
   tocar no custo das saídas já gravadas. A diferença entre o que elas levaram e o que levariam é ajuste do período do
   estorno, e será lançada na etapa 5.
7. **Dose sem custo conhecido não entra na média.** O sistema não inventa valor: ela aparece como "sem custo" até alguém
   informar o custo. Numa saída de lote misto, as doses com custo saem primeiro.

### Ponto de partida

É o estoque do dia em que a migração rodar, lote a lote, pelo custo que o sistema já conhecia: a média dos recebimentos não
estornados ou, sem recebimento, o custo do saldo inicial aprovado. As saídas anteriores **não são recalculadas** e aparecem
como "sem custo gravado".

## 3. Como fica guardado

| Onde | O quê |
|---|---|
| `stock_cost_positions` | Doses com custo e o valor delas, por CNPJ e apresentação |
| `stock_cost_adjustments` | O ponto de partida e os custos informados depois (só inclusão) |
| `stock_balances.uncosted` | Doses sem custo de cada lote na unidade |
| `stock_movements` | `unit_cost`, `total_cost`, `uncosted_doses`, `cost_seq` e a saída de origem (`cost_source_id`) |

- **Quem escreve é só o banco:** `stock_post` e `stock_cost_inform`. A API informa o documento, nunca a média.
- **Trava por CNPJ**, sempre a primeira: CNPJ → número do lote → bloqueio → saldo. Sem isso, duas saídas ao mesmo tempo em
  unidades do mesmo CNPJ poderiam gravar a mesma média.
- **Valor da posição = ajustes + entradas − saídas, sempre.** A conferência diária do estoque compara também o custo
  (`stock_cost_divergences`) e registra `stock.cost_divergence` na trilha, sem corrigir sozinha.
- **Troca de versão sem parada:** os parâmetros novos de `stock_post` têm valor padrão. A versão anterior da API continua
  lançando durante a publicação.

## 4. Uma só conta de custo

| Leitura | De onde vem |
|---|---|
| Aplicação, perda e descarte (painel, saídas, REL-04, rotinas) | O custo gravado na saída |
| Estoque de hoje (central, validade, curva ABC, margens) | A média de hoje do CNPJ × doses com custo |
| Estoque no fim de um período (REL-02, gráficos por mês) | A média do CNPJ naquele momento, refeita pelos lançamentos |
| Venda (rentabilidade) | O custo gravado na aplicação de cada dose |

- **Dose vendida e ainda não aplicada** entra na rentabilidade pela média de hoje, e a tela avisa que é estimativa. O custo
  passa a ser o definitivo na aplicação.
- **Período que terminou antes desta etapa** não tem custo: o relatório avisa e traz zero.
- `lot-cost.ts` saiu. A leitura nova é `stock-costs.ts`.
- **Sem mudança:** o repasse entre empresas diferentes (ADR-0030) segue pelo custo do lote; o último custo de compra e a
  oferta de pacotes também não mudaram.

## 5. Custo informado depois

- `GET /stock/costs` (`stock.costs.read`): a média por apresentação e CNPJ, e os lotes com doses sem custo.
- `POST /stock/costs/inform` (`stock.adjust` e `stock.costs.read`, com motivo): vale para todas as doses sem custo daquele
  lote na unidade. Se a quantidade mudou desde a leitura, é recusado. Uma vez informado, não se altera por aqui.
- A trilha (`stock.cost_informed`) guarda o custo, a média antes e a média depois.
- As saídas já feitas sem custo continuam sem custo gravado.

## 6. Limites conhecidos

- **Frete, seguro e imposto da nota:** a etapa usa o custo por dose que o recebimento já calcula. O tratamento de cada
  parcela (crédito de CBS/IBS, por exemplo) é da etapa 3.
- **Regularização de um lote que já existe com custo documentado** continua recusada (ADR-0045). Para esse caso, use o custo
  informado.
- **Ajuste de inventário para menos e falta no transporte** gravam custo, mas o painel ainda não os soma como perda. A conta
  contábil de cada um é decidida na etapa 5.
- **Pacotes:** receita e custo no mês de cada dose aplicada entram na etapa 4.
