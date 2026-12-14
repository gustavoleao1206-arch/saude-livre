# Estoque de vacinas — relatório da etapa 5, inteligência gerencial (12/12/2026)

Pedido do proprietário: "analisar, modernizar e aprimorar integralmente o módulo de estoque de vacinas", em cinco
etapas (ADR-0045). A etapa 5 (seções 40, 41, 43 — os relatórios programados —, 44, 45, 47 e 51 do pedido) cobre:
- a central de alertas com quatro prioridades e regras configuráveis;
- as rotinas automáticas, com o registro de cada execução, as novas tentativas e o "Reprocessar";
- o resumo gerencial do dia;
- os relatórios programados (semanal e mensais), guardados no sistema;
- o histórico das movimentações com o saldo anterior e o posterior (auditoria final);
- os gráficos gerenciais (seção 44) e o assistente sem IA (seção 45), aprovados em 12/12/2026 com condições;
- a matriz dos testes obrigatórios (seção 51).

**Regra da etapa:** a automação avisa, conta e guarda; quem decide é uma pessoa. Nenhuma rotina movimenta estoque,
compra, muda preço ou descarta. Nada sai do servidor: sem e-mail, WhatsApp, SMS, agendador externo ou pacote novo.

**Gráficos e assistente:** a sessão principal respondeu "1 e 2, pode incluir os dois", com as condições: só dados que
o sistema já tem, nenhum pacote novo, cada gráfico com a tabela, o rótulo para leitor de tela e o clique para o
detalhe; custo e margem só com `stock.costs.read`; a previsão marcada como estimativa; o assistente só com a lista
fechada, sem texto livre, sem provedor, com a fonte, o período e a unidade, sem nome de paciente, sem ação e com o
aviso da decisão 4. Tudo foi feito assim.

**Onde está:**
- **`develop` 1818200b:** o merge da etapa é 28d4662d; depois veio a correção do teste da rede de frio (`5c90084e`).
  A CI 48987621467 ficou verde na segunda tentativa, em 45 min.
- **`main` 187f64d8:** o release, com a mesma árvore da `develop` 1818200b. CI 48998574920 verde, em 44 min.
- **Vão juntos:** o teste da quarentena (`1f1e08d7`) e o da rede de frio (`5c90084e`).
- **No ar desde 12/12/2026, 15h33** (`producao` be7938bb, deploy 114, build `1ilAjoCZ`), com o backup e o OK do
  proprietário; a migração rodou na subida do contêiner, que ficou saudável. O proprietário conferiu as telas no
  ccasaude.com ("Abriu certa").

## 1. Funcionalidades que já existiam

- **Alertas do estoque** (etapas 1 a 4): vencimento, vencido com saldo, abaixo do mínimo, recolhimento, temperatura,
  compras e recebimentos, pedidos do estoque, divergência do razão, agenda sem reserva, transferências, conferência e
  inventário, frasco aberto, quarentena e equipamento. Três gravidades (crítico, aviso, informação), sem regra.
- **Central de avisos** (M14): os interruptores da conferência do dia, do inventário atrasado e do frasco aberto.
- **Rotinas da API** sem agendador externo: a conferência do razão (todo dia), a do vencido (de hora em hora), os
  avisos (M14).
- **Previsão de ruptura, sugestões de compra e de transferência, curva ABC, rentabilidade e margens** (etapa 3),
  calculadas na hora em cada tela.
- **Relatórios do M12** (perdas, estoque, regulatórios), na hora, com impressão e CSV.
- **Movimentos do lote** (Lotes e vencimentos → Movimentos): o razão por lote, sem o saldo antes e depois.

## 2. Funcionalidades preservadas

- **Saldo:** `stock_post()` segue como a única função que escreve o saldo; o razão só recebe INSERT. Nenhuma rotina
  nova chama `stock_post()`.
- **Telas que calculam na hora:** previsão, sugestões, alertas e relatórios do M12 continuam iguais; as rotinas só
  guardam o retrato do dia.
- **Central de avisos:** a gravidade antiga (`severity`) continua no contrato, derivada da prioridade (crítico →
  crítico; alto e médio → aviso; informativo → informação). Os avisos e os seus interruptores não mudaram.
- **Permissões:** as mesmas das etapas anteriores; nenhuma permissão nova.

## 3. Funcionalidades melhoradas

- **Alertas com prioridade** (crítico, alto, médio, informativo) e **sem duplicata** (uma chave por tipo, unidade e
  registro). A lista vem ordenada pela prioridade e, dentro dela, pelo vencimento.
- **Alerta por vacina** leva o `vaccineId`, e o link abre a vacina certa.
- **Reservas inconsistentes** (a conferência da agenda que antes só ia para o log) viram alerta crítico.

## 4. Funcionalidades novas

Backend e contratos pelo Claude; telas pelo Codex (T-0083, T-0084 e T-0085), revisadas e ajustadas pelo Claude.
Telas novas no menu do estoque:
- **Visão geral:** o bloco "Resumo do dia" no alto.
- **Visão → Alertas** (`/estoque/alertas`): a central de alertas, com os contadores por prioridade e os filtros.
- **Controle → Histórico** (`/estoque/historico`): o histórico das movimentações.
- **Resultados → Gráficos** (`/estoque/graficos`) e **Resultados → Assistente** (`/estoque/assistente`).
- **Resultados → Relatórios programados** (`/estoque/relatorios-programados`).
- **Configurações → Regras dos alertas** (`/estoque/alertas/regras`) e **Configurações → Rotinas automáticas**
  (`/estoque/rotinas`).

O que elas fazem:
- **Nove alertas novos:** estoque zerado, previsão de ruptura (7 dias por padrão), acima do máximo, pacotes sem
  cobertura, compra atrasada, aumento do custo de compra (10 % por padrão; só com custos), margem abaixo da meta (só
  com custos), vacina sem movimentação (90 dias por padrão) e reservas inconsistentes.
- **Regras dos alertas** (rede): ligar ou desligar, a prioridade e o limite. **Travados** (sempre ligados e críticos):
  vencido com saldo, recolhimento, temperatura fora da faixa, quarentena aguardando avaliação, divergência do razão e
  reservas inconsistentes. Conferência do dia, inventário atrasado e frasco aberto ligam e desligam na central de
  avisos, como antes.
- **12 rotinas automáticas:**
  - diárias, a partir das 6h: vencimentos, estoque crítico, reservas, agendamentos futuros, previsão de ruptura,
    sugestões de transferência, sugestões de compra e a conferência de integridade;
  - semanal (segunda-feira): relatório de estoque;
  - mensais (dia 1, o mês anterior): perdas, rentabilidade e fornecedores.
- **Registro de cada execução:** período, tentativa, situação, início e fim, o código do erro e as contagens por
  unidade. Falha: nova tentativa sozinha em 15 min, 1 h e 4 h; depois, "Reprocessar" (gestor da rede, auditado).
- **Resumo do dia:** "Estoque da rede: estoque crítico: 5, doses que vencem em 30 dias: 18, …", das rotinas do dia.
- **Relatórios programados:** semanal de estoque e mensais de perdas, rentabilidade e fornecedores, com o total, as
  observações, impressão e CSV (abre no Excel).
- **Histórico das movimentações:** cada movimento com o saldo do lote antes e depois, o documento, a justificativa,
  quem registrou ("Sistema" nas rotinas), quem autorizou e o estorno nos dois sentidos; filtros, impressão e CSV.
- **Gráficos gerenciais** (seção 44): entradas e saídas por mês; físico, valor do estoque e custo médio no fim de cada
  mês; preço médio de aquisição; vendas por mês (sazonalidade); previsão de saída e de compra para 30 dias (sempre
  "estimativa", com o período e o método); margem por mês e as cinco maiores e menores margens; validade por faixa;
  distribuição por unidade; mais e menos saída; perdas por mês. Filtros de unidade, 6, 12 ou 24 meses e vacina. Cada
  gráfico tem a tabela ao lado, o rótulo para leitor de tela e o clique que abre o detalhe (o mês no histórico, a
  faixa nos lotes, a unidade no estoque atual). Custos e margens só para quem vê custos.
- **Assistente sem IA** (seção 45): as 14 perguntas do pedido numa lista fechada (por exemplo, "Quais vacinas preciso
  comprar esta semana?", "Quanto dinheiro tenho investido em estoque?", "Quais vacinas estão sem movimentação?").
  Cada resposta é uma conta feita no servidor, pelas mesmas regras das telas de origem, e mostra a fonte, o período, as
  unidades, o método, até 20 linhas e o link "Abrir …" da tela de origem. As seis perguntas de custo só aparecem para
  quem vê custos. Não há campo de texto, nada vai a um provedor de IA e nenhuma resposta compra, transfere ou ajusta.

## 5. Arquivos criados

- **Banco:** `apps/api/prisma/migrations/20261212100000_estoque_etapa5_inteligencia_gerencial/migration.sql`.
- **Contratos:** `packages/contracts/src/stock-management.ts`, `stock-insights.ts` e os testes de cada um.
- **API** (`apps/api/src/modules/stock/`): `stock-management.controller.ts`, `stock-management.service.ts` (regras,
  rotinas, resumo e relatórios), `stock-routine-work.ts` (o trabalho de cada rotina e os relatórios),
  `stock-signals.ts` (os sinais dos alertas novos), `stock-audit-history.service.ts` (o histórico),
  `stock-insights.service.ts` e `stock-insights.controller.ts` (os gráficos e o assistente).
- **Testes da API:** `test/supplies/stock-management.e2e.test.ts`, `test/supplies/stock-insights.e2e.test.ts` e
  `test/support/stock-management.ts`.
- **Web, telas** (`apps/web/src/`): as páginas `app/(app)/estoque/{alertas,alertas/regras,rotinas,
  relatorios-programados,relatorios-programados/[id],historico,graficos,assistente}/page.tsx`;
  `features/stock/management/` (alertas, regras, rotinas, relatórios, resumo do dia), `features/stock/audit/` (o
  histórico, com a impressão) e `features/stock/insights/` (gráficos e assistente).
- **Web, API fictícia:** `mocks/supplies/stock-management.ts` e `mocks/supplies/stock-insights.ts`.
- **Testes do web:** `tests/stock/management-mock.test.ts`, `insights-mock.test.ts`, `management-screens.test.tsx`,
  `audit-screens.test.tsx`, `insights-screens.test.tsx` e `assistant-screens.test.tsx`.
- **Processo:** prompts, tarefas, escopos, handoffs e pareceres de T-0083, T-0084 e T-0085 (`.ai/`) e
  `.ai/reports/estoque-etapa5-conciliacao.sql`.

## 6. Arquivos modificados

- **Contratos:** `stock.ts` (prioridade, chave, `vaccineId` e os nove tipos), `audit.ts`, `problems.ts`, `index.ts`,
  OpenAPI e tipos gerados; versão 0.55.0.
- **API:** `schema.prisma`; `stock-alerts.service.ts` (prioridade, regras, chave e os tipos novos);
  `stock-intelligence.service.ts` (margens e rentabilidade por período para as rotinas); `stock-routine-work.ts`
  (a conta da compra sugerida, agora compartilhada com os gráficos e o assistente); `stock.module.ts`;
  `core/audit/masking.ts`; `core/pagination/cursor.ts`; a exportação (o período das rotinas não é segredo) e a purga
  da rede.
- **Testes da API:** isolamento (as 13 rotas e o RLS das 3 tabelas), purga e os apoios `db.ts` e `full-tenant.ts`.
- **Web:** `features/stock/data.ts` (a fachada); a API fictícia (`mocks/supplies/stock.ts`,
  `e2e/support/fake-supplies-api.ts`); `tests/api/supplies-data-layer.test.ts`; `features/stock/shared.tsx` (os 7
  links novos do menu); `features/stock/center/dashboard.tsx` e `alert-href.ts` (o resumo do dia e a chave dos
  alertas); `features/notifications/items.tsx`; os testes `center-screens` e `transfer-alerts` (contrato 0.55.0).
- **E2E:** `e2e/stock.spec.ts` (as telas da etapa 5 com a API fictícia) e `e2e/supplies-real.spec.ts` (o cenário 11,
  de ponta a ponta).
- **Limpeza do banco de teste:** `scripts/lib/tenant-data.sh` (as três tabelas novas; sem elas, a limpeza do E2E
  falhava).
- **Documentos:** ADR-0045 e o `CHANGELOG` dos contratos.

## 7. Alterações no banco

Três tabelas novas, com `tenant_id`, RLS forçada, na purga da rede e na matriz de isolamento:
- `stock_alert_rules`: a regra de cada tipo de alerta na rede (ligado, prioridade, limite, quem mudou). Uma linha por
  tipo; muda pela tela, com auditoria.
- `stock_routine_runs`: cada execução (rotina, período, tentativa, situação, início, fim, próxima tentativa, código do
  erro, quem reprocessou e o resumo só com contagens). Uma concluída por rotina e período (índice único parcial); a
  linha só muda de "rodando" para "concluída" ou "falhou" (gatilho de guarda).
- `stock_scheduled_reports`: o relatório pronto (tipo, período, colunas, linhas por unidade, observações). Um por tipo
  e período; só INSERT. Sem dado de paciente.
- **Permissões do papel da API:** só o necessário em cada tabela (INSERT no relatório; INSERT e a mudança de situação
  na execução; INSERT e UPDATE na regra).

## 8. Migrações

- **O que é:** só a `20261212100000_estoque_etapa5_inteligencia_gerencial`, aditiva. Não muda saldo, movimento,
  bloqueio, pedido nem reserva, e não cria nenhuma linha.
- **Depois de subir:** a primeira passada das rotinas é 20 minutos depois; as diárias rodam se já passou das 6h, e a
  semanal e as mensais rodam o período atual (a semana corrente e o mês anterior). Só gravam contagens e relatórios.
- **Produção:** aplicada em 12/12/2026 na subida do contêiner (deploy 114, no ar às 15h33), depois do backup do
  proprietário. A da etapa 4 (`20261209180000`) está no ar desde 11/12.

## 9. APIs

Todas pela sessão, com a unidade validada e a permissão conferida no servidor (contratos 0.55.0):
- `GET /stock/alerts` (`stock.read`): agora com `priority`, `key` e `vaccineId`, e os nove tipos novos (os de custo só
  com `stock.costs.read`).
- `GET /stock/alert-rules` (`stock.read`) e `PUT /stock/alert-rules/:kind` (`stock.settings.manage` na rede,
  auditado): as regras. Erros `stock.alert_rule_locked` e `validation_failed`.
- `GET /stock/routines`, `GET /stock/routines/runs` (`stock.read`) e `POST /stock/routines/:routine/run`
  (`stock.settings.manage` na rede, auditado): as rotinas, as execuções e o reprocessar. Erros
  `stock.routine_not_due`, `stock.routine_done` e `stock.routine_running`.
- `GET /stock/daily-summary` (`stock.read`): o resumo do dia, pelas unidades que a pessoa lê.
- `GET /stock/scheduled-reports`, `GET /stock/scheduled-reports/:id` (`stock.read`; rentabilidade e fornecedores e as
  colunas de custo só com `stock.costs.read`) e `GET /stock/scheduled-reports/:id/export` (`reports.export`, com o
  cabeçalho anti-CSRF, auditado e limitado por hora).
- `GET /stock/audit/movements` (`stock.read`; até 366 dias) e `GET /stock/audit/movements/export` (`reports.export`,
  até 20 mil linhas, auditado e limitado por hora).
- `GET /stock/insights` (`stock.read`; 6, 12 ou 24 meses; unidade e vacina opcionais): as séries mensais dos gráficos.
  Os valores em reais só vêm quando todas as unidades da consulta têm `stock.costs.read`; as vendas, só com
  `sales.read`.
- `GET /stock/assistant/:question` (`stock.read`; as seis de custo pedem `stock.costs.read`): a resposta de uma das 14
  perguntas. Pergunta fora da lista: `validation_failed`; sem permissão: `access.forbidden`.

## 10. Integrações

- **Central de avisos (M14):** continua igual; a gravidade vem da prioridade. Os interruptores de lá valem também na
  central de alertas.
- **Agenda:** a conferência das reservas (que só ia para o log) vira o alerta "Reservas inconsistentes" e entra na
  conferência de integridade.
- **Compras e transferências:** as rotinas contam as sugestões; não criam pedido nem transferência.
- **Exportação completa da rede (M15):** as três tabelas novas saem; o período (`period_key`) foi classificado como
  dado comum.
- **Envio dos relatórios:** não existe. Ficam no sistema para ver, imprimir e baixar (decisão do proprietário: o canal).
  **Nada foi simulado.**

## 11. Automações

- **As rotinas** (a cada 15 minutos; a primeira passada 20 minutos depois de subir) executam o que estiver devido em
  cada rede ativa. Cada execução fica registrada; uma falha guarda só o código do erro e tenta de novo em 15 min, 1 h e
  4 h. Uma execução que travou por mais de 1 hora é marcada como falha (`stock.routine_interrupted`).
- **O que elas fazem:** contam e guardam (contagens por unidade e os relatórios). **Não fazem:** movimento de estoque,
  compra, transferência, preço, descarte ou envio.
- **Reprocessar:** só pela tela, pelo gestor da rede, com auditoria (rotina, período e tentativa).
- **Ficam na auditoria:** a mudança de regra (antes e depois), o reprocessar e os downloads dos CSV.

## 12. Testes executados

Todos foram executados em 12/12/2026 com dados sintéticos. O banco era o de teste do estoque
(`sl_integ_estoque_test`); o `sl_test`, o `sl_dev`, o `sl_real` e a produção não foram tocados.

- **Contratos:** a bateria completa do vitest, com os esquemas novos (`stock-management.test.ts`: prioridade, regras,
  limite e travados; `stock-insights.test.ts`: as 14 perguntas, os meses e a consulta).
- **API:** a bateria completa. Os testes novos:
  - `stock-management.e2e.test.ts` (10 casos): o período das rotinas (dia, semana ISO, mês anterior, a partir das 6h
    no fuso da rede); os alertas novos com prioridade e chave, e a regra da rede mudando a prioridade e desligando; a
    regra só pelo gestor da rede e os tipos de custo escondidos sem custos; uma passada que roda as 12 rotinas, grava
    os relatórios e o resumo, **não movimenta nada** e não repete; a falha com as novas tentativas em 15, 60 e 240
    minutos e depois só manual; o reprocessar (gestor da rede, auditado, a concluída não volta); a execução presa
    que vira falha; os relatórios sem as colunas de custo e com o CSV auditado; o histórico com o saldo antes e
    depois, o documento, os filtros, as páginas e o CSV auditado; e **a mesma nota reenviada** (com outra chave ou a
    mesma) sem duplicar o recebimento nem a conta a pagar (seção 51);
  - `stock-insights.e2e.test.ts` (5 casos): entradas e saídas, valor e custo médio no fim do mês, preço de aquisição
    e a previsão marcada como estimativa; sem custos, só as doses; as 14 perguntas com a fonte, o período, a unidade
    e a tela de origem, **sem mexer no razão**; os vencimentos e o valor em risco pelo custo do lote; a pergunta de
    custo recusada sem `stock.costs.read`;
  - a matriz de isolamento entre redes (as 13 rotas novas), o RLS das 3 tabelas novas e a eliminação de rede.
- **Web:** a bateria completa do vitest, com os testes das telas novas (`management-screens`, `audit-screens`,
  `insights-screens`, `assistant-screens`), a API fictícia (`management-mock`, `insights-mock`) e a camada de dados;
  lint, typecheck e Prettier.
- **O que a CI roda, antes de enviar:** `prettier --check .` na raiz (achou dois arquivos de contrato sem formatação,
  corrigidos), o lint e o typecheck de cada pacote, e o OpenAPI regerado sem diferença.
- **E2E com a API fictícia:** todos os specs, no Chromium e no Firefox. Os testes novos rodam em 375, 768 e 1440 px,
  nos temas claro e escuro, com o axe (acessibilidade) e sem rolagem horizontal:
  - "inteligência gerencial": o resumo do dia, a central de alertas com os contadores, a regra editável (o diálogo
    "A regra vale para toda a rede."), as rotinas ("não enviam nada", sem botão de enviar), os relatórios
    programados e o histórico (o detalhe com os saldos, sem estornar, excluir ou ajustar);
  - "gráficos gerenciais e assistente": as tabelas e as imagens rotuladas, a previsão como estimativa com o método,
    o clique que abre o mês no histórico; o assistente sem campo de texto, com as 14 perguntas, o aviso da decisão 4,
    a fonte, o período e a unidade, sem botão de ação; e, sem custos, as perguntas de custo escondidas e os gráficos
    sem reais.
- **E2E de ponta a ponta:** a API de produção, o banco de teste e o navegador. O cenário novo
  (`supplies-real.spec.ts`, item 11) passa por:
  - a regra de um alerta (mudar e voltar ao padrão), o travado recusado (`stock.alert_rule_locked`) e o gerente sem
    permissão (403);
  - uma rotina diária executada e a segunda execução recusada; o relatório semanal baixado em CSV;
  - a cadeia de saldos de um lote no histórico (o "depois" de um movimento é o "antes" do seguinte; o primeiro começa
    em zero; o último bate com o saldo atual), pela API e pela tela;
  - os gráficos (o físico do último mês igual à soma dos saldos) e as 14 perguntas do assistente (a fonte e o link
    do catálogo, a unidade certa);
  - **o razão sem nenhum movimento novo** depois de tudo isso.
- **Segurança:**
  - o scope guard das branches do Codex (T-0083, T-0084 e T-0085);
  - o gitleaks em cada commit;
  - a revisão do diff: nada no storage, nada no console, só IDs e códigos na URL, nenhum nome de paciente nas
    respostas, nenhuma escrita nas telas de gráficos e do assistente.
- **Conciliação dos saldos** antes e depois da migração (item 20).

## 13. Resultados

| Bateria | Resultado |
|---|---|
| Contratos | 442 testes passaram (32 arquivos) |
| API | 1.750 passaram e 30 foram ignorados (os de sempre), em 166 arquivos (5 ignorados) |
| Web (vitest) | 3.610 testes passaram (210 arquivos); lint, typecheck e Prettier sem erro |
| OpenAPI | regerado sem diferença |
| E2E com a API fictícia | 386 de 391 na rodada completa (2 pulados e 3 falhas, nenhuma da etapa 5): "cartão CNPJ" (`organization-receita`), fora do estoque e já anotada na etapa 4; "troca de unidade" no Firefox (`sessao`), que falha igual na `develop` atual (o recarregamento da página no Firefox local), fora do estoque; e "Aplicador corrige leitura…" a 1440 px, carga: passou nas 6 combinações quando rodou sozinho. Só o estoque: 96 de 96; as telas da etapa 5: 12 de 12 |
| E2E de ponta a ponta | 98 passaram e 4 foram pulados (os mesmos da etapa 4, condições do dia e do ambiente, fora do estoque), em 9,2 min; antes, só suprimentos: 41 de 41 |
| Conciliação | nenhuma diferença (item 20) |

**O que a verificação achou e já está corrigido:**
1. **Limpeza do banco de teste:** a lista das tabelas que o E2E de ponta a ponta esvazia não tinha as três tabelas
   novas, e a limpeza falhava pela chave estrangeira (a CI falharia igual). Entraram em `scripts/lib/tenant-data.sh`.
2. **Formatação:** dois arquivos de contrato estavam fora do padrão do Prettier, que a CI confere.
3. **Teste antigo dos contratos:** um teste da conferência (0.40.0) montava um alerta sem a prioridade e a chave,
   obrigatórias desde 0.55.0.
4. **Rolagem lateral no histórico** em 768 e 1024 px: os textos para leitor de tela das últimas colunas escapavam da
   tabela. A região da tabela passou a ser a referência deles.
5. **"R$ 0,00" para a vacina sem custo** no investido em estoque: agora aparece "—", e a nota diz quantas doses
   ficaram fora do valor.
6. **Clique do preço de aquisição:** ia para recebimentos sem o mês; agora abre as entradas daquele mês no histórico.
7. **Cenário de ponta a ponta:** o teste da regra usava um alerta que não tem limite; passou a usar a previsão de
   ruptura, que tem.
8. **Teste da rede de frio (etapa 4) na CI:** na primeira CI da `develop` (run 48986734500), a tela da ocorrência
   ainda não tinha recarregado a lista quando o teste procurou "Referência: OS-42". O teste passou a esperar a lista
   (`5c90084e`); a tela não mudou.
9. **Limite de 60 minutos da CI:** a segunda CI (run 48987621467) passou em todos os testes da API e da web, mas o E2E
   não coube no tempo que sobrou. A máquina da CI estava mais lenta por inteiro: os testes de outros módulos, que não
   mudaram, também demoraram cerca de 1,5 vez mais (isolamento 136 → 214 s; usuários 31 → 50 s). Os arquivos de
   teste da etapa 5 somam cerca de 30 s. A mesma CI rodou de novo.

## 14. Limitações

- **Excel nativo (.xlsx):** pediria um pacote novo; os relatórios saem em CSV, que abre no Excel (decisão do
  proprietário).
- **Envio por e-mail ou WhatsApp:** não há (decisão do proprietário; o WhatsApp depende da E3 do eAgenda).
- **Rentabilidade programada:** usa as vendas confirmadas do mês e o custo pela média dos recebimentos, como a tela da
  etapa 3.
- **Pergunta livre com IA (decisão 4):** não há. O assistente responde só as 14 perguntas da lista, com contas feitas
  no servidor; a tela diz que a pergunta livre depende de uma decisão do proprietário, sem botão nem promessa.
- **Previsões:** saída média dos últimos 90 dias (ou o comprometido, se maior); sem sazonalidade estatística. Por isso
  aparecem sempre como estimativa, com o método.
- **Margens nos gráficos:** as da tela de rentabilidade (90 dias). Os meses sem venda registrada no sistema aparecem
  vazios, nunca com número inventado.

## 15. Dependências externas

Nenhuma nova. Nenhum serviço pago, pacote novo, agendador externo ou chamada externa.

## 16. Pendências técnicas

- **Filtros pela URL em mais telas:** recebimentos, perdas, rentabilidade, sugestão de compra e vendas ainda não leem
  o mês ou a vacina da URL. Os cliques dos gráficos levam à tela certa, mas sem o filtro já escolhido (o histórico, os
  lotes e o estoque atual já leem). Fica para uma tarefa de interface.
- **Gráficos sem a hora da API:** o contrato dos gráficos não traz `generatedAt`; o rodapé mostra a hora em que a
  consulta terminou no navegador.
- **Testes obrigatórios (seção 51), dois itens sem teste próprio:**
  - **autorização da transferência:** não existe essa etapa no sistema (a origem envia ou recusa). Criar uma etapa de
    aprovação seria uma regra nova (decisão abaixo);
  - **custo do lote preservado na transferência dentro do mesmo CNPJ:** coberto só de forma indireta (o custo vem do
    lote, que não muda na transferência). Um teste próprio fica para a próxima rodada.
  - O item **contas a pagar sem duplicata** ganhou teste nesta etapa: a mesma nota reenviada, com outra chave ou a
    mesma, não duplica o recebimento nem o título.

### Decisões que dependem do proprietário

Nenhuma delas impede o uso da etapa 5 como está. São escolhas de custo, de serviço de fora ou de regra:

1. **Como os relatórios programados chegam às pessoas.** Hoje ficam no sistema: a pessoa abre, imprime ou baixa.
   Mandar por e-mail precisa de um serviço de envio de e-mails; pelo WhatsApp, depende da decisão E3 do eAgenda.
   Nada é enviado até essa escolha.
2. **Planilha do Excel no formato próprio (.xlsx).** Hoje os relatórios saem em CSV, que o Excel abre normalmente.
   O formato próprio pediria instalar um pacote novo no sistema.
3. **Pergunta livre com inteligência artificial no assistente (decisão 4).** Hoje o assistente responde só as 14
   perguntas da lista, com contas feitas no próprio sistema. Para aceitar qualquer pergunta, seria preciso contratar
   um serviço de IA e mandar dados do estoque para ele (sem dados de pacientes).
4. **Aprovação das transferências.** Hoje a unidade que tem a vacina decide enviar ou recusar o pedido. Se o
   proprietário quiser que um gestor aprove antes do envio, isso é uma regra nova, a combinar.
5. **As decisões que já estavam abertas no ADR-0045** continuam como estavam: a consulta das notas na SEFAZ
   (certificado A1), os sensores de temperatura, os tributos e as metas de margem de cada CNPJ, e o custo do repasse
   entre CNPJs.

## 17. Como usar

- **Ver o dia:** Estoque de vacinas → Visão geral. O "Resumo do dia" mostra o que as rotinas contaram hoje; cada
  número abre a tela que resolve.
- **Tratar alertas:** Visão → Alertas. Filtre por prioridade, tipo ou unidade; o texto de cada alerta é um link para a tela que resolve.
- **Ajustar um alerta:** Configurações → Regras dos alertas → "Editar" no tipo. Ligue ou desligue, escolha a
  prioridade e o limite (vazio volta ao padrão). Os alertas de segurança aparecem como "Travado" e não mudam.
- **Acompanhar as rotinas:** Configurações → Rotinas automáticas. Cada rotina mostra a última execução, a situação e a
  próxima tentativa. Se uma falhou três vezes, o gestor da rede usa "Reprocessar".
- **Ver um relatório programado:** Resultados → Relatórios programados → "Abrir" no relatório → "Imprimir" (PDF pelo
  navegador) ou "Baixar CSV".
- **Conferir um lote:** Controle → Histórico. Escolha a unidade, o período e, se quiser, a vacina ou o lote. Cada
  linha mostra o saldo antes e depois; "Ver detalhes" abre o documento, quem registrou e quem autorizou.
- **Ver os gráficos:** Resultados → Gráficos. Escolha a unidade, o período e a vacina; clique numa barra ou numa linha
  da tabela para ver o detalhe.
- **Perguntar ao assistente:** Resultados → Assistente. Escolha a unidade e clique numa pergunta. A resposta mostra de
  onde veio o número; "Abrir …" leva à tela de origem para agir.

## 18. Evidências (computador e celular)

As capturas vêm do E2E com a API fictícia (dados sintéticos), na branch integrada, com o perfil Administrador, em
1440 px no tema claro (computador) e 375 px no tema escuro (celular):
1. **Visão geral**, com o "Resumo do dia" no alto;
2. **Alertas**: os contadores por prioridade, os filtros e a lista;
3. **Regras dos alertas**: o diálogo de uma regra editável ("A regra vale para toda a rede."), com os travados na
   lista;
4. **Rotinas automáticas**: a última execução de cada rotina e o aviso de que elas "não enviam nada";
5. **Relatórios programados**;
6. **Histórico**: os filtros e o detalhe com os saldos antes e depois;
7. **Gráficos**: cada gráfico com a tabela ao lado e a previsão como estimativa;
8. **Assistente**: a lista fechada, o aviso da decisão 4 e uma resposta com a fonte, o período, a unidade e o link
   da tela de origem.

O teste de ponta a ponta passa pelas mesmas regras com a API real. As imagens foram enviadas ao proprietário junto com
este relatório.

## 19. Medidas de integridade

- **Sem saldo negativo e sem movimento sem auditoria:** nenhuma rotina nova chama `stock_post()`; o histórico só lê o
  razão.
- **Sem duplicata:** um alerta por chave; uma execução concluída por rotina e período (índice único); um relatório por
  tipo e período.
- **Sem ação automática:** as rotinas só contam e guardam. Comprar, transferir, mudar preço e descartar continuam nas
  telas de sempre, por uma pessoa.
- **Sem indicador fictício:** o resumo do dia só mostra o que as rotinas do dia contaram; o que não rodou aparece como
  "ainda não rodou".
- **Falhas visíveis:** cada falha fica registrada com o código, a tentativa e a próxima tentativa.
- **Dados pessoais:** nenhum nos relatórios, nas execuções ou nos logs (só códigos e contagens); o histórico não traz
  o nome da pessoa vacinada.
- **Registros preservados:** a migração é aditiva; relatórios só recebem INSERT; a execução não volta de "concluída".

## 20. Conciliação antes e depois da migração

**Onde:** no banco que o E2E de ponta a ponta completo deixou em 12/12 (`sl_integ_estoque_test`, dados sintéticos de
recebimentos, aplicações, transferências, perdas, inventários, vendas e das etapas 2 a 5). O script é
`.ai/reports/estoque-etapa5-conciliacao.sql`. Rodou duas vezes: às 9h31, num banco dos testes da API (2 redes, 6
unidades, sem diferença), e agora, depois do E2E completo.

**O que a etapa 5 gravou ali:** 1 regra de alerta mudada (e voltada ao padrão), 2 execuções de rotina (nenhuma com
falha) e 1 relatório programado. Nenhum movimento de estoque.

**Como:** numa transação desfeita no fim (o banco não mudou):
1. a fotografia com a migração;
2. a migração desfeita (as três tabelas novas e a função de guarda das execuções), e a fotografia "antes";
3. a migração aplicada de novo pelo próprio arquivo, e a fotografia "depois".

| Fase | Redes | Unidades | Saldos | Físico | Reservado | Bloqueado | Movimentos | Divergências | Inválidos | Bloqueios (abertos) | Doses em bloqueio | Pedidos de perda |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Com a migração | 1 | 5 | 6 | 46 | 1 | 2 | 27 | 0 | 0 | 4 (1) | 2 | 1 |
| Antes | 1 | 5 | 6 | 46 | 1 | 2 | 27 | 0 | 0 | 4 (1) | 2 | 1 |
| Depois | 1 | 5 | 6 | 46 | 1 | 2 | 27 | 0 | 0 | 4 (1) | 2 | 1 |

**Resultado:**
- **Unidade a unidade:** não há diferença entre as três fases, nos saldos, no razão, nos bloqueios, nos equipamentos,
  nas leituras e nos pedidos de perda.
- **Saldo e razão:** nas 5 unidades, o saldo é igual à soma do razão, no físico, no reservado e no bloqueado.
- **Bloqueios:** nas 5 unidades, o bloqueado é igual à soma dos bloqueios abertos.
- **Tabelas novas:** as três com RLS ligada e forçada depois de reaplicar.
- **Em produção:** a migração não cria linha nenhuma. As rotinas começam na primeira passada (20 minutos depois de
  subir) e só gravam contagens e relatórios; nenhuma muda saldo.

## Anexo — matriz dos testes obrigatórios (seção 51)

Cada item do pedido com o teste automatizado que o cobre (arquivo › caso). "API" é `apps/api/test/`, "web" é
`apps/web/tests/`, "E2E" é `apps/web/e2e/`. Situação: ✅ coberto; ◐ coberto em parte; ✗ sem teste.

**Estoque**

| Item | Teste | |
|---|---|---|
| Entrada manual | API `supplies/stock.e2e` › "recebe dois lotes, converte frascos em doses…"; web `stock/screens` | ✅ |
| Entrada por XML | E2E `supplies-real` › "recebimento pelo XML da NF-e…"; web `stock/screens` › "Aplicador importa XML…" | ✅ |
| Importação duplicada | API `stock.e2e` › "recusa nota duplicada…" (`stock.receipt_duplicate`); `tenancy/m03m04-schema` | ✅ |
| Recebimento parcial | API `stock.e2e` › "item de pedido aprovado: … 'recebido em parte'" | ✅ |
| Conversão em doses | API `stock.e2e` (conversão e `stock.conversion_invalid`); web `final-review-screens` | ✅ |
| Identificação automática | API `stock-automation` › "o recebimento guarda o código, o GTIN…"; web `receipt-document` | ✅ |
| Controle de lotes | API `stock-center` › "lotes: risco de vencer pelo FEFO…"; web `center-screens` | ✅ |
| Controle de validade | API `stock.e2e` (validade curta sem confirmação); `stock-review` (a validade vale para a rede) | ✅ |
| FEFO | API `applications/applications.e2e` › "aplica com triagem… lote FEFO"; a reserva em `appointments.e2e` | ✅ |
| Bloqueio de vencidos | API `stock-sanitary` › "bloqueia o vencido, solta as reservas e não descarta nada"; `m03m04-schema` | ✅ |
| Bloqueio em quarentena | API `stock-sanitary` › "só a avaliação termina a quarentena…"; web `quality-screens` | ✅ |
| Sem estoque negativo | API `m03m04-schema` (o gatilho); `stock.e2e` (`stock.insufficient_available`); `stock-review` (duas perdas simultâneas) | ✅ |
| Físico, reservado e disponível | API `stock-center` › "cada dose numa só situação…"; `dashboard-management` (erro 5) | ✅ |

**Aplicações e reservas**

| Item | Teste | |
|---|---|---|
| Reserva por agendamento | API `appointments.e2e` › "agendar (AG2, AG3): reserva pelo FEFO…"; E2E `appointments-real` | ✅ |
| Reserva por pacote | API `packages/package-acceptance` › "3. Registrar falta e depois remarcar" | ✅ |
| Cancelamento de agendamento | API `appointments.e2e` (remarcar e cancelar liberam a dose); web `appointments/screens` | ✅ |
| Liberação de reserva | API `appointments.e2e` (AG2); `stock-sanitary` (a quarentena solta a reserva) | ✅ |
| Reagendamento | API `appointments.e2e` (AG2, `rescheduledFromId`); `package-acceptance` | ✅ |
| Encaixe | API `appointments/agenda-m07c` › "encaixe no horário livre…"; E2E `appointments-real` | ◐ a reserva do estoque no encaixe não é conferida |
| Aplicação | API `applications.e2e`; E2E `applications-real` | ✅ |
| Baixa automática | API `applications.e2e` (o físico cai 1); `appointments.e2e` (a chegada e a aplicação consomem a reserva) | ✅ |
| Sem baixa duplicada | API `applications.e2e` (`application.entitlement_unavailable`); `package-acceptance` › "6." | ✅ |
| Aplicações simultâneas | API `package-acceptance` › "6. Confirmar a mesma aplicação em duas telas" | ◐ só a mesma dose em duas telas |
| Lote efetivamente usado | API `appointments.e2e` (outro lote, com motivo); `scheduled-entitlement` | ✅ |

**Transferências**

| Item | Teste | |
|---|---|---|
| Solicitação | API `stock-transfers` › "pedido, envio e recebimento cego…"; web `transfers/screens` | ✅ |
| Autorização | — | ✗ não existe essa etapa (a origem envia ou recusa); ver a decisão 4 na seção 16 |
| Expedição | API `stock-transfers`; E2E `multiunit-real` › "envio pela tela…" | ✅ |
| Estoque em trânsito | API `stock-transfers` › "o cancelamento em trânsito devolve as doses…" | ◐ o número "em trânsito" da central só é conferido com zero |
| Recebimento | API `stock-transfers`; E2E `multiunit-real` › "recebimento cego…" | ✅ |
| Recebimento parcial | API `stock-transfers` › "diferença: o destino conta menos…" | ✅ |
| Divergência | API `stock-transfers` › "quem enviou não recebe…"; web `transfers/screens` | ✅ |
| Lote e custo preservados | API `stock-transfers` (o mesmo lote); `commerce/intercompany` (o custo entre CNPJs) | ◐ o custo dentro do mesmo CNPJ não tem teste próprio |
| Sem disponível nos dois lados | API `stock-transfers` (depois do envio: a origem baixa, o destino ainda não tem) | ✅ |

**Compras e financeiro**

| Item | Teste | |
|---|---|---|
| Sugestões de compra | API `purchase-suggestions`; `stock-intelligence` (erro 7); E2E `purchase-suggestions-real` | ✅ |
| Previsão de ruptura | API `stock-center` (`ruptureOn`); contratos `stock-intelligence.test` | ✅ |
| Histórico de fornecedores | API `stock-intelligence` › "comparativo de fornecedores…"; web `supplier-comparison` | ✅ |
| Custo médio ponderado | API `stock-center` (10,6061 = 350/33; erro 4) | ✅ |
| Custos de aquisição | API `stock.e2e` (o custo por dose); web `domain` (os sete componentes) | ◐ frete, seguro e impostos só no teste com a API fictícia |
| Margem bruta | API `stock-center` (60 %); `stock-intelligence` | ✅ |
| Margem de contribuição | API `stock-intelligence` (45 % e 21 %); E2E `stock.spec` › "resultados…" | ✅ |
| Margem consolidada ponderada | API `stock-center` (64,4 % = 580/900) | ✅ |
| Integração financeira | API `stock.e2e` › "duplicatas viram títulos 'a conferir'…"; web `receipt-installments` | ✅ |
| Sem contas a pagar duplicadas | API `stock-management` › "a mesma nota reenviada… não duplica o recebimento nem as contas a pagar" | ✅ (novo nesta etapa) |

**Segurança e rastreabilidade**

| Item | Teste | |
|---|---|---|
| Permissões | API `isolation/isolation.e2e` (cada rota aceita só a sua permissão); `stock-center` (sem custos) | ✅ |
| Histórico de auditoria | API `stock-management` › "saldo antes e depois, documento, filtros…"; `rls-isolation` (auditoria só INSERT) | ✅ |
| Estorno | API `stock.e2e` › "estorno: pedido, aprovação por outra pessoa…"; E2E `record-actions` | ✅ |
| Quarentena | API `stock-sanitary`; E2E `supplies-real` › "gestão sanitária…" | ✅ |
| Liberação autorizada | API `stock-automation` (retenção); `stock-sanitary` (nem vencido nem recolhido) | ✅ |
| Recolhimento | API `stock.e2e` › "bloqueia o lote em toda a rede…"; E2E `supplies-real` › "recolhimento…" | ✅ |
| Rastreabilidade | API `stock-sanitary` › "rastreio do lote…"; web `sanitary-reports` | ✅ |
| Dados pessoais | API `stock-sanitary` (as pessoas só com permissão); E2E `applications-real` (nada na URL) | ✅ |

**Interface**

| Item | Teste | |
|---|---|---|
| Responsividade | E2E `stock.spec` (375, 768 e 1440 px, claro e escuro, sem rolagem lateral); `supplies.spec` | ✅ |
| Pesquisa | web `center-screens` (a busca); API `catalog-suppliers` | ✅ |
| Filtros | API `stock-center` (lotes); web `center-screens`; E2E `stock.spec` (os gráficos e o histórico) | ✅ |
| Atualização automática | web `center-screens` › "recarga a cada 60 s…" | ◐ só teste de componente |
| Indicadores | API `stock-center` (KPIs, giro, perda); web `center-screens` | ✅ |
| Gráficos | API `stock-insights`; web `insights-screens`; E2E `stock.spec` › "gráficos gerenciais e assistente" | ✅ (novo nesta etapa) |
| Exportações | API `stock-management` (os CSV auditados); E2E `supplies-real` (o CSV do relatório semanal) | ✅ |
| Navegação entre unidades | API `stock-center` (várias unidades); E2E `fluxo-real` (troca de unidade) | ✅ |
| Registros preservados | API `m03m04-schema` (o razão só recebe INSERT); web `cold-chain` (a correção guarda a original) | ✅ |

**Resumo:** 60 itens; 53 cobertos, 6 cobertos em parte e 1 sem teste (a autorização da transferência, que não existe
no sistema). Nesta etapa entraram os testes das contas a pagar sem duplicata, dos gráficos e do assistente.
