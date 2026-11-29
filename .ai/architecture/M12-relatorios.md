# Etapa 8 — M12 Relatórios (Fase A, análise)

> **Situação:** análise feita em 28/11/2026, a pedido do proprietário: "Em paralelo construa o módulo de relatórios". O pedido aprova o módulo.
>
> **Decisões RL1 a RL4 aprovadas pelo proprietário em 28/11/2026, todas como recomendadas** (seção 10). Nenhum código foi escrito antes delas.
>
> **Fase B feita em 28/11/2026** (seção 16, ADR-0021). A C-30 se divide em **C-30a** (contratos 0.20.0) e **C-30b** (API), cada uma com um ponto de parada.
>
> **C-30a feita em 28/11/2026:** `packages/contracts/src/reports.ts`, a permissão `reports.export`, a ação `report.exported`, o problema `report.export_limit_reached`, o OpenAPI e os testes (`m12.test.ts`, 31 casos). O vínculo de `reports.export` ao Financeiro e ao Gerente vem na C-30b, com as rotas. Até lá, só o Administrador a recebe, pela regra "tudo".
>
> **C-30b feita em 28/11/2026:** o módulo `apps/api/src/modules/reports`, contratos 0.20.1, a migração `20261128235000_m12_limite_de_exportacao` (só o domínio do contador de uso; nenhuma tabela nova, então as listas de limpeza não mudam), `reports.export` para o Financeiro e o Gerente, os testes (`test/reports/reports.e2e.test.ts` e `report-table.test.ts`) e as quatro rotas na matriz de isolamento. Diferenças em relação à seção 16:
> - a impressão e o CSV viraram **duas rotas** (`/print` e `/export`), porque o CSV não passa pelo serializador de JSON. O `format` saiu da consulta;
> - as consultas montadas em partes usam `core/tenancy/sql.ts`, que reexporta só o `Prisma.sql`, sem o `raw`. O lint proíbe importar o cliente do Prisma nos módulos (ADR-0004);
> - **REL-06:** a sessão em uso mostra só o fundo contado. A sessão à espera da conferência já mostra os valores, mas o esperado e a diferença só aparecem depois de confirmada (é quando o banco os grava);
> - **o teste de desempenho com volume (16.8) ficou para a C-30c.** A massa precisa da cadeia venda → direito → aplicação e do razão do estoque.
>
> **C-30c feita em 28/11/2026:** `apps/api/test/perf/reports.perf.test.ts` (só com `SL_PERF=1`).
> - **A massa:** 300 mil aplicações (cada uma com o direito de dose, a entrada e o consumo no razão: 600 mil movimentos) e 100 mil agendamentos, em 400 dias e nas 4 unidades da rede de teste. É clonada por SQL a partir de uma aplicação e de um agendamento feitos pela API, e leva cerca de 50 s.
> - **O p95 (5 rodadas, 366 dias), com 1 s de meta para uma unidade e 3 s para a rede:**
>   - doses aplicadas: até 283 ms numa unidade e 810 ms na rede, inclusive com a comparação do ano anterior;
>   - movimento do estoque: 72 ms e 309 ms;
>   - agenda: 33 ms e 79 ms;
>   - perdas, sessões de caixa e validade: abaixo de 25 ms (sobre pouca linha desses tipos).
> - **Nenhum índice novo.** O plano B do retrato diário não é necessário com esse volume.
> - **A medição achou um defeito, já corrigido:** no movimento do estoque, o estorno de uma aplicação de outro período deixava "Aplicado" negativo, e o relatório respondia 500. Agora "Aplicado" conta só os consumos, e o estorno de aplicação entra em "Outros ajustes". Há um teste de regressão no E2E, que falha com a regra antiga.
>
> **Coordenação:**
> - o **painel gerencial** do Dashboard (gráficos, indicadores, comparação e detalhamento) é da sessão do financeiro: frente 3 de `M06-revisao-financeiro.md`, decisões 38 a 40, passo C-24 (contratos 0.18.0) e T-0035;
> - este módulo faz os **relatórios em tabela, a exportação e os relatórios regulatórios**. Ele não cria um segundo painel (seção 2);
> - números reservados: **C-30 a C-34**, **T-0040 a T-0043** e os contratos **0.20.0 em diante**. Se o `develop` já tiver usado algum deles quando o passo começar, sigo para o próximo livre.

## 1. Objetivo

Dar ao Gerente, ao Financeiro, ao Administrador e ao Auditor relatórios confiáveis, filtráveis e exportáveis sobre o que acontece em cada unidade e na rede:
- doses aplicadas;
- estoque, validade e perdas;
- agenda;
- vendas e inadimplência;
- notas fiscais;
- os registros que a vigilância sanitária pede na inspeção.

Tudo agregado, sem nome nem CPF de paciente, com cada exportação auditada.

## 2. Fronteira com o painel gerencial (C-24)

| Peça | Dono | Observação |
|---|---|---|
| Painel no Dashboard: cartões com variação, gráficos, abas, detalhamento ao clicar | Sessão do financeiro (C-24, T-0035) | Permissão `dashboard.management.read` (MFA), decisão 39 |
| Resultado por competência: receita líquida, custo das vacinas aplicadas, despesas, resultado e margem (decisão 38) | Sessão do financeiro | O M12 não refaz essa conta. Se um dia houver um relatório "Resultado", ele chama a consulta do painel |
| Relatórios em tabela, por categoria, com filtros e totais | **M12** | Tela própria, `/relatorios`, sem gráficos |
| Exportação (CSV, planilha e PDF) de qualquer relatório e do detalhamento do painel | **M12** | O ROADMAP já deixa a exportação de planilhas aqui |
| Consultas que os dois usam (vendas por forma, doses vendidas × aplicadas, perdas, validade, estoque crítico, inadimplência) | **Uma consulta só**, em `apps/api/src/modules/reports/queries` | O painel e o relatório mostram o mesmo número porque chamam a mesma função. A combinar com a sessão do financeiro (seção 11) |

## 3. O que já existe

| Relatório | Rota da API | Tela | Filtros | Permissão | Exporta? |
|---|---|---|---|---|---|
| Resumo de vendas: vendido por dia e por item; recebido por operador e por forma; cancelamentos; diferenças de caixa | `GET /sales/summary` | Vendas › Relatórios | uma unidade, até 366 dias, agrupamento | `sales.read`; operador, forma, cancelamentos e diferenças pedem `sales.approve` (S1) | Não |
| Alertas de vendas, financeiro e estoque | `GET /sales/alerts`, `/finance/alerts`, `/stock/alerts` | Início de cada módulo | unidade | a do módulo | Não |
| Relatório de uma sessão de caixa | `GET /cash/sessions/:id/report` | Caixa | a sessão | `sales.approve` ou `finance.read` | Não |
| Fluxo de caixa realizado e previsto (dia, semana, mês), com gráfico de linha | `GET /finance/cash-flow` | Financeiro (início) | unidade ou rede, até 400 dias | `finance.read` | Não |
| Posição do estoque por vacina, por lote e na rede | `GET /stock/summary`, `/stock/balances`, `/stock/balances/network` | Estoque | unidade | `stock.read` | Não |
| Movimentos do estoque (livro-razão, linha a linha) | `GET /stock/movements` | Estoque › Razão | unidade, lote, tipo | `stock.read` | Não |
| Leituras de temperatura por equipamento | `GET /cold-equipments/:id/readings` | Cadeia de frio | equipamento | `stock.read` | Não |
| Pacotes: vendidos, recebido e a receber, doses aplicadas, pendentes e vencidas, pessoas a chamar | `GET /package-reports/summary` | Pacotes › Relatórios | unidade, até 366 dias, pacote, vacina | `sales.read` ou `reports.read` | Não |
| Demanda para as compras | `GET /package-reports/demand` | Pacotes › Demanda | unidades, período, vacina | `stock.read`, `sales.read` ou `reports.read` | Não |
| Notas fiscais (lista) | `GET /fiscal/documents` | Fiscal | unidade, situação, venda | `fiscal.read` | Não |
| Pessoas vacinadas com um lote (recolhimento) | `GET /applications/by-lot` | Estoque › lote | o lote | `applications.read` | Não |
| Auditoria | `GET /audit-events` | Auditoria | período, tipo, pessoa | `admin.audit.read` | Não |

Também existe a permissão **`reports.read`** ("Consultar relatórios", módulo `reports`, sem MFA). Ela já vem nos papéis Administrador, Gerente (unidades dele), Financeiro e Auditor, mas só o relatório dos pacotes a usa.

## 4. Lacunas

| # | Lacuna | Gravidade |
|---|---|---|
| L1 | **Não há relatório de doses aplicadas** por vacina, dose, unidade, período e aplicador. Só por pessoa e por lote | A |
| L2 | **Estoque sem fechamento do período** (saldo inicial, entradas, aplicações, perdas, ajustes, saldo final). Hoje só a lista crua dos movimentos | A |
| L3 | **Perdas sem consolidação** por motivo, vacina e custo | M |
| L4 | **Nada se exporta**: nenhuma tela gera CSV, planilha ou PDF | A |
| L5 | Os relatórios são **de uma unidade por vez**; não há comparação entre unidades nem com o período anterior fora do painel | M |
| L6 | **Agenda sem números**: comparecimento, faltas e cancelamentos | M |
| L7 | **Inadimplência** só pela lista do A receber; sem faixas de atraso nem visão por empresa cliente | M |
| L8 | **Notas fiscais sem resumo do período** (emitidas, canceladas, com erro, valor) | M |
| L9 | Nenhum relatório no formato que a **vigilância sanitária** costuma pedir: boletim mensal de doses, mapa de temperatura, movimento de imunobiológicos | M (formatos a confirmar com o RT) |
| L10 | **Não existe uma porta de entrada**: cada relatório está num canto de um módulo | B |

## 5. Catálogo proposto

Todos são **agregados**: somas, contagens e médias. Nenhum traz nome, CPF, telefone, nascimento ou endereço de paciente ou de responsável. O nome do **funcionário** (aplicador, vendedor, operador) aparece onde é a própria medida, como já acontece no resumo de vendas por operador.

### 5.1 Operacionais (o dia a dia da unidade)

| Código | Relatório | Linhas e colunas | Fonte | Situação |
|---|---|---|---|---|
| REL-01 | **Doses aplicadas** | por vacina, dose (1ª, 2ª, reforço, única), dia, semana ou mês, unidade, aplicador e origem (avulsa, pacote, empresa). Estornadas à parte | `vaccine_applications` | Novo (L1) |
| REL-02 | **Movimento do estoque** | por vacina e lote: saldo inicial, recebido, aplicado, perdas, ajustes e transferências, saldo final; em doses e em custo | `stock_movements` (livro-razão) | Novo (L2) |
| REL-03 | **Validade** | lotes vencidos com saldo e vencendo em 30, 60 e 90 dias, em doses e em custo | `stock_balances`, `stock_lots` | Parcial nos alertas; tabela nova |
| REL-04 | **Perdas** | por motivo, vacina, lote e unidade: doses, custo, pendentes e aprovadas | `stock_requests`, `stock_movements` | Novo (L3) |
| REL-05 | **Agenda** | por dia e unidade: agendados, compareceram, faltas, cancelados, remarcados; taxa de falta; origem (balcão, WhatsApp) | `appointments` | Novo (L6) |
| REL-06 | **Sessões de caixa do período** | abertura, recebido por forma, despesas, receitas extras, diferença. O esperado e a diferença só para quem tem `sales.approve` (S1) | `cash_sessions` | Novo; hoje só por sessão |
| REL-07 | Pacotes | o relatório que já existe | `/package-reports/summary` | Existe; entra no catálogo e ganha a exportação |
| REL-08 | Demanda para as compras | o relatório que já existe | `/package-reports/demand` | Existe; idem |

### 5.2 Gerenciais

| Código | Relatório | Linhas e colunas | Fonte | Situação |
|---|---|---|---|---|
| REL-10 | **Vendas** | por forma de pagamento, por item ou vacina, por **vendedor** (quem confirmou a venda), por dia; várias unidades ou a rede; comparação com o período anterior | `sales`, `sale_items`, `sale_payments` | Amplia o `/sales/summary` (L5) |
| REL-11 | **Doses vendidas × aplicadas** | por vacina: vendidas no período, aplicadas, pendentes (o que a clínica ainda deve aplicar) | `dose_entitlements`, `vaccine_applications` | Novo; a mesma consulta do painel |
| REL-12 | **Inadimplência** | a receber vencido por faixa (1–30, 31–60, 61–90, mais de 90 dias), por tipo de devedor (pessoa ou empresa), por **empresa cliente** e por unidade. Pessoas só somadas | `finance_titles` | Novo (L7); a mesma consulta do painel |
| REL-13 | **Empresas clientes** | por empresa e contrato: doses aplicadas, faturadas e a faturar no período. Só contagens: a lista nominal dos funcionários espera o jurídico (decisão 10 da Etapa 4) | `sales` (empresa), `vaccine_applications` | Novo |
| REL-14 | **Comparativo entre unidades** | uma linha por unidade: doses, vendas, ticket médio, perdas, faltas, inadimplência, com a variação sobre o período anterior | as consultas acima | Novo (L5) |
| REL-15 | **Notas fiscais do período** | por CNPJ e unidade: emitidas, canceladas, com erro, na fila; valor e ISS | `fiscal_documents` (só leitura; a pasta `modules/fiscal` continua com a sessão do M13) | Novo (L8) |
| REL-16 | **Contatos do CRM** | por unidade e resultado do contato; quantas pessoas contatadas agendaram ou compraram em até 30 dias | `crm_contacts`, `appointments`, `sales` | Novo |
| — | Fluxo de caixa | o relatório que já existe | `/finance/cash-flow` | Existe; ganha a exportação |
| — | Resultado (competência) | fica no painel | C-24 | Fora do M12 (seção 2) |

**"Vendas por profissional"** fica coberto por duas medidas: vendas por **vendedor** (REL-10) e doses por **aplicador** (REL-01). Comissões continuam fora, como no M05/M06.

### 5.3 Regulatórios (formatos a confirmar com o responsável técnico)

A RDC 197/2017 pede o registro das aplicações no sistema do Ministério da Saúde (hoje a RNDS, com o envio simulado do M09) e o controle diário da temperatura. Os formatos que a vigilância sanitária local pede na inspeção variam. **O RT confirma os modelos antes da Fase B destes relatórios.**

| Código | Relatório | Linhas e colunas | Fonte |
|---|---|---|---|
| REL-20 | **Boletim mensal de doses aplicadas** | vacina × dose × faixa etária (na data da aplicação) × sexo, por unidade e mês. Nunca por dia, para a combinação não apontar uma pessoa | `vaccine_applications`, `patients` (nascimento e sexo, só para a faixa) |
| REL-21 | **Mapa de temperatura** | por equipamento e mês: leituras (atual, mínima, máxima), fora da faixa, correções com o motivo, quem registrou e quem confirmou; versão para impressão | `temperature_readings` |
| REL-22 | **Movimento mensal de imunobiológicos** | o REL-02 no formato mensal: recebido, aplicado, perdas por motivo, saldo | `stock_movements` |
| REL-23 | **Envio à RNDS** | aplicações enviadas, pendentes e com erro, por unidade e mês | `rnds_outbox` |

## 6. Filtros

- **Período:** de e até, no máximo **366 dias**, como os relatórios de hoje. As datas valem no fuso de cada unidade.
- **Unidade:** uma, várias ou a rede inteira, sempre só entre as unidades do vínculo de quem lê. O Gerente vê as dele; Administrador, Financeiro e Auditor, a rede.
- **Agrupamento:** dia, semana ou mês, onde fizer sentido.
- **Comparação** (REL-01, 04, 05, 10, 11, 14): **período anterior** de mesma duração ou o **mesmo período do ano anterior**, com a mesma regra do painel.
- **Filtros próprios:** vacina, pacote, motivo da perda, equipamento, CNPJ, forma de pagamento.
- **Nunca há filtro por pessoa.** Os filtros vão na URL, então não levam dado pessoal.

## 7. Exportação

- **CSV que abre no Excel**, gerado na API com a mesma consulta da tela:
  - UTF-8 com BOM, separador `;`, vírgula decimal, datas `dd/mm/aaaa`;
  - um cabeçalho com o nome do relatório, os filtros e a data e hora da geração;
  - proteção contra fórmula: a célula que começa com `=`, `+`, `-`, `@`, tabulação ou retorno de carro ganha um apóstrofo na frente;
  - enviada em partes (*streaming*), com limite de 100 mil linhas. Os agregados ficam muito abaixo disso.
- **PDF:** uma versão para impressão da própria tela (cabeçalho, filtros, tabela, totais e rodapé com quem gerou e quando). O "Salvar como PDF" é o do navegador. Sem biblioteca nova. Ao abrir a impressão, a tela busca os dados com `format=print`, e a API audita como exportação.
- **Planilha `.xlsx`:** opcional (decisão RL2). Pode ser gerada pelo próprio sistema, sem biblioteca nova: o arquivo é um ZIP de XMLs, e o Node 26 já tem o CRC32 no `zlib`. Custa uma entrega a mais e não acrescenta nada que o CSV não abra no Excel.
- **Nada fica guardado no servidor:** sem arquivo em disco, `Cache-Control: no-store` e um nome de arquivo sem dado pessoal (`doses-aplicadas_2026-11-01_2026-11-30.csv`).
- O **detalhamento do painel** (C-24) usa a mesma exportação, pelo mesmo catálogo.

## 8. Permissões

- **Ver:** a permissão `reports.read`, que já existe, dá todos os relatórios **agregados** nas unidades do vínculo. As regras de sigilo de hoje continuam valendo dentro do relatório:
  - o esperado e a diferença do caixa pedem `sales.approve` (S1);
  - o saldo dos bancos só aparece para a rede (S11).

  Quem tem só a permissão do módulo continua vendo os relatórios da tela do módulo (Vendas › Relatórios, Pacotes › Relatórios), como hoje.
- **Exportar** (decisão RL3): um código novo, `reports.export`, **sensível (MFA)**, para Administrador, Financeiro e Gerente (só as unidades dele). O Auditor vê e não exporta. Pela regra do papel, sem `ROLE_RULE_ROLLOUTS` (código novo).
- Recepção, Caixa e Aplicador não veem o catálogo. Continuam com as telas do próprio trabalho.

## 9. LGPD

- **Minimização:** o M12 só tem relatórios agregados. As listas com nome ficam nas telas dos módulos, com a permissão de cada uma: A receber, pessoas vacinadas com um lote, lista de contatos do CRM. O M12 não as exporta (decisão RL4).
- **Combinações pequenas:** o boletim por faixa etária e sexo é só por mês, nunca por dia. Nenhum relatório cruza dia, vacina, faixa e sexo ao mesmo tempo.
- **Nascimento e sexo** entram só no cálculo da faixa, dentro do banco. O resultado não os traz.
- **Auditoria de toda exportação:** evento `reports.exported`, com o relatório, o formato, as unidades, o período e o número de linhas, nunca o conteúdo. Aparece na tela Auditoria.
- **Limite de uso:** até 30 exportações por hora por pessoa, para conter a raspagem.
- **Empresas clientes:** o nome da empresa é dado de pessoa jurídica e aparece. Os funcionários vacinados, não (decisão 10 da Etapa 4, com o jurídico).

## 10. Decisões do proprietário (28/11/2026)

**Todas aprovadas como recomendadas.**

| # | Pergunta | Decisão |
|---|---|---|
| RL1 | **Ordem** das entregas | **1)** operacionais (REL-01 a 08) com a exportação e a tela `/relatorios`; **2)** gerenciais (REL-10 a 16); **3)** regulatórios (REL-20 a 23), depois que o RT confirmar os modelos |
| RL2 | **Formatos** da exportação | **CSV que abre no Excel e PDF pela impressão**, sem biblioteca nova. O `.xlsx` só se fizer falta depois |
| RL3 | **Quem exporta** | **Permissão nova com MFA** (`reports.export`): Administrador, Financeiro e Gerente (unidades dele); o Auditor só vê; toda exportação auditada |
| RL4 | **Relatório com nome de paciente** | **Nenhum no M12.** As listas com nome ficam nas telas dos módulos, sem exportação |

## 11. Arquitetura proposta (rascunho para a Fase B)

- **Contratos 0.20.0** (`packages/contracts/src/reports.ts`):
  - `REPORT_CATALOG`: código, categoria, título, descrição, filtros aceitos, agrupamentos e a regra de permissão de cada relatório;
  - a consulta comum: unidades, período, agrupamento e comparação, mais os filtros próprios, validados por relatório;
  - um **envelope de tabela** comum: colunas (chave, rótulo, tipo: texto, inteiro, dinheiro, percentual, data, temperatura), linhas, totais e os metadados (filtros, geração, truncado). Cada relatório tem também o esquema das próprias linhas, conferido nos testes.
- **API** (`apps/api/src/modules/reports`, módulo novo):
  - `GET /reports/catalog`: os relatórios que a pessoa pode ver;
  - `GET /reports/:code`: o relatório em JSON;
  - `GET /reports/:code/print` e `GET /reports/:code/export`: a impressão e o CSV, com a auditoria;
  - cada relatório é uma definição com a regra de permissão e a consulta. Os que já existem (vendas, pacotes, demanda, fluxo de caixa) entram como **adaptadores** dos serviços de hoje, sem SQL repetido;
  - as consultas compartilhadas com o painel ficam em `modules/reports/queries`, como funções puras (transação, unidades, período, agrupamento → linhas tipadas).
- **Banco:** nenhuma tabela nova na 1ª entrega. Índices novos se a medição pedir. A permissão `reports.export` entra pelo seed.
- **Web (Codex):**
  - item de menu "Relatórios": `/relatorios` (o catálogo por categoria) e `/relatorios/[codigo]` (filtros, tabela, totais, Exportar CSV, Imprimir ou salvar em PDF);
  - uma tela só para todos os relatórios, guiada pelo envelope. Um relatório novo não pede tela nova;
  - sem gráficos: eles são do painel.
- **ADR-0021** (na Fase B): relatórios por catálogo, agregação no banco e exportação na API.

## 12. Desempenho com volume real

- **Volume.** O tamanho da base do SuaERPWeb ainda é desconhecido (ROADMAP). Cenário de cálculo:
  - 10 unidades × 80 aplicações por dia × 365 dias ≈ **300 mil aplicações por ano**;
  - cerca de 600 mil movimentos de estoque e 150 mil vendas.
- **Metas (p95):** até **1 s** para uma unidade e 366 dias; até **3 s** para a rede; a exportação de um relatório agregado em menos de 10 s.
- **Como:**
  - agregação no banco (`GROUP BY`), sem trazer linhas para a API;
  - os nomes de vacina, unidade e funcionário juntados só no fim;
  - transação **somente leitura** com `statement_timeout` local de 15 s;
  - índices por tenant, unidade e data. `vaccine_applications` já tem; os outros conferidos na Fase B.
- **Medição:** teste de desempenho com a massa acima, fora da suíte padrão (`SL_PERF=1`), como os da busca de pacientes e do CRM.
- **Plano B:** se a meta não fechar, um **retrato diário** (fatos por dia, unidade e vacina) preenchido pelo job noturno. Não é feito agora.

## 13. Plano de execução (pela RL1)

| Passo | Quem | Entrega | Contratos |
|---|---|---|---|
| C-30a | Claude | Contratos: catálogo, consulta, envelope, colunas, CSV, `reports.export`, auditoria e problema novos; ADR-0021 | 0.20.0 |
| C-30b | Claude | Módulo `reports` na API: REL-01 a REL-08, exportação CSV e impressão, auditoria, limite, isolamento, RLS | 0.20.1 |
| C-30c | Claude | Teste de desempenho com volume (`test/perf/reports.perf.test.ts`, `SL_PERF=1`) e os índices que a medição pedir | — |
| T-0040 | Codex | Telas `/relatorios` e `/relatorios/[codigo]`, a versão para impressão e o item de menu. **Aprovada em 28/11** (`.ai/reports/T-0040-review.md`); a revisão acrescentou `GET /reports/options` (0.20.2) | — |
| C-31 | Claude | REL-10 a REL-16 e a exportação do fluxo de caixa; consultas compartilhadas com o painel | 0.20.x |
| C-32 | Claude | REL-20 a REL-23, depois do RT | 0.21.0 |
| T-0041 | Codex | Ajustes de tela que as entregas 2 e 3 pedirem (a tela é guiada pelo catálogo) | — |

- Protocolo do CLAUDE.md §3 em cada passo. Um relato a cada entrega. O commit da branch `feature/claude-m12-relatorios` vai para a sessão principal, que integra no `develop`.
- **Rota nova** entra na matriz `apps/api/test/isolation/routes.ts`. Os E2E novos rodam também com o build de produção (axe `target-size` a 375 px).
- **Homologação:** roteiro "Testar os relatórios" no README.

## 14. Riscos

| Risco | Mitigação |
|---|---|
| Painel e relatório com números diferentes | A mesma função de consulta. Um teste compara os dois |
| Exportação como via de vazamento | Só agregados, MFA, auditoria, limite por hora, nada guardado no servidor |
| Relatório pesado travando o banco | Somente leitura, `statement_timeout`, período máximo, índices, meta medida antes da tela |
| Modelo regulatório errado | O RT confirma antes da Fase B dos regulatórios |
| Conflito de arquivos com as outras sessões | Pasta nova (`modules/reports`, `features/reports`). Nos arquivos comuns (`permissions.ts`, seed, matriz de isolamento) só acréscimos. Sem tocar em `modules/fiscal`, `features/fiscal` nem nos módulos do financeiro |

## 15. Pendências de terceiros

- **Responsável técnico:** os modelos do boletim mensal, do mapa de temperatura e do movimento de imunobiológicos que a vigilância local pede.
- **Jurídico:** a lista nominal dos funcionários vacinados para a empresa cliente (decisão 10 da Etapa 4). Continua fora até lá.

## 16. Fase B — Arquitetura (28/11/2026, depois das decisões RL1 a RL4; ADR-0021)

A sessão principal aceitou a fronteira com o painel (seção 2) em 28/11. Esta seção detalha a **1ª entrega** (REL-01 a REL-08). As entregas 2 e 3 acrescentam relatórios ao mesmo catálogo, sem tela nova.

### 16.1 Peças

| Peça | Onde | Conteúdo |
|---|---|---|
| Contratos 0.20.0 | `packages/contracts/src/reports.ts` | catálogo, consulta, envelope de tabela, colunas por relatório (`reportColumns`), formato do CSV, problema e auditoria novos |
| API | `apps/api/src/modules/reports` (módulo novo) | controlador; serviço (catálogo, escopo de unidades, auditoria, limite); uma definição por relatório (`definitions/`); consultas compartilháveis com o painel (`queries/`); o escritor do CSV (`csv.ts`) |
| Permissão | `permissions.ts`, `system-roles.ts`, seed | `reports.export` (sensível) para Administrador, Financeiro e Gerente |
| Banco | nenhuma tabela nova | índices só se a medição pedir |
| Web (Codex, T-0040) | `apps/web/src/features/reports`, `/relatorios`, `/relatorios/[codigo]` | catálogo, filtros, tabela, exportar e imprimir |

### 16.2 Rotas

| Rota | Permissão | Resposta |
|---|---|---|
| `GET /reports/catalog` | `reports.read` em alguma unidade | os relatórios que a pessoa vê, com as unidades em que vê e em que exporta |
| `GET /reports/:code?unitIds&from&to&groupBy&compare&vaccineId&packageId&lossReason` | `reports.read` em todas as unidades pedidas | `ReportTable` |
| `GET /reports/:code/print?…` | `reports.export` em todas as unidades pedidas; CSRF também na leitura | o `ReportTable` para a página de impressão; auditado e no limite |
| `GET /reports/:code/export?…` | idem | o arquivo CSV; auditado e no limite |

- **Código desconhecido:** `resource.not_found` (404).
- **Filtro ou agrupamento que o relatório não aceita:** `validation_failed`.
- **Unidade fora do alcance:** `access.unit_not_allowed` (403).
- **Limite de 30 exportações por hora:** `report.export_limit_reached` (429), contado pelo mecanismo de limites de uso da API.

### 16.3 Escopo das unidades

- **Unidades legíveis:** as do vínculo com `reports.read` (`unitsWith(auth.grants, auth.units, 'reports.read')`, o mesmo auxiliar da demanda dos pacotes).
- **Sem `unitIds`:** todas as legíveis. **Com `unitIds`:** cada uma precisa ser legível. Na exportação, cada uma precisa ter `reports.export`.
- **Relatório de uma unidade só** (REL-07, que reaproveita o serviço dos pacotes): exige exatamente uma unidade.
- O **tenant** vem da sessão e a RLS vale em todas as consultas. A API conecta com `sl_app`.

### 16.4 Período, fuso e agrupamento

- **Período:** `from` e `to` obrigatórios nos relatórios com período; até 366 dias. O REL-03 (validade) é uma foto de hoje e recusa o período.
- **Fuso:** as datas são locais de cada unidade (`units.timezone`). Com várias unidades, cada linha cai no dia local da sua unidade.
- **Agrupamentos de tempo:**
  - dia;
  - semana: começa na segunda-feira; a coluna é a data do início;
  - mês: `aaaa-mm`.
- **Comparação** (`previous_period` ou `previous_year`): só nos relatórios que a aceitam e só com agrupamento que não é de tempo (vacina, unidade, motivo), porque os períodos não se alinham dia a dia. Para cada medida comparável entram duas colunas: o valor do período comparado e a variação (%). A variação é nula quando o comparado é zero.

### 16.5 O envelope de tabela (`ReportTable`)

- `code`, `title`, `generatedAt`, a consulta resolvida (unidades, período, agrupamento, comparação, filtros) e o nome das unidades.
- `columns`: chave, rótulo e tipo. Os tipos são:
  - `text`;
  - `integer` e `signed_integer`;
  - `money` e `signed_money` (texto com duas casas, como no resto dos contratos);
  - `percent` (número com uma casa);
  - `date` (`aaaa-mm-dd`), `month` (`aaaa-mm`) e `datetime`.
- `rows`: `{ key, values }`. A chave é estável (para a tela e para casar a comparação). Os valores seguem o tipo da coluna e podem ser nulos (sem comparado, ou escondidos pela regra S1).
- `totals`: o mesmo formato, ou nulo. O percentual do total é recalculado, nunca somado.
- `notes`: avisos do relatório. Por exemplo: "Lotes sem custo entram a zero.".
- `truncated`: se passou de `REPORT_MAX_ROWS` (20 mil) linhas.
- **O esquema confere cada linha contra as colunas:** chaves iguais e valor do tipo certo. As colunas de cada relatório saem de uma função só dos contratos (`reportColumns`). A API, os testes e a tela usam a mesma.

### 16.6 Os relatórios da 1ª entrega

| Código | Agrupamentos (padrão primeiro) | Filtros | Medidas | Compara |
|---|---|---|---|---|
| `applied-doses` (REL-01) | vacina, vacina e dose, aplicador, unidade, origem, dia, semana, mês | vacina | aplicadas (sem as estornadas); estornadas (aplicadas no período e estornadas depois) | aplicadas |
| `stock-movement` (REL-02) | vacina, lote (com unidade, lote e validade) | vacina | saldo inicial, recebido, aplicado (as doses consumidas; o estorno de aplicação vai para os ajustes, porque pode ser de uma aplicação de outro período), perdas, transferências (com sinal), outros ajustes (com sinal), saldo final, custo do saldo final. Confere: inicial + recebido − aplicado − perdas + transferências + ajustes = final | não |
| `expiry` (REL-03) | lote, vacina | vacina | lote: dias para vencer (com sinal), doses em mãos, custo; vacina: vencidas, até 30, 31–60 e 61–90 dias, custo em risco | não |
| `losses` (REL-04) | motivo, vacina, lote, unidade, mês | vacina, motivo | doses e custo das perdas aprovadas; doses pedidas no período e ainda pendentes | doses e custo aprovados |
| `appointments` (REL-05) | dia, semana, mês, unidade | — | agendados (sem os remarcados), atendidos, faltas, cancelados, remarcados, em aberto, taxa de falta = faltas ÷ (atendidos + faltas) | agendados, atendidos, faltas |
| `cash-sessions` (REL-06) | sessão (unidade, dia, operador, situação), operador | — | fundo contado, recebido em dinheiro, recebido nas outras formas, devolvido em dinheiro, sangrias, suprimentos, despesas, receitas extras, contado no fechamento; **esperado e diferença só para `sales.approve` ou `finance.read`** (S1), nulos para os outros | não |
| `packages` (REL-07) | pacote, vacina | pacote, vacina | o `PackageReport` de hoje, achatado; pessoas a chamar nas notas | não |
| `package-demand` (REL-08) | vacina | vacina | a entregar (pacote, avulsa), agendadas, disponível (soma das unidades), falta para o agendado | não |

- **Origem da dose** (REL-01):
  - `package`: o item da venda é um pacote;
  - `company`: a venda é para uma empresa;
  - `single`: o resto.
- **Custo** (REL-02 a REL-04): o custo médio por dose do lote, ponderado pelos recebimentos dele (`stock_receipt_items.unit_cost_per_dose`). O lote sem custo entra a zero, com aviso nas notas. É a mesma função que o painel usa para o custo das aplicadas (seção 2).
- **REL-07 e REL-08** chamam o `PackageReportsService` de hoje e só traduzem para o envelope. Nenhum SQL repetido.

### 16.7 Exportação

- **CSV:**
  - BOM UTF-8, separador `;`, fim de linha CRLF;
  - um bloco de cabeçalho (título, unidades, período, agrupamento, gerado em) e uma linha em branco antes da tabela;
  - dinheiro e percentual com vírgula decimal e sem separador de milhar; datas `dd/mm/aaaa`; mês `mm/aaaa`;
  - texto entre aspas quando tem `;`, aspas ou quebra de linha;
  - apóstrofo antes de `=`, `+`, `-`, `@`, tabulação e retorno de carro no início do texto. Números não passam por isso;
  - o nome do arquivo sai de `reportFileName(code, from, to)`, sem dado pessoal;
  - `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment` e `Cache-Control: no-store`.
- **Impressão:** a página `/relatorios/[codigo]/imprimir` pede `format=print`, recebe o envelope e chama a impressão do navegador. O rodapé diz quem gerou e quando.
- **Auditoria:** `report.exported`, com o tipo de entidade `report` e o código no id lógico. Nos metadados vão o formato, as unidades, o período, o agrupamento e o número de linhas.

### 16.8 Desempenho

- Uma transação **somente leitura** por relatório, com `SET LOCAL statement_timeout = '15s'`.
- Os índices que existem cobrem o REL-01 (`vaccine_applications_unit_idx`), o REL-05 (`appointments (tenant, unit, starts_at)`) e o razão do estoque. Os outros são conferidos com o `EXPLAIN` na C-30.
- O teste `test/perf/reports.perf.test.ts` (com `SL_PERF=1`) mede o p95 com a massa da seção 12.

### 16.9 Testes obrigatórios (C-30)

- **Contratos:**
  - o envelope recusa a linha que não bate com as colunas;
  - `reportColumns` para cada relatório e agrupamento, com e sem comparação;
  - a consulta recusa o agrupamento, o filtro ou a comparação que o relatório não aceita;
  - o escritor do CSV (formato, aspas, fórmula, BOM).
- **API:**
  - os números de cada relatório contra uma massa conhecida;
  - a identidade do movimento do estoque;
  - a comparação;
  - o fuso de duas unidades;
  - a regra S1 no REL-06;
  - REL-07 e REL-08 iguais às rotas dos pacotes.
- **Acesso:**
  - o Gerente só nas unidades dele;
  - a Recepção, o Caixa e o Aplicador recebem 403;
  - o Auditor vê e não exporta;
  - a exportação sem MFA não passa (permissão sensível);
  - o limite de 30 por hora.
- **Auditoria:** uma linha por exportação, sem conteúdo.
- **Isolamento:** as três rotas na matriz `test/isolation/routes.ts`; a RLS com dados de duas redes.
- **LGPD:** nenhuma coluna de nenhum relatório traz nome, CPF ou nascimento de paciente (varredura do envelope).

## 17. Pedido de 28/11/2026: os relatórios dos pacotes em Gestão e o cadastro do cartão CNPJ

**Palavras do proprietário, com os prints do menu e o cartão CNPJ:**
- "este campo deverá estar dentro de relatórios no módulo de gestão" (Pacotes · Relatórios);
- "esta aba fica dentro de pacotes" (Pacotes · Demanda para compras);
- os dados do cartão CNPJ, por **consulta automática na Receita**, com a **BrasilAPI** (gratuita), escolhida entre ela e o Serpro (pago);
- o endereço **também na unidade**: a rede tem duas unidades no mesmo CNPJ.

**Correção do proprietário, no mesmo dia:** "estes dois botoes tem que está dentro da aba PACOTES", com o print dos dois itens do menu. Ela vale mais que a leitura da T-0041. Os relatórios e a Demanda são abas da tela Pacotes; em Gestão › Relatórios, os dois cartões só levam até elas (T-0043).

**Entregas:**

| Passo | Quem | Entrega | Contratos |
|---|---|---|---|
| T-0041 | Codex | O menu: "Pacotes · Relatórios" vai para `/relatorios/pacotes`; a Demanda vira uma aba de Pacotes. **Aprovada em 28/11; os relatórios foram corrigidos pela T-0043** | — |
| C-31 | Claude | Consulta do CNPJ (ADR-0022): provedor `simulated`/`brasilapi`/`disabled`; campos do cartão em `legal_entities`; endereço em `units`; `POST /legal-entities/:id/receita-refresh`; o relatório `registry`. **Feita em 28/11** (`f00f307`) | 0.21.0 |
| T-0042 | Codex | Telas: o cartão no cadastro do CNPJ, com "Atualizar pela Receita"; o endereço no cadastro da unidade. **Aprovada em 28/11** (`.ai/reports/T-0042-review.md`) | — |
| T-0043 | Codex | A correção: as abas Relatórios e Demanda para compras em Pacotes, com as permissões de antes (a Recepção e o Caixa voltam a ver os relatórios) e o CSV e a impressão do M12 para quem tem `reports.export`; os cartões e os endereços `/relatorios/pacotes` e `/relatorios/demanda-para-compras` levam às abas. **Aprovada em 28/11** (`.ai/reports/T-0043-review.md`) | — |

**O relatório `registry`** ("Cadastro das empresas e unidades", gerencial, sem período):
- **por CNPJ:** CNPJ, razão social, nome fantasia, endereço, CNAE principal e secundários, situação e data na Receita, abertura, natureza jurídica, porte, a data da consulta e o número de unidades;
- **por unidade:** unidade, código, CNPJ, endereço, CNES e situação no sistema.

**LGPD:**
- o quadro de sócios (QSA), o telefone e o e-mail do cartão **não são guardados**;
- o relatório só tem dado de pessoa jurídica e de unidade.
