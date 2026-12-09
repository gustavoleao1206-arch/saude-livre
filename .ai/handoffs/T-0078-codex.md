# T-0078 — Compras e reposição

Entrega em 09/12/2026, somente nesta worktree, sem commits, rede externa ou dependências novas. Contratos 0.53.0 e decisão da etapa 3 da ADR-0045 lidos; guias locais do Next 16 para Client Components e page/searchParams consultados. Fachadas, mocks, contratos, segurança, shared.tsx do estoque e profitability não foram alterados.

## O que mudou, por arquivo

- `apps/web/src/app/(app)/compras/cotacoes/page.tsx` — Novo. Rota da lista, sessão sincronizada e guarda purchases.write.
- `apps/web/src/app/(app)/compras/cotacoes/nova/page.tsx` — Novo. Rota de criação da cotação, com a mesma guarda.
- `apps/web/src/app/(app)/compras/cotacoes/[id]/page.tsx` — Novo. Detalhe com params assíncronos do Next 16 e guarda purchases.write.
- `apps/web/src/app/(app)/compras/comparativo/page.tsx` — Novo. Comparativo histórico protegido por stock.costs.read.
- `apps/web/src/app/(app)/estoque/transferencias/sugestoes/page.tsx` — Novo. Sugestões protegidas por stock.read.
- `apps/web/src/app/(app)/estoque/transferencias/pedir/page.tsx` — Lê searchParams assíncronos e repassa somente os parâmetros de preenchimento previstos.
- `apps/web/src/app/(app)/estoque/transferencias/enviar/page.tsx` — Mesmo tratamento de parâmetros para o envio.
- `apps/web/src/features/purchases/list.tsx` — Links de cotações e comparativo junto à sugestão, conforme permissões.
- `apps/web/src/features/purchases/suggestions/page.tsx` — Propaga financial, esqueleto/erro de leitura e diálogo de cotação preenchido pelas apresentações com embalagens; mantém o rascunho de compra.
- `apps/web/src/features/purchases/suggestions/table.tsx` — Linha compacta, histórico, ruptura e pedir até. Conta corrigida pela demanda máxima, saídas, usáveis, validade, transferível, cobertura, fornecedor/prazo e custos condicionados a financial. Link de transferência filtrado.
- `apps/web/src/features/purchases/quotes/common.tsx` — Novo. Fachada memoizada, estados de recurso, números pt-BR, tabela com rolagem interna e formulário POST com validação, erros de campo, resumo focado e bloqueio de cliques repetidos.
- `apps/web/src/features/purchases/quotes/create.tsx` — Novo. Formulário compartilhado pela página e diálogo: catálogo ativo com busca, itens/embalagens, seleção múltipla de fornecedores ativos sem repetição, título, prazo e observações.
- `apps/web/src/features/purchases/quotes/list.tsx` — Novo. Lista da unidade, filtro de situação, contagem de respostas e paginação por cursor de 25 registros.
- `apps/web/src/features/purchases/quotes/detail.tsx` — Novo. Cabeçalho/auditoria, contatos e propostas, CSV, impressão sem valores, seleção por item, atalhos, confirmação dos rascunhos, links dos pedidos e cancelamento com motivo. Fechada somente para leitura; conflito recarrega e avisa.
- `apps/web/src/features/purchases/quotes/response.tsx` — Novo. Registro de proposta/não cotou, preços brasileiros com quatro casas, itens em branco omitidos, total e preço por dose durante a edição; frete, entrega, pagamento, validade e observações.
- `apps/web/src/features/purchases/quotes/comparison.tsx` — Novo. Grade semântica com menores preços em texto, referência/diferença por dose, totais e resumo da API. Propostas vencidas visíveis e marcadas.
- `apps/web/src/features/purchases/quotes/quotes.css` — Novo. Cartão por item com fornecedores empilhados abaixo de 640 px; impressão somente do pedido de cotação, sem preços/custos.
- `apps/web/src/features/purchases/comparison/page.tsx` — Novo. Filtros validados, período/unidades, custos/ocorrências, bestIn, aviso de fornecedor único e valores históricos; gráficos Recharts/ChartCard sem animação e tabelas mensais equivalentes.
- `apps/web/src/features/stock/operations.tsx` — Integra a sugestão acima dos campos de mínimos; versão somente de leitura sem gestão. Mantém confirmação explícita e updateMinimums existente; botão de gravação rotulado Salvar.
- `apps/web/src/features/stock/replenishment/minimums.tsx` — Novo. Parâmetros de serviço/ciclo/prazo, estados, avisos e conta com entradas da API. Aplicação individual/em lote apenas com canApply, via setValue no formulário existente. Sem chamada de gravação.
- `apps/web/src/features/stock/replenishment/transfers.tsx` — Novo. Filtros, motivos, FEFO, origem/destino, custos condicionais, CNPJs excluídos e ações condicionadas a canRequest/canDispatch e unidade ativa. Agrupa doses por apresentação para pedir.
- `apps/web/src/features/stock/replenishment/prefill.ts` — Novo. Valida preenchimento contra unidades/apresentações/lotes carregados, limita linhas, aceita apenas doses inteiras positivas e ignora desconhecidos/repetidos com aviso.
- `apps/web/src/features/stock/transfers/create.tsx` — Usa os parâmetros somente como valores iniciais; preserva formulários e confirmações de pedido/envio. Ignorados são avisados. Nenhuma transferência é criada na navegação.
- `apps/web/src/features/stock/transfers/list.tsx` — Link para sugestões de transferência.
- `apps/web/tests/supplies/suggestions/page.test.tsx` — Atualiza expectativas da conta e cobre histórico/risco, campos novos, financial, link de transferência e diálogo preenchido que cria cotação e navega.
- `apps/web/tests/supplies/quotes-workflow.test.tsx` — Novo. Criação/prazo passado, duas propostas/não cotou, menores preços, atalhos sem escrita, confirmação e links dos rascunhos, fechamento, vencimento, conflito de versão, cancelamento, CSV, impressão e cursor/filtro.
- `apps/web/tests/supplies/quotes-accessibility.test.tsx` — Novo. Axe no formulário, detalhe e diálogo em claro/escuro; teclado, foco preso, Escape e restauração do foco.
- `apps/web/tests/supplies/supplier-comparison.test.tsx` — Novo. Tabelas, selos bestIn, fornecedor único, tabela mensal equivalente, filtros e 403.
- `apps/web/tests/stock/minimums.test.tsx` — Prazo informado, conta, cópia individual/em lote sem updateMinimums até Salvar e canApply falso, além das validações existentes.
- `apps/web/tests/stock/replenishment-transfers.test.tsx` — Novo. Massa sintética com sobra na ARA-01 e mínimo alto na MCZ-01: lotes/motivos, financial, URLs de pedido/envio, unidade ativa incorreta e CNPJs excluídos.
- `apps/web/tests/stock/transfers/screens.test.tsx` — Preenchimento do pedido e envio, aviso de ids ignorados, nenhuma gravação automática e preservação da edição quando os parâmetros mudam.

## Caminhos até a gravação e confirmação humana

- **Compra:** `/compras/sugestao` recebe a conta pronta da API. Embalagens/preços/fornecedor continuam editáveis. Apenas **Criar rascunho do pedido** chama a criação existente e navega ao pedido; as alçadas permanecem as de sempre. Pedidos em aberto são exibidos separados do físico.
- **Cotação:** **Pedir cotação** só abre o diálogo, com apresentações e embalagens (preço não é requisito para cotar). A página `/compras/cotacoes/nova` reutiliza o formulário. Só **Criar cotação** grava. No detalhe, **Salvar proposta** registra a resposta com versão; os atalhos apenas alteram a seleção local. **Gerar rascunhos dos pedidos** abre uma confirmação com quantidade de pedidos, fornecedores e aviso sobre alçadas/nenhum envio; somente **Confirmar e gerar rascunhos** chama placeOrders. Cancelamento exige motivo e confirmação. CSV e impressão são exportações manuais, sem envio integrado.
- **Mínimos:** o GET da sugestão nunca grava. **Usar a sugestão** e **Usar todas as sugestões** copiam os três números via setValue; a pessoa revisa, marca a confirmação existente e clica em **Salvar**, que usa o updateMinimums de sempre. canApply controla os atalhos.
- **Transferência:** os links só transportam ids e doses. O pedido agrupa os lotes por apresentação; o envio conserva os lotes FEFO. O formulário aceita apenas opções presentes nas listas carregadas, avisa o que ignorou e não reaplica a URL sobre a edição. **Confirmar pedido** e o fluxo existente **Revisar envio → Confirmar envio** são os únicos caminhos de gravação. Unidade ativa incorreta desabilita a ação e explica qual unidade usar.
- **Comparativo:** somente leitura dos recebimentos; não cria cotação nem altera fornecedor/preço.

## Verificação

Execuções finais abaixo, com saída capturada. A primeira execução integral detectou ausência de method="post" no novo formulário; corrigido e suíte integral executada novamente com sucesso.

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

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0078/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  195 passed (195)
      Tests  3360 passed (3360)
   Start at  11:02:56
   Duration  33.29s (tests 51%, import 21%, environment 19%, setup 6%, transform 4%)

    Isolate  195 workers spawned · ~473ms startup each (spawn + environment, per file)
             at least ~6.63s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web`

```text
Checking formatting...
All matched files use Prettier code style!
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

```text
$ playwright test
[WebServer] (node:91488) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:91512) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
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
  │ livre-worktrees/codex-T-0078/apps/web
```

Lint, typecheck, os **3.360 testes em 195 arquivos** e Prettier encerraram com código 0. E2E encerrou com código 1 antes dos testes: o sandbox recusou listen em 0.0.0.0:3200 (EPERM). Não houve alteração nos testes e2e.

Axe de componentes passou em claro/escuro, incluindo foco preso no diálogo e Escape. Como nos testes existentes, color-contrast fica desabilitado no JSDOM; os avisos de canvas são do ambiente. Isso não substitui a inspeção visual em navegador. As tabelas usam contêineres com rolagem própria, tabIndex e rótulo; a comparação vira cartões no celular; os botões novos quebram textos longos. **Não foi possível confirmar visualmente 375/768/1440 px nem medir contraste no navegador** por causa do bloqueio do servidor local.

`git diff --check` passou. Conferência dos 31 arquivos de aplicação/testes contra allowed/forbidden de `.ai/scope/T-0078.json`: nenhum fora do escopo. Este relatório é o único arquivo adicional em `.ai`.

## Pedidos ao Claude

- Executar os E2E e conferir 375, 768 e 1440 px, claro/escuro, impressão e contraste em ambiente que permita iniciar o servidor. Aqui o comando obrigatório foi tentado e bloqueado por EPERM.
- Nenhuma alteração de contrato, fachada, API, mock ou dependência foi necessária. Nenhuma dúvida de regra pendente.
