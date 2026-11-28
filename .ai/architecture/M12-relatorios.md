# Etapa 8 — M12 Relatórios (Fase A, análise)

> **Situação:** análise feita em 28/11/2026, a pedido do proprietário: "Em paralelo construa o módulo de relatórios". O pedido aprova o módulo.
>
> **Decisões RL1 a RL4 aprovadas pelo proprietário em 28/11/2026, todas como recomendadas** (seção 10). Nenhum código foi escrito antes delas. O próximo passo é a Fase B (C-30).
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
  - `GET /reports/:code/export?format=csv|print`: o arquivo, com a auditoria;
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
| C-30 | Claude | Módulo `reports`, catálogo, exportação CSV e impressão, `reports.export`, auditoria, REL-01 a REL-08, isolamento, desempenho, ADR-0021 | 0.20.0 |
| T-0040 | Codex | Telas `/relatorios` e `/relatorios/[codigo]`, a versão para impressão e o item de menu | — |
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
