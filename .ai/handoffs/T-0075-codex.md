# T-0075 — Central do estoque (etapa 1)

Implementação na worktree da tarefa, sem commits, dependências novas ou acesso à rede externa. Contratos 0.50.0, fachada, mocks, `LotActions`, primitivas, configurações e backend preservados. Foram lidos `AGENTS.md`, as duas políticas de escopo, `stock-center.ts`, `stock-center.test.ts`, ADR-0045 e os guias locais de Link, navegação/History API, search params e redirect do Next 16.

## Alterações por arquivo

| Arquivo (relativo à raiz) | Alteração |
| --- | --- |
| `apps/web/src/features/stock/shared.tsx` | Navegação em Visão, Entradas e saídas, Controle e Configurações; `aria-current`; rolagem horizontal restrita à nav no celular; permissão existente do saldo inicial preservada. |
| `apps/web/src/features/stock/overview.tsx` | Entrada da central; exportação de compatibilidade de `alertHref`; compatibilidade do parâmetro de lote válido com redirecionamento. |
| `apps/web/src/app/(app)/estoque/page.tsx` | Redireciona links antigos com UUID de lote para `/estoque/lotes?lote=…`; mantém sessão do servidor. |
| `apps/web/src/app/(app)/estoque/atual/page.tsx` **novo** | Rota protegida pela sessão e `StockPage`, com metadados. |
| `apps/web/src/app/(app)/estoque/lotes/page.tsx` **novo** | Rota protegida pela sessão e `StockPage`, com metadados. |
| `apps/web/src/app/(app)/estoque/minimos/page.tsx` | Metadado “Mínimo, ideal e máximo”. |
| `apps/web/src/features/stock/center/url.ts` **novo** | Filtros via History API, atualização reativa e retorno pelo histórico; valida UUIDs. |
| `apps/web/src/features/stock/center/common.tsx` **novo** | Consulta da central e das unidades autorizadas, filtros comuns, atualização automática, estados de carregamento/erro/vazio, formatação, cartões e selos. |
| `apps/web/src/features/stock/center/dashboard.tsx` **novo** | Cartões de quantidades, valores e gestão, avisos de custo/preço ausente e alertas; atualização conjunta da central e dos alertas. |
| `apps/web/src/features/stock/center/charts.tsx` **novo** | Recharts com ChartContainer/ChartCard: validade, mais/menos saída e comparação de unidades; tabelas visíveis como alternativa acessível; links nas faixas; cores do tema e animação desativada. |
| `apps/web/src/features/stock/center/current.tsx` **novo** | Filtros, busca, situações múltiplas, ordenação, visão por unidade/consolidada, tabela com rolagem interna, cartões móveis e Sheet com resumo/lotes/atalhos. Foco volta ao acionador após Esc. |
| `apps/web/src/features/stock/center/lot-card.tsx` **novo** | Lote, origem, razão, situações, bloqueios, recolhimento, risco e valores; desconhecidos como “—”, com aviso de custo não registrado. |
| `apps/web/src/features/stock/center/lots.tsx` **novo** | Faixas múltiplas, vacina, unidade e risco; FEFO da API; LotActions somente para saldos da unidade ativa, carregando todas as páginas; frascos e razão; atualização conjunta de central/lotes/saldos. |
| `apps/web/src/features/stock/center/movements.tsx` **novo** | Livro-razão extraído da antiga visão geral, preservando filtros, paginação, conteúdo e erros. `?lote=<uuid>` inicializa a seleção. |
| `apps/web/src/features/stock/center/alert-href.ts` **novo** | Novos destinos de lote, saldo, frasco aberto e vacina; demais destinos preservados. |
| `apps/web/src/features/notifications/items.tsx` | Importa o resolvedor de alertas do novo arquivo. |
| `apps/web/src/features/stock/operations.tsx` | Três campos por vacina, mensagens do contrato nos índices originais, exigência de mínimo quando há ideal/máximo, leitura sem permissão de gestão e remoção que preserva os três valores das outras vacinas. |
| `apps/web/src/features/dashboard/stock-expiring.tsx` **novo** | Doses e quantidade de lotes em até 30 dias, obtidas da central; sem dinheiro. |
| `apps/web/src/features/dashboard/dashboard.tsx` | Substitui somente o placeholder de estoque; monta o cartão apenas com `stock.read` na unidade ativa. |
| `apps/web/src/features/dashboard/dashboard.test.tsx` | Atualiza a expectativa do cartão inicial e testa sua ausência sem leitura de estoque. |
| `apps/web/tests/stock/center-screens.test.tsx` **novo** | Painel com números da fachada, custos por resposta, links, filtros/histórico, período, recarga/limpeza, erro, pesquisa/situação/consolidação, teclado/Sheet, lotes/risco/origem, ações por unidade, paginação, perda de frasco, links e IDs compartilhados. |
| `apps/web/tests/stock/minimums.test.tsx` **novo** | Ideal/máximo inválidos no campo correto (inclusive após linha sem mínimo), ideal sem mínimo e remoção preservando os demais valores. |
| `.ai/handoffs/T-0075-codex.md` **novo** | Este relatório. |

## Dados, filtros e decisões de interface

- Nenhum indicador é recalculado. A UI filtra/ordena respostas e formata números; a única soma de indicador é a quantidade de lotes das três faixas do cartão inicial, autorizada no pedido.
- Unidade inicial = ativa. A opção de rede vem de `scope.units` de uma consulta sem `unitId`, não de uma suposição sobre permissões de outras unidades. `unidade=0` identifica todas; UUID identifica uma unidade. API recebe `unitId: undefined` para todas.
- Período inicial = 90; aceita somente os quatro períodos do contrato. Links internos e alterações dos filtros preservam unidade/período. Demais parâmetros: `busca` (nome da vacina), `vacina` (UUID), `situacao` (enum), `visao`, `ordenar`, `direcao`, `faixa`, `risco=1` e `lote` (UUID). Nomes de pessoas aparecem somente na origem/razão em tela.
- `available` e `reserved` são filtros adicionais de doses positivas, além das situações do contrato, para cumprir os atalhos dos cartões Disponíveis/Reservadas.
- A atualização ocorre a cada 60 s com aba visível e ao retornar à aba; listeners/intervalos são limpos no desmonte. Mantém a resposta anterior durante recarga da mesma consulta. No painel atualiza também alertas; em lotes atualiza também lotes e saldos.
- Valores dependem de `scope.financial` e de `money`/`financial` nas respostas. O aplicador não recebe cartões vazios nem moedas em painel, listas ou Sheet.
- Na consulta consolidada, o contrato não distingue preço ausente de preços divergentes. A célula nula informa “— · Sem preço único; ausente ou varia por unidade”, sem inventar a causa.
- Frascos e razão continuam operando na unidade ativa; isso está explícito acima das seções. Lotes de outras unidades têm a orientação para trocar a unidade ativa.
- Lotes em uma única unidade mantêm `article.id = lot.id`. Se o mesmo lote aparece em várias unidades na consulta consolidada, a âncora `lot.id` fica na unidade ativa (ou na primeira ocorrência); as demais usam `lot.id-unitId`. Evita IDs duplicados sem perder os links `#<lot.id>`.
- O livro-razão e OpenVials mantêm suas ações. `LotActions` e `open-vials.tsx` não foram alterados.

## Destinos dos indicadores

Os links da central para estoque atual/lotes incluem `unidade` e `periodo`; abaixo estão os demais filtros.

| Indicador | Destino/filtro |
| --- | --- |
| Vacinas ativas | `/catalogo` |
| Doses físicas | `/estoque/atual` |
| Disponíveis / Reservadas | `/estoque/atual?situacao=available` / `reserved` |
| Em quarentena | `/estoque/atual?situacao=quarantine` |
| Vencidas | `/estoque/lotes?faixa=expired` |
| Em trânsito | `/estoque/transferencias` |
| Vencem em até 30 dias | `/estoque/lotes?faixa=d0_7,d8_15,d16_30` |
| Sem estoque / Críticas / Baixas / Excesso | `/estoque/atual?situacao=out` / `critical` / `low` / `excess` |
| Valor em estoque, venda, lucro bruto potencial e margem bruta | `/estoque/atual` |
| Capital imobilizado | `/estoque/atual?situacao=quarantine,expired,no_movement` |
| Margem de contribuição | Sem link; valor nulo e “Aguardando tributos e taxas”. |
| Valor reservado | `/estoque/atual?situacao=reserved` |
| Valor a vencer | `/estoque/lotes?faixa=d0_7,d8_15,d16_30` |
| Valor em quarentena / vencido | `/estoque/atual?situacao=quarantine` / `/estoque/lotes?faixa=expired` |
| Perdas no período (valor), perdas em doses e índice | `/estoque/bloqueios` |
| Giro | `/estoque/atual?ordenar=outflowDoses` |
| Cobertura média | `/estoque/atual?ordenar=coverageDays` |
| Risco de ruptura | `/estoque/atual?ordenar=ruptura`, crescente, datas nulas ao final |
| Sem movimentação | `/estoque/atual?situacao=no_movement` |
| Pedidos pendentes e doses | `/compras` |
| Transferências pendentes | `/estoque/transferencias` |
| Aviso de doses sem custo | `/estoque/lotes` |
| Aviso de doses sem preço | `/vendas/precos` |
| Barras/tabela de validade | `/estoque/lotes?faixa=<faixa>` |
| Tabelas de maior/menor saída | `/estoque/atual?vacina=<uuid>` |
| Unidade no comparativo | `/estoque/atual?unidade=<uuid>` |
| Cartão de vencimentos da página inicial | `/estoque/lotes?faixa=d0_7,d8_15,d16_30&unidade=<ativa>` |

Alertas: lote/saldo → `/estoque/lotes#<id>`; frasco → `/estoque/lotes#frascos-abertos`; vacina → `/estoque/atual?vacina=<id>`. Com todas as unidades, os alertas continuam sendo da ativa e a tela informa seu nome.

## Verificação

Executados na worktree. Lint, typecheck e Prettier terminaram com código 0. A suíte completa terminou com código 1 pelas 11 expectativas legadas listadas em “Pedidos ao Claude”; os 22 testes focados passam. E2E terminou com código 1 antes de iniciar os testes, por bloqueio de porta do sandbox.

```text
$ pnpm --filter @sl/web lint
$ eslint .
[exit 0; sem erros ou warnings]

$ pnpm --filter @sl/web typecheck
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
[exit 0]

$ pnpm exec prettier --check apps/web
Checking formatting...
All matched files use Prettier code style!
[exit 0]

$ pnpm --filter @sl/web exec vitest run tests/stock/center-screens.test.tsx tests/stock/minimums.test.tsx src/features/dashboard/dashboard.test.tsx
Test Files  3 passed (3)
     Tests  22 passed (22)
  Duration  6.30s
[exit 0]

$ pnpm --filter @sl/web test
$ vitest run
Test Files  6 failed | 176 passed (182)
     Tests  11 failed | 3185 passed (3196)
  Duration  42.45s
[ELIFECYCLE] Test failed. See above for more details.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL
[exit 1]

$ WEB_PORT=3200 pnpm --filter @sl/web test:e2e
$ playwright test
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
[WebServer] code: 'EPERM', syscall: 'listen', address: '0.0.0.0', port: 3200
Error: Process from config.webServer was not able to start. Exit code: 1
[exit 1]

$ git diff --check
[exit 0; sem saída]

Conferência local de allowed/forbidden contra .ai/scope/T-0075.json:
Escopo T-0075: 23 arquivos verificados; fora do escopo: []
```

Falhas finais da suíte completa (dumps de DOM omitidos):

```text
FAIL tests/api/supplies-data-layer.test.ts > cobre exatamente as operações das cinco fachadas
  Faltam stock.center e stock.centerLots nos casos esperados pelo teste.
FAIL tests/notifications/screens.test.tsx > monta o link de {}
FAIL tests/notifications/screens.test.tsx > monta o link de {"entityType":"stock_open_vial","kind":"open_vial_expired"}
FAIL tests/stock/open-vials.test.tsx > mostra apresentação, lote DEMO-2, doses, hora da unidade e quem abriu
FAIL tests/stock/open-vials.test.tsx > vencido oferece perda preenchida com openVialId e, ao registrar, recarrega frascos e avisos
FAIL tests/stock/open-vials.test.tsx > sem stock.loss mostra o vencimento, sem botão de perda
FAIL tests/stock/open-vials.test.tsx > vazio informa que nenhum frasco multidose está aberto
FAIL tests/stock/record-actions.test.tsx > mínimo: zera só a vacina escolhida e preserva as outras
FAIL tests/stock/screens.test.tsx > auditor lê estoque mas não vê escrita nem saldo inicial no menu
FAIL tests/stock/screens.test.tsx > falha ao carregar lotes de Movimentos aparece e lote desconhecido não vira Todos
FAIL tests/stock/transfer-alerts.test.tsx > alertHref direciona a entidade stock_open_vial e o aviso open_vial_expired
```

A execução também emite avisos já presentes no ambiente: `vite-tsconfig-paths` detectado, Canvas sem implementação no JSDOM e dimensões zero de gráficos em testes antigos. Os testes novos fixam apenas o contêiner responsivo e exercitam os gráficos reais.

Logs integrais locais: [lint](/tmp/T-0075-lint.log), [typecheck](/tmp/T-0075-typecheck.log), [Prettier](/tmp/T-0075-prettier.log), [testes focados](/tmp/T-0075-targeted.log), [suíte completa](/tmp/T-0075-test.log), [E2E](/tmp/T-0075-e2e.log).


## Pedidos ao Claude

1. **Atualizar os seis arquivos de testes fora do escopo.** A execução completa identifica 11 falhas de expectativa:
   - `tests/api/supplies-data-layer.test.ts`: incluir `stock.center` e `stock.centerLots` em `CASES` (a verificação da superfície da fachada espera esses dois métodos; nenhum desses arquivos foi editado nesta tarefa).
   - `tests/notifications/screens.test.tsx`: dois destinos ainda esperam `/estoque#…`; agora são `/estoque/lotes#…`.
   - `tests/stock/open-vials.test.tsx`: quatro testes ainda montam `OverviewPage` para encontrar frascos. Migrar para `StockLotsPage`; o teste da perda deve verificar recarga da central/lotes/saldos, e verificar alertas separadamente no painel. A perda integrada no destino novo já está coberta em `center-screens.test.tsx`.
   - `tests/stock/screens.test.tsx`: dois testes de lotes/razão ainda montam `OverviewPage`. Migrar para a página de lotes e usar UUID em `?lote=` no teste do lote desconhecido.
   - `tests/stock/record-actions.test.tsx`: expectativa de remoção ainda contém apenas `minDoses`; incluir `idealDoses` e `maxDoses` preservados nas outras vacinas.
   - `tests/stock/transfer-alerts.test.tsx`: atualizar o destino de frasco para `/estoque/lotes#frascos-abertos`.
2. **Executar E2E e revisão visual fora deste sandbox**, após os ajustes de caminhos previstos no pedido. A inicialização do Next na porta 3200 falhou com `listen EPERM`. Não foi possível confirmar em navegador as larguras 375/768/1440, os dois temas ou o contraste medido. A implementação usa cartões no celular, tabela com região focável/rolagem interna, nav com overflow próprio, tokens existentes, foco e movimento reduzido; testes JSDOM não substituem essa inspeção.
3. **Nenhuma dependência ou alteração de contrato/fachada/mock é necessária.** A ambiguidade do preço consolidado nulo está descrita acima e tratada com texto explícito.
