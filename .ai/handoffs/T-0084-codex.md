# T-0084 — Histórico das movimentações do estoque

## Entrega

Implementada a rota `/estoque/historico`, somente para consulta, com dados da fachada `useStock().stock`. Nenhuma alteração em fachadas, contratos, mocks, navegação, arquivos da T-0083 ou outros caminhos proibidos. Sem commits, dependências novas ou acesso à rede externa.

### Arquivos novos

- `apps/web/src/app/(app)/estoque/historico/page.tsx`: Server Component com `requireSession()`, `SessionSync` e metadados da página.
- `apps/web/src/features/stock/audit/index.tsx`: tela, filtros, carregamento do catálogo e dos lotes, consulta paginada, CSV, impressão, permissões e estados. Os filtros são aplicados explicitamente; durante a edição, CSV e impressão ficam indisponíveis para evitar resultados com filtros diferentes dos mostrados no formulário.
- `apps/web/src/features/stock/audit/filters.ts`: leitura/escrita da URL com IDs, datas e códigos de enumeração; histórico do navegador; últimos 30 dias no fuso da unidade; validação pelo contrato e limite inclusivo de 366 dias. Rejeita período invertido, datas ausentes/inválidas e unidade sem leitura antes de consultar o histórico. Troca de unidade/vacina limpa o lote.
- `apps/web/src/features/stock/audit/movements.tsx`: tabela e cartões, quantidades com sinal, saldos físico/disponível antes e depois, documento, motivo/observação, equipe, estornos e detalhe expansível com reservado/bloqueado, variações e IDs. Os saldos vêm prontos da API, sem recalcular o razão. Documentos de aplicação/venda ficam sem link; os demais seguem os destinos pedidos.
- `apps/web/src/features/stock/audit/print.css`: cartões abaixo de 640 px; tabela com rolagem no próprio contêiner nos demais tamanhos; impressão em blocos, sem fundos coloridos, navegação ou controles. Detalhes dos saldos aparecem na impressão. Tokens do tema atendem aos modos claro/escuro.
- `apps/web/src/features/stock/audit/states.tsx`: `ErrorState` local com “Tentar de novo”, seguindo os componentes visuais existentes. O botão tem `type="button"` para não submeter os filtros ao repetir o carregamento de opções.
- `apps/web/tests/stock/audit-screens.test.tsx`: 22 testes com a fachada/mock existente, incluindo lista/saldos, detalhes, documentos, sistema/autorizador, todos os filtros, URL/voltar, datas inválidas/limite, estornos, paginação e recuperação, CSV/permissões/limite horário, vazio, erro, fuso, impressão e ausência de ações de alteração do estoque.
- `.ai/handoffs/T-0084-codex.md`: este relatório e saídas de verificação.

### Permissões e estornos

- `StockPage` mantém a mensagem padrão de falta de `stock.read`, sem montar a consulta quando o acesso da página é negado.
- O seletor contém apenas unidades com `stock.read` e a opção “Todas as unidades”. Usa as permissões por unidade da sessão; na massa antiga sem esse campo, usa a permissão da unidade ativa ou a de rede. A autorização efetiva continua na API.
- CSV só aparece quando alguma unidade legível tem `reports.export`. Fica desabilitado se a unidade selecionada não permite exportar. Para todas as unidades, a API filtra também pela autorização de exportação. A tela explica o teto de 20 mil linhas e o registro na auditoria, e mostra o erro `report.export_limit_reached`.
- A exportação usa os mesmos filtros aplicados, sem cursor/limite da paginação, salva o `blob` com o `fileName` da API e libera a URL temporária. Não usa storage nem console.
- `reversesId` e `reversedById` viram âncoras quando o outro movimento está entre as linhas carregadas, inclusive após “Carregar mais”. O original mostra “Estornado”; o estorno informa a data/hora do original no fuso da sua unidade.
- Quando a outra linha ainda não está carregada, a tela informa que o movimento relacionado está fora da página. Não inventa sua data: o contrato fornece só o ID, sem timestamp do movimento relacionado. O detalhe mantém os dois IDs disponíveis.
- Nenhum botão registra, altera, aprova, exclui ou estorna estoque nesta tela.

### Acessibilidade, responsividade e impressão

- Campos com rótulos e erros associados; foco no primeiro campo inválido e retorno ao botão após aplicar filtros. Contêiner da tabela focalizável e rotulado, caption, cabeçalhos `scope="col"` e papéis explícitos preservados na apresentação móvel.
- Leitor de tela recebe “saldo físico de … para …” e equivalentes; selos têm texto. Expansão usa `details/summary`, navegação por teclado e foco visível. Esqueletos respeitam redução de movimento.
- Datas/horas são formatadas em pt-BR com o fuso da unidade de cada movimento. Nulos são “—”, exceto o registrador nulo, exibido como “Sistema”.
- `window.print()` não navega. Cabeçalho traz unidade, período, filtros, geração com fuso e quantidade carregada. A impressão contém somente os movimentos carregados e avisa quando ainda há mais páginas.
- Inspeção visual real em 375, 768 e 1440 px, temas claro/escuro e impressão: **pendente**, pois o sandbox impediu o servidor E2E de abrir a porta 3200 (`listen EPERM`). Não declaro validação visual aprovada.

## Pedidos ao Claude

1. Integrar o link “Histórico” sob responsabilidade da T-0083. `shared.tsx` não foi modificado.
2. Corrigir na T-0083 os erros conhecidos de `priority`/`key` em `features/notifications/items.tsx` e `tests/stock/transfer-alerts.test.tsx`. Não foram corrigidos aqui, conforme o prompt.
3. Executar E2E e conferir visualmente 375/768/1440 px, ambos os temas e impressão em ambiente com servidor local permitido.
4. Sem necessidade de dependência ou mudança da fachada/mock. Se for obrigatório mostrar a data do original mesmo quando ele está fora da página, o contrato precisará oferecer o timestamp relacionado ou uma consulta por ID. A entrega atual apresenta a limitação e só cria a âncora quando o destino existe.

## Verificação

As saídas abaixo são das execuções realizadas nesta worktree. As falhas externas à T-0084 permanecem registradas, sem alteração dos arquivos responsáveis.

Resultado final:

- Lint: aprovado (exit 0).
- Typecheck: reprovado por `src/features/notifications/items.tsx`, sem `priority` e `key`, já previsto no prompt. Nenhum erro nos arquivos da T-0084.
- Teste geral: 3.530 passaram, 8 falharam (3.538 testes; 204 arquivos aprovados e 2 reprovados). Sete falhas são de `transfer-alerts.test.tsx`, já previstas. Uma falha adicional ocorreu em `tests/supplies/card-group.test.tsx` na suíte completa; a repetição direcionada desse arquivo junto dos testes do histórico passou (25/25), sem alterações no catálogo ou no teste existente. Esse resultado sugere intermitência; não considero a suíte geral aprovada.
- Testes novos: 22/22 aprovados. A repetição final também passou com os três testes de `card-group.test.tsx` (25/25).
- Prettier: aprovado (exit 0).
- E2E: bloqueado antes da execução dos testes por `listen EPERM` na porta 3200 (exit 1).
- Escopo: os oito arquivos novos estão na lista `allowed` da T-0084; nenhum arquivo rastreado preexistente foi modificado. `git diff --check` sem ocorrências.

### `pnpm --filter @sl/web lint`

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
src/features/notifications/items.tsx(10,22): error TS2345: Argument of type '{ kind: "lot_expiring" | "ledger_divergence" | "transfer_to_receive" | "lot_expired_with_balance" | "below_minimum" | "recall_active" | "temperature_out_of_range" | "temperature_reading_late" | ... 20 more ... | "reservation_inconsistent"; ... 6 more ...; dueOn: null; }' is not assignable to parameter of type '{ kind: "lot_expiring" | "ledger_divergence" | "transfer_to_receive" | "lot_expired_with_balance" | "below_minimum" | "recall_active" | "temperature_out_of_range" | "temperature_reading_late" | ... 20 more ... | "reservation_inconsistent"; ... 9 more ...; vaccineId?: string | ... 1 more ... | undefined; }'.
  Type '{ kind: "lot_expiring" | "ledger_divergence" | "transfer_to_receive" | "lot_expired_with_balance" | "below_minimum" | "recall_active" | "temperature_out_of_range" | "temperature_reading_late" | ... 20 more ... | "reservation_inconsistent"; ... 6 more ...; dueOn: null; }' is missing the following properties from type '{ kind: "lot_expiring" | "ledger_divergence" | "transfer_to_receive" | "lot_expired_with_balance" | "below_minimum" | "recall_active" | "temperature_out_of_range" | "temperature_reading_late" | ... 20 more ... | "reservation_inconsistent"; ... 9 more ...; vaccineId?: string | ... 1 more ... | undefined; }': priority, key
[ELIFECYCLE] Command failed with exit code 2.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-
  │ livre-worktrees/codex-T-0084/apps/web
```

### `pnpm --filter @sl/web test`

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0084/apps/web

 ❯ tests/stock/transfer-alerts.test.tsx (7 tests | 7 failed) 4ms
   × alertHref direciona transfer_to_receive ao detalhe da transferência 2ms
   × alertHref direciona transfer_discrepancy ao detalhe da transferência 0ms
   × lista o alerta de transferência a receber com a mensagem e o link para o detalhe 0ms
   × alertHref direciona a entidade stock_inventory e o aviso inventory_awaiting_approval 0ms
   × alertHref direciona a entidade unit e o aviso daily_check_pending 0ms
   × alertHref direciona a entidade unit e o aviso inventory_overdue 0ms
   × alertHref direciona a entidade stock_open_vial e o aviso open_vial_expired 0ms
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
 ❯ tests/supplies/card-group.test.tsx (3 tests | 1 failed) 2229ms
   × cadastra e edita Também conta para, exclui a linha principal e não reenvia coberturas inalteradas 1018ms
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 8 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/supplies/card-group.test.tsx > cadastra e edita Também conta para, exclui a linha principal e não reenvia coberturas inalteradas
TestingLibraryElementError: Unable to find a label with the text of: Linha no cartão de vacinas

Ignored nodes: comments, script, style
<body
  style=""
>
  <div>
    <div
      class="min-w-0 space-y-6"
    >
      <div
        class="space-y-4"
      >
        <nav
          aria-label="Caminho de navegação"
          class=""
          data-slot="breadcrumb"
        >
          <ol
            class="flex flex-wrap items-center gap-1.5 text-sm wrap-break-word text-muted-foreground"
            data-slot="breadcrumb-list"
          >
            <li
              class="inline-flex items-center gap-1"
              data-slot="breadcrumb-item"
            >
              <span
                aria-current="page"
                aria-disabled="true"
                class="font-normal text-foreground"
                data-slot="breadcrumb-page"
                role="link"
              >
                Suprimentos
              </span>
            </li>
            <li
              aria-hidden="true"
              class="[&>svg]:size-3.5"
              data-slot="breadcrumb-separator"
              role="presentation"
            >
              <svg
                aria-hidden="true"
                class="lucide lucide-chevron-right"
                fill="none"
                height="24"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                viewBox="0 0 24 24"
                width="24"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="m9 18 6-6-6-6"
                />
              </svg>
            </li>
            <li
              class="inline-flex items-center gap-1"
              data-slot="breadcrumb-item"
            >
              <span
                aria-current="page"
                aria-disabled="true"
                class="font-normal text-foreground"
                data-slot="breadcrumb-page"
                role="link"
              >
                Catálogo de vacinas
              </span>
            </li>
          </ol>
        </nav>
        <div
          class="flex flex-wrap items-start justify-between gap-4"
        >
          <div>
            <h1
              class="text-2xl font-semibold tracking-tight sm:text-[28px]"
            >
              Catálogo de vacinas
            </h1>
            <p
              class="mt-1.5 text-sm leading-relaxed text-muted-foreground"
            >
              Suprimentos da rede Saúde Livre
            </p>
          </div>
        </div>
      </div>
      <div
        class="space-y-6"
      >
        <div
          class="group/tabs flex gap-2 data-horizontal:flex-col"
          data-orientation="horizontal"
          data-slot="tabs"
          dir="ltr"
        >
          <div
            aria-label="Catálogo"
            aria-orientation="horizontal"
            class="group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none bg-muted mb-4 min-h-11"
            data-orientation="horizontal"
            data-slot="tabs-list"
            data-variant="default"
            role="tablist"
            style="outline: none;"
            tabindex="0"
          >
            <button
              aria-controls="radix-_r_20_-content-vaccines"
              aria-selected="true"
              class="relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent py-0.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=default]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent data-active:bg-background data-active:text-foreground dark:data-active:border-input dark:data-active:bg-input/30 dark:data-active:text-foreground after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-active:after:opacity-100 px-4"
              data-orientation="horizontal"
              data-radix-collection-item=""
              data-slot="tabs-trigger"
              data-state="active"
           ...
 ❯ Object.getElementError ../../node_modules/.pnpm/@testing-library+dom@10.4.2/node_modules/@testing-library/dom/dist/config.js:37:19
 ❯ getAllByLabelText ../../node_modules/.pnpm/@testing-library+dom@10.4.2/node_modules/@testing-library/dom/dist/queries/label-text.js:111:38
 ❯ ../../node_modules/.pnpm/@testing-library+dom@10.4.2/node_modules/@testing-library/dom/dist/query-helpers.js:52:17
 ❯ ../../node_modules/.pnpm/@testing-library+dom@10.4.2/node_modules/@testing-library/dom/dist/query-helpers.js:95:19
 ❯ tests/supplies/card-group.test.tsx:104:35
    102|   expect(update).toHaveBeenLastCalledWith({ version: 2, alsoCovers: ["…
    103|   await selectRecordAction("Alterar", "Ações: Combinada de teste edita…
    104|   await user.selectOptions(screen.getByLabelText("Linha no cartão de v…
       |                                   ^
    105|   expect(screen.queryByRole("checkbox", { name: "Varicela" })).not.toB…
    106|   await user.click(screen.getByRole("button", { name: "Salvar" }));

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/8]⎯

 FAIL  tests/stock/transfer-alerts.test.tsx > alertHref direciona transfer_to_receive ao detalhe da transferência
 FAIL  tests/stock/transfer-alerts.test.tsx > alertHref direciona transfer_discrepancy ao detalhe da transferência
ZodError: [
  {
    "code": "invalid_value",
    "values": [
      "critical",
      "high",
      "medium",
      "info"
    ],
    "path": [
      "priority"
    ],
    "message": "Selecione a prioridade"
  },
  {
    "expected": "string",
    "code": "invalid_type",
    "path": [
      "key"
    ],
    "message": "Campo obrigatório"
  }
]
 ❯ transferAlert tests/stock/transfer-alerts.test.tsx:24:29
     22|
     23| function transferAlert(kind: "transfer_to_receive" | "transfer_discrep…
     24|   return C.StockAlertSchema.parse({
       |                             ^
     25|     kind,
     26|     severity: "warning",
 ❯ tests/stock/transfer-alerts.test.tsx:39:19

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/8]⎯

 FAIL  tests/stock/transfer-alerts.test.tsx > lista o alerta de transferência a receber com a mensagem e o link para o detalhe
ZodError: [
  {
    "code": "invalid_value",
    "values": [
      "critical",
      "high",
      "medium",
      "info"
    ],
    "path": [
      "priority"
    ],
    "message": "Selecione a prioridade"
  },
  {
    "expected": "string",
    "code": "invalid_type",
    "path": [
      "key"
    ],
    "message": "Campo obrigatório"
  }
]
 ❯ transferAlert tests/stock/transfer-alerts.test.tsx:24:29
     22|
     23| function transferAlert(kind: "transfer_to_receive" | "transfer_discrep…
     24|   return C.StockAlertSchema.parse({
       |                             ^
     25|     kind,
     26|     severity: "warning",
 ❯ tests/stock/transfer-alerts.test.tsx:45:17

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/8]⎯

 FAIL  tests/stock/transfer-alerts.test.tsx > alertHref direciona a entidade stock_inventory e o aviso inventory_awaiting_approval
 FAIL  tests/stock/transfer-alerts.test.tsx > alertHref direciona a entidade unit e o aviso daily_check_pending
 FAIL  tests/stock/transfer-alerts.test.tsx > alertHref direciona a entidade unit e o aviso inventory_overdue
 FAIL  tests/stock/transfer-alerts.test.tsx > alertHref direciona a entidade stock_open_vial e o aviso open_vial_expired
ZodError: [
  {
    "code": "invalid_value",
    "values": [
      "critical",
      "high",
      "medium",
      "info"
    ],
    "path": [
      "priority"
    ],
    "message": "Selecione a prioridade"
  },
  {
    "expected": "string",
    "code": "invalid_type",
    "path": [
      "key"
    ],
    "message": "Campo obrigatório"
  }
]
 ❯ transferAlert tests/stock/transfer-alerts.test.tsx:24:29
     22|
     23| function transferAlert(kind: "transfer_to_receive" | "transfer_discrep…
     24|   return C.StockAlertSchema.parse({
       |                             ^
     25|     kind,
     26|     severity: "warning",
 ❯ tests/stock/transfer-alerts.test.tsx:69:25

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/8]⎯


 Test Files  2 failed | 204 passed (206)
      Tests  8 failed | 3530 passed (3538)
   Start at  10:23:35
   Duration  50.96s (tests 43%, import 24%, environment 23%, setup 6%, transform 4%)

    Isolate  206 workers spawned · ~776ms startup each (spawn + environment, per file)
             at least ~11.52s faster with isolate: false — reuses workers across files instead of one per file

[ELIFECYCLE] Test failed. See above for more details.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-
  │ livre-worktrees/codex-T-0084/apps/web
```

### `pnpm exec prettier --check apps/web`

```text
Checking formatting...
All matched files use Prettier code style!
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

```text
$ playwright test
[WebServer] (node:32728) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:32750) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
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
  │ livre-worktrees/codex-T-0084/apps/web
```

### `pnpm --filter @sl/web exec vitest run tests/stock/audit-screens.test.tsx`

```text
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0084/apps/web


 Test Files  1 passed (1)
      Tests  22 passed (22)
   Start at  10:23:14
   Duration  6.83s (tests 56%, environment 15%, transform 13%, import 13%, setup 3%)
```

### `pnpm --filter @sl/web exec vitest run tests/supplies/card-group.test.tsx tests/stock/audit-screens.test.tsx`

```text
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0084/apps/web


 Test Files  2 passed (2)
      Tests  25 passed (25)
   Start at  10:24:22
   Duration  6.78s (tests 49%, import 18%, environment 17%, transform 12%, setup 4%, worker 1%)
```

