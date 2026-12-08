# Estoque de vacinas — relatório da etapa 1 (08/12/2026)

Pedido do proprietário: "analisar, modernizar e aprimorar integralmente o módulo de estoque de vacinas". O pedido tem
55 seções e 5 etapas. Este relatório cobre a análise inteira e a **etapa 1 (estrutura essencial)**. As decisões estão
no ADR-0045 (`.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`), e a revisão das telas em
`.ai/reports/T-0075-review.md`.

**Onde está:**
- **Branch:** `feature/claude-estoque-inteligente`, integrada ao `develop` em 08/12/2026.
- **Contratos:** 0.50.0.
- **Produção:** nada foi publicado. As duas migrações pedem o backup do dono da VPS antes.

## 1. Funcionalidades que já existiam

A análise de 08/12 leu o código, o banco e as telas. A tabela "Contexto" do ADR-0045 tem o detalhe.

- **Razão e saldos:**
  - O saldo (`stock_balances`: físico, reservado e bloqueado) só é escrito pela `stock_post()`.
  - O banco recusa saldo negativo e reservado mais bloqueado acima do físico.
  - O razão (`stock_movements`) só recebe INSERT.
  - A conferência `stock_ledger_divergences()` roda todo dia.
- **Lotes e validade:**
  - O lote é único por apresentação e número.
  - A validade só muda por pedido aprovado.
  - A ordem FEFO vale na aplicação e na reserva. O lote fora da ordem exige justificativa.
  - O lote vencido não é reservado, aplicado nem transferido.
- **Entrada:**
  - A NF-e entra pelo XML, pelo PDF da DANFE ou pela foto. A IA está desligada no ar.
  - A chave da nota é única, e a validade curta pede confirmação.
  - A temperatura de chegada é registrada.
  - O recebimento pode ser recusado na porta, e a variação de preço é conferida.
- **Saídas:**
  - A aplicação baixa a dose, abre o frasco e consome a reserva.
  - O estorno pode descartar a dose.
  - A agenda reserva por 7 dias, e o pacote reserva pelo direito à dose.
- **Transferências:** com conferência no destino e o repasse entre CNPJs.
- **Compras:** sugestão por cobertura e pedido com alçada.
- **Controle:**
  - o inventário cego e a conferência do dia;
  - a perda acima de 10 doses vira pedido;
  - a cadeia de frio com leituras;
  - o bloqueio manual, por excursão e por recolhimento;
  - o rastreio dos pacientes por lote.
- **Alertas e relatórios:** 16 tipos de alerta, as rotinas do M14 e os relatórios de estoque do M12.

## 2. Funcionalidades preservadas

Tudo o que está no item 1 continua igual, inclusive as telas de recebimento, transferências, saldo inicial,
aprovações, bloqueios, recolhimentos, inventários e cadeia de frio. Os ADRs continuam valendo:
- 0010: o razão e a `stock_post`;
- 0013: a baixa pela aplicação;
- 0024: as transferências;
- 0038: a conferência do estoque físico.

A etapa 1 não grava saldo nenhum: a central só lê.

**O que mudou de lugar** (os links antigos redirecionam):
- os cartões de lote, os frascos abertos e o livro-razão saíram da "Visão geral" e foram para "Lotes e vencimentos";
- um link antigo `/estoque?lote=<id>` leva a `/estoque/lotes?lote=<id>`.

## 3. Funcionalidades melhoradas

- **Erros corrigidos.** Cada um tem um teste que falhava antes da correção.
  1. O relatório de perdas mostrava sempre 0 doses pendentes. Agora conta as pendentes por lote.
  2. O estorno de uma aplicação devolvia a dose ao disponível mesmo com o lote em recolhimento. Agora a dose fica
     bloqueada no recolhimento.
  3. A dose agendada sem reserva (a reserva caiu porque nenhum lote vale até o dia do horário) dava erro 500 ao ser
     aplicada com um lote que vale hoje. Agora é aplicada.
  4. O custo do lote nos relatórios e no painel contava recebimentos estornados e ignorava o custo do saldo inicial.
     Agora há uma regra só (`stock/lot-cost.ts`) para a central, os relatórios e o painel.
  5. "Abaixo do mínimo" tinha três definições. O painel gerencial agora segue a regra dos alertas: o disponível, no
     dia da unidade.
  8. A página inicial dizia que o estoque "será implantado". Agora mostra o cartão "Lotes vencendo em 30 dias".
- **Mínimos:** "Mínimos" virou **"Mínimo, ideal e máximo"**. O ideal e o máximo são opcionais, com mínimo ≤ ideal ≤
  máximo conferido no contrato e no banco.
- **Navegação do estoque** em quatro grupos: Visão; Entradas e saídas; Controle; Configurações.
- **Acessibilidade:** as abas do painel gerencial apontavam para um painel que ainda não existia enquanto ele carregava.

## 4. Funcionalidades novas

- **Painel do estoque (`/estoque`):**
  - **Quantidades:** físico, disponível, reservado, quarentena, vencido, em trânsito, vence em 30 dias, sem estoque,
    críticas, baixas e excesso.
  - **Valores, só para quem pode ver custos:** valor em estoque, valor de venda, lucro bruto potencial, margem bruta
    ponderada, capital imobilizado, valor reservado, a vencer, em quarentena, vencido e perdas.
  - **Gestão:** giro, cobertura média, risco de ruptura, sem movimentação, e pedidos e transferências pendentes.
  - **Alertas e gráficos:** os alertas da unidade e os gráficos de validade, mais e menos saída e comparação de
    unidades, cada gráfico com a tabela.
  - **Links:** cada número leva à lista que o explica.
- **Estoque atual (`/estoque/atual`):**
  - por unidade ou da rede;
  - a situação de cada vacina: sem estoque, crítica, baixa, saudável ou excesso, mais as marcas (vence em breve,
    vencido, quarentena, sem movimentação);
  - a cobertura em dias, a data de ruptura, o custo, o preço e a margem;
  - o painel lateral com o resumo e os lotes.
- **Lotes e vencimentos (`/estoque/lotes`):**
  - as faixas de validade sem sobreposição: vencido, 0–7, 8–15, 16–30, 31–60, 61–90, 91–180 e mais de 180 dias;
  - o **risco de vencer antes do uso**: as doses que não saem a tempo na saída média, em ordem FEFO, e o valor em risco;
  - a origem e o razão de cada lote.
- **API:** `GET /stock/center` e `GET /stock/center/lots`, só leitura.
- **Permissão nova:** `stock.costs.read` ("Ver custos, preços e margens do estoque").
  - Têm: Administrador, Gerente, Financeiro e Auditor.
  - Não têm: Recepção, Caixa e Aplicador.
  - A API tira os valores da resposta de quem não tem.
- **Atualização automática:** a cada 60 segundos com a aba aberta, e ao voltar para a aba.

## 5. Arquivos criados

- **Decisão e tarefa:**
  - `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`;
  - `.ai/scope/T-0075.json`, `.ai/prompts/codex/T-0075-central-do-estoque.md` e
    `.ai/tasks/completed/T-0075-central-do-estoque.md`;
  - `.ai/handoffs/T-0075-codex.md` e `.ai/reports/T-0075-review.md`;
  - este relatório.
- **Contratos:** `packages/contracts/src/stock-center.ts` e `stock-center.test.ts`.
- **API:**
  - `apps/api/src/modules/stock/stock-center.controller.ts`, `stock-center.service.ts` e `lot-cost.ts`;
  - as migrações `20261208120000_estoque_central_etapa1` e `20261208130000_estoque_aplicacao_com_direito_agendado`;
  - os testes `test/supplies/stock-center.e2e.test.ts` e `test/applications/scheduled-entitlement.e2e.test.ts`.
- **Web:**
  - `src/app/(app)/estoque/atual/page.tsx` e `src/app/(app)/estoque/lotes/page.tsx`;
  - `src/features/stock/center/`: `url.ts`, `common.tsx`, `dashboard.tsx`, `charts.tsx`, `current.tsx`,
    `lot-card.tsx`, `lots.tsx`, `movements.tsx` e `alert-href.ts`;
  - `src/features/dashboard/stock-expiring.tsx`;
  - o mock `src/mocks/supplies/stock-center.ts` e `stock-center.test.ts`;
  - os testes `tests/stock/center-screens.test.tsx` e `tests/stock/minimums.test.tsx`.

## 6. Arquivos modificados

- **Contratos:**
  - `stock.ts`: o mínimo ganhou o ideal e o máximo;
  - `permissions.ts`, `index.ts` e `package.json` (0.50.0);
  - o OpenAPI e os tipos gerados.
- **API:**
  - `schema.prisma`;
  - `system-roles.ts` e o teste dele;
  - `masking.ts`: a auditoria do estorno guarda o recolhimento;
  - `applications.service.ts` (erro 2);
  - `dashboard-management.service.ts` (erros 4 e 5);
  - `stock-reports.ts` (erro 1) e `report-scope.ts` (erro 4);
  - `inventories.service.ts` (o ideal e o máximo) e `stock.module.ts`.
- **Testes da API:**
  - `applications.e2e.test.ts`, `dashboard-management.e2e.test.ts` e `reports.e2e.test.ts`;
  - `isolation/routes.ts`, com as duas rotas novas na matriz de isolamento entre redes.
- **Web:**
  - as telas: `estoque/page.tsx`, `estoque/minimos/page.tsx`, `stock/overview.tsx`, `stock/shared.tsx`,
    `stock/operations.tsx` e `stock/data.ts`;
  - os avisos (`notifications/items.tsx`) e o painel inicial (`dashboard/dashboard.tsx` e `dashboard/management.tsx`);
  - os mocks;
  - os testes do estoque, dos avisos e do painel;
  - os E2E `stock.spec.ts`, `supplies-real.spec.ts` e `design-system.spec.ts`.

## 7. Alterações no banco

- **Colunas novas:** `stock_minimums` ganhou `ideal_doses` e `max_doses`, as duas anuláveis.
  - As regras `stock_minimums_ideal_check` e `stock_minimums_max_check` garantem mínimo ≤ ideal ≤ máximo.
  - Os mínimos já gravados não mudam.
- **Guarda da aplicação:** a função `vaccine_applications_guard` aceita o direito à dose "agendado", além de
  "pendente" e "reservado".
- **O que não mudou:** nenhuma tabela nova, nenhum gatilho novo e nenhuma cópia de saldo. Nenhum saldo, lote ou
  movimento foi tocado.

## 8. Migrações

- `20261208120000_estoque_central_etapa1`: as duas colunas e as duas regras.
- `20261208130000_estoque_aplicacao_com_direito_agendado`: a guarda da aplicação.

As duas são aditivas e rápidas. Na produção, precisam do backup do dono da VPS antes.

## 9. APIs

- **`GET /api/v1/stock/center`** (`stock.read`). Parâmetros: `unitId` (opcional; sem ele, todas as unidades em que a
  pessoa lê o estoque) e `periodDays` (30, 90, 180 ou 365; o padrão é 90). Devolve:
  - os indicadores;
  - as linhas por unidade e vacina e o consolidado por vacina;
  - as faixas de validade e a comparação de unidades;
  - o escopo da consulta;
  - os valores, só com `stock.costs.read`.
- **`GET /api/v1/stock/center/lots`** (`stock.read`). Lote a lote, em ordem FEFO, com o físico, o reservado, o
  bloqueado e o disponível, a faixa, o risco, a origem e os valores. Filtros: `unitId`, `vaccineId`, `band` e
  `periodDays`.
- **`GET` e `PUT /api/v1/stock/minimums`:** agora com `idealDoses` e `maxDoses`.

## 10. Integrações

- **Internas:**
  - os avisos e o painel apontam para as telas novas;
  - o painel gerencial e os relatórios usam a mesma regra de custo da central.
- **Externas:** nenhuma nova e nenhuma simulada. A consulta das NF-e na SEFAZ, o WhatsApp, os sensores de
  temperatura e o assistente com IA dependem do proprietário (item 15).

## 11. Automações

- **Na etapa 1:** só a atualização automática das telas (60 s e ao voltar para a aba).
- **O que não acontece sozinho:**
  - nenhuma compra;
  - nenhuma mudança de preço;
  - nenhum envio de mensagem.
- **Depois:** as automações do pedido (relatórios programados, regras de alerta e sugestões) ficam nas etapas 3 a 5.

## 12. Testes executados

Todos foram executados em 08/12/2026 com dados sintéticos, no banco de teste do estoque (`sl_integ_estoque_test`),
sem tocar no `sl_test`, no `sl_dev` nem na produção.

- **Contratos:** os 26 arquivos do vitest, com o teste novo `stock-center.test.ts`.
- **API:** a bateria completa (159 arquivos). Os testes novos:
  - a central e o custo (`stock-center.e2e.test.ts`);
  - a dose agendada sem reserva (`scheduled-entitlement.e2e.test.ts`);
  - o estorno no lote em recolhimento (`applications.e2e.test.ts`);
  - as perdas pendentes (`reports.e2e.test.ts`);
  - o painel gerencial (`dashboard-management.e2e.test.ts`);
  - a matriz de isolamento entre redes, com as duas rotas novas.
- **Web:** a bateria completa do vitest (182 arquivos), com `center-screens.test.tsx` e `minimums.test.tsx`; lint,
  typecheck e Prettier.
- **E2E com a API fictícia:** todos os specs (350 casos, Chromium e Firefox). O teste novo "central do estoque" roda em
  375, 768 e 1440 px, nos temas claro e escuro, com o axe (acessibilidade) e sem rolagem horizontal.
- **E2E de ponta a ponta:** a API de produção, o banco de teste e o navegador, com todos os specs.
- **Segurança:**
  - o scope guard: os 23 arquivos do Codex estão no escopo;
  - o gitleaks em cada commit;
  - o `pnpm audit --prod --audit-level high`;
  - a revisão do diff: nada no storage, nada no console, nenhum dado pessoal na URL.
- **Conciliação dos saldos** antes e depois das migrações (item 20).

## 13. Resultados

| Bateria | Resultado |
|---|---|
| Contratos | 372 testes passaram |
| API | 1.628 passaram e 30 foram ignorados (os de sempre) |
| Web (vitest) | 3.198 testes passaram |
| E2E com a API fictícia | 338 de 350 na primeira rodada; os do estoque e do painel corrigidos e confirmados depois |
| E2E de ponta a ponta | 91 passaram e 3 foram pulados (os de sempre), em 9,2 min |
| Conciliação | nenhuma diferença (item 20) |

**Detalhes:**
- **API:** a única falha da primeira rodada era a contagem das migrações no teste da eliminação de rede (65 → 67). O
  conteúdo das duas migrações passou na regra desse teste. Depois de ajustada a contagem, o arquivo passou (22 de 22).
- **E2E com a API fictícia, falhas da primeira rodada:**
  - 8 no painel inicial, por acessibilidade, corrigidas;
  - 1 no Firefox, por uma recarga do servidor no meio da rodada.
- **E2E com a API fictícia, segunda rodada:** dos specs do estoque, do painel, da sessão e do financeiro, 132
  passaram. Ficou 1 falha que já existia, no financeiro (item 16).

## 14. Limitações

- A margem de contribuição aparece vazia, com "Aguardando tributos e taxas", até existirem os tributos, as taxas e os
  custos variáveis de cada CNPJ.
- A "tempo real" é a recarga a cada 60 segundos. Um canal de push seria infraestrutura nova.
- Na consulta da rede inteira, um preço vazio não distingue "sem preço" de "preço diferente por unidade". A tela diz as
  duas possibilidades.
- As ações de lote, os frascos e o razão operam só na unidade ativa. A tela diz isso e orienta a trocar a unidade.
- A opção "Todas as unidades" faz uma consulta a mais para listar as unidades.
- Ainda não existem:
  - o leitor GS1;
  - o código do produto no fornecedor;
  - a sugestão de transferência e a cotação;
  - o simulador de preço e a curva ABC;
  - os relatórios programados e o assistente.

  Todos estão no plano das etapas 2 a 5.

## 15. Dependências externas

- **Pacotes:** nenhum novo. O `pnpm audit --prod` não tem aviso alto ou crítico novo.
- **Pendem do proprietário** (ADR-0045, "O que pede decisão"):
  - o certificado A1 de cada CNPJ, para a consulta das NF-e na SEFAZ;
  - o WhatsApp (decisão E3);
  - os sensores de temperatura;
  - o assistente com IA, que tem custo e envia dados a um provedor;
  - os tributos, as taxas e as metas de margem;
  - o canal dos relatórios programados e o formato do contador;
  - o custo do repasse entre CNPJs (decisão 7).

## 16. Pendências técnicas

- **Erro 6:** recusar a perda de um lote vencido falha. Fica para a etapa 2.
- **Erro 7:** a sugestão de compra soma pacotes vencidos e agendamentos passados. Fica para a etapa 3, junto com a
  sessão da agenda, que também mexe nesse arquivo.
- **Link antigo:** "Pessoas vacinadas com este lote", no inventário, ainda usa o link antigo, que redireciona.
- **Etapas 2 a 5:** pendentes (plano no ADR-0045).
- **Fora do estoque:** o E2E `finance-front-one.spec.ts:94` (despesa fixa) falha localmente, também sem estas
  mudanças.

## 17. Como usar

1. **Abrir:** Estoque → Visão geral. Escolha a unidade (ou "Todas") e o período (30, 90, 180 ou 365 dias).
2. **Cartões:** clique num número para abrir a lista que o explica. Por exemplo, "Vencem em até 30 dias" abre os
   lotes dessas faixas.
3. **Estoque atual:**
   - filtre pela busca, pela situação ou pela vacina;
   - ordene por cobertura, ruptura ou saída;
   - clique numa linha para o painel lateral.
4. **Lotes e vencimentos:**
   - escolha as faixas ou "Só risco de vencer";
   - as ações do lote (perda, bloqueio, transferência) ficam no cartão de cada lote da unidade ativa.
5. **Mínimo, ideal e máximo:** preencha por vacina. O ideal e o máximo são opcionais e pedem o mínimo.
6. **Quem vê os valores:** os valores em reais só aparecem para quem tem "Ver custos, preços e margens do estoque".

## 18. Evidências (computador e celular)

As capturas vêm do E2E com a API fictícia (dados sintéticos), na branch integrada, com o perfil Administrador:
- **Computador (1440 px):** o painel, no tema claro e no escuro; o estoque atual com o painel lateral; os lotes e
  vencimentos.
- **Celular (375 px):** o painel, o estoque atual com o painel lateral e os lotes.

O mesmo teste confere que o Aplicador não vê a seção "Valores" nem "R$".

## 19. Medidas de integridade

- **Sem saldo negativo ou impossível:** o banco recusa saldo negativo e reservado mais bloqueado acima do físico, e a
  `stock_post()` é a única que escreve o saldo.
- **Sem movimento sem auditoria:** o razão só recebe INSERT, e o estorno é um movimento novo, ligado ao original uma
  vez só.
- **Sem lote vencido ou em quarentena na aplicação:** o banco recusa o vencido; o bloqueado não está no disponível; e
  o estorno no lote em recolhimento fica bloqueado (erro 2).
- **Reserva não é saída:** a central separa físico, reservado, quarentena e disponível, e cada dose física fica numa
  só situação.
- **Nada automático sem aprovação:** a central só lê, e não muda preço nem faz compra.
- **Sem indicador fictício:**
  - todo número vem do saldo, do razão, dos pedidos e dos preços, na hora;
  - o que falta aparece como falta: "sem custo", "sem preço" e "aguardando tributos";
  - os testes da API comparam a central com o saldo e com o custo dos relatórios.
- **Sem integração simulada e sem botão que não faz nada:** cada indicador abre uma lista real, e o E2E percorre os
  links.
- **Permissões:**
  - os valores dependem de `stock.costs.read`, conferida no servidor;
  - a matriz de isolamento cobre as duas rotas novas;
  - o E2E confere que o Aplicador não vê valores.

## 20. Conciliação dos saldos antes e depois

**Onde:** no banco que o E2E de ponta a ponta deixou (dados sintéticos de recebimentos, aplicações, transferências,
perdas e inventários).

**Como:** numa transação desfeita no fim (o banco não mudou):
1. a fotografia com as duas migrações;
2. as duas migrações desfeitas, e a fotografia "antes";
3. as migrações aplicadas de novo pelos próprios arquivos, e a fotografia "depois".

| Fase | Redes | Unidades | Saldos | Físico | Reservado | Bloqueado | Movimentos | Divergências | Inválidos | Mínimos |
|---|---|---|---|---|---|---|---|---|---|---|
| Com as migrações | 1 | 4 | 6 | 49 | 1 | 2 | 21 | 0 | 0 | 1 (20 doses) |
| Antes | 1 | 4 | 6 | 49 | 1 | 2 | 21 | 0 | 0 | 1 (20 doses) |
| Depois | 1 | 4 | 6 | 49 | 1 | 2 | 21 | 0 | 0 | 1 (20 doses) |

**Resultado:**
- **Unidade a unidade:** não há diferença entre antes e depois.
- **Saldo e razão:** nas 4 unidades, o saldo é igual à soma do razão, no físico, no reservado e no bloqueado.
- **Conferências:** a `stock_ledger_divergences()` não acha nada, e nenhum saldo é negativo ou impossível.

O script fica em `.ai/reports/estoque-etapa1-conciliacao.sql`. Na produção, a mesma conferência vale antes e
depois da migração, com o backup do dono da VPS.
