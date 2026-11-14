# Revisão da T-0013 (Claude): reedição do desconto, aviso da alçada e recontagem da abertura

**Parecer: aprovada na rodada 2 (14/11/2026).**

## Rodadas

| Rodada | O que houve |
|---|---|
| 1 | Os três ajustes dos contratos 0.5.2 (`form.tsx` e `review.tsx`) e 12 testes de tela. Conteúdo aprovado. |
| 2 (`T-0013-r2`) | Correção de uma corrida no detalhe da venda, achada pelo E2E do Claude e anterior à T-0013 (vem da T-0012); erros sem campo visível passam a aparecer. 12 testes de regressão. |

## Conferido pelo Claude

| Verificação | Rodada 1 | Rodada 2 |
|---|---|---|
| Escopo (`scope-guard --files`) | ✅ 4 arquivos | ✅ 13 arquivos (o escopo passou a incluir `e2e/commerce.spec.ts`) |
| Lint, tipos, prettier | ✅ | ✅ |
| Vitest | ✅ 1.294 de 1.294 | ✅ 1.305 de 1.306: a falha é `tests/stock/screens.test.tsx:495`, da T-0009, instável sob carga (dois `role="alert"`); passa sozinho em 3 de 3. O Claude o estabiliza no `develop`. |
| E2E com mocks e axe (fora do sandbox, porta 3212, build de produção) | ❌ `commerce.spec.ts:151` falhou 3 de 3 (também sem as mudanças da rodada 1) | ✅ 11 de 11 |

## O defeito da rodada 1

1. Depois de um recebimento, a tela recarrega a venda e mantém a antiga visível. O botão "Pedir cancelamento com devolução" seguia habilitado.
2. Aberto nesse intervalo, o formulário guardava um plano de devolução vazio. A lista de pagamentos aparecia depois, mas o envio mandava `refundPlan: [{ amount }]`, sem `paymentId` nem forma.
3. A recusa caía em campos sem lugar na tela: nada aparecia e nada era enviado.
4. O Claude confirmou registrando o envio do formulário no E2E.

Correção (rodada 2):
- botões de ação desligados durante a recarga;
- formulários com `key` na versão da venda;
- o plano tira o pagamento e a forma da lista atual;
- o resumo "Revise o formulário" lista os erros sem campo visível (`features/sales/form-errors.tsx`), sem editar o `SupplyForm` compartilhado.

## Leitura dirigida

- A reedição usa `SaleItem.discount` e `Sale.saleDiscount`, com o percentual em vírgula. A frase sobre o desconto consolidado saiu.
- O aviso da alçada usa `discountLimitPercent`, comparado em pontos-base: igual à alçada conta como dentro, e a cortesia tem aviso próprio.
- A recontagem mostra as duas contagens, quem recontou e a observação. A tela do operador não mudou.
- O resumo de erros limpa os erros antigos num `submit` de captura, removido ao desmontar. É local às telas de vendas e caixa.
- Dois comentários em inglês em `form-errors.tsx` foram traduzidos pelo Claude na aprovação.
