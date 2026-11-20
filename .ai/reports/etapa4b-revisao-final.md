# Etapa 4b (empresas, contratos e financeiro): revisão final

_20/11/2026. Um revisor independente, só de leitura, funcional e de ponta a ponta. Ele seguiu o roteiro "Testar a Etapa 4b sozinho" do README e conferiu as telas, a API e o banco. Achou 12 itens (F1–F12). O Claude conferiu cada um no código antes de corrigir._

A revisão de segurança e LGPD desta rodada foi interrompida para poupar a cota da semana. A segurança da 4b já tinha sido revisada em duas passadas:
- na API, em 15/11 (`etapa4b-revisao.md`, S1–S12);
- nas telas, na rodada 3 da T-0014 (`T-0014-review.md`).

## Resumo

| | Roteiro do README | Regras de dinheiro |
|---|---|---|
| ALTA | 2 (F1, F2) | 0 |
| MÉDIA | 3 (F3, F4, F5) | 2 (F6, F7) |
| BAIXA | 5 (F8–F12) | 0 |

**O que foi feito:**
- **API e banco:** F6 corrigido, com a migração `20261120000000_m06_teto_acumulado` e um teste novo em `test/commerce/settlements.e2e.test.ts` (14 de 14).
- **Roteiro do README:** F1 a F5 e F8 a F12 corrigidos.
- **Para o proprietário:** F7 (seção 3), aprovado em 20/11 e feito.

## 1. Corrigido pelo Claude

| # | Achado | Correção |
|---|---|---|
| F1 (ALTA) | No passo 7, o Administrador recebia a nota e ficava como quem lançou a conta a pagar dela. Ele não aprovava, e o Financeiro, que conferiu, também não. Ninguém aprovava a `1003/001` | O Gerente recebe a nota, e o Administrador aprova. O roteiro explica a regra |
| F2 (ALTA) | O passo 7 dependia do fornecedor e da apresentação da Etapa 3. A 4a começa com o banco zerado | Pré-requisito no passo 7.1: cadastrar os dois, como no passo 2 da Etapa 3 |
| F3 | O débito da maquininha é a pagar e não aparece em "A receber": o formulário da baixa o inclui sozinho. O ajuste negativo pede uma categoria de despesa | Passo 6 reescrito: filtro "Adquirente", o débito entra sozinho e a categoria é "Taxas de cartão" |
| F4 | O realizado não inclui o depósito (é transferência entre contas), e o período padrão vai só até hoje | Passo 10.1: período 4 meses à frente, o que entra no realizado e no previsto, e o trânsito em R$ 0,00 |
| F5 | Os alertas com prazo não aparecem com os dados do roteiro | Passo 10.2: o que aparece, o que não aparece e por quê |
| F6 | O teto da decisão 29 era conferido linha a linha. Uma autorização "até R$ 5,00" deixava passar R$ 5,00 em cada baixa parcial | A API e o gatilho do banco somam as linhas não estornadas do título com a nova |
| F8 | O Financeiro não lê vendas e não via "Paga", "Confirmado pelo banco" nem o saldo da venda | Os passos 4 e 5 mandam conferir na venda como Gerente ou Caixa |
| F9 | O Gerente não gere contratos e não via "Cancelar contrato" | O passo 3.3 passa para o Financeiro |
| F10 | A transferência só oferece destino no mesmo CNPJ, e o roteiro não tem conta em outro CNPJ | O passo 9.5 diz o que a tela faz |
| F11 | O Caixa não acessa o financeiro, então "quem recebeu não marca" não se via | O passo 5.3 indica como ver a regra: um PIX recebido pelo Administrador |
| F12 | Faltavam "Salvar rascunho" no 3.1 e a descrição obrigatória no 8.1 | Incluídos |

## 2. Pendências

- **Telas:** o aviso do teto no formulário da baixa (`ChargesLimit`) e o mock ainda calculam linha a linha (podem passar a usar `settlementTitleChargesCents`), e o aviso a pagar diz só "Juros e multa", sem o desconto do F7. A API recusa certo, mas o aviso pode não aparecer na segunda baixa parcial. Fica para a próxima tarefa de telas do Codex, junto com o aviso "Você alterou o valor" (T-0017).
- Continuam as pendências baixas de 17/11:
  - o estorno do ajuste do adquirente;
  - o cancelamento por origem no banco;
  - a decisão 33 (reparcelamento).

## 3. Para o proprietário

| # | Questão | Recomendação do Claude |
|---|---|---|
| F7 (aprovado em 20/11, "aprovo a recomendação"; feito nos contratos 0.6.5 e na migração `20261120010000_m06_desconto_a_pagar`) | **Desconto na conta a pagar.** Hoje o teto da decisão 29 conta só juros e multa na conta a pagar, e o desconto é livre. Uma pessoa sozinha baixa uma conta de R$ 100,00 com R$ 99,99 de desconto: sai R$ 0,01 e o título fica "Baixado". É o efeito do abatimento (decisão 31) sem a segunda pessoa | Contar o desconto na conta a pagar como na conta a receber: livre até 5 % do principal, acima disso só com a autorização de outra pessoa |

## 4. Conferido e correto (pelo revisor)

- **Passos 1 e 2:** papel Financeiro de rede com MFA, CNPJ alfanumérico válido, contato escondido do Gerente, contrato ativo só encerra ou cancela.
- **Passo 3:** 3 × R$ 120,00 = R$ 360,00, em duas parcelas de R$ 180,00 (30 dias e o mês seguinte), sem "Receber".
- **Passo 4:** baixa agrupada, estorno por outra pessoa, e a descrição sem a vacina.
- **Passo 5:** abertura com R$ 90,00; o "não recebido" cancela o título, anula o pagamento e devolve R$ 50,00 à venda.
- **Passos 8, 9.1 a 9.4 e 11:** prévia 3 × R$ 100,00, controle duplo, depósito sem diferença confirmado por quem registrou, teto, "Baixado em parte", abatimento e baixa sem estorno.
- **Dinheiro:** centavos inteiros e arredondamento meio para cima, também no banco. A redução da fatura começa pela última parcela. As decisões 28, 30 e 31 batem entre a API e o banco.
- **Rateio da fatura:** os centavos que sobram vão para a 1ª parcela, conforme a regra 2.4.9.
