# T-0053 — Painel gerencial no Dashboard

## Entrega

- Seção `Painel gerencial` acima dos blocos existentes, exibida somente com `dashboard.management.read` na rede ou na unidade ativa. A página anterior permanece para quem não tem a permissão.
- Filtros de unidade, período, datas personalizadas, agrupamento e comparação sincronizados com a URL por History API, conforme a documentação local do Next.js 16. Somente parâmetros agregados entram na URL.
- Quatro abas do design system: Visão geral, Vendas, Financeiro e Vacinas e estoque. Os dez indicadores usam o `kind` do contrato, valor comparado, seta e variação textual; custo/despesas explicam se a mudança é favorável ou desfavorável.
- Linhas, barras e rosca com `ChartContainer`/Recharts e `ChartCard`, paleta clara/escura, animações desativadas e tabelas equivalentes com `caption`, abertas por `Mostrar tabela`. Tabelas largas têm rolagem interna com região nomeada e foco de teclado.
- Painel lateral com dimensões do contrato, valor, participação, total e marca textual `Custo zero`. Botões e cliques nos gráficos abrem o detalhamento; o foco entra no painel e retorna ao botão ao fechar.
- Estados de carregamento, erro com `Tentar de novo` e ausência de dados. Atualizações preservam a geometria do conteúdo anterior, que fica invisível e `inert` até a resposta nova. Respostas atrasadas são descartadas.
- Mock determinístico em `src/mocks/dashboard-management/data.ts`, com README. Valida consultas por `parseInput` e esquemas do contrato, responde `validation_failed`/`access.forbidden`, valida respostas com `parse` e fecha os detalhamentos e séries com os indicadores, inclusive contagens inteiras.

## Decisões

- A tela utiliza exclusivamente `createDashboardManagementData(session)`; não importa o mock. Fachada, contratos, shell e E2E ficaram intactos.
- “Este mês” e “Este ano” vão do início do mês/ano até hoje no fuso da unidade ativa; mês passado é completo; últimos 30/90 dias incluem hoje. Agrupamento padrão: dia até 31 dias, semana até 90 e mês acima disso. A comparação e o período comparado apresentados vêm da API.
- Datas inválidas por duração/ordem chegam à fachada e aparecem no campo informado pelo erro. A regra de 400 dias segue exatamente o esquema compartilhado.
- Estoque e recebíveis vencidos são identificados como posição de hoje, independente do período. Perdas seguem o período selecionado.
- O detalhamento usa todo o período filtrado; clicar em ponto/barra abre o indicador correspondente. Indicadores sem combinação em `DASHBOARD_BREAKDOWNS` não oferecem detalhamento.
- Os testes anteriores do Dashboard agora retiram explicitamente a permissão gerencial das sessões usadas nesses cenários. A cobertura do painel autorizado está em `tests/dashboard/screens.test.tsx`.

## Testes

- `pnpm --filter @sl/web lint` — aprovado.
- `pnpm --filter @sl/web typecheck` — aprovado.
- `pnpm --filter @sl/web test` — aprovado: 151 arquivos, 2.746 testes.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` — aprovado.
- Execução focada do Dashboard: 4 arquivos, 23 testes aprovados. Foram adicionados 17 testes de tela/mock/filtros, incluindo autorização, chamadas da fachada, URL, validação por campo, tabelas, foco, clique em barra, erros, resposta atrasada, totais, agrupamentos e ano bissexto.
- `git diff --check` — aprovado.
- A suíte emite avisos de Canvas não implementado pelo JSDOM e do plugin `vite-tsconfig-paths`; não houve falhas. Nenhuma dependência foi adicionada.

## Limites e solicitações ao Claude

- **Alcance das unidades:** `SessionContext` só fornece permissões de rede e permissões efetivas da unidade ativa. O seletor lista todas as unidades para a permissão de rede; sem ela, lista apenas a ativa cuja permissão é comprovada pela sessão. “Todas as minhas unidades” omite `unitId`, deixando a API consolidar todos os vínculos autorizados. Para listar individualmente outras unidades autorizadas do Gerente, será necessário o Claude disponibilizar esse alcance no contrato/fachada. Nenhuma permissão foi presumida no frontend.
- O mock sem vínculo de rede também limita seu alcance conhecido à unidade ativa; essa limitação está documentada no README.
- E2E não foi executado nem editado, por instrução da tarefa. A inspeção visual em navegador nas larguras de 375, 768 e 1440 px e a auditoria de acessibilidade em navegador ficam para a validação do Claude; a implementação usa grades adaptáveis, abas em duas/quatro colunas, gráficos fluidos, foco visível e tabelas com rolagem interna. Os testes executados verificam DOM e comportamento, não certificam layout real ou conformidade WCAG integral.
- G9, caixa por unidade, cartões e fluxo de caixa adicional ficaram fora, conforme o recorte da tarefa e do contrato. Não houve acesso à rede, alteração de dependências ou operação de commit/branch.
