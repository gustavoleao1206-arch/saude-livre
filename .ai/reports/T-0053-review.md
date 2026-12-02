# T-0053 — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, com o painel ligado na API fictícia dos E2E e o E2E de ponta a ponta.

- **Base:** a T-0059 e a T-0057 revisadas (`06ecd10`), porque o `features/dashboard/dashboard.test.tsx` ganhou o
  atalho da importação na T-0057.
- **Escopo:** `scope-guard --base feature/claude-T-0057-integracao` com os 14 arquivos, todos no escopo.
  - Nos arquivos que já existiam, o mínimo: a seção entra em `dashboard.tsx` (uma linha), e o teste antigo do
    Dashboard tira a permissão gerencial das sessões dele, para continuar cobrindo a página de quem não a tem.
  - O resto são arquivos novos: `features/dashboard/management*.ts(x)`, o mock `src/mocks/dashboard-management/**` e
    os testes em `tests/dashboard/**`.
- **Segurança e LGPD:**
  - a seção só aparece com `dashboard.management.read` (de rede ou na unidade ativa), e a API confere de novo;
  - a URL leva só `period`, `from`, `to`, `unitId`, `groupBy` e `compare`, sem pessoa;
  - o detalhamento é por unidade, vacina, forma de pagamento, categoria ou dia: nenhuma pessoa;
  - nada em `localStorage` ou `console`.
- **Pedido do Codex (o alcance das unidades do Gerente):** sem a permissão de rede, o seletor mostra só a unidade
  ativa, e "Todas as minhas unidades" deixa a API somar as unidades do vínculo. Está certo para hoje. Listar cada
  unidade do Gerente pede o alcance na sessão, e fica para quando o proprietário pedir.
- **Ajuste do Claude:** a API fictícia dos E2E com mocks passa a responder `GET /dashboard/management` e
  `/breakdown` pelo mock do Codex, com o `X-Unit-Id` conferido como na API real. Sem isso, o Dashboard do
  Administrador mostraria o erro nos E2E com mocks.
- **Web:** lint, `typecheck`, `prettier --check` e testes verdes na branch da T-0058, que reúne as cinco tarefas: 159 arquivos e 2.858 testes (contratos 281, API 1.426).
- **E2E com dados simulados:** 278 de 278 (build de produção, porta 3191). Os E2E com mocks acharam, e o Claude corrigiu: o `aria-label` em `div` sem papel nos gráficos do painel (`role="group"`), o teste antigo "sem números inventados" do Dashboard (o painel traz valores da API) e a troca de unidade, que passou a ver também a opção do filtro do painel.
- **E2E de ponta a ponta** (`e2e/dashboard-real.spec.ts`, projeto `fullstack-dashboard`, no `sl_integ_test`, web 3191
  e API 3391): verde. Ele achou o período e o "Mostrar tabela" (um `summary`) pelo nome certo, e a troca de unidade do `fluxo-real` passou a escolher o item do seletor (o nome e a cidade), não a opção do filtro do painel.
  - cobre os indicadores da API real, os filtros na URL só com os parâmetros agregados, a tabela equivalente ao
    gráfico na aba de vendas e o detalhamento no painel lateral, com o foco de volta;
  - roda o axe e a conferência de rolagem horizontal em três situações, em 375, 768 e 1440 px, claro e escuro.
- **Fica para depois:** os blocos do dia para quem não tem a permissão (G9), o caixa por unidade e o fluxo de caixa
  adicional, fora do recorte da tarefa.

- **E2E de ponta a ponta em fila:** os sete specs das telas de 02/12 entram como o administrador, e cada login gasta um passo
  TOTP diferente (30 s). Em paralelo com os outros, o `multiunit` passou dos 180 s esperando a vez. Agora eles rodam numa
  fila (`fullstack-saas` → `imports` → `dashboard` → `fiscal-export` → `intercompany` → `purchase-suggestions` → `calendar`),
  depois do `multiunit` e do `notifications`: 26 de 26 na última rodada, e os outros projetos verdes na rodada completa.
