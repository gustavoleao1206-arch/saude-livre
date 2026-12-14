# T-0087 — Cadastro pendente no saldo inicial

## Entrega

Implementado o fluxo de cadastro pendente com os contratos 0.57.0, preservando os lotes completos, as aprovações e a contagem cega. Nenhum cálculo de saldo foi alterado: físico, valor, pendências e indicadores continuam vindo da fachada. As alterações estão na worktree, sem commit, dependências novas ou mudanças nos contratos, fachadas e mocks.

Leituras realizadas: os dois `AGENTS.md`, as políticas de escopo, `stock-pending.ts` inteiro, os trechos solicitados de `stock.ts`/`stock-center.ts`, changelog 0.57.0, decisão do ADR-0045 e documentação local do Next 16 sobre páginas e parâmetros assíncronos.

## Arquivos alterados

- `apps/web/src/features/stock/operations.tsx`: saldo inicial aceita somente pendentes ou linhas mistas; linha completa removível; aviso da implantação; linhas pendentes e vínculo ao registro na aprovação; apresentação e aviso no pedido de completar. Mantido o controle existente de aprovação/rejeição.
- `apps/web/src/features/stock/inventories.tsx`: busca todos os pendentes abertos da unidade no inventário completo; inclui as contagens no mesmo `saveCounts`; aceita zero; exibe pendentes sem contagem e a tabela posterior à submissão. A conferência diária não consulta nem apresenta a seção.
- `apps/web/src/features/stock/center/current.tsx`: coluna depois de Vencido, quantidade no cartão móvel e no detalhe; ordenação pelo novo campo. Filtro usa o rótulo do contrato.
- `apps/web/src/features/stock/center/dashboard.tsx`: indicador junto de Em quarentena, explicação do bloqueio e link para a lista.
- `apps/web/src/features/stock/center/common.tsx`: marca textual com o mesmo símbolo de atenção usado em quarentena/vencido.
- `apps/web/src/features/stock/shared.tsx`: somente o link Cadastro pendente, logo depois de Aprovações em Controle.

## Arquivos novos

- `apps/web/src/app/(app)/estoque/cadastro-pendente/page.tsx`: página de lista com `requireSession()` e `SessionSync`.
- `apps/web/src/app/(app)/estoque/cadastro-pendente/[id]/page.tsx`: detalhe com sessão e `await params`, conforme o Next 16.
- `apps/web/src/features/stock/pending/list.tsx`: filtros por ids/códigos na URL, unidades legíveis, total da API, tabela/cartões, vazio e paginação por `nextCursor` (nome efetivo no contrato).
- `apps/web/src/features/stock/pending/detail.tsx`: dados do registro, razão ordenado e links de origem, conclusão e resultado com foco/anúncio.
- `apps/web/src/features/stock/pending/completion.tsx`: apresentações ativas da mesma vacina, até 20 lotes, pré-preenchimento apenas com dados conhecidos, soma limitada, saldo que continuará pendente, aviso de vencimento pelo dia no fuso da unidade e pedido para aprovação de outra pessoa.
- `apps/web/src/features/stock/pending/opening.tsx`: campos das linhas pendentes, normalização mês/ano, custo brasileiro com quatro casas e aviso de doses pendentes na implantação.
- `apps/web/src/features/stock/pending/inventory.tsx`: campos cegos e tabela de contagens dos pendentes; esperado e diferença aparecem somente se a API os fornecer.
- `apps/web/src/features/stock/pending/common.tsx`: apresentação dos dados ausentes, selos, custos, quantidades e erros de grupo. Erros agregados liberam a revalidação depois da correção das linhas; isso foi verificado enviando novamente após formulário vazio e excesso de doses.
- `apps/web/src/features/stock/pending/states.tsx`: esqueletos e variante local `ErrorState` com “Tentar de novo”, sem alterar componentes compartilhados fora do escopo.
- `apps/web/tests/stock/pending-screens.test.tsx`: 19 testes de tela com a fachada simulada e massa sintética; nenhum teste existente foi alterado.
- `.ai/handoffs/T-0087-codex.md`: este relatório.

## Permissões e dados ausentes

- `stock.read`: lista/detalhe são protegidos por `StockPage`; sem permissão os componentes de dados nem montam. O seletor de unidades usa `unitsWithPermission`. O aviso do saldo inicial só consulta pendentes quando há leitura.
- `stock.receive`: exigida pelo saldo inicial. A conclusão verifica a permissão efetiva **na unidade do registro**, incluindo permissões de rede, e explica sua ausência. Registro completado ou com pedido aguardando não apresenta formulário; este último oferece o link da aprovação.
- `stock.adjust`: preservados `canDecide` e `canApprove` fornecidos pela API e os fluxos existentes. Quem solicita/conta não ganha aprovação pelo frontend.
- `stock.count`: preservada para editar/salvar contagens. O inventário de outra unidade mantém a orientação para trocar a unidade ativa.
- `stock.costs.read`: os dados do pendente obedecem a `costVisible`. Sem permissão, “Custo oculto (sem permissão de custos)”, mesmo se houver valor no objeto; com permissão e valor nulo, “Sem custo informado”. Valores conhecidos mantêm quatro casas quando fornecidas.
- Lote e validade ausentes são sempre “Lote não informado” e “Validade não informada”. Campos opcionais começam vazios; não há lote ou data de exemplo enviados. Código antigo ausente é “Não informado”.
- Pendentes não recebem ações de reservar, aplicar, vender, transferir, ajustar ou descartar. Completar gera um pedido: as doses ainda permanecem pendentes até a aprovação.

## Interface e acessibilidade

Interface em pt-BR, quantidades com `Intl`, datas em dd/mm/aaaa, selos textuais, campos com rótulos e erros associados, linhas em `fieldset`/`legend`. Lista em cartões abaixo de 768 px e tabela a partir de 768 px; tabelas usam contêiner rolável com rótulo e `tabIndex=0`, legenda e cabeçalhos com `scope`. Tokens existentes dão suporte a claro/escuro; esqueletos respeitam redução de movimento. Não houve gravação de dados em console, storage ou URL além de ids/códigos de filtros.

## Testes de tela

Os 19 testes cobrem: saldo inicial só pendente e misto; custo com quatro casas; ausência real de lote/validade; formulário vazio e duplicação no campo correto; aviso de implantação; filtro de vacina pela URL e volta no histórico; paginação e total; validade vencida e aprovação aguardando; custos ocultos; razão, apresentação da mesma vacina e conclusão parcial; soma excedente com correção e reenvio; aviso de vencimento; ausência de permissão/apresentação; registro completado e pedido aguardando; aprovações; coluna/marca/indicador; inventário cego com zero e revelação para quem aprova; exclusão da conferência diária; carregamento, erro recuperável, vazio e ausência de leitura.

## Verificação

As saídas finais dos comandos estão abaixo. A conferência dos 17 arquivos alterados/novos contra `allowed` e `forbidden` da T-0087 não encontrou arquivo fora do escopo. `git diff --check` terminou com saída vazia e código 0.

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

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0087/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  212 passed (212)
      Tests  3654 passed (3654)
   Start at  13:24:42
   Duration  35.36s (tests 52%, import 21%, environment 18%, setup 5%, transform 3%)

    Isolate  212 workers spawned · ~445ms startup each (spawn + environment, per file)
             at least ~6.81s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web`

Código de saída: 0.

```text
Checking formatting...
All matched files use Prettier code style!
```

### `pnpm --filter @sl/web exec vitest run tests/stock/pending-screens.test.tsx`

Código de saída: 0.

```text
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0087/apps/web


 Test Files  1 passed (1)
      Tests  19 passed (19)
   Start at  13:24:32
   Duration  1.78s (tests 52%, import 23%, environment 13%, transform 9%, setup 3%)
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

Código de saída: 1.

```text
$ playwright test
[WebServer] (node:38418) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:38440) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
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
  │ livre-worktrees/codex-T-0087/apps/web
```

## Pedidos ao Claude e limitações

- Executar o E2E e conferir visualmente 375, 768 e 1440 px em claro/escuro no ambiente com navegador. A tentativa exigida pelo `AGENTS.md` falhou antes de iniciar os testes: o sandbox não permitiu abrir `0.0.0.0:3200` (`listen EPERM`). Não há capturas nem alegação de inspeção visual ou E2E aprovado nesta entrega.
- Não há solicitação de alteração de API, mock, contrato ou dependências. A paginação implementada usa `nextCursor`, como definido pelo contrato 0.57.0.
- Nenhum desvio dos caminhos permitidos; arquivos de E2E, API, catálogo, componentes compartilhados e segurança permanecem intactos.
