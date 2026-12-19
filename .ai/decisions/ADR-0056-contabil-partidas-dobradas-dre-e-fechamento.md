# ADR-0056 — Contábil: partidas dobradas a partir dos fatos, DRE e fechamento do mês

- **Situação:** aceita. O proprietário autorizou a construção da etapa 5 do Lucro Real em 19/12/2026 ("Pode começar"). No ar
  desde as 19h26 do mesmo dia (publicação 129), com as telas validadas pelo proprietário.
- **Muda:** o fechamento do mês adiado no Financeiro (G14) e a nota "SPED fora do escopo" do M13, que continua valendo só para a
  transmissão: o CRM prepara, o contador transmite.
- **Apoia-se em:** ADR-0011 (razão financeiro), ADR-0032 (exportação contábil), ADR-0045 (perdas e descarte), ADR-0052 (plano do Lucro
  Real), ADR-0053 (custo gravado), ADR-0054 (notas de entrada) e ADR-0055 (receita por dose aplicada).

## 1. O problema

Cada módulo já tem o próprio razão: dinheiro, estoque, insumos e receita. Falta juntar tudo em débito e crédito, por conta e por CNPJ,
para ter o resultado da Matriz, da Filial e da empresa, fechar o mês e entregar ao contador um arquivo que feche.

## 2. Como o diário funciona

1. **O mês aberto é calculado; o mês fechado é gravado.** A visão `accounting_facts` traduz cada fato dos outros módulos em linhas de
   débito e crédito. Enquanto o mês está aberto, a DRE e o diário leem essa visão na hora: não existe sincronização que possa atrasar
   ou falhar, e nenhum defeito contábil impede uma venda ou uma vacinação.
2. **O fechamento grava os lançamentos em definitivo** (`accounting_entries` e `accounting_lines`, só inclusão), com número sequencial
   por CNPJ.
3. **O que muda depois do fechamento entra no primeiro mês aberto.** O cálculo compara o que o fato deveria ter com o que já foi gravado
   nos meses fechados e lança só a diferença. Vale para a conta lançada com atraso, o título corrigido e a baixa com data antiga. Se o
   fato some, como na conta cancelada, a diferença entra como "Estorno".
4. **Trocar a conta de uma categoria não mexe em mês fechado.** O que já foi gravado fica na conta da época, e o ajuste ou o estorno
   posterior desse mesmo fato usa a mesma conta, o mesmo centro de custo e a mesma marca de dedutível.
5. **Reabrir** só o último mês fechado, com motivo. O fechamento reaberto fica no histórico e deixa de contar; o mês volta a ser
   calculado e, ao fechar de novo, ganha lançamentos novos.
6. **Data de início** (`accounting_settings.starts_on`): o primeiro dia de um mês, alterável até o primeiro fechamento. O que aconteceu
   antes entra resumido, no primeiro dia, contra "Saldos de implantação", sem receita nem despesa. O padrão é o mês em que a etapa foi
   instalada.
7. **Não há lançamento manual nesta etapa.** Ajustes que o CRM não conhece ficam com o contador.

## 3. Regras de lançamento

| Fato | Débito | Crédito |
|---|---|---|
| Pagamento no balcão | Caixa, Cartões a receber ou PIX e transferências a confirmar | Adiantamento de clientes, até a dose; Clientes, no que já foi aplicado |
| Taxa do cartão | Taxas de cartão | Cartões a receber |
| Dose aplicada ou serviço | Adiantamento de clientes ou Clientes | Receita (particular, pacote, empresa ou serviço) |
| Custo da dose aplicada | Vacinas aplicadas (CSP) | Estoque de vacinas |
| Devolução ao cliente | Adiantamento ou Clientes, quando nasce | Devoluções a pagar; depois, Caixa, Banco ou Cartões a receber |
| Nota de compra | Compras a conciliar | Fornecedores |
| Entrada no estoque | Estoque | Compras a conciliar |
| Conta a pagar | Conta da categoria | Fornecedores, Salários ou Tributos a recolher, pelo grupo da conta |
| Baixa | Fornecedores, juros e multa | Banco, desconto obtido |
| Devolução ao fornecedor | Devoluções a fornecedores a receber | Estoque |
| Crédito da devolução (desconto ou abatimento na conta marcada) | Fornecedores | Devoluções a fornecedores a receber |
| Conta a receber manual | Outras contas a receber | Conta da categoria |
| Transferência Matriz → Filial | Transferências entre unidades, na origem; Estoque, no destino | Estoque, na origem; Transferências entre unidades, no destino |
| Perda de vacina | Perdas sem laudo (indedutível) | Estoque |
| Inventário | Diferenças de inventário | Estoque (ou o contrário, na sobra) |

- **Transferência interna** usa conta de balanço e se anula na visão da empresa. Só sobra o que está em trânsito. A falta dada como
  perdida vira perda no CNPJ de origem.
- **Compras a conciliar** liga a nota à entrada. Saldo parado ali é compra sem entrada no estoque, ou entrada sem conta a pagar.
- **Estorno de recebimento** depois de doses já usadas: a diferença entre o valor da nota e o valor que saiu vira ajuste de custo. É a
  pendência do ADR-0053 §2.6.
- **Centavos:** o custo tem quatro casas. A entrada e a transferência arredondam pelo documento, e a saída absorve a sobra. A conta de
  estoque fica igual ao valor do estoque.
- **Nota recebida que também entrou no estoque:** a conta a pagar lançada pela nota vai para Compras a conciliar, qualquer que seja a
  categoria dela. O custo vem das doses. Sem isso, a mesma compra contaria como despesa e como custo.
- **Título "a conferir" não entra** na contabilidade até a conferência, e o fechamento cobra. **O cancelado também não entra**: cancelado
  antes do fechamento, nunca aparece na DRE; depois, vira estorno no primeiro mês aberto.
- **Competência:** a conta manual ganha o mês de competência (padrão: o da emissão). A despesa fixa usa o mês do vencimento, que já é o
  mês escrito nela, e o guarda: adiar o vencimento não muda o mês do resultado. O painel gerencial segue a mesma data, para não divergir
  da DRE.
- **Histórico sem pessoa:** nenhum lançamento traz nome de paciente ou de cliente pessoa física.

## 4. Plano de contas, centros de custo e vínculos

- O plano nasce preenchido para clínica de vacinas, com cinco grupos. Nome, código e a marca dedutível são editáveis. Contas usadas pelas
  regras automáticas não podem ser inativadas.
- **Centro de custo:** um por unidade, criado sozinho, mais os que o Financeiro criar (ex.: Marketing).
- **Vínculos:** cada categoria financeira e cada conta bancária apontam uma conta contábil e, se quiser, um centro de custo. A categoria
  sem vínculo cai em "Despesas a classificar" ou "Receitas a classificar", e o fechamento cobra. A tela sugere a conta pelo nome da
  categoria; quem aplica é a pessoa.

## 5. DRE

`Receita bruta → deduções → receita líquida → custo → lucro bruto → despesas → outras receitas → resultado financeiro → resultado antes do
IRPJ e da CSLL → IRPJ e CSLL → resultado`, com o total indedutível à parte.

- **Escopos:** um CNPJ, ou a empresa inteira (Matriz e filiais da mesma raiz). Filtro por centro de custo.
- **Receita no CNPJ que vendeu, custo no que aplicou** (ADR-0055 §2.6). Na visão da empresa a diferença some. *Para o contador.*
- **Tributos:** entram pelas guias lançadas no contas a pagar. A apuração automática e os créditos de CBS e IBS são da etapa 8, e a tela
  avisa.

## 6. Perda de vacina

Nasce **indedutível**. Passa a dedutível quando o descarte tem os dois documentos, o **laudo da autoridade sanitária** e a **prova da
inutilização** (RIR/2018, art. 303, II, "a"; SC SRRF06 6.015/2019), e uma pessoa do Contábil confere e confirma, com o número e a data do
laudo. O arquivo sozinho não muda o imposto. Cancelar o descarte ou desfazer a conferência devolve a perda para indedutível.

## 7. Fechamento do mês

Vale para a rede inteira, na ordem dos meses.

- **Impede:** mês não terminado; mês anterior aberto; título a conferir; despesa sem documento fiscal (ou sem a dispensa com motivo);
  lançamento em conta "a classificar"; sessão de caixa aberta; caixa e bancos diferentes do Financeiro.
- **Avisa:** vendas sem nota autorizada, doses aplicadas sem custo, compras a conciliar paradas, perdas sem laudo e depósito em trânsito.
  A pessoa fecha ciente, e a lista fica gravada no fechamento.
- **A conferência e a gravação leem a mesma fotografia dos dados** (REPEATABLE READ): o que entrar durante o fechamento fica para o mês
  seguinte, e nada é gravado sem ter sido conferido. Duas pessoas fechando juntas: uma fecha, a outra recebe "confira de novo".

## 8. Acessos

`accounting.read`, `accounting.manage` e `accounting.close`, só de rede e com MFA. Administrador e Financeiro têm as três, o Auditor só lê
e o Gerente não tem nenhuma. A exportação do diário usa `fiscal.export`, que já existe.

## 9. Exportação do diário

CSV e Excel com Data, Conta Débito, Conta Crédito, Valor, Histórico, CNPJ, Centro de Custo e Chave/Número da NF. O lançamento com várias
contas é aberto em pares de mesmo valor. Mês aberto sai marcado como provisório.

## 10. Para o contador conferir

1. O plano de contas e as marcas de dedutível (multas, brindes, diferença de inventário e de caixa).
2. A receita na unidade que vendeu e o custo na que aplicou, na visão por CNPJ.
3. A data de início e os saldos de implantação.
4. Retenções sofridas, hoje num valor só (etapa 8).
5. A devolução ao fornecedor: o dinheiro de volta entra por uma categoria de receita ligada a "Devoluções a fornecedores a receber"
   (Plano de contas, Vínculos); o crédito na própria conta, pelo desconto ou pelo abatimento. O CRM não cria essa categoria sozinho.
6. O acerto entre CNPJs de **raízes diferentes** (outra empresa do grupo) usa a mesma conta de balanço da transferência interna e não
   passa pelo resultado. Entre Matriz e Filial, que têm a mesma raiz, é o certo. Se um dia houver outra empresa na rede, rever.

## 11. Decisões da construção

1. **Competência no que já nasce pago:** a despesa paga e a receita recebida usam o mês da baixa, quando a pessoa não escolhe outro.
2. **Depois da baixa** só mudam a competência e o número do documento que faltava. É o que o fechamento cobra, e o valor, a categoria e o
   vencimento continuam travados. Documento já gravado não se troca. A competência da conta que já entrou num mês fechado também não
   muda, com ou sem baixa: o lançamento ficaria num mês e o painel noutro. Reabrir o mês libera.
3. **Folha e tributos** não pedem documento fiscal: o comprovante deles é o recibo ou a guia.
4. **A marca dedutível vale a do fechamento.** Ela fica gravada em cada linha do mês fechado; mudar a conta depois não mexe no que já
   foi entregue ao contador.
5. **Caixa e bancos** são conferidos pelo saldo total, sem corte de mês. O pagamento depois da meia-noite fica no dia do caixa no
   Financeiro e no dia do pagamento aqui, e um corte acusaria diferença onde não há.
6. **Categoria que muda de conta entre o fechamento e a baixa:** a baixa usa o passivo de hoje. Se a categoria passou de Fornecedores
   para Salários no meio, sobra um saldo em cada conta até o próximo ajuste do contador.
7. **Perda na transferência** (a falta dada como perdida) entra na DRE como perda sem laudo, e não na tela Perdas de vacina: ela não tem
   descarte nem frasco para conferir.
8. **Desempenho:** DRE, diário e balancete em até 2 s e a conferência do fechamento em até 4 s, com um ano inteiro aberto e 25 mil
   vendas. Mês fechado não é recalculado, então a rotina mensal fica bem abaixo disso. As visões cruzam a rede inteira de uma vez, e o
   planejador do banco, com uma estatística velha, escolhia uma junção em laço que levava minutos. As leituras do diário e o fechamento
   desligam essa junção (`enable_nestloop`) só na própria transação.
9. **Despesa fixa e o mês do modelo:** cada título guarda o mês que cobre (`finance_titles.recurring_month`). O job não cria outro título
   para o mesmo mês quando o vencimento é adiado, o que acontecia antes desta etapa.
10. **Descarte antigo:** os arquivos sem o tipo do documento não contam no limite de cinco, para o laudo e a prova ainda caberem.
