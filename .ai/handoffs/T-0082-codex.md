# T-0082 — Handoff do Codex

## Resultado

Implementadas as telas de perdas, descartes, rastreio do lote e relatório do recolhimento, o componente reutilizável de arquivos e a informação de vencimento nas sugestões de compra. Dados e operações passam pelas fachadas existentes. Nenhuma dependência, contrato, fachada, mock ou arquivo reservado à T-0081 foi alterado. Sem commits e sem acesso à rede externa.

Verificação final: **lint aprovado; 202 arquivos / 3.468 testes aprovados; Prettier aprovado**. O typecheck encontra somente o erro preexistente previsto em `features/stock/center/alert-href.ts`, da T-0081. O E2E foi executado, mas o sandbox impediu a abertura da porta 3200 (`listen EPERM`); não há aprovação de E2E nem de inspeção visual em navegador nesta entrega.

Lidos: `AGENTS.md`, as duas políticas de escopo, contratos 0.54.0, testes de `stock-sanitary`, itens 5–9 da etapa 4 da ADR-0045 e CHANGELOG. Consultados os guias locais Next.js de layouts/páginas e de `page`/`params` assíncronos. O layout raiz e a configuração de CSP permanecem intactos.

## Arquivos

Caminhos relativos à raiz da worktree.

| Arquivo | Alteração |
| --- | --- |
| `apps/web/src/features/stock/shared.tsx` | Links Perdas e Descartes após Recolhimentos, com o filtro existente de `stock.read` e a rolagem móvel preservados. |
| `apps/web/src/features/stock/center/lots.tsx` | Link Rastrear em cada cartão, com nome acessível identificando o lote. |
| `apps/web/src/features/purchases/suggestions/table.tsx` | Informação de doses e percentual vencidos em 90 dias e selo baseado em `expiryLoss.warning`; percentual nulo fica “—”. Informação sempre visível antes de “Como calculamos”; cálculo e edição das sugestões preservados. |
| `apps/web/src/features/stock/sanitary/common.tsx` **novo** | Período inclusivo de 90 dias no fuso, formatação compartilhada, esqueletos, variante sanitária de `ErrorState` com “Tentar de novo” e tabelas de seções. |
| `apps/web/src/features/stock/sanitary/losses.tsx` **novo** | Filtros de unidade/período, indicadores da API, seis abas, gráfico Recharts em ChartCard e tabela equivalente. Custos condicionados a `financial`, nulos preservados e vazio por recorte. |
| `apps/web/src/features/stock/sanitary/disposals.tsx` **novo** | Seleção das perdas físicas, revisão dos itens, formulário com confirmação e validação do contrato, rejeição de data futura no fuso, lista paginada, detalhe, comprovantes e cancelamento com motivo/confirmação. Recarrega fila e lista após mutações; cancelados continuam visíveis. |
| `apps/web/src/features/stock/sanitary/reports.tsx` **novo** | Rastreio completo, relatório do recolhimento, tabelas de pessoas somente com linhas retornadas, mensagens de restrição/limite, auditoria e botão funcional de impressão. Compartilha a promessa da consulta auditada no StrictMode; nova tentativa após falha. |
| `apps/web/src/features/stock/sanitary/print.css` **novo** | Remove cabeçalho de navegação e navegação do estoque na impressão, permite imprimir tabelas completas e preserva o estilo branco/preto de `.report-print`. |
| `apps/web/src/features/stock/attachments/index.tsx` **novo** | `StockAttachments` e seu tipo de props: lista, escolha/validação/envio, estados acessíveis, limite, erros e download como arquivo. |
| `apps/web/src/app/(app)/estoque/perdas/page.tsx` **novo** | Entrada com sessão validada, SessionSync e metadados. |
| `apps/web/src/app/(app)/estoque/descartes/page.tsx` **novo** | Entrada com sessão validada, SessionSync e metadados. |
| `apps/web/src/app/(app)/estoque/lotes/[id]/rastreio/page.tsx` **novo** | Entrada dinâmica com `await params`, sessão validada, SessionSync e metadados. |
| `apps/web/src/app/(app)/estoque/recolhimentos/[id]/relatorio/page.tsx` **novo** | Entrada dinâmica com `await params`, sessão validada, SessionSync e metadados; destino esperado pelo link da T-0081. |
| `apps/web/tests/stock/sanitary-losses.test.tsx` **novo** | Navegação, indicadores, seis recortes, unidade/período, validação, custos sem permissão/`financial`, vazio, divergência, fornecedor não atribuível, erro/retry, bloqueio sem `stock.read` e fuso na virada do dia. |
| `apps/web/tests/stock/sanitary-disposals.test.tsx` **novo** | Seleção, campos por destino, data futura, confirmação, erro `stock.disposal_invalid`, anexação oferecida, cancelamento com/sem permissão e retorno à fila, Esc/foco e paginação. |
| `apps/web/tests/stock/attachments-files.test.tsx` **novo** | Tipo/tamanho recusados antes do envio, andamento/sucesso, limite, leitor, download sem aba/preview e revogação da URL temporária, descarte cancelado e erros da API. |
| `apps/web/tests/stock/sanitary-reports.test.tsx` **novo** | Seções e números, avaliações/recebimentos, consulta auditada única no StrictMode, impressão, pessoas entregues/ausentes, fuso, mensagens, telefone como recebido, erro/retry e ausência de envio. |
| `apps/web/tests/stock/center-screens.test.tsx` | Asserção do link Rastrear no cartão. |
| `apps/web/tests/supplies/suggestions/expiry-loss.test.tsx` **novo** | Perda por vencimento, percentual nulo, selo condicional e sugestão preservada. |
| `.ai/handoffs/T-0082-codex.md` **novo** | Este relatório. |

## API de StockAttachments (para T-0081)

```tsx
import { StockAttachments, type StockAttachmentsProps } from "@/features/stock/attachments";

<StockAttachments
  ownerType="block_evaluation"
  ownerId={evaluation.id}
  canUpload={can("stock.quality.release")}
/>
```

Props obrigatórias:

- `ownerType: C.StockAttachmentOwner`: `disposal`, `block_evaluation` ou `equipment_event`.
- `ownerId: string`: UUID do registro já persistido.
- `canUpload: boolean`: permissão efetiva na unidade do registro; `false` também para descarte cancelado.

Usar dentro de `SessionProvider`/contexto do estoque, como as demais telas. Para descarte, passar `stock.loss`; avaliação técnica, `stock.quality.release`; ocorrência, `stock.temperature.record`. A autorização definitiva continua na API. Download exige `stock.read`; `canUpload={false}` conserva a listagem e o download. O componente não precisa de callbacks e consulta/recarrega seus próprios arquivos; ao trocar o registro, limpa os estados e o arquivo selecionado.

A lista mostra nome, tipo, tamanho em KB, autor e data/hora. São usados os tipos, 5 MB e cinco arquivos do contrato. A escolha não envia automaticamente: mostra o tamanho e exige “Enviar arquivo”. MIME/tamanho inválidos são recusados no cliente; a API valida o conteúdo. Há trava contra acionamento concorrente, estado `aria-live`, tratamento textual de erros e bloqueio de novos envios se a API responder `stock.disposal_cancelled`.

O download usa `downloadAttachment`, recebe Blob/nome, aciona um `<a download>` temporário e revoga a URL opaca de Blob após o clique. Não abre aba, não renderiza conteúdo inline, não cria data URL, não serializa o conteúdo em URL e não utiliza storage ou console.

## Dados, permissões e privacidade

- `StockPage` bloqueia as páginas sem `stock.read`; formulários/seleção dependem de `stock.loss` e cancelamento de `stock.adjust`. Erros da API continuam visíveis em texto.
- Alteração de status não cria descarte: somente o formulário confirmado chama `createDisposal`. Cancelar requer motivo e confirmação explicando que as perdas voltam a aguardar destinação. Após a resposta, a fila é consultada novamente, sem inventar estado local de estoque.
- A fila usa o período padrão de 180 dias de `pendingDisposals`, explicitado na tela. O indicador da central usa `awaitingDisposal` da API, que cobre todas as pendências, inclusive fora do período de perdas.
- A central inicia na unidade ativa, oferece outras unidades com `stock.read` na sessão e “Todas as unidades” omitindo `unitId`. Datas de calendário são preservadas; datas/horas usam o fuso da unidade disponível na sessão. CNPJ usa `C.formatCnpj`; custos usam `formatMoney` via helper existente. Taxas e avisos não são recalculados no frontend.
- Rastreio e recolhimento só renderizam linhas de `people` da resposta. Não há consulta adicional de pacientes, inferência de pessoas omitidas ou reconstrução do telefone. Identificadores de pacientes não são colocados em links, console ou storage.
- `peopleRestricted`: “Há aplicações em unidades em que você não vê os pacientes”. `peopleTruncated`: “Mostrando as primeiras 2.000”, usando `STOCK_TRACE_MAX_PEOPLE`.
- Ambas as páginas informam que a consulta fica registrada na auditoria. O recolhimento diz: **“O aviso aos pacientes é feito pela equipe. O sistema não envia mensagens.”** Não existe botão de contato/envio nem chamada de integração de mensagens.
- O relatório do recolhimento usa `generatedAt` da API. `StockLotTrace` não possui esse campo: seu cabeçalho registra a hora em que a resposta foi recebida e o documento foi montado no cliente. Imprimir reutiliza essa resposta e essa data, sem uma nova consulta auditada.
- Tabelas usam contêiner próprio com `tabIndex=0`/rótulo; unidades do rastreio usam cartões; abas quebram linha. Diálogos são os primitivos existentes com foco preso e Esc. Gráfico sem animação, tabela equivalente e cores do tema. A impressão usa o estilo existente de relatórios, sem fundos coloridos.

## Verificação — saída das últimas execuções

Saídas abaixo capturadas dos comandos executados nesta worktree (sem códigos ANSI).

### `pnpm --filter @sl/web lint`

Código de saída do comando: `0`.

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

Código de saída do comando: `1`.

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
src/features/stock/center/alert-href.ts(6,16): error TS2339: Property 'stock_block' does not exist on type '{ lot: string; recall: string; supplier: string; cold_equipment: string; purchase_order: string; receipt: string; stock_transfer: string; stock_inventory: string; stock_request: string; balance: string; }'.
[ELIFECYCLE] Command failed with exit code 2.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-
  │ livre-worktrees/codex-T-0082/apps/web
```

### `pnpm --filter @sl/web test`

Código de saída do comando: `0`.

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0082/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  202 passed (202)
      Tests  3468 passed (3468)
   Start at  08:32:34
   Duration  47.51s (tests 52%, import 21%, environment 18%, setup 5%, transform 4%)

    Isolate  202 workers spawned · ~606ms startup each (spawn + environment, per file)
             at least ~8.81s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web`

Código de saída do comando: `0`.

```text
Checking formatting...
All matched files use Prettier code style!
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

Código de saída do comando: `1`.

```text
$ playwright test
[WebServer] (node:14914) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:14938) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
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
  │ livre-worktrees/codex-T-0082/apps/web
```

O typecheck gerou as rotas e encontrou apenas `TS2339` em `center/alert-href.ts:6` (entidade `stock_block`), conforme o bloqueio antecipado no prompt. Não foi corrigido por pertencer à T-0081. Os avisos do Vitest sobre Vite/Canvas são da infraestrutura existente; não foram adicionadas dependências.

`git diff --check` passou sem saída. A conferência local dos caminhos alterados/novos contra `allowed`/`forbidden` da T-0082 não encontrou arquivos fora do escopo (incluindo as rotas literais `[id]`).

## Pedidos ao Claude

1. Integrar a correção de `stock_block` em `center/alert-href.ts` pela T-0081 e repetir o typecheck na integração.
2. Executar E2E e inspeção visual em ambiente com porta local liberada: 375, 768 e 1440 px, temas claro/escuro e impressão. A rolagem contida, foco e estilos foram implementados, mas **não declaro aprovados o layout real nessas larguras nem a impressão renderizada**: o navegador não chegou a iniciar pelo `EPERM` do servidor.
3. Nenhuma mudança de fachada, mock ou dependência é necessária para o frontend entregue. Observação não bloqueante: se for desejada a hora oficial do servidor no rastreio, acrescentar `generatedAt` ao contrato de `StockLotTrace`; hoje a API só a fornece no relatório do recolhimento.
