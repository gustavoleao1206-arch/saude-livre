# T-0083 — Central de alertas e inteligência gerencial do estoque

## Entrega

Implementação na worktree da T-0083, sobre os contratos 0.55.0. Sem commits, dependências novas, acesso à rede externa ou alterações nas fachadas, mocks, contratos ou arquivos da T-0084. O link Histórico foi acrescentado; sua página não foi criada nem alterada.

Todas as leituras e operações usam `useStock().stock`. Reprocessar chama somente `runRoutine`; não há operação de movimentação, compra, preço, descarte ou envio nestas telas. Relatórios ficam disponíveis para consulta, impressão e download do blob fornecido pela API.

## Alterações por arquivo

### Novos

- `apps/web/src/app/(app)/estoque/alertas/page.tsx`: rota da central de alertas.
- `apps/web/src/app/(app)/estoque/alertas/regras/page.tsx`: rota das regras.
- `apps/web/src/app/(app)/estoque/rotinas/page.tsx`: rota das rotinas e execuções.
- `apps/web/src/app/(app)/estoque/relatorios-programados/page.tsx`: rota da lista de relatórios.
- `apps/web/src/app/(app)/estoque/relatorios-programados/[id]/page.tsx`: rota do detalhe; aguarda `params` conforme Next 16. Todas as cinco páginas começam por `requireSession()` e renderizam `SessionSync`.
- `apps/web/src/features/stock/management/common.tsx`: selos das quatro prioridades; formatação de números, datas e períodos; esqueleto; ErrorState com “Tentar de novo”; paginação; unidades legíveis e consulta de permissão em alguma unidade.
- `apps/web/src/features/stock/management/alerts.tsx`: unidade ativa/todas/unidades legíveis, filtros locais por tipo e prioridade, contadores clicáveis, grupos ordenados pelo catálogo, links de resolução e estado vazio.
- `apps/web/src/features/stock/management/rules.tsx`: tabela no desktop e cartões no celular, travas sanitárias, link para os interruptores em Avisos, edição em diálogo, prioridade padrão/personalizada, limite com faixa e retorno ao padrão por campo vazio. Validação por `StockAlertRuleUpdateSchema` e `stockAlertRuleProblem`, erros por campo e confirmação obrigatória ao desligar.
- `apps/web/src/features/stock/management/routines.tsx`: agrupamento das 12 rotinas por frequência; períodos; última execução/conclusão; tentativas, falhas, próximo horário e contagens por unidade em detalhes expansíveis. Confirmação de reprocessamento, resultado anunciado por `role=status` (região viva implícita), problemas 409 pelo texto da API e execuções paginadas/filtradas.
- `apps/web/src/features/stock/management/reports.tsx`: lista paginada e filtro; detalhe pelas colunas fornecidas pela API, valores nulos como “—”, dinheiro/percentual/data/números formatados, totais, notas e avisos de custos/unidades. Impressão usa `report-print`, estilos existentes sem fundos e oculta a navegação/cabeçalho genérico. CSV usa o nome e blob da API, com trava contra duplo clique, revogação da URL e resultado/erro em `aria-live`.
- `apps/web/src/features/stock/management/daily-summary.tsx`: cartão do resumo com frase, seis indicadores e destinos, horário no fuso selecionado, rotinas faltantes e estado anterior à primeira execução.
- `apps/web/tests/stock/management-screens.test.tsx`: 31 casos, incluindo navegação, filtros, contadores, grupos/vazio, carregamento/erro/repetição, acesso negado, regras, confirmação, erros de campo, rotinas, conflito, falhas, paginação, relatórios, impressão/CSV, permissões, limite de exportação, resumo parcial/completo e os nove tipos novos de links. Usa o mock da fachada e dados sintéticos; não altera mocks.

### Modificados

- `apps/web/src/features/stock/shared.tsx`: cinco novos links nos grupos pedidos; mantém seleção exata da rota e rolagem móvel; navegação oculta na impressão.
- `apps/web/src/features/stock/center/dashboard.tsx`: resumo no topo, pela unidade do filtro (ou todas), com atualização manual/automática; prioridade no selo, `alert.key` como chave e link para todos os alertas.
- `apps/web/src/features/stock/center/alert-href.ts`: assinatura mínima e `vaccineId ?? entityId` para vacina.
- `apps/web/src/features/notifications/items.tsx`: passa somente tipo e referência ao resolvedor de links.
- `apps/web/tests/stock/transfer-alerts.test.tsx`: fixtures com `priority` e `key`, verificação do selo Alto e do link da central no painel.
- `apps/web/tests/stock/center-screens.test.tsx`: verifica que o resumo acompanha a unidade do filtro, incluindo todas as unidades.
- `.ai/handoffs/T-0083-codex.md`: este relatório.

## Permissões

- Todas as páginas e os cinco links exigem `stock.read`, usando a proteção e a mensagem existentes em `StockPage`. Os componentes que consultam dados só montam após essa verificação.
- Central: seletor limitado às unidades com `stock.read`; a opção Todas omite `unitId`, deixando a API delimitar a leitura. Filtros de prioridade/tipo não modificam dados.
- Regras: a API determina `canManage` e quais tipos de custo existem na lista. Sem gerenciamento, somente leitura e a mensagem “Só o gestor da rede muda as regras”. Travados nunca têm edição. `notificationRoutine` não exibe interruptor no diálogo; envia `enabled: true`, conforme o contrato, e aponta para Configurações → Rotinas de avisos.
- Rotinas: botão somente com `canManage && canReprocess`. A API continua decidindo se o período pode rodar e se houve conflito. Os códigos de falha são exibidos literalmente.
- Relatórios: a API delimita linhas, colunas, totais, notas e avisos. Os filtros de rentabilidade/fornecedores aparecem apenas com `stock.costs.read` em alguma unidade. Não se recuperam nem recalculam colunas ocultas no cliente.
- CSV: botão somente com `reports.export` em alguma unidade legível da sessão; a API autoriza e audita o download. O limite horário aparece pelo texto do problema. Impressão usa apenas o conteúdo já recebido.
- Resumo: segue a unidade selecionada ou omite o filtro para todas as unidades autorizadas pela API.

## Acessibilidade e apresentação

Diálogos usam o Modal/Radix existente (foco contido, restauração do foco e Esc). Selos têm texto, filtros têm rótulos, os resultados são anunciados e os contêineres de tabela possuem rótulo e `tabIndex=0`. Esqueletos respeitam movimento reduzido. Estilos usam tokens do tema claro/escuro; tabelas possuem rolagem própria, e as regras viram cartões abaixo de `lg`.

A inspeção visual real em 375, 768 e 1440 px, nos dois temas e na impressão, não foi concluída: o servidor do Playwright foi bloqueado pelo sandbox (detalhe abaixo). Não há declaração de aprovação visual ou de E2E.

## Verificação

### `pnpm --filter @sl/web lint` — exit 0

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck` — exit 0

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test` — exit 0

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0083/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  206 passed (206)
      Tests  3554 passed (3554)
   Start at  10:24:00
   Duration  46.09s (tests 54%, import 20%, environment 16%, setup 5%, transform 4%)

    Isolate  206 workers spawned · ~526ms startup each (spawn + environment, per file)
             at least ~7.81s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web` — exit 0

```text
Checking formatting...
All matched files use Prettier code style!
```

Os avisos do Vite e do canvas/jsdom acima não reprovaram a suíte. Nenhuma dependência ou configuração foi alterada para suprimi-los.

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` — exit 1, bloqueio do sandbox

```text
$ playwright test
[WebServer] (node:33192) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:33214) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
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
  │ livre-worktrees/codex-T-0083/apps/web
```

O Playwright não chegou aos testes: o servidor Next não pôde escutar em `0.0.0.0:3200`. Nenhuma tentativa de contornar o sandbox ou de modificar os E2E foi feita.

### Escopo e whitespace

`git diff --check`: exit 0, sem saída. Conferência dos arquivos modificados/novos contra `allowed` e `forbidden` de `.ai/scope/T-0083.json`: 19 arquivos (incluindo este handoff), nenhum fora do escopo. Nenhum arquivo de auditoria/histórico da T-0084 foi alterado.

## Pedidos ao Claude

- Executar o comando E2E em ambiente que permita o servidor local na porta 3200.
- Conferir visualmente as telas em 375, 768 e 1440 px, claro/escuro e impressão, incluindo ausência de rolagem horizontal da página.
- Não há pedido de mudança da API, mock, contrato ou dependências. Sem dúvidas de contrato pendentes.
