# Matriz de continuidade do estoque

A referência é o código `fa463cce` no diretório [de páginas](../../apps/web/src/app/%28app%29/estoque). Foram encontradas **41 páginas**. As 41 continuam com o mesmo endereço. A tabela organiza essas páginas segundo a [navegação nova](../../apps/web/src/features/stock/workspace/navigation.tsx). A [navegação clássica](../../apps/web/src/features/stock/workspace/links.ts) segue disponível. O índice também contempla os detalhes, as ações dos menus e os acessos que dependem da função do usuário.

A coluna **Antes** classifica o atendimento ao pedido na versão de referência. *Existente* indica que o fluxo já atendia à função indicada. *Parcial* indica mudança sobre uma função que já existia. Os requisitos *ausentes* estão destacados após o inventário. Um caminho com `[id]` usa o identificador do próprio registro. Os caminhos de API da tabela partem de `/api/v1/stock/`, salvo quando começam com uma barra.

Cada linha identifica os testes associados. Os nomes abreviados da última coluna remetem ao [índice de provas](#índice-de-provas). Consulte o [relatório de execução e evidências](README.md) para os resultados da rodada final, as exceções e a distinção entre verificações com banco isolado, interface simulada e navegador. A existência do arquivo de teste, por si só, não prova uma execução.

## Perfis e concessões

O [catálogo de permissões](../../packages/contracts/src/permissions.ts) e as [regras dos papéis padrão](../../apps/api/src/core/access/system-roles.ts) são as fontes de autorização. Um vínculo personalizado ou uma combinação de papéis pode dar permissões diferentes em cada unidade. Para uma ação, prevalecem a permissão efetiva no servidor, a unidade do registro, a etapa do processo e a eventual exigência de outra pessoa.

| Indicação na matriz | Perfis padrão e alcance |
| --- | --- |
| Leitura | Administrador da rede, Financeiro e Auditor na rede. Gerente e Aplicador nas unidades concedidas. Exige `stock.read`. Recepção e Caixa não recebem acesso ao estoque por padrão. |
| Custos | Administrador, Gerente, Financeiro e Auditor com `stock.costs.read`. O Aplicador não a recebe por padrão. Leituras financeiras exigem autorização no escopo correspondente. |
| Operação | Administrador, Gerente e Aplicador na unidade. A operação específica exige `stock.receive`, `stock.loss`, `stock.block`, `stock.count`, `stock.temperature.record` ou `stock.transfer`, conforme a ação. |
| Gestão | Administrador e Gerente da unidade. Conferir `stock.adjust`, `stock.quality.release`, `stock.transfer.request`, `stock.transfer.resolve` ou `stock.settings.manage`. Aprovar, liberar ou resolver respeita a separação de pessoas do fluxo. |
| Rede | Administrador por padrão. Recolhimento exige `stock.recall.manage`, cadastro e códigos exigem `stock.catalog.manage`, parâmetros de preço exigem `sales.prices.manage`. Regras e reprocessamentos exigem `stock.settings.manage` em vínculo de rede. |
| Exportação | Administrador, Financeiro e Gerente com `reports.export` e leitura nas mesmas unidades. O Auditor tem leitura sem exportação por padrão. Impressão usa o conteúdo já autorizado na tela. |

## Estoque

| Nº | Endereço anterior preservado | Novo acesso e operações | Antes | Acesso | API, parâmetros e filtros | Provas |
| --- | --- | --- | --- | --- | --- | --- |
| 01 | `/estoque` | Visão geral, seleção de unidade, busca, indicadores, tarefas, tabela e detalhe da vacina. O painel anterior abre em Inteligência → Indicadores e resumo diário | Parcial | Leitura e Custos por seleção. Ações por permissão | `center?detail=workspace`, `daily-summary`, `alerts`. Tela com `unidade`, `periodo`, `busca`, `filtro`, `fabricante`, `colunas`, `ordem`, `inverter`, `pagina` e `painel=indicadores` | Central, gestão |
| 02 | `/estoque/alertas` | Alertas, gravidade, tarefas abertas, atalhos à causa e histórico de validade, inclusive lotes zerados | Parcial | Leitura. Alguns alertas dependem de perda, resolução, fornecedores ou custos | `alerts`, `balances`, `movements`. Unidade, prioridade, tipo, lote e prazo | Gestão, validade |
| 03 | `/estoque/atual` | Estoque atual, lista, comparação entre unidades e ações da vacina | Existente | Leitura. Valores com Custos | `center`, `summary`, `balances`. Unidade, período, `vacina`, `visao`, `busca`, `ordenar`, `direcao` e `situacao` | Central |
| 04 | `/estoque/lotes` | Lotes e vencimentos, leitura de código, saldo por situação, validade, risco, frascos abertos, ações e livro-razão | Existente | Leitura. Custos e Operação conforme ação. Pedir correção de validade com `stock.receive` | `center/lots`, `balances`, `scan`, `open-vials`, `movements`, `lots/[id]/expiry-correction`. Unidade, período, `vacina`, `faixa`, `risco`, `lote` e `#frascos-abertos` | Central, validade, automação |
| 05 | `/estoque/lotes/[id]/rastreio` | Lotes → Rastrear. Origem, transferências, retenções, avaliações, descartes, aplicações e impressão | Existente | Leitura. Pessoas por unidade com `applications.read` e consulta auditada | `lots/[id]/trace`. Lote e unidades visíveis | Sanitário |
| 06 | `/estoque/cadastro-pendente` | Cadastro pendente ou tarefa da tela inicial. Localizar e regularizar origens em sequência | Parcial | Leitura. Sem custo exige Custos. Alterar com `stock.receive` | `pending-items`. `unidade`, `vacina`, `situacao`, `semCusto`, `regularizar` | Cadastro |
| 07 | `/estoque/cadastro-pendente/[id]` | Abrir origem, distribuir por lotes, conferir restante, encaminhar pedido e consultar razão | Parcial | Leitura, Operação para completar, Gestão para decidir. Custos restritos | `pending-items/[id]`, `pending-items/[id]/completion`. Origem, lote, validade, quantidade e pedido vinculado | Cadastro |

## Movimentações

| Nº | Endereço anterior preservado | Novo acesso e operações | Antes | Acesso | API, parâmetros e filtros | Provas |
| --- | --- | --- | --- | --- | --- | --- |
| 08 | `/estoque/recebimentos` | Recebimentos, consultar nota, iniciar recebimento ou devolução | Existente | Leitura. Receber com `stock.receive`. Busca do fornecedor pelo cadastro com `suppliers.read` | `receipts`, `returns`. Unidade, fornecedor, início, fim e paginação | Entrada |
| 09 | `/estoque/recebimentos/novo` | Nova entrada ou Recebimentos → Novo. XML, fila de notas, DANFE, foto, digitação, pedido, conversão, lotes, divergências, recusas, frio e parcelas | Parcial | Operação com `stock.receive` na unidade. Permissões de pedido e fornecedor conforme a ação | `receipts/options`, `receipts/match`, `receipts/read-document`, `receipts/read-document/status`, `receipts`. Chave, emitente, pedido e apresentação | Entrada, automação |
| 10 | `/estoque/recebimentos/[id]` | Abrir recebimento, consultar produtos, recusas e lotes, pedir estorno, devolver e acompanhar solicitação | Existente | Leitura. Operação com `stock.receive`, decisão com `stock.adjust` | `receipts/[id]`, `receipts/[id]/reversal`, `returns`, `requests` | Entrada, controle |
| 11 | `/estoque/saidas` | Saídas, totais por tipo e vínculo de origem. Registrar saída direciona à aplicação, à perda do lote ou à consulta | Existente | Leitura. Baixa com `applications.write` e registro profissional ou `stock.loss` conforme a causa | `outflows`. `unidade`, `vacina`, `de`, `ate`, `tipo` | Automação, aplicações |
| 12 | `/estoque/transferencias` | Transferências, A receber, Enviadas, Em aberto e Todas. Consultar por número e ver recebimento parcial | Parcial | Leitura em uma das pontas. Ação pela unidade e etapa | `transfers`. `unidade`, `abertas=1`, `direcao`, paginação. API com `status`, `direction` e `open` | Transferências |
| 13 | `/estoque/transferencias/pedir` | Transferências → Pedir vacinas ou sugestão. Escolher origem, apresentações e doses | Existente | Gestão com `stock.transfer.request` no destino | `transfers/units`, `transfers/requests`. `de` e `itens` | Transferências, previsão |
| 14 | `/estoque/transferencias/enviar` | Transferir → Enviar. Separação, leitura de lote, temperatura, NF-e quando exigida e revisão do envio | Existente | Operação com `stock.transfer` na origem | `transfers/units`, `balances`, `scan`, `transfers`. `para` e `lotes` | Transferências, automação |
| 15 | `/estoque/transferencias/[id]` | Aprovar, recusar, desistir, expedir, acompanhar, conferir às cegas, receber em parcelas, resolver falta, perda ou retorno | Parcial | Gestão para pedido e resolução. Operação para envio e entrada. Quem recebe uma parcela fica impedido de resolver | `transfers/[id]` com `approve`, `reject`, `dispatch`, `cancel`, `receive`, `resolve`. Versão e chave de idempotência conforme etapa | Transferências |
| 16 | `/estoque/transferencias/sugestoes` | Sugestões de transferência, conferir saldo na origem e necessidade no destino. Abrir pedido ou envio | Parcial | Leitura nas duas pontas. Valores com Custos e ação com a permissão de cada ponta | `transfer-suggestions`. `horizonDays`, `vaccineId`, `toUnitId` | Previsão |
| 17 | `/estoque/reservas` | Reservas, situação do compromisso, agenda, avisos de inconsistência e saldo reservado | Existente | Leitura. Agenda conforme a concessão própria | `reservations`. `unidade`, `vacina` e `aviso` | Automação, aplicações |
| 18 | `/estoque/historico` | Histórico ou Mais ações. Saldo anterior e posterior, autoria, origem, documento, impressão e CSV | Existente | Leitura, Exportação por unidade | `audit/movements`, `audit/movements/export`. `unitId`, `from`, `to`, `kind`, `vaccineId`, `lotId`, `recordedBy` | Gestão |

## Controle

| Nº | Endereço anterior preservado | Novo acesso e operações | Antes | Acesso | API, parâmetros e filtros | Provas |
| --- | --- | --- | --- | --- | --- | --- |
| 19 | `/estoque/aprovacoes` | Aprovações ou Mais ações. Examinar solicitação, aprovar ou recusar com justificativa | Existente | Leitura. Decisão com `stock.adjust`, respeitando a exceção de implantação | `requests`, `requests/[id]/approve` e `reject`. Situação, tipo de pedido, `#id` | Controle, cadastro |
| 20 | `/estoque/bloqueios` | Bloqueios, criar retenção, quarentena, consultar origem e liberar conforme competência | Existente | Leitura. `stock.block`, `stock.quality.release` ou `stock.recall.manage` conforme origem e etapa | `blocks`, `blocks/[id]/release`. Unidade, origem e situação | Controle, sanitário |
| 21 | `/estoque/bloqueios/[id]` | Abrir bloqueio, ver avaliações, incluir documento, liberar ou descartar doses | Existente | Leitura. Avaliação com `stock.quality.release`. Anexos conforme vínculo | `blocks/[id]`, `blocks/[id]/evaluations`, `attachments` | Sanitário |
| 22 | `/estoque/recolhimentos` | Recolhimentos, pesquisar lote, cadastrar alcance por vacina ou fabricante, encerrar com motivo | Existente | Leitura. Rede com `stock.recall.manage` | `recalls`, `recalls/[id]/end`. Número de lote e situação | Controle, sanitário |
| 23 | `/estoque/recolhimentos/[id]/relatorio` | Recolhimentos → Relatório. Impacto por unidade, lotes, rastreio e impressão | Existente | Leitura. Pessoas exigem `applications.read` e `patients.read` na unidade. Consulta auditada | `recalls/[id]/report` | Sanitário |
| 24 | `/estoque/perdas` | Perdas, totais, causas, evolução, custo, perda de frasco aberto e descarte pendente | Existente | Leitura. Custo com Custos. Lançar com `stock.loss`, aprovar com `stock.adjust` quando exigido | `losses/summary`, `losses`. Unidade e período | Sanitário, validade |
| 25 | `/estoque/descartes` | Descartes, conferir pendências, registrar destinação, anexar comprovante ou cancelar | Existente | Leitura. Registrar com `stock.loss`, cancelar com `stock.adjust` | `disposals/pending`, `disposals`, `disposals/[id]/cancel`, `attachments` | Sanitário |
| 26 | `/estoque/inventarios` | Inventários, abrir contagem geral ou diária, retomar, consultar e cancelar | Existente | Leitura. Contar com `stock.count`. Cancelar com `stock.count` ou `stock.adjust` conforme etapa | `inventories`, `inventories/[id]/cancel`. Tipo e unidade | Controle |
| 27 | `/estoque/inventarios/[id]` | Abrir inventário, leitura de código, incluir pendentes, salvar contagem, submeter e aprovar diferença | Existente | Leitura. `stock.count` para contar, `stock.adjust` para aprovar com controle de autoria | `inventories/[id]`, `counts`, `submit`, `approve`, `cancel`, `scan` | Controle, cadastro, automação |
| 28 | `/estoque/cadeia-de-frio` | Cadeia de frio, equipamentos, inclusão, edição, ativação e desativação | Existente | Leitura. Gestão com `stock.settings.manage` na unidade | `/cold-equipments`, `/cold-equipments/[id]`, `deactivate`, `reactivate` | Frio |
| 29 | `/estoque/cadeia-de-frio/[id]` | Abrir equipamento, leituras, correção, confirmação, eventos, anexos, manutenção, lotes e quarentena | Existente | Leitura. Registrar com `stock.temperature.record`, confirmar com `stock.quality.release`, bloquear conforme competência | `/cold-equipments/[id]/readings`, `correction`, `confirm`, `events`, `lots`, `lot-locations`, `attachments`. Datas e tipo de ocorrência | Frio, sanitário |

## Inteligência

O item **Indicadores e resumo diário** abre `/estoque?painel=indicadores` e preserva a unidade e o período selecionados. Reaproveita a página 01 e o serviço da central.

| Nº | Endereço anterior preservado | Novo acesso e operações | Antes | Acesso | API, parâmetros e filtros | Provas |
| --- | --- | --- | --- | --- | --- | --- |
| 30 | `/estoque/graficos` | Gráficos, evolução do estoque, compras, vendas, perdas, comparações, projeções e tabelas acessíveis | Parcial | Leitura. Valores conforme Custos e acesso às vendas | `insights`. `unidade`, `vacina`, `meses` em 6, 12 ou 24 | Análises |
| 31 | `/estoque/assistente` | Assistente, pergunta gerencial, período de referência, fontes e acesso à consulta relacionada | Parcial | Leitura, com Custos quando exigido. Sem permissão de executar ações pelo assistente | `assistant/[question]`. `unidade` e `pergunta` | Análises |
| 32 | `/estoque/rentabilidade` | Rentabilidade, capital, resultados realizados e potenciais, preço, margens e simulação | Existente | Custos nas unidades da consulta | `profitability`, `margin-settings`. Período, unidade, vacina, CNPJ, cenários de pagamento e preço | Resultados |
| 33 | `/estoque/curva-abc` | Curva ABC, ordenar e comparar contribuição acumulada | Existente | Leitura. Critérios financeiros dependem de Custos | `abc`. Unidade, período e critério | Resultados |
| 34 | `/estoque/margens` | Margens e tributos, consultar parâmetros de cada CNPJ, cadastrar ou alterar com histórico | Existente | Custos ou `sales.prices.manage` para consultar. Rede com `sales.prices.manage` para alterar | `margin-settings`, `margin-settings/[legalEntityId]` | Resultados |
| 35 | `/estoque/relatorios-programados` | Relatórios programados, consultar período, tipo e quantidade visível de linhas | Parcial | Leitura. Fornecedores e rentabilidade com Custos | `scheduled-reports`. Tipo e paginação | Gestão |
| 36 | `/estoque/relatorios-programados/[id]` | Abrir relatório já gerado, ver totais e notas, imprimir ou baixar CSV | Parcial | Leitura por unidade, Custos por escopo e Exportação em cada unidade incluída no arquivo | `scheduled-reports/[id]` e `scheduled-reports/[id]/export` | Gestão |

## Configurações

| Nº | Endereço anterior preservado | Novo acesso e operações | Antes | Acesso | API, parâmetros e filtros | Provas |
| --- | --- | --- | --- | --- | --- | --- |
| 37 | `/estoque/saldo-inicial` | Saldo inicial, lançar linhas completas e pendentes da implantação sem alterar o passado | Existente | Operação com `stock.receive`. Aprovação com `stock.adjust` | `openings`, `requests`. Unidade, produto, lote, validade e dados documentados | Cadastro, controle |
| 38 | `/estoque/minimos` | Mínimo, ideal e máximo. Conferir e aplicar parâmetros sugeridos por vacina | Existente | Leitura. Gestão com `stock.settings.manage` na unidade | `minimums`, `minimums/suggestions`. Ciclo, nível de serviço e prazo informado | Previsão |
| 39 | `/estoque/codigos-do-fornecedor` | Códigos do fornecedor, consultar correspondências aprendidas no recebimento e remover vínculo incorreto | Existente | Rede com `stock.catalog.manage` | `supplier-codes`, `supplier-codes/[id]`. Fornecedor e apresentação | Automação |
| 40 | `/estoque/alertas/regras` | Regras dos alertas, prioridades, limites, obrigatoriedade e ativação | Existente | Leitura. Editar com `stock.settings.manage` de rede | `alert-rules`, `alert-rules/[kind]`. Tipo de alerta | Gestão |
| 41 | `/estoque/rotinas` | Rotinas automáticas, período atual, última execução, tentativas, estado e reprocessamento controlado | Existente | Leitura. Reprocessar com `stock.settings.manage` de rede quando permitido | `routines`, `routines/runs`, `routines/[routine]/run`. Rotina, página e período de execução | Gestão |

## O que faltava na versão de referência

| Requisito | Antes | Caminho na entrega e regra | Prova |
| --- | --- | --- | --- |
| Cinco menus compactos e retorno por usuário e unidade | Ausente | [Navegação](../../apps/web/src/features/stock/workspace/navigation.tsx), [preferência](../../apps/web/src/features/stock/workspace/rollout.tsx) e Mais ações → Usar visão clássica. Mesmas páginas e mesmo serviço | Central |
| Visão de apresentação, lote e unidade com detalhe lateral | Parcial | Estoque → linha da vacina. Filtros de contexto, composição dos indicadores, cobertura das validades e indicação de valores parciais | Central |
| Regularizar em sequência e localizar ausência de custo | Parcial | Estoque → Cadastro pendente. Cada origem mantém seu pedido e sua trilha. [Regras](regularizacao.md) | Cadastro |
| Conferência da importação de várias notas e tratamento de ambiguidades | Parcial | Movimentações → Recebimentos → Novo. [Leitura e confirmação](xml.md) | Entrada |
| Conferência explícita do rótulo e causas da indisponibilidade na etapa Lote | Ausente | Registrar saída → Confirmar aplicação. [Escolha, bloqueio e revalidação](validade.md) | Aplicações, validade |
| Consulta de histórico diretamente na central de alertas | Ausente | Estoque → Alertas → Histórico de validade. Exibe o razão de cada lote, inclusive se o saldo zerou. A primeira exibição de um alerta não era gravada | Gestão, validade |
| Aceite separado antes do envio e chegada em parcelas | Ausente | Movimentações → Transferências → Detalhe. [Aprovação e recebimentos](transferencias.md). A permissão de expedição anterior continua válida | Transferências |
| Previsão com compromissos sobrepostos e compra líquida do remanejamento | Parcial | Inteligência → Sugestões de compras. Movimentações → Sugestões de transferência. [Memória](previsao.md) | Previsão, aplicações |
| Indicadores e respostas consultivas com limitações de cobertura | Parcial | Inteligência → Indicadores, Gráficos e Assistente. [Fontes e critérios](inteligencia.md) | Análises, resultados |
| Escopo de exportação com papéis diferentes por unidade | Parcial | Inteligência → Relatórios programados → Abrir → Baixar CSV. O servidor filtra por leitura e exportação antes dos totais. A lista conta as linhas visíveis. Os arquivos históricos permanecem intactos | Gestão |

## Integrações, automações e acessos secundários

| Recurso preservado | Caminho e vínculo | Responsabilidade, permissão e prova |
| --- | --- | --- |
| Catálogo e fornecedores | Mais ações → `/catalogo`, `/fornecedores` e `/compras`. O catálogo fornece vacina, fabricante, apresentação e conversão. Os pedidos orientam o recebimento | Catálogo com Leitura, manutenção com `stock.catalog.manage`, fornecedor com `suppliers.read` e compras com `purchases.read`. API `catalog-suppliers.e2e.test.ts` e `purchase-orders.e2e.test.ts` |
| Sugestões, cotações e comparação | Inteligência → `/compras/sugestao` e `/compras/comparativo`. API `/purchase-suggestions`, `/purchase-orders`, `supplier-comparison`. A sugestão abre um rascunho | `purchases.write` para criar, Custos para comparar e `purchases.approve` conforme alçada para aprovar. Previsão e `purchase-quotes.e2e.test.ts` |
| Agenda, vendas, pacotes e aplicações | `/agendamentos`, `/aplicacoes` e registros da venda. Um direito pode ter agenda e reserva vinculadas. A baixa usa o lote da aplicação. A correção clínica segue por estorno autorizado | Permissões da agenda, vendas e aplicações. Consulta de reservas com Leitura. Provas de aplicações e pacote |
| Contas a pagar, tributos e acertos | O recebimento integra a NF-e e os títulos conferidos. A transferência entre CNPJs usa a chave da origem e o custo da parcela confirmada. Uma transferência não gera nova receita ou compra | Permissões financeiras na origem, destino e CNPJ. Entrada, resultados e [acertos entre CNPJs](../../apps/api/test/commerce/intercompany.e2e.test.ts) |
| Documentos e leitura de código | Câmera, leitor ou digitação nos fluxos habilitados. Anexos em `attachments` e arquivo em `attachments/[id]/file`. Abertura e envio conforme o dono do registro | Leitura e ação do registro. Anexar exige perda, qualidade ou temperatura conforme o caso. Automação e sanitário |
| Avisos e fila ativa | `alerts` e central de avisos. A origem do aviso continua sendo o dado operacional. Marcar uma notificação vista não aprova nem encerra a causa | Permissões da unidade, categoria e rotina. Gestão, validade e `transfer-alerts.test.tsx` |
| Análises diárias | `daily_expiry`, `daily_critical_stock`, `daily_reservations`, `daily_appointments`, `daily_rupture`, `daily_transfer_suggestions`, `daily_purchase_suggestions` e `daily_integrity` | [Catálogo](../../packages/contracts/src/stock-management.ts) e [execução](../../apps/api/src/modules/stock/stock-management.service.ts) existentes. Chave por rotina e período. Gestão |
| Relatórios automáticos | `weekly_stock_report`, `monthly_losses_report`, `monthly_profitability_report`, `monthly_suppliers_report`. O relatório gerado continua vinculado à execução | Visibilidade recortada por unidade. Custos obrigatórios nos dois últimos. Gestão |
| Conferência, vencimento e reservas | [Reconciliação](../../apps/api/src/modules/stock/stock-reconciliation.service.ts), [quarentena dos vencidos](../../apps/api/src/modules/stock/stock-expiry.service.ts) e [reservas da agenda](../../apps/api/src/modules/appointments/appointments-job.service.ts). O inventário continua responsável por regularizar diferenças após aprovação | Rotinas existentes do servidor. O recarregamento da tela não agenda trabalhos. Controle, validade e aplicações |
| Downloads e impressão | Histórico e relatórios programados oferecem CSV com proteção de requisição, limite e auditoria. Histórico, relatórios programados e rastreio sanitário permitem impressão. Anexos têm download próprio | Exportação em cada unidade. Dados pessoais nos relatórios sanitários obedecem às concessões específicas. Gestão e sanitário |

## Índice de provas

Os testes de API indicados sem diretório estão em [apps/api/test/supplies](../../apps/api/test/supplies). Os testes de tela estão em [apps/web/tests/stock](../../apps/web/tests/stock). Os roteiros de navegador estão em [apps/web/e2e](../../apps/web/e2e). A [matriz de isolamento](../../apps/api/test/isolation/routes.ts) relaciona os endpoints e os perfis testados. O [contrato gerado](../../packages/contracts/openapi/openapi.json) contém os métodos, filtros e formatos de cada operação.

| Grupo | API e domínio | Interface e navegador |
| --- | --- | --- |
| Central | `stock-center.e2e.test.ts`, `stock-pending.e2e.test.ts` | `center-screens.test.tsx`, `stock-workspace.spec.ts`, `stock.spec.ts` |
| Gestão | `stock-management.e2e.test.ts`, `stock-more.e2e.test.ts` | `management-screens.test.tsx`, `management-mock.test.ts`, `audit-screens.test.tsx` |
| Cadastro | `stock-pending.e2e.test.ts` | `pending-screens.test.tsx`, `pending-mock.test.ts`, `stock-pending.spec.ts` |
| Entrada | `stock.e2e.test.ts`, `stock-review.e2e.test.ts`, `receipt-document-reading.e2e.test.ts` | `receipt-document.test.tsx`, `receipt-installments.test.tsx`, `automation-receipts.test.tsx`, `supplies-real.spec.ts` |
| Automação | `stock-automation.e2e.test.ts` | `automation-pages.test.tsx`, `automation-reader.test.tsx`, `automation-count-transfer.test.tsx`, `automation-application.test.tsx` |
| Transferências | `stock-transfers.e2e.test.ts`, [acertos](../../apps/api/test/commerce/intercompany.e2e.test.ts) | `transfers/screens.test.tsx`, `transfer-alerts.test.tsx`, `multiunit-real.spec.ts` |
| Controle | `stock.e2e.test.ts`, `stock-more.e2e.test.ts`, `stock-daily-check.e2e.test.ts` | `screens.test.tsx`, `daily-check.test.tsx`, `record-actions.test.tsx` |
| Sanitário | `stock-sanitary.e2e.test.ts` | `quality-screens.test.tsx`, `sanitary-reports.test.tsx`, `sanitary-disposals.test.tsx`, `sanitary-losses.test.tsx`, `attachments-files.test.tsx` |
| Frio | `stock-more.e2e.test.ts`, `stock-sanitary.e2e.test.ts` | `cold-chain-screens.test.tsx`, `cold-chain.test.ts` |
| Validade | [faixas](../../packages/contracts/src/stock-center.test.ts), `stock-center.e2e.test.ts`, [frascos](../../apps/api/test/applications/open-vials.e2e.test.ts) | `open-vials.test.tsx`, `management-screens.test.tsx`, `automation-application.test.tsx` |
| Aplicações | [aplicações](../../apps/api/test/applications/applications.e2e.test.ts), [agenda](../../apps/api/test/appointments/appointments.e2e.test.ts), [pacote e concorrência](../../apps/api/test/packages/package-acceptance.e2e.test.ts) | [fluxo profissional](../../apps/web/tests/applications/screens.test.tsx), `applications-real.spec.ts`, `appointments-real.spec.ts` |
| Previsão | [cálculo](../../apps/api/src/modules/stock/stock-planning.test.ts), `stock-intelligence.e2e.test.ts`, `purchase-suggestions.e2e.test.ts` | `minimums.test.tsx`, `replenishment-transfers.test.tsx`, [sugestões](../../apps/web/tests/supplies/suggestions), `purchase-suggestions-real.spec.ts` |
| Análises | `stock-insights.e2e.test.ts`, `stock-management.e2e.test.ts` | `assistant-screens.test.tsx`, `insights-screens.test.tsx`, `insights-mock.test.ts` |
| Resultados | `stock-intelligence.e2e.test.ts` | `profitability-screens.test.tsx`, `intelligence-mock.test.ts` |

## Conferência da matriz

A comparação de endereços foi feita pela lista de `page.tsx` na referência e na árvore de trabalho. Nenhuma página anterior foi removida. O ensaio local específico de transferências passou em 35 testes de interface. A rodada de aplicações e leitura de código passou em 116 testes de interface. Alertas, relatórios e regras passaram em 43 testes de tela e simulação. Há sobreposição entre rodadas, por isso esses números não devem ser somados aos totais do [relatório](README.md).
