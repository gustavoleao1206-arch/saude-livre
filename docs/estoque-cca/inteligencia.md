# Inteligência e assistente do estoque

## Auditoria da base fa463cce

| Área e estado encontrado | Rota e consulta | Autorização | Ajuste e teste de preservação |
| --- | --- | --- | --- |
| Indicadores, valores e rankings existentes | `/estoque`, `GET /stock/center` | `stock.read`, informações financeiras apenas com `stock.costs.read` em toda a seleção | Manter em Inteligência → Indicadores. Distinguir potencial de realizado, custo desconhecido de zero, ranking sem aplicações de uma saída medida. Exercitar em `center` e `pending-screens`. |
| Gráficos de estoque, vendas, perdas, compras e projeções existentes | `/estoque/graficos`, `GET /stock/insights` | Estoque, custos e vendas conforme permissões de cada série | Manter 6, 12 e 24 meses. Manter tabela acessível e ligar gráficos a filtros. Testar em `insights-screens`. |
| Assistente consultivo, 14 perguntas determinísticas | `/estoque/assistente`, `GET /stock/assistant/:question` | Estoque nas unidades autorizadas, custos só nas unidades com ambos os acessos | Preservar todas as perguntas e o limite configurável do alerta. Acrescentar a consulta fixa de mais de 60 dias e destacar valor parcial. Conferir `stock-insights`, `assistant-screens` e `insights-mock`. |
| Resumo diário existente | `GET /stock/daily-summary` e rotinas de estoque | Estoque nas unidades autorizadas | Usar os resultados das rotinas existentes com data, pendências e quantidade. Priorizar ocorrências com ação recomendada, efeito e link com o escopo escolhido. |
| Rentabilidade e curva ABC existentes | `/estoque/rentabilidade`, `/estoque/curva-abc`, `GET /stock/profitability`, `GET /stock/abc` | Estoque para quantidades, custos para valores | Manter período, simulação de preço e resultado por vacina, unidade, mês e CNPJ. Acrescentar atalhos nos gráficos e nas tabelas. Testar em `profitability-screens`. |
| Margens, parâmetros tributários, relatórios programados e compras existentes | `/estoque/margens`, `/estoque/relatorios-programados`, `/compras/sugestao`, `/compras/comparativo` | Permissões originais de administração, leitura e compras | Preservar parâmetros, agendamentos, exportações, sugestões e integrações. Não disparar processamento externo no teste. |

## Critérios de leitura

- As respostas são cálculos locais ao sistema. A consulta escolhe uma das perguntas, sem texto livre ou provedor de IA. Nenhuma ação do assistente grava pedido, baixa, bloqueio, aprovação ou transferência.
- O investimento inclui lotes físicos e cadastros pendentes da implantação. Um custo ausente deixa a soma parcial. O valor de venda potencial representa uma hipótese ao preço vigente. A receita realizada vem dos lançamentos de vendas.
- A validade de 30 dias parte do dia na unidade e inclui o 30º dia. O risco de perda considera as saídas previstas por lote. Os cálculos originais de compra, transferência e margem continuam sendo a fonte das respostas.
- O tempo sem saída conta dias completos desde o último movimento de saída física ou, se não houver saída, desde a primeira movimentação. “Mais de 60 dias” exige pelo menos 61 dias completos. O limite do alerta operacional continua configurável.
- Uma transferência sugerida depende de comparação entre pelo menos duas unidades autorizadas. Os nomes das unidades vêm do cadastro, inclusive para Ponta Verde e Serraria. Não há unidades presumidas ou valores fixos na interface.


## Ajustes entregues

O gráfico mensal consulta o razão dos lotes e o dos cadastros pendentes. Para o saldo, a saída da origem e a inclusão no lote se compensam. Para o fluxo, a transferência da pendência ao lote fica fora das entradas e saídas físicas. O custo dos lotes é arredondado por lote e unidade antes da soma. Para pendências, a regra original soma os valores em quatro casas por unidade e vacina e arredonda uma vez para centavos. Na composição, a diferença entre arredondamentos acumulados atribui os centavos sem alterar o custo de origem. Duas doses de R$ 1,0050 na mesma vacina e unidade resultam em R$ 2,01. O teste de composição cobre também custo ausente e duas outras vacinas, cada uma com R$ 0,0050, para um total conhecido de R$ 2,03. O valor sem nenhuma dose precificada aparece ausente. Sem acesso financeiro, valores e custo médio não são enviados nas séries.

A consulta fixa `idle_over_60d` é a 15ª opção. A consulta `no_movement` mantém o limite do alerta. Os atalhos preservam o contexto de unidade nas perguntas, quando o destino admite essa seleção. As respostas de custo consolidam apenas unidades com acesso ao estoque e ao custo. A tela identifica as unidades incluídas.

Os gráficos de faixas de validade, saída, comparação entre unidades e curva ABC abrem as listagens filtradas. O recorte mensal de rentabilidade abre a linha correspondente. Os gráficos de perdas levam ao intervalo do mês, com acessos separados aos movimentos de perda e de falta no inventário. As tabelas oferecem o acesso por teclado. O resumo diário utiliza as rotinas cadastradas, mantém o aviso de dados faltantes e destaca os efeitos e ações das ocorrências apuradas.

Na posição semanal, o físico inclui a origem pendente mesmo quando ainda não existe lote. As novas colunas informam cadastro pendente e doses sem custo. O valor sem custo conhecido fica ausente, o parcial conserva a parte conhecida e o zero documentado é um valor válido. A posição usa uma leitura repetível, sem alterar o histórico salvo dos relatórios anteriores. O perfil e a seleção de unidade restringem também as linhas, as colunas e os totais do CSV.

### Testes de referência

- [API de gráficos e assistente](../../apps/api/test/supplies/stock-insights.e2e.test.ts) cobre origem e período das respostas, escopo autorizado, leitura sem mutação, 60 e 61 dias e validade de hoje até o 30º dia.
- [Cenário B](../../apps/api/test/supplies/stock-pending.e2e.test.ts) confere saldo e custo mensal sem uma segunda entrada durante a regularização.
- [Assistente](../../apps/web/tests/stock/assistant-screens.test.tsx), [gráficos](../../apps/web/tests/stock/insights-screens.test.tsx), [rentabilidade e ABC](../../apps/web/tests/stock/profitability-screens.test.tsx), [perdas](../../apps/web/tests/stock/sanitary-losses.test.tsx) e [resumo](../../apps/web/tests/stock/management-screens.test.tsx) exercitam navegação, filtros, escopo e estados de carregamento.
