# Conferência de NF-e e recebimento

A auditoria do item 5.1 partiu das rotas e fontes abaixo. O XML de entrada é uma NF-e de mercadoria, modelo 55. O parser é local no navegador. A confirmação segue pelo estoque com a mesma transação de recebimento.

| Função e estado anterior | Origem / acesso anterior | Acesso na reformulação | Autorização e preservação |
| --- | --- | --- | --- |
| Leitura e fila de XML · parcial | `lib/nfe/read-nfe-xml.ts`, `automation/receipt-queue.tsx` | Movimentações → recebimentos → novo | `stock.receive`. XML local com limite de 2 MB, rejeição de DTD, sem armazenamento em URL, cache do navegador ou upload de XML. |
| PDF, DANFE e foto · existente | `receipt-document.tsx`, `POST /stock/receipts/read-document` | Mesmo seletor de arquivo | Mantém a permissão, o provedor já configurado e a conferência humana. |
| Fornecedor e pedido · existente | `GET /stock/receipts/options` | Dados da nota e itens | Emissor, unidade, pedido aprovado e saldo do item. Sem expor o contato do fornecedor. |
| Correspondência · parcial | `POST /stock/receipts/match` | Prévia anterior à confirmação | Código do fornecedor, GTIN e registro ANVISA. Em conflito, a pessoa precisa escolher. O nome só sugere. |
| Lotes, valores e divergências · parcial | `receipt-form.tsx` | Prévia e formulário editável | Vários lotes por apresentação, validade, retenção, temperatura, recusa, preço e quantidade conferidos novamente no servidor. |
| Confirmação, parcelas e reapresentação · parcial | `POST /stock/receipts`, `receipts.service.ts` | Mesma rota de confirmação e acesso ao recebimento já registrado | Chave de idempotência, unicidade de NF-e ativa e travas de pedido e lote. A parcela seguinte do pedido usa outra NF-e e apenas o saldo restante. |
| Finanças e rastreio · existente | `finance/receipt-payables.ts`, histórico de lotes e recebimentos | Mesmas integrações | Custo em centavos e décimos de milésimo, título a conferir por duplicata ou um título sem vencimento, auditoria e vínculos da nota na transação. |
| Reserva da agenda · parcial | `reserveDueItems` e `AppointmentsJobService` | Sincronização após a confirmação | A rotina existente refaz apenas as reservas devidas. Nenhum segundo pedido, título ou movimento de entrada. |

## Achados anteriores à implementação

Os cinco arquivos de testes web da leitura e conferência passaram com 50 casos. Já existiam verificação da chave e dos CNPJs no servidor, validação das somas dos lotes e do pedido, tolerância financeira do contrato, bonificação, retenção, recusa e reprocessamento idempotente. O XML podia aceitar grupos ambíguos, assumir zero quando faltava o valor do produto ou a nota e preencher doses com fator 1 quando a unidade comercial não era reconhecida. A fila local descartava alterações na troca de nota e não encaminhava o recebimento já lançado. A falha da reserva posterior à entrada era silenciosa.

## Fluxo implementado

1. A leitura local distingue lote, unidade comercial, quantidade, preço, validade, código e tributos por item. Rejeita DTD e entidades, arquivo com múltiplas NF-e, chave de protocolo divergente, numeração repetida, campos de identificação ou valores ambíguos e quantidades inválidas. Total e valor de produto ausentes ficam pendentes. O XML fornece dados para conferência humana. O sistema não autentica a assinatura digital nem consulta a SEFAZ nesta etapa.
2. A unidade ativa define o CNPJ destinatário esperado. Código de fornecedor, GTIN ou registro ANVISA podem indicar a apresentação. Divergência de embalagem exige revisão e o nome sozinho apenas sugere. O fator vem do cadastro. Quantidades de lote são convertidas em doses inteiras por aritmética exata. Sem referência, deixam a conversão pendente.
3. A prévia consolida todos os itens que apontam ao mesmo item de pedido, mostra saldo anterior, parcela atual e restante. Aponta itens incompletos, doses fora da soma e diferença de valores com a tolerância existente. A validação repete-se no servidor. O pedido pode continuar parcialmente recebido. Cada nova entrega usa outra NF-e, limitada ao restante do pedido. A operação continua impedindo duas entradas ativas com a mesma chave fiscal.
4. Uma conferência incompleta pode ser retomada na fila da tela com as alterações e sem a confirmação anterior. A fila avisa antes de sair, dura somente enquanto a tela está aberta e nunca grava o XML em armazenamento persistente do navegador. Para retomar uma entrada já efetivada, a prévia consulta a chave fiscal no corpo do pedido de correspondência. Retorna só o identificador da nota ativa daquele fornecedor e unidade com leitura autorizada. Uma confirmação concorrente também permite abrir a entrada já efetuada, quando autorizada.
5. A transação original continua registrando estoque, custo, pedido, auditoria, identificação fiscal e títulos a conferir. Erro financeiro reverte a tentativa. O agendamento das reservas vem depois da confirmação. Se falhar, a tela alerta que a entrada foi registrada, o log identifica unidade e recebimento e a rotina existente da agenda tenta reservar novamente.

## Valores e permissões

Quem tem `stock.receive` precisa conferir e informar os valores da NF-e durante a entrada. A prévia soma esses próprios valores. Nas opções de recebimento, o preço por embalagem vem nulo para quem não pode ler custos. Para preservar o aviso operacional de diferença superior a 5%, a prévia envia em lote os custos da própria conferência no corpo de `POST /stock/receipts/match`. O servidor verifica fornecedor ativo, unidade, apresentação, item, situação do pedido e saldo a receber. Retorna apenas se o limite foi excedido ou se o item não pôde ser comparado. A tela manda conferir manualmente e oferece nova tentativa se a consulta falhar. A tela só apresenta custo de aquisição, custo por dose e percentual de variação com `stock.costs.read`. A leitura gerencial de outras notas ou de outros fornecedores continua sujeita às respectivas autorizações.

A API aplica `stock.costs.read` por unidade na listagem, no detalhe, na criação e na repetição de uma chave de idempotência. Quem perdeu a concessão recebe os campos monetários e de variação como `null`, mesmo se a resposta original tiver sido gravada com os valores completos. Só a resposta muda. Os valores obrigatórios de entrada e os registros gravados são preservados. Clientes anteriores que exigem strings monetárias nesses campos precisam da atualização de contrato desta versão.

O cálculo aprovado continua usando produto, desconto, frete, seguro, outras despesas, IPI e ICMS-ST. A conferência ainda identifica ICMS, PIS, COFINS, FCP-ST, IBS, CBS e estimativa tributária disponíveis, sem somá-los novamente. Bonificação continua com custo de aquisição zero. Títulos vinculados a um recebimento são protegidos pela entrada única e pela transação. Título avulso antigo sem chave da NF-e ou vínculo documental precisa de conciliação financeira. Igualdade de fornecedor, número ou valor isolados não comprova que se trata do mesmo lançamento.

## Verificação local

- `read-nfe-xml.test.ts`, `automation-receipts.test.tsx`, `receipt-document.test.tsx`, `receipt-installments.test.tsx`, `receipt-document-data.test.ts`, `domain.test.ts`, `screens.test.tsx`, `final-review.test.ts` e `final-review-screens.test.tsx` passaram nos 198 casos. Incluem identificação sem fator, retomada, duplicação concorrente, permissão do aplicador e foco no campo de conversão inválido.
- `stock.e2e.test.ts` passou nos 14 casos informados pela execução integrada, incluindo duas entregas do mesmo pedido, repetição, falha financeira, tentativa posterior de reserva e perda de privilégio antes de reutilizar a chave de uma resposta com custos.
- Os contratos de entrada, previsão e leitura de documento passaram nos 44 testes de `m03m04.test.ts`, `stock-intelligence.test.ts` e `receipt-document-reading.test.ts`. Esta etapa não exigiu migração nem recálculo histórico.
