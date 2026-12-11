# T-0081 — Quarentena, avaliação técnica e rede de frio

Implementação na worktree da tarefa, com contratos 0.54.0. Sem commits, dependências novas, acesso a serviços externos ou alterações nas fachadas, mocks e arquivos da T-0082. Dados de produção vêm exclusivamente de `useStock().stock` e `useStock().cold`.

## Arquivos alterados

- `apps/web/src/features/stock/operations.tsx`: ação de quarentena, origem e motivo, doses iniciais/restantes, selo de avaliação pendente, quantidade de agendamentos afetados e links para o detalhe. Nas origens de qualidade, não monta `LotActions`, evitando liberação/descarte simples. Preserva ações de bloqueios manuais. Inclui o link Relatório nos recolhimentos para quem lê estoque.
- `apps/web/src/features/stock/cold-chain.tsx`: integra cadastro complementar, registro manual, próximas datas, ocorrências, lotes, filtros de período, gráfico e quarentena por equipamento. Mantém edição, desativação/reativação e histórico/correção das leituras. A oferta de quarentena aceita `stock.block` ou `stock.quality.release`.
- `apps/web/src/features/stock/center/alert-href.ts`: `stock_block` aponta para `/estoque/bloqueios/[id]`.
- `apps/web/tests/stock/screens.test.tsx`: ajusta excursão ao vínculo com equipamento e à seleção inicial marcada; preserva verificação de bloqueio, correção, foco e erro do grupo vazio.
- `apps/web/tests/stock/final-review-screens.test.tsx`: ajusta recuperação da excursão pelo histórico, vínculo do lote e permissões explícitas; preserva verificação de saldo, bloqueio e correção.

## Arquivos novos

- `apps/web/src/app/(app)/estoque/bloqueios/[id]/page.tsx`: rota protegida, com `requireSession`, `SessionSync` e `params` assíncronos conforme a documentação local do Next.js.
- `apps/web/src/features/stock/quality/quarantine.tsx`: formulário validado pelo contrato, motivo obrigatório, descrição obrigatória para Outro, observação incorporada ao motivo persistido e confirmação da operação.
- `apps/web/src/features/stock/quality/detail.tsx`: cabeçalho, agendamentos, privacidade do nome, reserva atual/sem dose, histórico e avaliação técnica. Valida doses, justificativa, documento e motivo de perda; apresenta erros por campo e erros de domínio pela infraestrutura existente. Usa o fuso da unidade do bloqueio.
- `apps/web/src/features/stock/quality/states.tsx`: esqueletos, `ErrorState` com nova tentativa, vazio e paginação. O componente compartilhado existente usa o rótulo “Tentar novamente”; não foi alterado fora do escopo.
- `apps/web/src/features/stock/cold-chain/equipment.tsx`: campos complementares, resumo, indicação de registro manual/última medição e manutenção/calibração com selo Vencida.
- `apps/web/src/features/stock/cold-chain/events.tsx`: ocorrências por cursor e tipo, formulário de inclusão, horários no fuso da unidade, referência e próxima data somente para manutenção/calibração. Informa a janela de 30 dias e a preservação do registro original; os erros de janela retornados pela API aparecem no formulário.
- `apps/web/src/features/stock/cold-chain/lots.tsx`: saldos dos lotes guardados, situação de validade, origem do vínculo e seleção de lote com saldo para guardar no equipamento.
- `apps/web/src/features/stock/cold-chain/chart.tsx`: Recharts em `ChartCard`, três séries sem animação, faixa do equipamento e tabela equivalente em região focável. Busca todas as páginas do período; leituras substituídas permanecem no histórico e são excluídas do gráfico.
- `apps/web/src/features/stock/cold-chain/quarantine.tsx`: busca somente lotes do equipamento, pré-marca os que têm doses livres, permite revisar quantidades e exige confirmação. Cada bloqueio recebe equipamento e leitura. Após falha parcial, remove os lotes concluídos, recarrega os saldos e exige nova confirmação para os restantes.
- `apps/web/src/features/stock/cold-chain/time.ts`: extrai os conversores existentes de horário local/ISO; mantém reexportação para consumidores anteriores.
- `apps/web/tests/stock/quality-screens.test.tsx`: 12 testes de quarentena, detalhe, nomes recebidos/nulos, reserva, histórico, decisão sem padrão, confirmação específica, descarte, aprovação acima de dez doses, erros por campo/de domínio, permissões, alerta e tentativa após falha.
- `apps/web/tests/stock/cold-chain-screens.test.tsx`: 10 testes de criar/editar equipamento, opcionais nulos, registro manual, próximas datas, gráfico/tabela, janela de ocorrências, tipos com próxima data, cursor/filtro, localização, confirmação da quarentena, permissões e recuperação de falha parcial.

## Decisão técnica, privacidade e registro manual

A decisão técnica começa em “Selecione”; nenhum caminho recomenda a liberação. Só `canEvaluate` oferece o formulário no detalhe. Liberar exige o aceite adicional com o texto solicitado: “A liberação é uma decisão técnica sua, registrada com a sua justificativa. O sistema não avalia a dose.” Trocar a decisão limpa esse aceite. A mensagem de descarte pendente depende de `loss.outcome === 'pending_approval'` e informa que as doses continuam bloqueadas enquanto aguardam Aprovações.

O nome da pessoa é exibido apenas quando recebido da API. Quando nulo, aparece “—” com a explicação acessível “sem permissão para ver o nome”. Não há dados pessoais em URL, storage ou logs.

Equipamentos exibem “Registro manual” e a data/hora da última medição, ou “sem medição”. Não há sensor, indicador animado ou integração simulada. Leituras fora da faixa não criam bloqueios automaticamente. O gráfico tem tabela equivalente; tabelas usam contêiner com `tabIndex=0` e rótulo. Os diálogos reutilizam Radix com foco preso e Esc; formulários usam POST, confirmação e mensagens por campo. São usados tokens de tema, grades responsivas e quebra de texto nos botões longos.

## Pedidos ao Claude e limitações de verificação

- Nenhuma alteração de API, mock ou dependência foi necessária.
- Executar E2E e a inspeção visual em 375, 768 e 1440 px, nos temas claro/escuro, em ambiente que permita abrir o servidor local. A tentativa nesta worktree falhou com `listen EPERM` na porta 3200. Não declaro esses testes ou a inspeção visual aprovados.
- O link de relatório aguarda a página da T-0082, conforme a divisão combinada. Não foi criado upload de arquivos nesta tarefa.
- Conferência local dos caminhos alterados/novos contra o escopo: nenhum arquivo fora dos caminhos permitidos. `git diff --check` sem erros.

## Verificação

### `pnpm --filter @sl/web lint`

Código de saída: `0`.

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

Código de saída: `0`.

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

Código de saída: `0`.

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0081/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  199 passed (199)
      Tests  3464 passed (3464)
   Start at  08:32:11
   Duration  44.94s (tests 44%, environment 23%, import 23%, setup 6%, transform 4%)

    Isolate  199 workers spawned · ~712ms startup each (spawn + environment, per file)
             at least ~10.18s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web`

Código de saída: `0`.

```text
Checking formatting...
All matched files use Prettier code style!
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

Código de saída: `1`.

```text
$ playwright test
[WebServer] (node:14670) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:14692) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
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
  │ livre-worktrees/codex-T-0081/apps/web
```

A suíte final passou em 199 arquivos, com 3.464 testes. As mensagens do jsdom sobre canvas e o aviso do plugin de caminhos não causaram falhas; nenhuma dependência foi adicionada para silenciá-los. Os 22 testes novos usam dados sintéticos e o mock da fachada.
