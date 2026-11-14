# Etapa 4a (M05 vendas e caixa + base do M06): revisão independente

_14/11/2026. Três revisores independentes, só de leitura: segurança e LGPD (S1–S17), negócio e finanças (N1–N15), banco e concorrência (D1–D18). Cada achado foi conferido no código pelo Claude antes de corrigir._

## Resumo

| | Segurança/LGPD | Negócio e finanças | Banco e concorrência |
|---|---|---|---|
| ALTA | 1 (S1) | 0 | 2 (D1, D2) |
| MÉDIA | 9 | 8 | 8 |
| BAIXA | 7 | 7 | 8 |

Há sobreposições: S6 = N5, S7 = N4, S9 = D2 e S13 ≈ D4/D13/D14. O Claude achou mais dois pontos na conferência:
- **R1:** o resumo de vendas não tinha tela;
- **R2:** `moneyToCents('-5.5')` dava −4,50.

**O que foi feito:**
- **Corrigido pelo Claude** (banco, API, contratos 0.5.3 e o cliente do navegador):
  - migração `20261114170000_m05_revisao_4a`;
  - 10 testes novos em `apps/api/test/commerce/review.e2e.test.ts` (com as corridas que faltavam);
  - testes do contrato e do cliente.
- **Telas e mock:** com o Codex, na T-0015.
- **Restante:** pendência registrada (seção 3) ou decisão do proprietário (seção 4).

## 1. Corrigido pelo Claude

| # | Achado | Correção |
|---|---|---|
| D1 (ALTA) | O gatilho dos totais da venda somava antes de travar a venda. A impressão do recibo disparava o recálculo e podia gravar um total velho ou travar duas operações uma na outra | O gatilho trava a venda primeiro. O recálculo só dispara quando muda o que conta (`corrected_at` do pagamento, `status` da devolução). O recibo trava a venda antes da linha |
| D2/S9 (ALTA) | A `Idempotency-Key` era nova a cada clique: a resposta perdida e o "clicar de novo" pagavam duas vezes | A chave vale pela intenção (`intentKeyMiddleware`): o mesmo método, rota e corpo, sem resposta definitiva, sai com a mesma chave por 10 min, e o servidor devolve o resultado da primeira execução. Vale para todas as fachadas |
| S1 (ALTA) | O cofre podia "receber" mais do que saiu do caixa e criar saldo do nada | Recebido ≤ enviado, no serviço (`receivedAmount`) e no banco (CHECK) |
| N1 | A aprovação do desconto não conferia de novo a tabela de preços nem as pessoas | A aprovação repete a conferência da confirmação (`sale.price_changed`) |
| N10 | A alçada comparava o percentual arredondado (R$ 1.000,49 sobre R$ 10.000 passava em 10 %) | Comparação em centavos: desconto ≤ bruto × alçada (confirmação, aprovação e troca) |
| N3 | O comprovante da devolução mostrava os itens de hoje (vazio no cancelamento total) | Mostra os itens do pedido de cancelamento, com o valor de cada um |
| N4/S7 | O recibo de pagamento corrigido ainda saía | Recusado (`sale.invalid_transition`): o recibo foi anulado |
| N5/S6 | Imprimir (que conta a 2ª via e audita) só pedia `sales.read` | `sales.write`, como na seção 2.3 |
| N6/D15 | A situação "devolvida" escondia o saldo em aberto; venda cancelada sem pagamento ficava "paga" | Primeiro o que falta receber; venda cancelada sem pagamento é "em aberto". As vendas existentes foram recalculadas |
| N9 | Parcela de R$ 0,00 no cartão dava erro 500 | `validation_failed` em `installments`: cada parcela tem ao menos R$ 0,01 |
| N11 | Sangria e suprimento sem nota | Nota obrigatória (contrato) |
| N12 | Cofre com sangria a receber podia ser desativado (o dinheiro ficava no trânsito para sempre) | Recusado (`finance.account_has_balance`) com transferência pendente |
| D4/D5/D14/S13 | O banco não exigia controle duplo na devolução e na correção, nem o contexto do pagamento | Guardas no banco para a API: devolução só de cancelamento aprovado e sem passar do pagamento; correção só com pedido aprovado por quem a grava; pagamento só em venda confirmada, da unidade, pelo operador da sessão |
| D6 | A conferência do razão financeiro só rodava nos testes | `FinanceReconciliationService`: diária, com o evento `finance.ledger_divergence` uma vez por dia |
| D7 | Não havia teste de corrida | Dois pagamentos do último saldo ao mesmo tempo, duas execuções da mesma devolução e a repetição da chave |
| D8 | Edição de cadastros conferia a versão sem travar a linha | `FOR UPDATE` antes de `assertVersion` (contas, adquirentes, categorias e serviços) |
| D9 | Recontar a sessão de quem já abriu outro caixa dava erro 500 | `cash.session_already_open` com a explicação |
| D10 | Saldo inicial podia entrar num caixa com sessão em andamento (mudava o esperado de quem conta às cegas) | Recusado no banco (`finance.opening_closed`) |
| D11 | Na 4a, a API podia marcar título como liquidado (liberava devolução por PIX sem extrato) | A baixa de título fica para a 4b |
| D12 | Estorno e correção decidiam sobre títulos não travados | Títulos travados em ordem de id; conferência da contagem cancelada |
| D13 | O lançamento aceitava qualquer "quem lançou" | Tem de ser quem está na requisição (`app.user_id`) |
| D16/S13 | A conferência não via transferência sem movimento nem a diferença da sessão fechada | As duas conferências entraram em `finance_ledger_divergences()` |
| D17 | Faltavam índices dos alertas e do resumo | Venda confirmada sem pagamento; pagamentos por unidade e dia |
| S8 | A chave PIX ficava para sempre no pedido e na devolução | Apagada na decisão do pedido e na devolução feita ou trocada; a que está "com o Financeiro" fica até a 4b pagar |
| S16 | Chave PIX, plano de devolução, E2E e NSU fora da redação dos logs | Incluídos e testados |
| S17 | Chave PIX em texto livre | Só os formatos do DICT (CPF, CNPJ, telefone com +55, e-mail, chave aleatória), normalizados |
| N7/N14 | O resumo não tinha cancelamentos nem diferenças de caixa por operador, e o recebido era bruto | Agrupamentos `cancellations` e `cash_differences`; `refunded` por operador e por forma (contratos 0.5.3) |
| R2 | `moneyToCents` aplicava o sinal só à parte inteira | O sinal vale para o número inteiro |

## 2. Telas e mock (T-0015, Codex)

- **R1:** tela do resumo de vendas, com os seis agrupamentos, o período e o devolvido.
- **Recibo:** só para quem vende; pagamento corrigido mostra "recibo anulado".
- **Sangria e suprimento:** nota obrigatória.
- **Chave PIX:** os formatos aceitos.
- **Valor recebido no cofre:** até o enviado.
- **Recontagem recusada:** quando o operador tem outro caixa aberto.
- **Mock igual à API:** em todas as regras acima e em N1, N6, N9, N10 e N12.

## 3. Pendências registradas

| # | O que fica | Por quê |
|---|---|---|
| D3 | A reserva da chave, o trabalho e a conclusão correm em transações separadas. Uma queda logo depois do trabalho deixa a chave "em andamento" por 24 h | Com a D2, o reenvio igual recebe "em andamento" em vez de duplicar. A tela orienta a recarregar a venda. Unificar as três transações exige mudar todos os serviços |
| N2 | Cancelamento de venda paga por PIX que nunca chegou (E2E errado): a devolução espera a confirmação e a correção já não vale | Na 4a nenhum PIX se confirma (a baixa é da 4b). O fluxo do "PIX que não chegou" vai junto com a baixa, na 4b |
| N8 | Devolução "com o Financeiro" não tem saída na 4a | O Financeiro paga ou cancela a conta a pagar na 4b |
| S12 | O NSU do estorno não é conferido | A baixa do adquirente (4b) é que mostra o estorno que não aconteceu |
| S14 | A abertura revela se o contado é igual ao saldo (`open` ou `opening_review`) | Risco residual pequeno, como o da sangria (seção 7 da proposta) |
| N7 (parte) | "Vendido por dia" mostra o vigente: a venda cancelada depois sai do dia em que foi feita | O cancelado aparece no agrupamento `cancellations` |
| N15 | A lista de vendas filtra pela criação; o resumo, pela confirmação | Rótulos da tela deixam isso claro (T-0015) |
| D18 | Travas consultivas com `hashtext` de 32 bits | Colisão só gera espera, nunca erro |

## 4. Decisões do proprietário

**Aprovadas como recomendadas em 14/11/2026** ("Aprovo"). Na API e no banco: contratos 0.5.4 e migração `20261114190000_m05_decisoes_4a`; nas telas: T-0016.

| # | Questão | Recomendação |
|---|---|---|
| 20 (S2) | **Fechamento forçado** hoje vale para qualquer sessão aberta, e quem fecha vê o esperado antes de contar | Só para sessão de outro dia ou sem movimento há 2 h, e quem fecha conta às cegas: o esperado aparece depois de informar o contado |
| 21 (S3) | **Suprimento** (cofre → caixa) é imediato, sem segunda pessoa, e a recusa revela o saldo do cofre | Confirmação de outra pessoa (`sales.approve` ou `finance.write`), como a sangria; a recusa não diz o saldo |
| 22 (S4) | **Quem recebeu o pagamento** pode aprovar a correção ou o cancelamento dele | Não pode. Numa unidade com uma só pessoa que aprova, o Administrador da rede decide |
| 23 (S5) | **Troca da forma da devolução** pode ser feita por quem aprovou o cancelamento | Não pode: troca por uma terceira pessoa. Na 4b, o Financeiro confere o titular da chave antes de pagar |
| 24 (S10) | **Despesa do caixa** tem limite por lançamento, sem teto por sessão nem comprovante único | Teto por sessão de 3× o limite; comprovante repetido na unidade gera aviso para quem confere (não recusa) |
| 25 (S11) | **Tolerância do caixa e limite da despesa** sem teto na configuração | Teto de R$ 10,00 na tolerância e de R$ 1.000,00 no limite da despesa; acima disso, só o Administrador da rede |
| 26 (S15) | **Recibo** mostra a vacina e o beneficiário de cada item (dado de saúde de terceiro, quando o pagador é outra pessoa) | O nome da vacina e o beneficiário só quando o beneficiário é o próprio pagador ou dependente dele no cadastro; para outra pessoa, "Vacina · 1 dose" |
| 27 (N13) | **24/12 e 31/12** contam como dias úteis na previsão do recebível do cartão | Contar como dias sem expediente bancário (a previsão fica mais perto do real) |
