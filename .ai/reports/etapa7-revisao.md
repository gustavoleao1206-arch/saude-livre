# Etapa 7 do Lucro Real (Conciliação bancária e de cartões): revisão independente

_20/12/2026. Dois revisores independentes leram o código da etapa: um a API, o banco e o leitor do extrato; o outro as telas. Acharam 32
itens: nenhum crítico, 2 altos, 15 médios e 15 baixos. O Claude conferiu cada um no código antes de corrigir. A regra está no ADR-0059._

Os revisores conferiram que a soma bate ao centavo no banco de dados, que um lançamento não entra em duas conciliações e que uma rede não vê
o dado da outra.

## 1. Achados e correções: API, banco e leitor do extrato

| # | Gravidade | Achado | Correção |
|---|---|---|---|
| 1 | Média | O "-" que alguns bancos põem no número do documento derrubava a baixa com erro interno | Vira "sem número". Caracteres invisíveis também saem |
| 2 | Média | O estorno que a adquirente desconta do repasse não aparecia nas opções, e a despesa seria lançada em dobro | Os débitos em aberto aparecem ao lado das parcelas, para escolher. Repasse com mais de 100 parcelas aparece e explica como baixar em partes |
| 3 | Média | A baixa com ajuste da adquirente, estornada por inteiro, deixava sobra na conta (defeito anterior à etapa) | O ajuste volta com a última linha estornada, na conta e no Contábil |
| 4 | Média | O saldo inicial vale pelo dia da aprovação, e nada avisava | Aviso no pedido do saldo, na diferença e no lançamento do mesmo dia. ADR-0059 §13.2 |
| 5 | Média | CPF e telefone escritos de outras formas passavam sem máscara | Máscara ampliada (zeros à esquerda, espaços, e-mail cortado), também no número do lançamento |
| 6 | Média | Ignorar à mão um lançamento de antes do saldo inicial criava diferença falsa | O que é de até o dia do saldo inicial nunca entra na diferença |
| 7 | Baixa | O limite de 5.000 valia por extrato, e não por arquivo | Vale para o arquivo |
| 8 | Baixa | Período invertido dava erro interno | As datas são postas em ordem |
| 9 | Baixa | Um arquivo com janeiro e março marcava fevereiro como coberto, e dois extratos cruzados repetiam lançamentos | O arquivo com dias faltando é recusado, com a explicação. Os repetidos entram uma vez |
| 10 | Baixa | "1.500" era lido como R$ 1,50 | O valor ambíguo é recusado |
| 11 | Baixa | Tarifa estornada podia entrar com o sinal trocado | O sinal do banco vale, salvo quando o arquivo não usa sinal |
| 12 | Baixa | Histórico em `CDATA` virava "Sem histórico" | Lido |
| 13 | Baixa | A data do depósito podia ser alterada depois de gravada | O banco recusa |

## 2. Achados e correções: telas

| # | Gravidade | Achado | Correção |
|---|---|---|---|
| 1 | Alta | Ao acabar a última pendência, a tela trocava de conta sozinha | A conta aberta fica |
| 2 | Alta | Com dois PIX do mesmo valor, o primeiro já vinha marcado | Só a opção única vem marcada. Com dúvida, a tela avisa e não marca nada |
| 3 | Média | Baixa parcial sem aviso de que sobrava valor | "Ficam R$ X em aberto", com o botão para lançar a diferença como desconto |
| 4 | Média | A sugestão escondia a retenção na fonte | Mostra o que quita e o que fica retido |
| 5 | Média | O erro da justificativa do ajuste não aparecia no campo, e a categoria antiga ficava quando a diferença mudava de sinal | Aparece no campo, e a categoria é pedida de novo |
| 6 | Média | Conta desativada oferecia baixas que a API recusa | Só ligar, anular ou ignorar, com aviso |
| 7 | Média | Quem trabalha em duas unidades podia ficar sem unidade para a despesa nova | Vale a unidade da conta, ou as do CNPJ |
| 8 | Média | O aviso de lista cortada podia levar a lançar em dobro | Texto próprio em cada destino e busca por data e valor |
| 9 | Média | Filtros e foco se perdiam a cada conciliação | Continuam |
| 10 | Média | A prévia prometia mais do que entrava | Marca o extrato de outra conta, os lançamentos futuros e os de até o saldo inicial, e não deixa enviar o que a API recusaria |
| 11 | Média | "Taxa de fato" aparecia sem os ajustes para quem vê só a unidade | As duas colunas somem, com a explicação |
| 12 | Baixa | O nome da conta virava favorecido de qualquer lançamento | Só no que o próprio banco cobra ou paga |
| 13 | Baixa | O histórico do PIX, com nome de pessoa, virava descrição | Fica vazio, com o aviso de não escrever nome, CPF nem telefone |
| 14 | Baixa | Marcar outra conta apagava juros e desconto já digitados | Continuam |
| 15 | Baixa | Depois de uma recusa, a lista não era atualizada | Atualiza ao fechar |
| 16 | Baixa | O saldo escondia o sinal | Mostra |
| 17 | Baixa | "O banco mostrou tudo" era falso com dias sem extrato | "Nos dias com extrato, o banco mostrou tudo" |
| 18 | Baixa | Anterior ao saldo inicial e contas de donos diferentes só eram recusados no envio | Aviso antes |
| 19 | Baixa | Acessibilidade: par recusado, soma da seleção, caixas pequenas e erros dos filtros | Ligados aos campos, anunciados e com área de toque de 44 px |

## 3. Achado pelo teste de desempenho

- **As opções de um lançamento levavam 2,3 s** com a conta cheia. A consulta foi refeita e leva 0,18 s (meta: 0,5 s).

## 4. Limites conhecidos

- **Arquivo muito grande:** a tela espera 30 s e a API pode levar mais. Se aparecer erro depois de gravar, o reenvio é reconhecido e não
  duplica.
- **Transferência antiga:** o atalho a partir da conciliação abre a tela de Transferências, mas a lista é paginada e ela pode não aparecer de
  primeira.
- **Número do lançamento reiniciado no mesmo dia:** dois arquivos com mesmo número, data e valor e históricos diferentes contam como um só
  (ADR-0059 §2.1). O extrato do mês inteiro recupera o que faltou.
- **Hora do banco em outro fuso:** vale a data escrita no arquivo.
- **Nenhum extrato real foi usado.** Os testes usam arquivos sintéticos. O primeiro envio de cada banco deve ser conferido na prévia.

## 5. Testes e ensaio

Depois de todas as correções e já com a `develop` junto:

- **API:** 2.364 testes passaram, 39 foram pulados e nenhum falhou. **Contratos:** 644 de 644. **Telas:** 4.174 de 4.174.
- **Navegador, com a API fictícia:** 398 testes passaram, 43 foram pulados e 3 esgotaram o tempo com a máquina ocupada (cartão do CNPJ e
  correção da leitura de temperatura, que a etapa não mexe). Os dois arquivos, repetidos inteiros, passaram (101 de 101).
- **Desempenho** (conta com 12 mil baixas em um ano e mil lançamentos do banco à espera): todas as medições na meta, incluídos o
  envio de 5.000 lançamentos e 50 conciliações de uma vez (até 5 s).
- **Ensaio da migração:** cinco conjuntos de dados gerados pela versão anterior (`9f99d1cd`) receberam a migração. Lançamentos, saldos e
  transferências ficaram idênticos antes e depois, e a conferência do livro-razão deu o mesmo resultado.
