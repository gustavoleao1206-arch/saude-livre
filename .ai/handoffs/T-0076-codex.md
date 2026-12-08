# T-0076 — Automação operacional do estoque

Entrega na worktree da tarefa, sem commits, dependências novas ou acesso à rede externa. Contratos 0.51.0, fachadas, mocks, agenda e `lot-actions.tsx` somente lidos/importados. Foram lidos os dois AGENTS.md, o escopo da tarefa, a decisão da etapa 2 no ADR-0045, `gs1.ts`, `gs1.test.ts`, `stock-automation.ts` e os guias locais de `use client` e `page` do Next 16.

## Arquivos novos

| Arquivo (relativo a apps/web) | Entrega |
|---|---|
| `src/features/stock/scan/code-reader.tsx` | Leitor reutilizável: Enter sem submit; GS por GroupSeparator ou Ctrl+]; `parseGs1`; resumo sem série; foto pelo seletor nativo; escolha entre códigos; avisos e anúncio educado. |
| `src/features/stock/scan/inventory-reader.tsx` | Busca local por lote/apresentação, foco e rolagem até a contagem; inclusão explícita de lote encontrado, sem preencher doses. |
| `src/features/stock/scan/lookup.tsx` | Consulta pela fachada `stock.scan`, saldos/origens/avisos da resposta e links para os lotes. |
| `src/features/stock/automation/receipt-queue.tsx` | Fila em memória, estados por arquivo, detecção de chave repetida, troca/descarte com confirmação de mudanças, avanço após lançamento, tratamento de já lançada, aviso de pendências ao sair. Respostas antigas de leituras não substituem documento novo. |
| `src/features/stock/automation/common.tsx` | Filtros de unidade/vacina apoiados na API, esqueleto e ErrorState reutilizado. |
| `src/features/stock/automation/reservations.tsx` | Central somente de leitura, resumo e avisos clicáveis, por vacina, divergências sem dono, agenda, fuso da unidade e nome conforme resposta. |
| `src/features/stock/automation/outflows.tsx` | Período/tipo/unidade/vacina na URL, totais independentes do tipo, estornos separados, cursor, origem e custos condicionados a financial. |
| `src/features/stock/automation/supplier-codes.tsx` | Filtro de fornecedor, tabela com histórico de vínculo e exclusão com confirmação; permissão de catálogo na rede. |
| `src/app/(app)/estoque/reservas/page.tsx` | Rota protegida com requireSession e SessionSync. |
| `src/app/(app)/estoque/saidas/page.tsx` | Rota protegida com requireSession e SessionSync. |
| `src/app/(app)/estoque/codigos-do-fornecedor/page.tsx` | Rota protegida com requireSession e SessionSync. |
| `tests/stock/automation-reader.test.tsx` | Enter, separadores de teclado, foto com um/vários/nenhum código e ausência de série no resumo. |
| `tests/stock/automation-receipts.test.tsx` | Duas notas lançadas sucessivamente, repetição, casamento por vínculo existente, conflito, sugestões sem seleção, fallback, retenção, conferência pelo leitor, duplicata da API, confirmação ao trocar e prevenção de envio durante identificação. |
| `tests/stock/automation-application.test.tsx` | Seleção do lote oferecido, divergência de validade e limpeza da seleção ao ler lote fora da lista. |
| `tests/stock/automation-count-transfer.test.tsx` | Contagem completa/diária com foco e encontrado; ausência de saldo/scan na contagem; transferência com lote local e diagnóstico de vencido. |
| `tests/stock/automation-pages.test.tsx` | Reservas, avisos, privacidade e divergência; totais/tipo/cursor/financial/período das saídas; códigos e confirmação; permissão; consulta por código; recuperação de erro. |

## Arquivos alterados

| Arquivo (relativo a apps/web) | Alteração |
|---|---|
| `src/features/stock/receipt-document.tsx` | Seletor aceita múltiplos XML; PDF/foto continuam individuais; delegação para fila com controle de resposta obsoleta. |
| `src/features/stock/receipt-form.tsx` | Fila integrada; casamento ao ler a nota e mudar fornecedor; métodos, conflitos e sugestões; campos fiscais preservados; aviso de vínculo manual; retenção validada e resumida; conferência por código. Mantém fornecedor ao avançar entre notas do mesmo emitente e recarrega opções dos pedidos após lançamento. |
| `src/features/applications/flow.tsx` | CodeReader no passo Lote usando somente o.lots; alerta de validade sem impedir registro. |
| `src/features/stock/inventories.tsx` | Leitor acima da contagem, destaque da linha e integração com os lotes encontrados. |
| `src/features/stock/daily-check.tsx` | Destaque e abertura da seção de outros lotes quando o leitor seleciona uma linha nela. |
| `src/features/stock/transfers/create.tsx` | Leitura na seleção de lotes; completa linha vazia ou acrescenta linha; diagnóstico pela API somente quando lote não está disponível; impede duplicar linha por leitura repetida. |
| `src/features/stock/center/lots.tsx` | Painel Consultar pelo código na unidade ativa. |
| `src/features/stock/shared.tsx` | Links Saídas/Reservas/Códigos do fornecedor; permissão de rede no link e na página de códigos; mantém aria-current. |
| `src/features/stock/operations.tsx` | Origem expired informa “Termina só pelo descarte”, inclusive quando canRelease significa poder descartar. |
| `tests/stock/receipt-document.test.tsx` | Sugestão da DANFE sem GTIN aguarda decisão; XML inválido fica no histórico da fila; preservados testes de respostas antigas. |
| `tests/stock/receipt-installments.test.tsx` | Confirma sucesso na fila, preservando a verificação das duplicatas enviadas/invalidadas. |
| `tests/stock/screens.test.tsx` | Expectativas de XML lançado/duplicado/não lido e espera pela identificação antes de reimportar. |
| `tests/stock/transfers/screens.test.tsx` | Mock parcial da fachada preserva as funções reais de leitura de código usadas pelo componente. |

`receipts.tsx` não precisou mudar: a lista e o detalhe existentes continuam sendo os destinos dos links da fila.

## Como cada leitura usa o código

- **Recebimento:** `parseGs1` local; confere GTIN da apresentação, normaliza o lote e compara a validade. Marca a linha conferida ou preenche um lote sem doses se a nota não trouxer rastro; lote estranho gera aviso. Nunca lança pela leitura. A identificação dos itens da nota é outra chamada, `matchReceiptItems`, com código do fornecedor/GTIN/ANVISA/descrição; nome apenas sugere. A confirmação fica desabilitada enquanto a chamada está pendente; falha permite continuar com GTIN local.
- **Aplicação:** procura apenas em `o.lots`. Lote ausente/ambíguo não é selecionado; a seleção anterior é limpa. Não chama `stock.scan`, não amplia a lista permitida e não realiza baixa antes do registro já existente.
- **Inventário e contagem diária:** busca nas linhas carregadas, com GTIN confrontado com o catálogo quando presente. Foca o campo, rola e destaca; encontrado exige botão explícito e doses manuais. Não chama `stock.scan` nem mostra saldo esperado/físico/disponível.
- **Transferência:** usa os saldos elegíveis já carregados, com apresentação pelo GTIN quando disponível. Se o lote não estiver nessa lista, consulta `stock.scan` apenas para mostrar os avisos; nenhuma linha é inserida nesse caso.
- **Consulta em Lotes:** `stock.scan({ unitId: unidadeAtiva, code })`; o código segue no corpo pela fachada, nunca na URL. Exibe exclusivamente apresentações/lotes/quantidades/origens/avisos devolvidos.

Nenhuma dessas leituras grava código em console, URL ou storage. Foto usa `capture="environment"`, nunca getUserMedia. As reservas não alteram estoque físico nem oferecem ações da agenda. Valores financeiros seguem `financial` e os campos nulos da resposta.

## Verificação

Última execução: lint, typecheck, 3.297 testes (190 arquivos) e Prettier aprovados. E2E bloqueado pelo sandbox antes de iniciar os testes.

### `pnpm --filter @sl/web lint`

Código de saída: 0.

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

Código de saída: 0.

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

Código de saída: 0.

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0076/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  190 passed (190)
      Tests  3297 passed (3297)
   Start at  15:48:09
   Duration  29.74s (tests 50%, import 21%, environment 20%, setup 6%, transform 3%)

    Isolate  190 workers spawned · ~454ms startup each (spawn + environment, per file)
             at least ~6.18s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web`

Código de saída: 0.

```text
Checking formatting...
All matched files use Prettier code style!
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

Código de saída: 1.

```text
$ playwright test
[WebServer] (node:7918) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:7943) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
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
  │ livre-worktrees/codex-T-0076/apps/web
```

`git diff --check`: aprovado, sem saída. Conferência dos arquivos alterados/novos contra allowed/forbidden de `.ai/scope/T-0076.json`: nenhum arquivo fora do escopo.

Os avisos de canvas do jsdom e do plugin de caminhos do Vite aparecem na suíte, que terminou com código 0. Não foram instaladas dependências nem alteradas configurações para suprimi-los.

## Pedidos ao Claude e limites da verificação

- Executar os E2E e conferir os fluxos em 375, 768 e 1440 px fora deste sandbox. A tentativa local falhou antes de iniciar o navegador por `listen EPERM` na porta 3200; não declaro verificação visual nesses tamanhos. Os componentes usam min-w-0, quebra de texto, cartões responsivos e tabela em região com rolagem própria, rótulo e tabIndex.
- Conferir no navegador real o aviso da fila ao usar Voltar/Avançar e ao sair por links. Ao fechar/recarregar a aba, o navegador escolhe o texto do diálogo nativo; o número de notas pendentes fica visível na página e no diálogo próprio de navegação.
- O ErrorState compartilhado existente usa o botão “Tentar novamente”. Foi reutilizado sem alterar o componente fora do escopo (o pedido usa a redação equivalente “Tentar de novo”).
- Nenhuma alteração de contrato, fachada, mock ou dependência foi necessária. Os testes ponta a ponta continuam sob responsabilidade do Claude.
