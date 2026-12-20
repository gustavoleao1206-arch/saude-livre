# ADR-0057 — Apuração mensal de CBS e IBS, retenções na fonte e base da EFD-Reinf

- **Situação:** aceita. O proprietário autorizou a construção da etapa 8 do Lucro Real em 19/12/2026 ("Etapa 8 e depois a 6"). Publicar
  ainda pede backup e um novo OK.
- **Conclui:** a apuração deixada para a etapa 8 pela ADR-0054 (§14), pela ADR-0055 (§3) e pela ADR-0056 (§5 e §10).
- **Apoia-se em:** ADR-0049 (alíquotas por vigência), ADR-0054 (créditos que só o Financeiro confirma), ADR-0055 (antecipação do pacote) e
  ADR-0056 (Contábil).

## 1. O que a lei diz (texto oficial lido em 19/12/2026)

| Assunto | Regra | Fonte |
|---|---|---|
| Quem apura | A empresa inteira: Matriz e filiais juntas, uma apuração por mês. O pagamento é centralizado na Matriz | LC 214/2025, arts. 42 a 44; Decreto 12.955/2026, arts. 42 a 44 |
| A conta | Débitos do mês, menos os créditos apropriados no mês e o saldo a recuperar dos meses anteriores | LC 214, art. 45; Decreto, art. 44 |
| CBS e IBS | Duas contas separadas: crédito de uma não paga a outra | LC 214, art. 47, § 1º, I |
| Vencimento normal | Último dia útil do mês seguinte | Decreto, art. 45 |
| Apuração da Receita | Pronta até o dia 15 do mês seguinte. Ajustes até o último dia útil. Quem não responde aceita o valor | Decreto, art. 46 |
| 2026 | Ano de teste, com o recolhimento dispensado a quem cumpre as obrigações acessórias | LC 214, art. 348, § 1º |
| Janeiro a outubro de 2027 | Vencimentos mais longos, com pagamento de uma estimativa | Ato Conjunto RFB/CGIBS 15, de 14/12/2026 |

**Vencimentos do Ato Conjunto 15:**

| Mês apurado | CBS | IBS | Estimativa |
|---|---|---|---|
| Janeiro a março de 2027 | Último dia útil do 2º mês seguinte | Último dia útil de abril de 2027 | Só CBS |
| Abril e maio de 2027 | Último dia útil do 2º mês seguinte | Igual | CBS e IBS |
| Junho a outubro de 2027 | Dia 15 do 2º mês seguinte | Igual | CBS e IBS |
| De novembro de 2027 em diante | Último dia útil do mês seguinte | Igual | Não há |

A estimativa vence no último dia útil do mês seguinte ao apurado. Quem paga o saldo inteiro até essa data fica dispensado dela (art. 4º,
§ 8º). Se a data não for dia útil, vale o dia útil anterior (art. 6º).

**Retenções:** a retenção de PIS e Cofins acaba nos pagamentos feitos a partir de 01/01/2027. Entre empresas sobra a CSLL de 1%, sobre os
serviços listados na lei; órgão federal retém só o imposto de renda e a CSLL (LC 214, arts. 502, 509, 542 e 544, que alteram a Lei
10.833/2003, arts. 30 e 31, e a Lei 9.430/1996, art. 64).

## 2. Apuração

1. **Uma apuração por empresa (raiz do CNPJ) e mês, a partir de janeiro de 2027.** Os meses de 2026 aparecem só para consulta, marcados
   como ano de teste, e não se fecham.
2. **Débitos:** a mesma conta da tela de antecipação (ADR-0055 §3), somada nos CNPJs da empresa. Uma função só, para as duas telas não
   divergirem.
3. **Créditos:** os que o Financeiro confirmou **para aquele mês**, menos os estornos daquele mês. O lançamento do crédito ganha o **mês da
   apuração**, porque o crédito de janeiro costuma ser conferido em fevereiro. Sem escolha, vale o mês da nota ou o primeiro mês aberto, o
   que vier depois. Mês fechado não recebe crédito nem estorno: o banco recusa. **O crédito de nota de 2026 fica em 2026**, o ano de teste:
   não vira saldo de janeiro de 2027.
4. **Ajustes:** valor a mais ou a menos, por imposto, com motivo. Servem ao que o CRM não conhece (acréscimo sobre crédito estornado,
   diferença aceita na Receita). Sai da conta por anulação, também com motivo.
5. **Resultado:** `saldo anterior a recuperar + débitos + ajustes − créditos`. Positivo é saldo a pagar; negativo passa para o mês
   seguinte.
6. **O CRM não inventa alíquota.** Valor sem regra cadastrada no dia impede o fechamento. *Para o proprietário:* a alíquota de 2027
   precisa ser cadastrada em Configuração fiscal antes da primeira venda do ano.
7. **Fechar congela** débitos, créditos, ajustes, saldos e vencimentos, por imposto e por CNPJ. Vai na ordem dos meses, com os avisos aceitos
   pela pessoa e gravados. O servidor recusa se o saldo mudou desde que a pessoa abriu a tela.
8. **Reabrir** só o último mês fechado, com motivo. O histórico fica.
9. **Mês fechado que mudou depois** (dose lançada com data antiga, regra trocada) não é corrigido sozinho no mês seguinte: a lei manda
   retificar o próprio mês. A tela mostra a diferença, e a pessoa decide reabrir.
10. **Valores da Receita:** a pessoa digita os débitos, os créditos e o saldo da apuração assistida, e a tela mostra a diferença. O CRM não
    consulta a Receita: não há integração homologada.

## 3. O que o fechamento gera

11. **Conta a pagar, uma por imposto** com saldo, na unidade da Matriz (o menor CNPJ da empresa com unidade ativa): CBS para a Receita Federal, IBS para o Comitê Gestor. Nasce "em
    aberto" e pede a aprovação de outra pessoa, como toda conta. O vencimento é o da estimativa, quando existe e ainda não passou: pagar tudo
    até lá dispensa a estimativa. Passada essa data, vale o vencimento do saldo. O título não tem guia: a pessoa emite no portal e cola o
    código. O número da guia pode ser informado depois do pagamento, uma vez, como nas outras contas (ADR-0056).
12. **Reabrir cancela** a conta que ainda não foi paga. Conta paga fica: ao fechar de novo, sai só a diferença. Se o novo saldo for menor que
    o pago, a tela avisa do pagamento a maior. Conta paga em parte impede reabrir e fechar de novo. **Fechar também cancela** a conta sem baixa
    de um fechamento reaberto: se a baixa dela foi estornada, ela voltaria a ficar em aberto ao lado da nova, e o imposto seria pago duas
    vezes.
13. **Contábil:** o mês fechado vira lançamento no último dia dele.

| CNPJ | Débito | Crédito |
|---|---|---|
| Cada um | CBS e IBS sobre serviços (débitos do CNPJ) | CBS e IBS recuperados nas compras (créditos do CNPJ) |
| Matriz | CBS e IBS a recuperar, quando o saldo cresce | Tributos a recolher (saldo a pagar) |

    A diferença entre Filial e Matriz passa por "Transferências entre unidades", como no estoque. O pagamento da conta baixa "Tributos a
    recolher": o título não vira despesa de novo.
    A categoria "CBS e IBS da apuração" não se escolhe numa conta, despesa fixa, despesa do caixa ou ajuste lançado à mão: o imposto seria
    deduzido duas vezes. O **painel gerencial** soma a conta da apuração nas despesas do mês apurado.
14. **O fechamento contábil avisa** quando a apuração do mês ainda não foi fechada, porque a DRE sairia sem o imposto.

## 4. Retenções que o cliente faz

15. **Contrato com empresa:** esfera do contratante (empresa privada, órgão federal, estadual ou municipal), se a vacinação é na sede do
    cliente, e os percentuais de IRRF, CSLL, PIS, Cofins e ISS. O padrão é sem retenção. Percentual maior que zero exige motivo. Vale em
    rascunho e em contrato ativo. Cada mudança é uma linha nova: o histórico é a auditoria.
16. **Avisos, sem decidir pela pessoa:** órgão federal sem percentual; vacinação na sede do cliente, que a SC Cosit 224/2026 não cobre;
    PIS e Cofins sem efeito a partir de 2027.
17. **Baixa a receber:** a retenção passa a ser separada por tributo. A tela sugere pelos percentuais do contrato, e a pessoa ajusta ao que o
    cliente fez. O teto de 5% sem autorização continua (decisão 29).
18. As baixas antigas, com um valor só, aparecem como "sem separação".

## 5. Retenções que a CCA faz

19. **A EFD-Reinf é de quem paga.** Para haver base, a conta a pagar ganha as **retenções previstas** por tributo (IRRF, CSLL, PIS, Cofins, ISS
    e INSS), informadas antes da aprovação. Quem aprova vê o bruto, as retenções e o líquido.
20. **Na baixa a pagar**, a retenção não passa do previsto e aprovado, por tributo. Por isso ela não conta no teto da decisão 29. O dinheiro
    sai pelo líquido, e o retido fica em "Retenções na fonte a recolher".
21. **Nota de serviço recebida:** a conta passa a nascer pelo bruto, com as retenções que a nota traz (INSS, IRRF, CSLL, PIS, Cofins e ISS). Antes
    nascia pelo líquido, e a parte retida sumia da despesa. O bruto é o líquido mais o retido. O campo `vRetCSLL` da NFS-e pode trazer CSLL,
    PIS e Cofins juntos: o código `tpRetPisCofins` diz quais, e a divisão segue as alíquotas da lei. Quando as partes não fecham com o
    líquido da nota, a conta nasce pelo líquido, como antes, e a pessoa confere.
22. **A guia das retenções** é lançada como conta a pagar na categoria "Tributos retidos", que passa a apontar para "Retenções na fonte a
    recolher", e não mais para despesa. Ela também sai das despesas do painel: a conta do fornecedor já entrou pelo bruto. A conta de
    serviço que nasce de uma nota recebida, que o painel deixava de fora, passa a entrar depois de conferida, como na DRE.

## 6. Tela Retenções e base da EFD-Reinf

23. `/fiscal/retencoes`: o mês em duas listas, **de clientes** (a compensar) e **de fornecedores** (a recolher), por tributo, com o evento da
    EFD-Reinf (R-4020 para IRRF, CSLL, PIS e Cofins; R-2010 para INSS) e o vencimento dos tributos federais. ISS é do município, sem data.
24. **Exportação** em CSV e Excel com CNPJ pagador, CNPJ do fornecedor, nota, emissão, pagamento, bruto e cada retenção. **O CRM prepara, o
    contador transmite.** A natureza do rendimento fica para o contador: a tabela não está no CRM.

## 7. Vacina e aplicação separadas

25. Fica **só a comparação**, por empresa e mês: com o valor da aplicação por dose, quanto seria a CBS e o IBS se a vacina saísse à parte, com
    alíquota zero. **Não há botão para ligar.** Faltam duas coisas: o CRM não emite NF-e de mercadoria, e a vacina vendida à parte deixa de
    ser insumo de serviço e pode entrar no ICMS até 2032. *Para o contador.*

## 8. Acessos

`fiscal.assessment.read` e `fiscal.assessment.manage`, só de rede e com MFA. Administrador e Financeiro têm as duas, o Auditor só a leitura,
o Gerente nenhuma: a apuração mistura os CNPJs. A tela Retenções usa `fiscal.read`, por unidade, e a exportação, `fiscal.export`.

## 9. Para o contador conferir

1. Crédito de CBS e IBS numa conta redutora de despesa, e não no custo de cada compra.
2. Antecipação paga em 2026 e dose aplicada em 2027: o CRM abate pela alíquota de 2026, que foi dispensada.
3. Feriados do Estado e do Município no último dia útil: o CRM conhece os nacionais e os dias sem banco. O vencimento da conta é editável.
4. Percentuais de retenção de cada contrato e de cada fornecedor.
5. Retenção de INSS pela data da nota, e não do pagamento.
6. Redução da CBS e do IBS nas vendas a órgão público (LC 214, arts. 472 e 473): o CRM não aplica.
7. Pagamento dividido (*split payment*): ainda sem tratamento.
8. Crédito destacado em nota de 2026: fica no ano de teste e não passa para janeiro de 2027.
9. Conta de nota de serviço que nasceu pelo líquido antes desta versão: a parte retida não está na despesa, e a guia dela precisa de
   conferência.
