# ADR-0011 — Livro-razão financeiro com função única que deriva da referência

- **Status:** aceito (14/11/2026, com a aprovação das fases A–C do M05/M06 pelo proprietário; `.ai/architecture/M05-M06-vendas-financeiro.md`, seções 2.4.7, 2.4.12, 3.1 e 3.2). Implementado na C-12 (migração da Etapa 4a). A 4b acrescenta os tipos das baixas e do depósito, sem mudar as regras.

## Contexto

O dinheiro da rede precisa das mesmas garantias do estoque (ADR-0010):
- o saldo de cada conta é sempre igual à soma dos movimentos;
- nenhum dinheiro entra ou sai sem um registro de negócio que o explique;
- operações simultâneas (dois pagamentos do último saldo, sangria × pagamento, fechamento × pagamento) não deixam caixa negativo nem esperado errado.

A revisão de segurança da proposta (S4) mostrou a diferença para o estoque. Lá, a função recebe as quantidades como parâmetro e confia na API (pendência S10 da Etapa 3). Num razão de dinheiro, isso deixaria a API lançar R$ 1.000 contra um pagamento de R$ 10. Aqui, **a função lê a referência e tira dela o valor, a conta e a unidade.**

## Decisão

### 1. Contas e saldos

- **Contas** (`finance_accounts`): `bank` (do CNPJ, unidade padrão opcional), `cash_register` e `safe` (da unidade) e `transit` (uma por CNPJ, do sistema).
- **Imutáveis depois do primeiro movimento:** tipo, CNPJ e unidade (gatilho). A conta só se desativa.
- **Saldo** (`finance_balances`): uma linha por conta, criada pela função no primeiro lançamento, com `non_negative` copiado do tipo (caixa, cofre e trânsito) e `CHECK (NOT non_negative OR balance >= 0)`. O CHECK não enxerga o tipo da conta, por isso a cópia.

### 2. Tipos fechados

A mesma tabela fica em `FINANCE_MOVEMENT_SIGNS`, no `@sl/contracts`.

| Tipo | Sinal | Referência | De onde vem o valor |
|---|---|---|---|
| `opening` | + | `opening_id` (aprovado) | `finance_openings.amount` |
| `sale_payment` | + | `payment_id` (dinheiro) | `sale_payments.amount`, no caixa da sessão |
| `sale_refund` | − | `refund_id` (dinheiro) | `sale_refunds.amount`, no caixa da sessão que executa |
| `cash_expense` | − | `expense_id` | `cash_expenses.amount`, no caixa da sessão |
| `transfer_out` · `transfer_in` | − · + | `transfer_id` | `finance_transfers.amount` (ou `received_amount` na chegada) |
| `cash_difference` | ± | `session_id` ou `transfer_id` | contado − saldo do razão, calculado **sob a trava** |
| `reversal` | oposto | `reverses_id` | o movimento estornado |

- **No banco:** CHECK de sinal por tipo, CHECK de referência obrigatória por tipo e valor diferente de zero, com teto de 12 dígitos.
- **Uma vez só:** índices únicos parciais, um lançamento por referência e tipo (pagamento, devolução, despesa, saldo inicial, diferença por sessão), e `UNIQUE (tenant_id, reverses_id)`.

### 3. Um único escritor: `finance_post(p_kind, p_ref_id, p_recorded_by)`

- **Função** `SECURITY DEFINER`, dona `sl_owner`, `search_path` fixo, EXECUTE só para o `sl_app`. O RLS continua valendo dentro dela (`FORCE`), e sem `app.tenant_id` ela recusa.
- **Privilégios do `sl_app`:** SELECT em `finance_balances` e `finance_movements`, nada mais.
- **Por tipo, a função:**
  - **saldo inicial:** o pedido está aprovado, e a conta não tem movimento (conferido sob a trava do saldo);
  - **pagamento, devolução e despesa em dinheiro:**
    - a sessão é do caixa da unidade do registro e está aberta, e o dia da sessão é hoje no fuso da unidade;
    - a forma é dinheiro;
  - **transferência:**
    - as duas contas estão ativas e são do mesmo CNPJ;
    - o envio vai da origem para a conta de trânsito do CNPJ;
    - a chegada vai do trânsito para o destino pelo valor recebido;
    - a diferença do trânsito vira `cash_difference`;
  - **diferença da sessão:**
    - abertura: a sessão está em revisão da abertura;
    - fechamento: a sessão está submetida ou aberta (fechamento forçado), com o contado preenchido;
    - o valor é o contado menos o saldo do caixa, calculado sob a trava; diferença zero não lança;
  - **estorno:** o original é de um tipo que admite estorno nesta etapa (o pagamento em dinheiro corrigido), e o estorno usa o valor oposto e a mesma conta.
- **Travas:** a sessão `FOR SHARE` (fechamento e revisão `FOR UPDATE` na API), depois os saldos das contas em ordem crescente de id `FOR UPDATE`.
- **Recusas:** saem com o código estável no início da mensagem e no `CONSTRAINT`, como no estoque. A API traduz para o `Problem`. Códigos:
  - `finance_post_not_found`;
  - `finance_post_state` (referência no estado errado ou já lançada);
  - `finance_insufficient_balance`;
  - `finance_entity_mismatch`;
  - `finance_session_closed`;
  - `finance_account_inactive`.

### 4. Totais do negócio por gatilho

- **Gatilhos `SECURITY DEFINER`** calculam a partir das linhas filhas, e o `sl_app` não tem UPDATE nessas colunas (privilégio por coluna):
  - na venda: `paid_total`, `refunded_total`, `refund_pending_total` e `payment_status`;
  - no título: `settled_amount` e a situação de baixa.
- **CHECKs:**
  - total = bruto − desconto;
  - pago − devolvido − pendente ≤ total;
  - baixado ≤ valor a baixar.
- **Gatilho de restrição deferido:** confere no commit que todo pagamento e toda devolução executada em dinheiro têm exatamente um movimento.

### 5. Dupla barreira e "fecha uma vez"

- **Razão** (`finance_movements`): só INSERT e SELECT para o `sl_app`, e um gatilho recusa UPDATE e DELETE também para o dono.
- **Registros que só fecham uma vez** (pagamento corrigido, devolução executada, transferência recebida, saldo inicial decidido, pedido da venda decidido): o gatilho aceita só as colunas do fechamento, e uma vez.
- **Venda e itens:** fora do rascunho, não se editam (gatilho). `cancelled_quantity` muda só por função.

### 6. Ordem global das travas

1. estoque (só no recebimento do M04, que cria títulos e nunca chama `finance_post`);
2. venda;
3. contrato (`FOR SHARE` na confirmação e na aprovação do desconto; `FOR NO KEY UPDATE` no encerramento e no cancelamento, que não travam venda);
4. número;
5. pedido da venda;
6. sessão de caixa;
7. títulos (crescente);
8. lote de baixa;
9. saldos das contas (crescente).

- As leituras de configuração (regra do adquirente, conta de recebimento, categoria) não travam.
- A baixa agrupada do adquirente nunca lê nem atualiza vendas: a baixa trava só as vendas da fatura, do crédito, da devolução e do PIX do balcão (revisão da 4b, D9/N14).
- _Revisão da 4b (15/11/2026, D9):_ a ordem acima é a da implementação (venda antes do contrato). Nenhum caminho trava contrato → venda nem título → venda sem a venda antes, então não há ciclo.

### 7. Conferência

- **`finance_ledger_divergences()`** (SECURITY INVOKER) devolve as divergências:
  - saldo × soma do razão;
  - pago e devolvido da venda × linhas;
  - movimento de dinheiro × pagamento e devolução;
  - pares de transferência;
  - unidade do movimento × conta;
  - sessão fechada: contado × razão;
  - direitos de dose × doses vendidas − canceladas;
  - recebível de cartão: bruto × parcelas e líquido × bruto − taxa.
- **Quando roda:** no fechamento de cada sessão (só a sessão), no job diário do estoque e nos testes, depois de cada caso financeiro.
- **Alerta:** a `finance.approve` e `admin.audit.read`, nunca ao operador.

## Consequências

- **A API nunca escreve saldo nem escolhe o valor do lançamento.** Para lançar valor errado, ela teria de gravar um pagamento errado, que está sob os gatilhos e os CHECKs da venda.
- **Cartão, PIX e transferência do balcão não movimentam conta na 4a.** Viram títulos a receber, baixados pelo Financeiro na 4b contra o extrato. O operador só toca o caixa, e o caixa só troca dinheiro com o cofre.
- **A 4b acrescenta** `settlement_in`/`settlement_out` (lote de baixa) e o depósito (transferência pelo trânsito), com as mesmas regras.
- **O estoque ganha** `UNIQUE (tenant_id, reverses_id)` em `stock_movements`, como defesa em profundidade.
- **Custo:** cada lançamento trava o saldo da conta. Um caixa tem uma sessão por vez, então a disputa real é só entre o operador e quem confere, que é o comportamento desejado.
