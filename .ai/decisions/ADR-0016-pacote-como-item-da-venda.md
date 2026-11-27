# ADR-0016 — Pacote de vacinação como item da venda, com o rateio gravado por dose

- **Status:** aceito (22/11/2026)
- **Contexto do pedido:** o proprietário disse "Comece a trabalhar o módulo Pacotes e CRM" (22/11) e aprovou P1 a P7 como recomendadas.
- **Documento:** `.ai/architecture/M09-pacotes.md`, seções 3 e 4.

## Decisão

### 1. O pacote é um item da venda, não uma venda à parte

- **O novo tipo de item `package`:** um pacote por beneficiário, quantidade 1.
- **Reaproveitado da venda (M05):** pagador, desconto com alçada, caixa, pagamento (inclusive cartão parcelado), recibo, cancelamento com devolução aprovado por outra pessoa e a NFS-e no pagamento (M13).
- **Composição fixa (P1):** o catálogo de pacotes é da rede. A composição é **versionada e só de inclusão**: editar cria a versão seguinte, e o item vendido guarda a versão. Um "pacote montado no balcão" é uma venda comum com desconto.
- **Preço:** o preço do pacote entra na tabela de preços que já existe (`sale_prices`, com `package_id`), com as mesmas regras de rede, unidade e vigência.

### 2. Na confirmação, cada dose vira um direito de dose com dois valores gravados

| Coluna | O que é | Para que serve |
|---|---|---|
| `list_price` | O preço avulso da vacina na unidade, no momento da confirmação | A devolução (P4) |
| `allocated_amount` | A parte do total do item que cabe à dose: rateio proporcional ao preço avulso, em centavos, pelo maior resto | O passivo das doses não aplicadas, o repasse entre unidades (Etapa 7) e a nota por dose, se o contador pedir (P10) |

- **Os dois valores ficam gravados.** Uma mudança de preço depois da venda não muda a conta do cliente.
- **Sem preço avulso de uma das vacinas, o pacote não é vendido** (`package.vaccine_without_price`).
- **No banco:** os rateios de um item somam o total dele, e o banco confere.
- **Itens avulsos:** os direitos de dose de vacina avulsa também recebem os dois valores, para que a conta e os relatórios sejam iguais.

### 3. A devolução vem de uma função pura, nos contratos

`packageRefund()` é a mesma na API e na tela (como `placeOnVaccinationCard`), e é testada por tabela de casos:

```
devolução agora = máx(0, máx(0, T − C) − já devolvido)
T = total pago no item; C = soma do list_price das doses aplicadas e das que continuam pendentes
```

| Regra | Como a fórmula a cumpre |
|---|---|
| **P4:** as doses aplicadas pelo avulso, sem multa e nunca acima do valor pago | O avulso entra em C, não há outra parcela e a devolução nunca passa de T |
| **P7:** sem dose aplicada, devolução integral | Cancelando todas, C = 0 e a devolução é T, a qualquer tempo (P3) |
| Cancelamento parcial | As doses que ficam passam a valer pelo avulso: o pacote "quebrado" perde o desconto |
| Nunca cobra diferença do cliente | O mínimo é zero |

A devolução sai pela forma do pagamento (P5: sem crédito do cliente).

### 4. A 1ª dose só com o pacote pago (P2)

- **A aplicação recusa** a dose de pacote quando a venda não está `paid` ou `partially_refunded` (`application.package_not_paid`).
- **O cartão parcelado conta como pago:** as parcelas são do adquirente.
- **Venda avulsa:** não muda; o M08 continua sem exigir o pagamento para a dose avulsa.

### 5. Troca de vacina pela mesma linha do cartão (P6)

- **O novo pedido de venda `package_swap`:** `sales.write` pede e outra pessoa com `sales.approve` aprova.
- **Regras:**
  - a dose está pendente;
  - a vacina nova é ativa e da mesma linha do cartão;
  - o `list_price` e o rateio da dose não mudam.
- **Outra linha:** cancela-se a dose pela regra da seção 3 e vende-se a vacina avulsa.

### 6. Sem validade (P3) e com o termo aceito (P9)

- **Validade:** o estado `expired` continua sem uso. Os alertas avisam a dose atrasada e o pacote parado.
- **O termo do pacote (`package_terms`):** é versionado, e o publicado é imutável. Vender exige um publicado, e o item guarda a versão aceita. A minuta é do Claude e precisa da aprovação do jurídico.

## Alternativas descartadas

- **Pacote como venda à parte, com caixa e pagamento próprios:** duplicaria o M05 inteiro.
- **Devolução proporcional ao rateio:** foi a alternativa recusada no P4. O rateio continua gravado para os outros usos.
- **Calcular a devolução na hora com o preço atual:** mudaria a conta do cliente com o reajuste. O valor fica preso à data da venda.
- **Validade com perda do valor:** tende a ser cláusula abusiva (CDC art. 51, IV); recusada no P3.
- **Crédito do cliente:** ficou para depois (P5).

## Consequências

- **Contratos** (eram 0.13.0; o M07a entrou antes e usou 0.13.0, em 23/11/2026):
  - **0.14.0 (C-18, 27/11/2026):** catálogo, versões e termo do pacote, `packageAllocationCents()` e `packageRefundCents()`;
  - **0.14.1 (C-19a, 27/11/2026):** o tipo de item `package` (venda e preços), os problemas da venda e da aplicação. Os preços do pacote saíram da C-18 para entrar junto com o tipo de item;
  - **0.14.2 (C-19b, 27/11/2026):** a troca `package_swap` (por `POST /sales/:id/package-swap`, rota própria para o pedido de cancelamento não mudar de forma), o cancelamento das doses escolhidas com `packageRefundCents()`, os avisos do rascunho, a previsão das doses e os alertas.
- **Ajuste da C-19a:** `list_price` e `allocated_amount` são gravados só nas doses de **pacote**. As doses avulsas continuam com o cancelamento proporcional do N12, que não precisa deles. O número da dose do pacote é por vacina, com a posição da vacina na composição (`package_item_position`).
- **Migração:**
  - as tabelas novas;
  - as colunas novas em `sale_prices`, `sale_items` e `dose_entitlements`;
  - a guarda do rateio;
  - o tipo novo de pedido.
- **A conferência diária do razão** ganha a conferência "rateio = total do item".
- **Marco ★:** os pacotes do SuaERPWeb entram com a origem `legacy` e o rateio calculado na importação.
- **Pendências:**
  - o jurídico valida o termo e as regras P3, P4 e P7;
  - o contador responde a P10 (nota do pacote no pagamento ou por dose aplicada).
