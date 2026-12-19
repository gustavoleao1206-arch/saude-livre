# Etapa 5 do Lucro Real (Contábil): revisão independente

_19/12/2026. Um revisor independente leu o código de `626f5696..cf50b75e`, sem rodar testes nem usar o banco. Achou 11 itens. O Claude
conferiu cada um no código antes de corrigir e escreveu um teste para cada correção de comportamento. A regra está no ADR-0056._

O revisor não encontrou partida que não feche nem dado de uma rede aparecendo em outra.

## 1. Achados e correções

| # | Achado | Correção |
|---|---|---|
| 1 | A nota recebida que também entra no estoque contava duas vezes: como despesa, pela categoria, e como custo, pelo consumo | A conta dessa nota vai para Compras a conciliar, qualquer que seja a categoria |
| 2 | Mudar a competência de uma conta já fechada mudava o painel e não a DRE | A mudança é recusada, e a mensagem manda reabrir o mês |
| 3 | Adiar o vencimento da despesa fixa mudava o mês dela na DRE, e o job criava outra conta para o mesmo mês (defeito anterior à etapa) | Cada título guarda o mês que cobre; adiar não muda a competência nem duplica |
| 4 | A conta cancelada antes do fechamento deixava a despesa num mês e o estorno no outro | Cancelada antes de fechar, não aparece. Depois, vira estorno no primeiro mês aberto |
| 5 | A devolução ao fornecedor não tinha como zerar a conta dela: o reembolso virava receita | A categoria de receita pode apontar para "Devoluções a fornecedores a receber", e o desconto ou abatimento na conta marcada baixa a mesma conta |
| 6 | "Compras a conciliar" não casava a nota lançada antes da entrada no estoque | O recebimento também é achado pela chave da NF-e |
| 7 | O acerto entre empresas de raízes diferentes fica fora do resultado. Matriz e Filial não são afetadas | Registrado no ADR-0056 §10, para o contador. A rede hoje tem só Matriz e Filial |
| 8 | O fechamento podia gravar um fato que entrou entre a conferência e a gravação | As duas leem a mesma fotografia (REPEATABLE READ); no conflito, a tela pede para conferir de novo |
| 9 | Cancelar a conta depois de trocar o vínculo da categoria estornava na conta nova | O ajuste usa a conta, o centro de custo e a marca de dedutível já gravados |
| 10 | A data de início mudava sem a trava do fechamento | Usa a mesma trava |
| 11 | O descarte antigo com cinco arquivos sem tipo não aceitava o laudo nem a prova | O arquivo sem tipo não conta no limite |

## 2. Achado pelos testes das correções

- **Mudar a competência dava erro 500:** faltava a permissão de escrita da coluna nova para o usuário da aplicação no banco. Os testes de
  tela usam a API fictícia e não pegavam. Corrigido na migração e coberto por teste de integração.
- **A DRE às vezes levava mais de 7 s** no teste de volume (25 mil vendas, um ano aberto). Com uma estatística velha, o banco escolhia uma
  junção em laço, que chegou a 165 s numa das medições. A leitura do diário e o fechamento desligam essa junção só na própria transação.

## 3. Limites conhecidos

- Uma competência alterada enquanto outra pessoa fecha o mês pode ser gravada com o mês antigo. A janela é de segundos, e o painel mostraria
  a conta em outro mês que a DRE. Reabrir e fechar de novo corrige.
- O recebimento estornado com a conta já paga deixa saldo em Compras a conciliar, e o fechamento avisa.

## 4. Conferido e correto, pelo revisor

- **Partidas:** venda, devolução, cartão parcial, taxa, baixa parcial e estornada, transferência com falta, inventário e insumos fecham em
  zero. Os centavos do estoque acompanham o valor do estoque.
- **Segurança:** visões com as permissões de quem consulta, RLS forçada, rotas só de rede. Nenhum histórico automático traz nome de pessoa.
  O CSV neutraliza fórmula.
- **Perda de vacina:** só fica dedutível com o descarte valendo, os dois documentos e a conferência, e o banco também exige.
- **Migração:** aditiva, sem preenchimento pesado. A API antiga continua funcionando até a troca do contêiner.

O revisor não cobriu as telas nem o desempenho. As telas têm testes próprios e foram vistas no navegador; o desempenho tem o teste de volume.

## 5. Testes e ensaio

- **API:** 2.272 testes passaram e 37 foram pulados. **Telas:** 4.063 de 4.064 na bateria inteira; o que faltou estourou o tempo com a
  máquina carregada e passou três vezes sozinho. **Navegador, com a API fictícia:** 144 de 144.
- **Desempenho** (25 mil vendas, um ano aberto): DRE do mês em 0,7 s, do ano em 0,8 s, balancete em 0,8 s e conferência do fechamento em
  3,3 s.
- **Ensaio das migrações:** 23 conjuntos de dados gerados pela versão que estava no ar (`55079c93`) receberam as duas migrações. Caixa,
  bancos, estoque, insumos, cartões, PIX, contas a pagar e a receber, devoluções e adiantamentos bateram com os módulos de origem. Com 25
  mil vendas, as migrações levaram menos de 1 segundo.
