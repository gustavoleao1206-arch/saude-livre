# Previsão e remanejamento entre unidades

Auditoria em 16/12/2026 na base `fa463cce`. A fonte das regras é o [ADR-0045, etapa 3](../../.ai/decisions/ADR-0045-central-inteligente-do-estoque.md). O item 5.5 usa o mesmo planejamento de compras, transferências, rotina diária, alertas e assistente. Não precisa de tabela paralela, serviço agendado ou nova migração.

## Matriz de preservação

O estado avalia a versão anterior. Os perfis citados são os padrões. As concessões efetivas na unidade prevalecem sobre o nome do papel.

| Função e estado | Acesso anterior e rota preservada | Entrada na experiência nova | Permissão efetiva | Teste de referência |
| --- | --- | --- | --- | --- |
| Necessidade, prazo e custo estimado · parcial | Compras → `/compras/sugestao`, `GET /purchase-suggestions?unitId&coverageDays` | Inteligência → sugestão de compra | `purchases.write`, administrador ou gerente. Valor só com `stock.costs.read` | `purchase-suggestions.e2e.test.ts`, `stock-intelligence.e2e.test.ts`, `supplies/suggestions/page.test.tsx` |
| Rascunho de pedido e cotação · existente | Na sugestão, escolher apresentações, embalagens, fornecedor e preço. `POST /purchase-orders` e fluxo de cotação | Mesmos formulários a partir da sugestão | `purchases.write`, respeita as alçadas de aprovação | `supplies/suggestions/page.test.tsx`, `purchase-suggestions-real.spec.ts` |
| Mínimo, segurança, ideal, máximo · existente | `/estoque/minimos`, `GET /stock/minimums/suggestions`, `PUT /stock/minimums` | Configurações → mínimos | Consulta com `stock.read`, alteração com `stock.settings.manage` | `stock-intelligence.e2e.test.ts` |
| Comparação de fornecedores · parcial | `/compras/comparativo`, `GET /stock/supplier-comparison` | Compras → comparativo | `stock.costs.read` por unidade | `stock-intelligence.e2e.test.ts` |
| Origem da sobra, destino da falta e lotes · parcial | `/estoque/transferencias/sugestoes`, `GET /stock/transfer-suggestions?horizonDays&vaccineId&toUnitId` | Pelo detalhe da sugestão de compra | `stock.read` nas duas pontas. Valores com `stock.costs.read` | `stock-intelligence.e2e.test.ts`, `replenishment-transfers.test.tsx` |
| Pedido ou envio pré-preenchido · existente | `/estoque/transferencias/pedir?de&itens` ou `/estoque/transferencias/enviar?para&lotes` | Mesmos formulários a partir da sugestão de transferência | `stock.transfer.request` no destino ou `stock.transfer` na origem. Trocar unidade ativa se necessário | `replenishment-transfers.test.tsx` |
| Comparação de unidades diretamente na conta da compra · ausente | Os números estavam distribuídos em duas páginas | Detalhes de cada vacina na sugestão | Unidades com leitura concedida. Sem valores financeiros de outras unidades | Cenário G |
| Resumo e perguntas de compras · existente | Rotina diária e consultas de inteligência consomem `purchaseNeeds` | Inteligência e assistente | `stock.read` por unidade. Custo conforme concessão | `stock-management.e2e.test.ts` e testes de insights |

## Diagnóstico anterior às mudanças

- A demanda usa o maior entre a projeção pela média e as obrigações únicas. O código já separa a agenda de vendas pendentes, mas não mostra o vínculo das reservas. Há risco de usar como livre uma reserva fora do horizonte.
- O histórico de 30, 60, 90 e 365 dias já desconta os estornos de aplicação. O mesmo período do ano anterior é informativo quando há histórico anual. A política atual não aplica fator sazonal automático.
- A sugestão deixa de listar alguns casos sem movimentação ou com saldo integralmente bloqueado. O prazo de entrega e o custo do último recebimento consultam toda a rede, além do escopo de certas concessões.
- A regra anterior admitia sobra até a quantidade em risco de vencer, mesmo quando sua retirada comprometia o mínimo local. A consulta de trânsito usava todas as doses enviadas e precisaria considerar recebimentos parciais.
- O formulário de compras já permite apenas criar rascunho ou preparar cotação. O formulário de transferência exige ação explícita. A previsão não grava movimentos.
- Antes das alterações, passaram os 33 testes web de quatro arquivos no conjunto `tests/supplies/suggestions`, `tests/stock/replenishment-transfers` e `src/features/purchases/suggestions-data.test.ts`.

## Implementação

A resposta de `GET /purchase-suggestions` ganhou o objeto opcional `planning`. A versão anterior pode ignorá-lo. Não há mudança nas tabelas, aprovações ou lançamentos. A lista cobre as vacinas ativas, inclusive em unidade recém-aberta, e mostra apenas unidades autorizadas. O responsável pode filtrar por vacina, revisar cada compromisso, abrir o formulário manual, pedir cotação, criar rascunho ou seguir para o remanejamento com a mesma unidade de destino, vacina e horizonte. A tela de transferências passa a aceitar 7 a 180 dias para acompanhar a cobertura já aceita em Compras.

A divisão física por lote usa `splitDoses`. Primeiro retira todos os vencidos do dia local. Nos demais, separa reservas, bloqueios e saldo livre. Uma reserva de agenda elegível cobre a mesma obrigação uma única vez, sem ficar livre para remanejamento. As demais reservas ficam protegidas. A coluna histórica `available` continua trazendo o saldo não bloqueado e não vencido, inclusive reservas. Para a compra, `usable` considera os livres e as reservas da agenda, descontado o risco FEFO. Cadastro pendente continua no fluxo próprio, sem compor lote elegível.

A demanda continua sendo o maior valor entre a projeção pela média líquida e os compromissos. Uma dose de pacote só entra na pendência se não houver item aberto de agenda para ela. O ritmo de consumo para cobertura é o maior entre a média diária e compromissos divididos pelos dias escolhidos. Sem ritmo suficiente, a data de falta e os dias de cobertura ficam sem estimativa. Em implantação de unidade, a tela pede revisão manual. Os campos de prazo e histórico mostram a fonte e a data de referência local. O período equivalente do ano anterior fica informativo conforme o ADR. O mínimo vigente preserva a proteção definida no cadastro. O cálculo do mínimo sugerido já inclui segurança. Ideal e máximo geram avisos sobre a posição projetada antes do consumo, sem reajuste automático.

A compra residual deduz os saldos de pedidos em aberto, remessas ainda em trânsito após recebimentos parciais e as quantidades passíveis de transferência. A remessa sugerida sai apenas do livre. Precisa preservar o mínimo e a demanda da origem, inclusive se houver doses em risco de vencer. Um lote com menos de três dias de validade em uma das pontas não libera outro lote reservado para o consumo local. A seleção obedece à ordem FEFO e à restrição de transferência entre CNPJs. Os controles de temperatura e conferência continuam na expedição e no recebimento. Não há prazo cadastrado de viagem usado como garantia de entrega.

O custo do último recebimento usa decimais exatos e apenas a rede em que o usuário pode consultar custos. O filtro de uma unidade na rentabilidade continua preservando a referência da rede autorizada. Fora do acesso financeiro, a previsão não fornece preços. As rotinas e o assistente usam a mesma apuração de falta e de transferência. Nenhuma operação de gravação foi adicionada à consulta.

## Evidências locais

- `stock-planning.test.ts` passou nos nove testes puros, com unidade nova, bloqueios, reserva vinculada à agenda, reservas fora do período, remanejamento suficiente e parcial, mínimo da origem, lotes sem prazo e concorrência entre destinos.
- Os quatro arquivos web da auditoria passaram nos 35 testes após a alteração. Os casos novos verificam o comparativo, o filtro, a orientação manual e o destino correto da transferência aos 120 dias.
- `package-acceptance.e2e.test.ts` acrescenta D e G cruzados. Verifica pacote pago, agenda, reserva, cancelamento, nova reserva, aplicação, correção de pagamento aprovada por outra pessoa, recusa de aplicar o mesmo direito já baixado e dois direitos disputando a última dose. O sistema vincula a movimentação à aplicação pelo direito. Não foi localizado débito de lote no fechamento de venda nem conversão de registros clínicos externos em direito já baixado. Uma venda de sistema externo sem vínculo confiável exige conciliação documental antes de importar, sem inferir baixas pelo nome do paciente.
- `purchase-suggestions.e2e.test.ts` e `stock-intelligence.e2e.test.ts` acrescentam casos de saldo totalmente bloqueado, ausência de histórico, necessidade residual e custo restrito à unidade concedida. A referência de datas destes testes e de `purchase-quotes.e2e.test.ts` usa o dia comercial de Maceió mesmo na virada UTC. Resultados de integração constam do relatório geral.

## Baixas antigas e compatibilidade

O caminho de aplicação e a consulta de opções verificam a existência de aplicação ativa vinculada ao direito de dose, além do estado do direito. Essa aplicação já está ligada à baixa no razão por `stock_movement_id`. Mesmo uma indicação legada de pendência não deve liberar outra baixa do mesmo direito. A previsão também exclui o direito com aplicação ativa das pendências de venda e da agenda. Um estorno clínico autorizado segue as regras existentes. A correção de pagamento isolada não estorna estoque.

`package-acceptance.e2e.test.ts` inclui nova tentativa após 45 dias com outra sessão e outra chave, conferindo histórico, saldo e contagem de baixas. A auditoria não encontrou chave de venda direta na movimentação física. Uma baixa de origem externa sem identificador de aplicação não pode ser atribuída automaticamente a uma venda. Essa situação requer conciliação do responsável antes de importar, sem inferência por paciente, data ou lote. Nenhuma baixa anterior foi recalculada.
