# Transferências entre unidades

## Auditoria do fluxo anterior

Base `fa463cce`. O [ADR-0024](../../.ai/decisions/ADR-0024-transferencia-de-estoque-entre-unidades.md) mantém o lote original, a contagem cega, o razão único de movimentos e a separação de quem envia, recebe e resolve a diferença. O [serviço](../../apps/api/src/modules/stock/stock-transfers.service.ts) já aplicava travas de versão, permissão por unidade, registro de temperatura e acerto por custo entre CNPJs. No fluxo anterior, qualquer contagem menor encerrava o trânsito com divergência. O banco recusava uma segunda contagem e a central somava o envio integral enquanto a caixa estava em trânsito.

As URLs abaixo continuam válidas sob `/estoque/transferencias`. O novo acesso começa em **Movimentações → Transferências**. A API usa `/api/v1/stock/transfers`. Os papéis listados correspondem ao catálogo padrão. A permissão efetiva na unidade é a autoridade.

| Recurso e caminho | Antes | Acesso na nova tela | Permissão | Prova |
| --- | --- | --- | --- | --- |
| Lista e detalhe, `/` e `/[id]` | Existente | A receber, Enviadas, Em aberto, Todas e link pelo número | `stock.read` na origem ou no destino | Lista, filtros, paginação e leitura por unidade |
| Sugestões, `/sugestoes` | Existente | Sugestões de transferência | Leitura e permissões para a ação | `replenishment-transfers.test.tsx` |
| Pedido do destino, `/pedir` | Existente | Pedir vacinas | Gerente, `stock.transfer.request` no destino | Pedido, envio e recebimento cego |
| Aprovação independente antes da expedição, `/[id]` | Ausente | Aprovar pedido | Gerente, `stock.transfer.request` na origem | Aprovação sem saída e versão concorrente |
| Recusa ou desistência, `/[id]` | Existente | Recusar pedido ou cancelar | Gerente, `stock.transfer.request` na origem ou no destino, respectivamente | Ações do detalhe e isolamento |
| Expedição, `/enviar` ou `/[id]` | Existente | Enviar vacinas e insumos, revisar e confirmar | Aplicador ou Gerente, `stock.transfer` na origem | Estoque disponível, frio, NF-e e transferência entre CNPJs |
| Conferência e recebimento, `/[id]` | Parcial | Receber vacinas, opção de nova parcela | Aplicador ou Gerente, `stock.transfer` no destino, exceto quem expediu | Cenário E, repetição da confirmação e frio |
| Diferença, `/[id]` | Existente | Resolver a diferença após a conferência final | Gerente, `stock.transfer.resolve` em uma das pontas, exceto quem enviou ou recebeu qualquer parcela | Perda, retorno à origem, localização no destino |
| Cancelamento, `/[id]` | Existente | Cancelar envio antes da primeira parcela | Aplicador ou Gerente, `stock.transfer` na origem | Cancelamento integral e proibição após recebimento parcial |

Fontes de teste na [API](../../apps/api/test/supplies/stock-transfers.e2e.test.ts), na [interface](../../apps/web/tests/stock/transfers/screens.test.tsx), na [matriz de isolamento](../../apps/api/test/isolation/routes.ts) e nos [acertos entre CNPJs](../../apps/api/test/commerce/intercompany.e2e.test.ts). Resultados da execução na validação da entrega.

## Regras de continuidade

- O pedido e a aprovação não reservam nem debitam o estoque. O envio direto e a expedição a partir do pedido continuam disponíveis conforme as permissões existentes. O aceite separado registra responsável e horário. O saldo é revalidado na expedição.
- Ao expedir, a origem registra a saída. Em cada chegada, registrar somente o que foi contado naquela parcela. O destino recebe as doses aptas e bloqueia as que chegam fora da faixa de temperatura, de acordo com a regra anterior. O saldo em trânsito é o enviado menos o já recebido, apenas nas transferências ainda em trânsito. Físico da rede mais trânsito conta cada dose uma única vez.
- A conferência final inferior ao envio abre uma diferença. O que ainda falta fica em apuração, separado do trânsito normal e do disponível. Outra pessoa registra a perda, o retorno à origem ou a localização no destino. Não cancelar o envio integral depois de qualquer entrada. Para uma devolução parcial, fazer a conferência final e resolver o saldo faltante como retorno à origem.
- O envio leva vacina, insumo ou os dois, com o mesmo número e a mesma nota. O insumo só vai entre unidades da mesma empresa, e a temperatura só é pedida quando há vacina (ADR-0054, seção 12).
- A transferência não gera receita nem pedido de compra. Entre CNPJs, permanecem a exigência de NF-e e o acerto de custo por movimento realizado. A transferência conserva a identidade do lote, a validade, os autores, as datas, os registros de frio e os vínculos com o razão. Não há processo automático adicional.

## Evidência e reversão

O cenário E usa duas unidades sintéticas com 25 e 2 doses. Após o envio de oito, a conferência encontra 17 e 2 físicas e 8 em trânsito. Após a primeira chegada, encontra 17 e 8 físicas e 2 em trânsito. Ao fim, encontra 17 e 10 físicas, sem trânsito. Em todas as leituras a soma é 27. A repetição da mesma chave reutiliza a resposta. Uma segunda chave para a versão anterior recebe conflito. A disputa simultânea por uma versão confirma uma única entrada.

O filtro `/estoque/transferencias?unidade=<uuid>&abertas=1` consulta pedidos, envios ainda em trânsito e diferenças de qualquer direção para a unidade autorizada. O botão de retorno usa a unidade ativa. O detalhamento preserva a contagem cega. Os testes de API abrangem ainda o bloqueio sanitário por parcela, NF-e entre CNPJs, acerto por movimento e a vedação de resolver uma diferença depois de ter recebido qualquer parte da remessa.

A [migração](../../apps/api/prisma/migrations/20261216220000_m10_transferencias_parciais/migration.sql) preserva as tabelas e os movimentos originais. Os carimbos novos aceitam nulo para registros anteriores. Após o primeiro recebimento parcial, a API exige o campo `partial` explícito em cada próxima conferência. Ao voltar à interface clássica, manter a API atual e a migração. Uma versão anterior do servidor ignoraria parcelas em aberto ao calcular o trânsito e não deve ser usada para encerrá-las. A guarda do banco rejeita contagem incompatível com o razão e cancelamento integral depois de uma entrada. Resultados consolidados no [relatório](README.md).
