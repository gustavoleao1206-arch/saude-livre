# T-0079 — Rentabilidade, simulador, margens por CNPJ e curva ABC

## Entrega e escopo

Implementação na worktree `codex-T-0079`, sem commits, dependências novas ou acesso a serviços externos. Foram lidos `AGENTS.md`, as duas políticas de escopo, a decisão da etapa 3 do ADR-0045, o contrato 0.53.0 e seus testes, a documentação local do Next.js sobre páginas e componentes servidor/cliente e a documentação dos mocks. O layout raiz, a CSP, as fachadas, os mocks, os contratos e os arquivos da T-0078 foram preservados.

### Arquivos alterados

- `apps/web/src/features/stock/shared.tsx`: grupo Resultados, com links para Rentabilidade, Curva ABC e Margens e tributos, filtrados pelas permissões respectivas. Preservada a rolagem da navegação para manter a página atual à vista no celular.

### Arquivos novos

- `apps/web/src/app/(app)/estoque/rentabilidade/page.tsx`: rota com `requireSession`, `SessionSync` e metadados.
- `apps/web/src/app/(app)/estoque/margens/page.tsx`: rota com o mesmo padrão de sessão.
- `apps/web/src/app/(app)/estoque/curva-abc/page.tsx`: rota com o mesmo padrão de sessão.
- `apps/web/src/features/stock/profitability/common.tsx`: filtros, período efetivo/unidades, estados de carga/erro, apresentação de números e valores ausentes, selos de negativos, resumo realizado, notas, formatação de CNPJ e link de preços condicionado à permissão de rede.
- `apps/web/src/features/stock/profitability/dashboard.tsx`: resumo, tabela ordenável em todas as colunas de dados, faixa de preço consolidada, realizado expansível, alertas, simulador por vacina e cinco recortes. Mês formatado em pt-BR. A tabela ampla tem contêiner próprio com rótulo e acesso por teclado.
- `apps/web/src/features/stock/profitability/simulator.tsx`: diálogo com parâmetros do CNPJ ou digitados, custo médio/último/digitado, adquirente e parcelas válidas, taxas da API, validação enquanto digita e resultados de `C.simulatePrice`. Ausência de cadastro não vira zero. Sem regra de cartão, a forma permanece sem preço. No consolidado, o CNPJ é escolhido explicitamente e o preço inicial é identificado como o menor vigente. Não existe ação de salvar preço.
- `apps/web/src/features/stock/profitability/settings.tsx`: cartão por CNPJ, referência fiscal somente para leitura, autoria e data, cadastro/alteração com esquema do contrato e versão. Em conflito, fecha o formulário, recarrega a leitura e orienta conferir os dados atuais, sem repetir a escrita. `canManage` controla os botões e o formulário.
- `apps/web/src/features/stock/profitability/abc.tsx`: filtros por unidade/período/critério, critérios monetários conforme acesso na unidade ativa, classes/total da API, Pareto e tabela equivalente, vazio e orientação para 403. A explicação da fronteira usa o acumulado anterior à vacina, conforme o contrato.
- `apps/web/src/features/stock/profitability/charts.tsx`: Recharts para realizado mensal e Pareto, sem animação; cores dos tokens do tema, sem estilos ou scripts injetados pelo `ChartContainer` (configuração apenas com rótulos). As tabelas equivalentes ficam visíveis.
- `apps/web/tests/stock/profitability-screens.test.tsx`: 24 testes de tela usando o mock da fachada. Cobertura de navegação/perfis, acesso sem montar consultas, estimativas/notas/alertas, valores e faixa de preços, filtros/ordenação/expansão, recortes/vazio, link de preços, erro/repetição, foco do diálogo/Esc, equivalência do simulador com o contrato, origens, taxa ausente, adquirente/parcelas, impossível, validação, desconto e ausência de chamadas na fachada durante a simulação; cadastro/versão/409/validações/leitura fiscal; ABC/permissões/classes/valores/403/vazio.

`tests/stock/screens.test.tsx` não enumera os links; não precisou mudar. Os cenários novos de navegação estão no arquivo permitido `profitability-screens.test.tsx`.

## Origem dos números

| Informação | Fonte e tratamento |
| --- | --- |
| Período efetivo, unidades, consolidado | `stock.profitability` / `stock.abc`; apenas formatação de datas e nomes. As consultas consolidadas também fornecem as unidades dos filtros. |
| Doses totais, avulsas e de pacote; receita, CMV e taxa real do cartão | `profitability.summary` e `row.realized`, sem cálculo financeiro local. |
| Tributos, comissões e outros custos realizados | `taxes`, `commissions`, `otherVariable` da API, sempre identificados como estimativas pelas alíquotas cadastradas do CNPJ. |
| Lucro bruto, contribuição e percentuais realizados | Campos respectivos de `summary` / `realized`; não recalculados. |
| Preço/faixa, custo médio e último custo por dose, doses usáveis, capital empatado, valor de venda do estoque | Campos de `profitability.rows`, sem recompor totais no frontend. |
| Margem bruta, markup, contribuição potencial, contribuição com último custo e preço da meta | Campos de `profitability.rows`; preço para a meta explicitamente rotulado como sugestão. |
| Situação e alertas | Códigos da API com os rótulos de `@sl/contracts`. |
| Recortes por unidade, pagamento, canal, mês e fabricante | Arrays `byUnit`, `byPaymentMethod`, `byChannel`, `byMonth`, `byManufacturer`. Gráfico mensal só converte os mesmos valores para a escala; não cria série ou valor onde há nulo. |
| Motivos dos valores vazios | Todas as `notes` em Sobre estas contas; os valores nulos continuam como travessão, com descrição acessível e título. Alertas da linha também descrevem ausências. |
| Parâmetros por CNPJ e referência fiscal | `stock.marginSettings()` / `profitability.settings`. Referência fiscal não é somada. O único comando de escrita novo é `stock.updateMarginSettings()`, a pedido do usuário no formulário. |
| Custo inicial da simulação | `row.averageCost`; admite `row.lastCost` ou custo digitado. A origem aparece junto ao campo. |
| Percentuais da simulação | Cadastro do CNPJ da unidade escolhida (ou seleção explícita no consolidado); cada edição passa a ser identificada como digitada/estimativa. Metas ausentes não viram zero. |
| Taxas de cartão da simulação | `profitability.cardFeeRules`, filtradas pela adquirente, modalidade e faixa de parcelas. Débito e crédito à vista usam uma parcela; parcelado só oferece parcelas nas faixas recebidas. |
| Preço atual e desconto a simular | Preço vigente da linha, identificado como mínimo da faixa no consolidado, ou valor digitado; desconto digitado (inicial 0). |
| Mínimo, recomendado por forma, margem atual, desconto máximo, preço e margem com desconto | Exclusivamente `C.simulatePrice`, a mesma função pura do contrato/API; não há fórmula financeira duplicada nem escrita de preço. |
| Curva ABC | `stock.abc()`: total, classes, contagens, participação, acumulado, posição e valor integralmente da API. Limites exibidos vêm de `C.STOCK_PLANNING_RULES`; o frontend não reclassifica. |

## Acessibilidade e apresentação

Controles nativos e componentes existentes do design system, textos em pt-BR, dinheiro com `formatMoney`, custo por dose com quatro casas, percentuais com uma casa, selos textuais para alertas e negativos, esqueleto respeitando movimento reduzido. Diálogos reutilizam o modal Radix existente, com foco preso, Esc e restauração do foco, verificados por teste. Grades usam uma coluna no celular e contêineres `min-w-0`; tabelas rolam internamente. Tokens de cor permitem claro/escuro. Não houve validação visual real em 375/768/1440 px por causa do bloqueio do servidor local descrito abaixo.

## Verificação

As saídas finais executadas são reproduzidas a seguir. As rodadas iniciais encontraram seletores ambíguos dos testes e nomes acessíveis sem separador, corrigidos antes da rodada final. Nenhum teste foi declarado aprovado sem execução.

### `pnpm --filter @sl/web lint`

Saída (código 0):

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

Saída (código 0):

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

Saída (código 0):

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0079/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  192 passed (192)
      Tests  3360 passed (3360)
   Start at  11:00:30
   Duration  33.29s (tests 51%, import 21%, environment 18%, setup 6%, transform 3%)

    Isolate  192 workers spawned · ~466ms startup each (spawn + environment, per file)
             at least ~6.42s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web`

Saída (código 0):

```text
Checking formatting...
All matched files use Prettier code style!
```

### `pnpm --filter @sl/web test tests/stock/profitability-screens.test.tsx`

Saída (código 0):

```text
$ vitest run tests/stock/profitability-screens.test.tsx
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0079/apps/web


 Test Files  1 passed (1)
      Tests  24 passed (24)
   Start at  10:59:56
   Duration  1.67s (tests 55%, import 22%, environment 14%, transform 6%, setup 3%)
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

Saída (código 1):

```text
$ playwright test
[WebServer] (node:90279) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:90301) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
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
  │ livre-worktrees/codex-T-0079/apps/web
```

`git diff --check`: executado, código 0, sem saída. Conferência dos arquivos alterados/novos contra `allowed` e `forbidden` de `.ai/scope/T-0079.json`: 12 arquivos, zero violações. Os avisos de `vite-tsconfig-paths` e de canvas/jsdom aparecem na suíte geral, mas ela terminou com 192 arquivos e 3.360 testes aprovados. Não foram adicionadas dependências para suprimir avisos.

## Pedidos ao Claude

- Executar os E2E e conferir visualmente 375, 768 e 1440 px nos temas claro/escuro em ambiente que permita abrir a porta local. O comando obrigatório foi tentado, mas o sandbox rejeitou `listen 0.0.0.0:3200` com `EPERM`; nenhum teste de navegador chegou a executar. Os arquivos `e2e/**` continuam sob responsabilidade do Claude.
- Na revisão, observar que os recortes de canal, a configuração fiscal e as taxas reais do realizado dependem do backend: os vazios atuais do mock são preservados. Os testes enriquecem respostas da fachada apenas com dados sintéticos para exercitar essas apresentações; nenhuma semente foi modificada.

Não há solicitação de dependência, mudança de API ou alteração de contrato para concluir a implementação. O `ErrorState` reutilizado conserva o texto padrão do design system, “Tentar novamente”, para a ação de tentar de novo. Alterações deixadas na worktree para revisão e commit do Claude.
