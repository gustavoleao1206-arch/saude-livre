# ADR-0059 — Conciliação bancária e de cartões

- **Situação:** aceita para construção. O proprietário autorizou a etapa 7 do Lucro Real em 20/12/2026 ("Pode começar"). No ar
  desde 20/12/2026 às 15h58 (publicação 132, `producao` a5aebd15), com o backup e o OK dele.
- **Apoia-se em:** ADR-0052 (menu e plano do Lucro Real), ADR-0055 (dinheiro antes da dose), ADR-0056 (diário e fechamento) e
  `.ai/architecture/M05-M06-vendas-financeiro.md` (livro-razão do dinheiro).

## 1. O problema

O CRM sabe o que deveria ter entrado e saído do banco: PIX e transferências do balcão, parcelas de cartão, contas pagas, depósitos do cofre.
O banco sabe o que de fato aconteceu. Hoje ninguém compara os dois. Uma tarifa, um PIX que não chegou ou um cartão pago a menor só aparecem
quando alguém confere à mão, e a DRE e o saldo ficam errados até lá.

## 2. De onde vem o extrato

1. **Arquivo OFX**, baixado no site do banco e enviado na tela. É o formato que todos os bancos exportam de graça.
2. Não há conexão direta com o banco. Ela depende de contratar um serviço pago e de autorização própria do proprietário.
3. O leitor é do próprio CRM, sem biblioteca nova. Aceita OFX 1 (SGML) e OFX 2 (XML), em UTF-8 ou Windows-1252, até 2 MB e 5.000
   lançamentos. Não lê entidades externas. O extrato de cartão de crédito é recusado: aqui entra só conta bancária.
4. O arquivo **não é guardado**. Ficam os lançamentos e a impressão digital (SHA-256), que impede o mesmo arquivo de entrar duas vezes.
5. O banco e a conta do arquivo são comparados com os da conta cadastrada. Se não batem, o envio é recusado. A prévia já mostra isso antes
   do envio.
6. O lançamento com data futura no arquivo (débito agendado) não entra: ele volta no extrato do dia em que acontecer. O período do extrato
   termina, no máximo, hoje. Quando o arquivo traz mais de um extrato da mesma conta, eles são juntados; se faltarem dias entre eles, o
   envio é recusado, para esses dias não passarem por cobertos.
7. No histórico, no número do documento e no número do lançamento, CPF, e-mail e telefone são mascarados antes de gravar, inclusive o CPF sem
   pontuação ou com zeros à esquerda. O histórico nunca vai para log, auditoria ou URL.
8. O valor ambíguo ("1.500", que pode ser mil e quinhentos ou um e cinquenta) é recusado. Ninguém adivinha dinheiro.

### 2.1 O mesmo lançamento em dois arquivos

Extratos se repetem: a pessoa baixa o mês até o dia 10 e depois o mês inteiro. Muitos bancos reiniciam o número do lançamento (FITID) a cada
arquivo. A regra, nesta ordem:

1. mesmo número, data e valor: é o mesmo lançamento;
2. mesma data, valor e histórico: conta quantos já existem e só inclui os que passam dessa quantidade;
3. o resto é novo.

Dois PIX iguais no mesmo dia entram os dois. O mês reenviado não duplica nada.

## 3. O que é conciliar

**Conciliar é dizer que um lançamento do banco e um do CRM são o mesmo dinheiro.** Não muda valor nem saldo: só liga os dois.

Um lançamento do banco fica **a conciliar** até ter um destes destinos:

| Destino | Quando | O que acontece no CRM |
|---|---|---|
| Já está no CRM | a baixa, a transferência ou o depósito já foi lançado | só liga |
| Baixar contas | o PIX do balcão, a conta a pagar aprovada, o repasse do cartão | registra a baixa com a data do banco e liga |
| Confirmar depósito | o dinheiro do cofre chegou | confirma o depósito com a data do banco e liga |
| Transferência entre contas próprias | saiu de uma conta e entrou em outra do mesmo CNPJ | registra a transferência com a data do banco e liga |
| Lançamento novo | tarifa, IOF, rendimento | cria a despesa paga ou a receita recebida e liga |
| Estornado pelo banco | um crédito e um débito que se anulam | liga os dois entre si |
| Ignorar | duplicado, aplicação automática, outro motivo | fica fora, com o motivo |

1. A soma dos lançamentos do banco precisa ser **igual ao centavo** à soma dos do CRM. O banco de dados confere, não só a tela.
2. Um para muitos e muitos para um valem. Cada lançamento participa de uma conciliação por vez.
3. Todas as regras que já existem continuam: a conta a pagar precisa da aprovação de outra pessoa, a despesa já paga vai para a conferência
   posterior, e a diferença do cartão vai para o ajuste da adquirente, com a explicação acima de R$ 1,00.
4. **Desfazer** pede o motivo e devolve os lançamentos para "a conciliar". A baixa ou a transferência continua lançada. Para estorná-la, usa-se
   o estorno de sempre, com outra pessoa.
5. O lançamento conciliado **não pode ser estornado** sem antes desfazer a conciliação. Sem isso, o banco diria uma coisa e o CRM outra.
6. A baixa estornada por inteiro soma zero e sai da lista. A estornada em parte vale pelo que sobrou. O ajuste da adquirente volta junto com
   a última linha estornada, no banco e no Contábil. Até esta etapa ele ficava, e a conta terminava com a sobra.
7. O que o extrato traz até o dia do saldo inicial da conta entra já ignorado ("anterior ao saldo inicial"): esse dinheiro está no saldo. Ele
   pode ser ligado ou ignorado, mas não vira baixa, transferência nem lançamento novo com data anterior ao saldo inicial. Na conta desativada
   vale o mesmo: só se liga, se anula ou se ignora.
8. Um envio concilia até 50 lançamentos, **tudo ou nada**. A repetição com a mesma chave devolve a mesma resposta.

## 4. Sugestões

O CRM procura pares e mostra uma lista para a pessoa conferir e confirmar. **Nada é conciliado sozinho.** Só entra na lista o par sem dúvida:

1. lançamento do CRM na mesma conta, com o mesmo valor e até 5 dias de diferença;
2. depósito a caminho com o mesmo valor, registrado até 10 dias antes;
3. repasse do cartão: a soma das parcelas da mesma adquirente e do mesmo vencimento (até 100), com o crédito até 5 dias depois;
4. PIX ou transferência do balcão com o mesmo valor, até 3 dias depois;
5. conta aprovada com o mesmo valor e vencimento até 5 dias antes ou depois.

Quando dois ou mais lançamentos servem, o par só é sugerido se a quantidade do mesmo valor e do mesmo dia for igual dos dois lados. Nos outros
casos a pessoa escolhe, e a tela não marca nada quando há mais de uma opção com o valor do banco.

O débito da adquirente (estorno ou contestação) não tem vencimento: ela desconta de um repasse qualquer. Por isso ele não entra na sugestão.
Na tela, aparece ao lado das parcelas da mesma adquirente e só vem marcado quando fecha a conta sozinho. O repasse com mais de 100 parcelas
passa do limite de uma baixa: é baixado em partes, em Contas a receber, e aqui só se liga.

## 5. Saldo

Com o saldo informado no arquivo, a tela compara o banco e o CRM naquele dia e **explica a diferença**:

- lançamentos do banco a conciliar;
- lançamentos ignorados;
- lançamentos do CRM que ainda não apareceram no banco;
- lançamentos conciliados com datas em lados diferentes do dia;
- o que sobra sem explicação (saldo inicial errado ou um período sem extrato).

O saldo do arquivo só vale quando a data dele está dentro do período do extrato: alguns bancos mandam o saldo de hoje no extrato do mês
passado. Os dias sem extrato aparecem como aviso.

## 6. Data da transferência e do depósito

Hoje a transferência e a confirmação do depósito ficam com a data em que alguém as registrou. Conciliando depois, o CRM ficaria com outra data.
Elas passam a aceitar a data em que o dinheiro andou, nunca futura, nem anterior ao saldo inicial das contas ou ao envio do depósito. Sem a data, vale hoje.

## 7. Cartões

Por mês e adquirente, duas visões:

- **A receber**, pelo vencimento: valor bruto, taxa contratada, líquido esperado, recebido, abatido, vencido e a vencer.
- **Recebido**, pela data da baixa: bruto, taxa contratada, ajustes, débitos da adquirente, o que entrou, e a comparação entre a taxa contratada e
  a efetiva.

O arquivo de vendas da adquirente (Cielo, Rede, Stone) não é lido nesta etapa: cada uma tem o seu formato.

## 8. Documentos que faltam

Despesas do mês sem documento fiscal, com a mesma regra do fechamento (ADR-0056): sem nota de entrada, sem nota recebida e sem número. Folha
e impostos ficam de fora, assim como o que já teve a falta justificada no Contábil. A pessoa abre a conta e informa o documento.

## 9. Fechamento do mês

Dois avisos, que não impedem o fechamento: lançamentos do banco a conciliar e conta bancária sem o extrato do mês inteiro.

## 10. Acessos

- Nenhuma permissão nova. Ver pede `finance.read`; conciliar, enviar e desfazer, `finance.write`.
- A conta bancária sem unidade é da rede. A da unidade segue o acesso da unidade. O saldo do banco só aparece para quem lê a rede.
- Quem vê a conta da unidade na conciliação vê todos os lançamentos dela: o extrato do banco já mostra todos.
- Escolher o par e ver as sugestões pede `finance.write`, porque mostram contas a pagar e a receber.
- O Gerente vê cartões e documentos da própria unidade, sem os ajustes do repasse, que são da conta inteira.
- Registro: quem enviou, quem conciliou e quem desfez, com o motivo. O histórico do banco e a observação não entram na auditoria. A conciliação desfeita continua no histórico.

## 11. Banco de dados

- `bank_statement_imports` e `bank_statement_lines` só recebem inclusão. Saem na exportação da rede e na eliminação dela.
- `bank_reconciliations` e `bank_reconciliation_items` são gravadas só pelas funções `bank_reconcile` e `bank_reconcile_undo`, que travam a conta
  na mesma ordem do livro-razão (`bank_lock_accounts`), conferem a conta, a soma e se o lançamento está livre. A API só tem leitura.
- Um gatilho em `finance_movements` recusa o estorno de lançamento conciliado.
- A rede em encerramento não concilia nem lança: `finance_post` e as funções da conciliação só atendem a rede em operação (ADR-0034).

## 12. Fora desta etapa

Conexão direta com o banco (Open Finance), arquivos CNAB, CSV e PDF, arquivo de vendas da adquirente, extrato de cartão de crédito da
empresa, regras automáticas por histórico ("toda TARIFA vira despesa") e cobrança de contestação junto à adquirente.

## 13. Para o proprietário e o contador conferirem

1. A aplicação automática do banco entra como "ignorada". Se a empresa usar aplicação com valor relevante, convém cadastrar uma conta de
   investimento e transferir.
2. O dia do saldo inicial das contas bancárias: é dele que a comparação parte. Ele é o dia em que a segunda pessoa **aprova** o saldo, e não o
   do pedido. Portanto, o valor informado deve ser o saldo do banco no fim do dia da aprovação. Tudo o que o extrato mostra até esse dia entra
   como já incluído no saldo.
