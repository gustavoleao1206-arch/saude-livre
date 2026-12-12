# T-0085 — Gráficos gerenciais e assistente sem IA

## Entrega e escopo

Implementação nas duas rotas solicitadas, com contratos 0.55.0, fachadas existentes e Recharts já instalado. Sem commits, dependências novas, acesso à rede externa ou alterações nos arquivos de integração. `shared.tsx` recebeu somente os dois links em Resultados.

Foram lidos `AGENTS.md`, as duas políticas de escopo, `stock-insights.ts` inteiro, a entrada 0.55.0 do changelog, os gráficos da etapa 4 e os guias locais do Next 16 sobre páginas e History API.

## Alterações por arquivo

- **Novo** `apps/web/src/app/(app)/estoque/graficos/page.tsx`: rota, título e sincronização da sessão com `requireSession`/`SessionSync`.
- **Novo** `apps/web/src/app/(app)/estoque/assistente/page.tsx`: rota, título e sincronização da sessão.
- **Novo** `apps/web/src/features/stock/insights/dashboard.tsx`: filtros por unidade, meses e vacina na URL; consulta `insights`; movimentos, posição de estoque, aquisição, sazonalidade, previsão e notas. Catálogo paginado pela fachada. Validação do contrato e da API junto dos filtros. Rodapé distingue data dos dados de horário local de conclusão da consulta.
- **Novo** `apps/web/src/features/stock/insights/supplementary.tsx`: consultas independentes de rentabilidade (90 dias), central (90 dias) e perdas (mesma janela de meses). Margem mensal, cinco maiores/menores margens potenciais com comparação realizada, validade, distribuição, mais/menos saída e perdas. Explica que estes endpoints abrangem todas as vacinas e identifica as unidades efetivas de rentabilidade.
- **Novo** `apps/web/src/features/stock/insights/chart.tsx`: composição `ChartCard` + `ChartContainer` + Recharts; imagem com descrição, legenda textual, tabela correspondente, caption e cabeçalhos com scope; tabelas com rolagem própria e foco; links por teclado e navegação por clique em barra/célula. Valores nulos permanecem ausentes. Animações desligadas. Cores dos tokens existentes em ambos os temas.
- **Novo** `apps/web/src/features/stock/insights/common.tsx`: seleção de unidades por permissão, formatação pt-BR, limites mensais, URLs de detalhe, filtros acessíveis com erros, esqueleto e estados de erro/permissão. Reutiliza, sem editar, `ErrorState` de `stock/audit/states.tsx`, que já tem o texto solicitado “Tentar de novo”.
- **Novo** `apps/web/src/features/stock/insights/assistant.tsx`: perguntas na ordem do catálogo, sem texto livre; aviso exato da decisão 4; pergunta/unidade na URL; frase, fonte, período, unidades, método, geração, tabela tipada, notas, truncamento e único link da resposta. Nenhuma mutação ou ação operacional.
- `apps/web/src/features/stock/shared.tsx`: apenas “Gráficos” e “Assistente” no grupo Resultados.
- **Novo** `apps/web/tests/stock/insights-screens.test.tsx`: 10 testes de telas, tabelas/imagens, cliques em barra e tabela, teclado, URL/voltar, permissões, previsão, nulos, vazio, erro e validação.
- **Novo** `apps/web/tests/stock/assistant-screens.test.tsx`: 10 testes de lista fechada, ausência de textbox/ações, teclado, procedência, permissão local e `access.forbidden`, estimativa, truncamento, formatação, mudança de unidade, resposta atrasada, vazio, erro e pergunta inválida.

## Permissões e estimativas

- `stock.read`: `StockPage` impede montar o conteúdo e consultar as fachadas sem permissão. A lista de unidades considera a permissão efetiva de cada unidade; a API continua sendo a autoridade.
- `financial`: controla as séries/colunas monetárias de insights e de perdas, independentemente dos valores presentes no payload. Sem isso, aparecem doses e aviso, nunca custo substituído por zero. Doses sem custo são identificadas separadamente.
- `stock.costs.read`: a rentabilidade só é consultada quando existe permissão em alguma unidade da seleção; a API filtra o consolidado e as unidades retornadas ficam explícitas. As perguntas de custo são escondidas conforme a seleção. URL direta sem acesso mostra permissão, sem resposta. Colunas marcadas `cost` também são ocultadas sem acesso.
- `sales.read`: o gráfico de sazonalidade depende de `sales.available`; quando indisponível, mostra aviso e notas da API. Seu detalhe aponta para `/vendas`, a origem dos dados, evitando exigir acesso a custos para consultar vendas.
- Previsão: título com “estimativa”, período de `to` até `to + horizonDays`, método integral recebido da API, valores previstos/usáveis/compra com “≈”, média diária com uma casa e rótulos do histórico do contrato. A janela usa `to`, definido no contrato como hoje no fuso da consulta.
- Assistente: selo quando `method` começa por “Estimativa”; preserva método, fonte, período e unidade da API. Dinheiro respeita duas ou quatro casas recebidas; nulos são “—”. Não há nomes de pacientes acrescentados, console ou storage.
- Nenhum dado é enviado a provedor de IA. As telas só leem as fachadas existentes.

## Verificação executada

Lint, typecheck, suíte completa e Prettier concluíram com código 0. A suíte completa contém **210 arquivos / 3.610 testes aprovados**, incluindo os **20 novos testes**. Os avisos sobre Vite e canvas são saída da suíte existente; nenhuma dependência foi adicionada.

`git diff --check` também concluiu com código 0. A conferência dos caminhos modificados/novos contra `.ai/scope/T-0085.json` passou.

O E2E foi tentado exatamente com `WEB_PORT=3200`; o servidor não abriu a porta por `listen EPERM`. Não houve execução dos cenários nem inspeção visual de 375/768/1440 px ou dos dois temas no navegador. O layout usa `min-w-0`, grade adaptável e rolagem própria das tabelas, mas essa validação visual fica pendente.

### `pnpm --filter @sl/web lint`

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0085/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  210 passed (210)
      Tests  3610 passed (3610)
   Start at  11:02:27
   Duration  41.23s (tests 51%, import 20%, environment 17%, transform 7%, setup 5%)

    Isolate  210 workers spawned · ~472ms startup each (spawn + environment, per file)
             at least ~7.16s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web`

```text
Checking formatting...
All matched files use Prettier code style!
```

### `pnpm --filter @sl/web test tests/stock/insights-screens.test.tsx tests/stock/assistant-screens.test.tsx`

```text
$ vitest run tests/stock/insights-screens.test.tsx tests/stock/assistant-screens.test.tsx
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0085/apps/web


 Test Files  2 passed (2)
      Tests  20 passed (20)
   Start at  11:02:05
   Duration  2.44s (tests 57%, import 20%, environment 14%, transform 5%, setup 4%)
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

```text
$ playwright test
[WebServer] (node:43609) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:43631) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
[WebServer]     at new Promise (<anonymous>) {
[WebServer]   code: 'EPERM',
[WebServer]   errno: -1,
[WebServer]   syscall: 'listen',
[WebServer]   address: '0.0.0.0',
[WebServer]   port: 3200
[WebServer] }
Error: Process from config.webServer was not able to start. Exit code: 1

[ELIFECYCLE] Command failed with exit code 1.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-
  │ livre-worktrees/codex-T-0085/apps/web
```

## Pedidos ao Claude

1. **Integração dos links de detalhe — necessária para fechar o aceite completo.** Os links gerados levam unidade (`unitId`, com `0` para consolidado), `from`/`to` e `vaccineId` quando aplicáveis. Histórico já lê esses parâmetros; estoque atual/lotes usam os seus códigos existentes (`unidade`, `vacina`, `faixa`, `periodo`). Porém recebimentos (`stock/receipts.tsx`), perdas (`stock/sanitary/losses.tsx`), rentabilidade (`stock/profitability/common.tsx`), sugestão de compra (`purchases/suggestions/page.tsx`) e vendas (`sales/list.tsx`) ainda inicializam filtros locais ou usam exclusivamente a unidade ativa. Precisam consumir os parâmetros das URLs para que o destino realmente abra com a seleção solicitada. Os testes desta entrega verificam o destino e os parâmetros emitidos; não declaram essa integração pronta. Esses arquivos são proibidos para esta tarefa e permaneceram intactos. Revisar também os filtros dos atalhos Curva ABC e Comparativo de fornecedores.
2. **Data/hora de geração de insights.** `StockInsightsSchema` não possui `generatedAt`. Para mostrar a geração pelo servidor, acrescentá-lo ao contrato/fachada. Atualmente o rodapé informa honestamente “Dados até …” (API) e “Consulta concluída em …” (relógio do navegador); não inventa uma geração do servidor.
3. **Validação em navegador.** Executar os E2E do Claude e inspecionar claro/escuro em 375, 768 e 1440 px, com atenção à ausência de rolagem lateral da página, rolagem das tabelas, leitura das legendas e links com os filtros aplicados nos destinos. A tentativa local foi bloqueada pelo sandbox, conforme saída acima.

Não há pedido de dependência nova. O filtro de vacina foi aplicado às séries de `insights`; as fachadas complementares não o aceitam, e essa abrangência está explicitada na tela.
