# ADR-0054 — Notas de entrada em XML e transferência Matriz → Filial com NF-e

- **Data:** 18/12/2026
- **Situação:** aceito
- **Contexto:** Lucro Real, etapa 3 (ADR-0052). O proprietário validou a etapa 2 e autorizou a construção da etapa 3 em
  18/12/2026.
- **Contratos:** 0.68.0 (parte 3.1), 0.69.0 (catálogo fiscal), 0.70.0 (insumos), 0.71.0 (transferência de insumo), 0.72.0 (nota
  recebida vira conta) e 0.73.0 (créditos de CBS e IBS)

## 1. A etapa 3 sai em três partes

Cada parte é construída e testada sozinha. As três foram publicadas juntas em 19/12/2026 (publicação 126).

| Parte | O que entrega |
|---|---|
| **3.1** | XML da NF-e guardado cifrado, impostos por item e transferência Matriz → Filial com a nota conferida |
| **3.2** | Catálogo fiscal (NCM, CEST, classificação, dados do fornecedor) e insumos no estoque |
| **3.3** | Crédito sugerido por vigência e nota recebida que vira conta a pagar a conferir |

As seções 2 a 8 decidem a 3.1, as seções 9 a 12, a 3.2, e as seções 13 e 14, a 3.3.

## 2. O XML passa a ser lido no servidor

- A tela continua lendo o XML no navegador para preencher o formulário. Ao escolher o arquivo, ela também o envia à API, que
  lê de novo e guarda. **O que vale para imposto e para conferência é a leitura da API.**
- `POST /fiscal/nfe-documents?unitId=` recebe o arquivo (até 2 MB). Quem recebe mercadoria, envia transferência ou cuida das
  notas pode enviar.
- O arquivo fica cifrado (AES-256-GCM, preso à rede, ao CNPJ e à linha), como o XML do Ambiente Nacional (ADR-0050). Os campos
  fiscais ficam em colunas: o cabeçalho em `nfe_documents` e cada item em `nfe_document_items`.
- As duas tabelas **só recebem inclusão**. Enviar o mesmo arquivo de novo não duplica. O mesmo XML salvo por outro programa,
  com espaços diferentes e o mesmo conteúdo fiscal, também conta como a mesma nota. Outro conteúdo com a mesma chave é
  recusado.
- A API recusa: arquivo que não é NF-e modelo 55, chave com dígito errado, chave que não bate com emitente, número e série,
  nota sem CNPJ da rede no destinatário, nota de homologação e nota sem o protocolo de autorização.
- **Impostos por item:** ICMS, ICMS-ST, IPI, PIS, COFINS, IBS e CBS, com situação tributária, base, alíquota e valor, além do
  código de classificação tributária. Campo ausente na nota fica vazio, nunca zero.
- **Não verificado:** a assinatura digital e a situação atual da nota na SEFAZ. O sistema confere o protocolo que vem no
  arquivo, não consulta a SEFAZ.

## 3. Tela Notas de entrada (XML)

- `/fiscal/entradas`, no grupo Fiscal, com `fiscal.read`. O Gerente vê as notas do CNPJ da unidade dele.
- Cada nota é de **compra** ou de **transferência**. A situação é calculada, não gravada: compra com ou sem recebimento no
  estoque; transferência com ou sem envio.
- Aba **Pendências:** recebimentos sem XML e notas de transferência a ajustar.
- O recebimento sem XML continua aceito (chave digitada, PDF ou foto). Documento fiscal obrigatório só no fechamento do mês
  (ADR-0052).

## 4. Transferência entre estabelecimentos da mesma empresa

"Mesma empresa" é a mesma raiz de CNPJ (oito primeiras posições). Vale nos dois sentidos.

- **Sem a nota, não sai.** O XML é obrigatório, e não só a chave. A API confere: emitente é a origem, destinatário é o
  destino, CFOP de transferência, e cada lote com a mesma quantidade de doses do envio.
- **CFOP aceitos:** 5.152 ou 5.409 no mesmo estado; 6.152 ou 6.409 entre estados. O final 409 é o da mercadoria com
  substituição tributária. O plano citava só o 5.152; a escolha entre os dois é de quem emite.
- **Quantidade:** caixa e frasco viram doses pelo cadastro da apresentação. Unidade desconhecida ("UN") passa quando bate como
  dose, frasco ou caixa. A nota sem lote é conferida pelo GTIN; sem lote e sem GTIN, é recusada.
- **Sem cobrança entre Matriz e Filial.** A chave de rede do ADR-0030 deixa de ser exigida e nenhuma linha de acerto é lançada,
  nem na transferência nem na dose aplicada. Entre empresas diferentes, nada muda.
- **Dose vendida num CNPJ e aplicada em outro** continua dependendo da chave de rede, inclusive entre Matriz e Filial. Qual
  CNPJ emite a NFS-e é assunto da etapa 4.
- **Conferência cega:** enquanto a transferência viaja, quem vai contar não vê itens, valores nem o XML da nota. A nota
  guardada antes do envio aparece para quem tem `fiscal.read` no destino; ela fica cega quando o envio sai.
- **Custo:** já resolvido na etapa 2. A Filial recebe pelo custo que saiu da Matriz.

## 5. Nota que precisa de ajuste

Cancelar o envio, devolver à origem ou perder doses no caminho deixa a nota diferente do que aconteceu. O sistema abre uma
**pendência fiscal** na transferência, com a quantidade de doses.

- Quem tem `fiscal.write` na origem ou no destino encerra, dizendo como a nota foi ajustada: cancelada, nota de retorno, nota de
  baixa por perda ou outro ajuste. A chave da nota nova é pedida no retorno e na baixa.
- Usar a mesma nota em outro envio, depois de um cancelamento, encerra a pendência sozinha. A nota já ajustada (cancelada,
  devolvida ou baixada) não serve para outro envio.
- "Encontrada no destino" não abre pendência: a nota continua certa.

## 6. Compra lançada na Filial

- Quando a empresa tem Matriz ativa na rede, o recebimento de compra na Filial mostra um aviso e exige o motivo.
- Nota emitida por um CNPJ da própria rede não entra como compra: a tela manda receber em Transferências.

## 7. Quem emite a NF-e de transferência

O CRM só emite NFS-e. Nesta parte, a NF-e é emitida **fora** (ERP, emissor gratuito ou contador) e o XML é enviado ao CRM.
Emitir NF-e pelo CRM é módulo novo: pede decisão do proprietário, credenciamento na SEFAZ de Alagoas e homologação.

## 8. A confirmar com o contador (não trava)

- CFOP e ICMS da transferência interna em Alagoas.
- O documento de ajuste em cada caso da seção 5.

## 9. Parte 3.2: três entregas

1. **Catálogo fiscal** (seção 10): campos novos em cadastros que já existem.
2. **Insumos no estoque** (seção 11): cadastro e movimentação próprios.
3. **Transferência de insumo da Matriz para a Filial** (seção 12).

## 10. Catálogo fiscal

- **Apresentação da vacina:** NCM (8 dígitos), CEST (7) e classificação da CBS e do IBS (`cClassTrib`, 6). **Fornecedor:** UF,
  inscrição estadual e regime tributário (o `CRT` da nota).
- **Nada é obrigatório.** O cadastro sem NCM mostra o aviso "Falta o NCM" e continua funcionando. Os campos não travam depois
  do primeiro uso, porque a classificação muda com a lei.
- **A última nota sugere, a pessoa decide.** Ao alterar o cadastro, a tela mostra o que a nota mais recente traz e um botão
  que preenche o formulário. Nada é gravado sem salvar, e o que a nota não informa fica como está. Na vacina, vale a nota com
  o mesmo GTIN ou o item ligado a um recebimento dela. No fornecedor, a última nota do CNPJ.
- **O CRM não traz a tabela oficial de NCM nem deduz classificação.** Ele confere só o número de dígitos.
- O histórico não muda: cada item de nota guarda o NCM e os impostos com que chegou (seção 2).
- As mudanças ficam na auditoria. Ver a sugestão pede a permissão de gerir o cadastro.

## 11. Insumos no estoque

O estoque só conhecia vacina: todo item precisava de apresentação, lote e dose. A nota com vacina e seringa juntas não entrava.

- **Cadastro da rede, controle separado da vacina.** O insumo tem nome, categoria, unidade de controle (unidade, par, pacote,
  caixa, rolo ou frasco), GTIN e classificação fiscal. O saldo é em número inteiro, por unidade da rede, sem lote e sem
  reserva. O lote e a validade da nota ficam no recebimento, só para consulta.
- **Razão próprio** (`consumable_movements`), só com INSERT. `consumable_post` é a única função que escreve saldo e razão, com a
  mesma trava por CNPJ do custo da vacina, sempre a primeira.
- **Custo médio móvel por insumo e CNPJ**, como na seção 2 do ADR-0053. Cada saída grava o custo do momento. O estorno devolve o
  custo que saiu.
- **Entrada só pela nota ou pelo saldo inicial.** O saldo inicial é um por insumo e unidade, antes do primeiro movimento, com
  custo obrigatório: assim nenhum insumo nasce sem custo.
- **Saída por uso, perda ou contagem.** O CRM não baixa seringa por dose aplicada: a equipe registra quando o insumo sai do
  estoque ou conta de tempos em tempos. A falta na contagem conta como uso do período; a sobra entra pela média. A contagem
  leva o saldo que a tela mostrou e é recusada se ele mudou.
- **Na nota,** cada insumo tem a quantidade, quantas unidades vêm em cada embalagem e o valor da linha inteira. A parte recusada
  na porta sai do custo na proporção. O código do fornecedor fica ligado ao insumo, com o fator da embalagem, e a próxima nota
  já vem identificada. Se o mesmo código já foi de uma vacina, vale o uso mais recente.
- **A nota com insumo pago passa pelo Financeiro.** O pedido de compra ainda é só de vacina, e sem pedido não há valor aprovado
  para comparar.
- **O estorno do recebimento tira os insumos junto,** e só é aceito se o saldo cobrir.
- **Permissões:** as do estoque que já existem. O Aplicador recebe, registra uso e conta, sem ver custo nem estornar.

Fica de fora desta entrega, e volta se o proprietário pedir: segunda aprovação para perda, contagem ou saldo inicial de insumo,
mínimo e alerta de reposição, pedido de compra e cotação de insumo.

**Correção que veio junto:** ao enviar o XML de uma nota com dois ou mais itens, a conferência mostrava só o primeiro. A lista
era preenchida logo depois de o formulário ser reiniciado, e a biblioteca não redesenhava os itens novos.

## 12. Transferência de insumo

O insumo viaja na **mesma transferência da vacina**: um número, uma nota, uma conferência. O envio pode levar só vacina, só insumo
ou os dois.

- **Só entre unidades da mesma empresa.** Entre CNPJs de empresas diferentes o insumo é recusado, na API e no banco: o acerto
  do ADR-0030 é por dose, e não há preço combinado para insumo.
- **A nota traz cada insumo.** Entre Matriz e Filial, quem envia escolhe o item da NF-e que corresponde ao insumo. O CRM não adivinha
  pelo nome. A API confere o CFOP, o GTIN quando os dois lados têm, e a quantidade: igual quando a nota usa a unidade de controle,
  ou um múltiplo inteiro dela quando vem em outra embalagem (2 caixas na nota, 200 seringas no envio). Um item da nota atende um
  insumo. Item que não é lote nem insumo do envio é recusado.
- **O custo viaja junto.** A Filial recebe pelo custo que saiu da Matriz. Chegada em parcelas divide esse custo na proporção, e a
  última parte leva o resto, para nenhum centavo sumir.
- **Conferência cega, parcelas e diferença** funcionam como na vacina. A falta é resolvida por outra pessoa: perdida, devolvida ou
  encontrada. A pendência fiscal da seção 5 passa a dizer quantos insumos foram atingidos.
- **A temperatura só é pedida quando há vacina** na caixa.
- **Estorno:** o lançamento de transferência não é estornado na tela Insumos. Quem desfaz é o cancelamento do envio.
- **O pedido do destino continua só de vacina.** A Matriz inclui o insumo ao enviar.
- **Banco:** `stock_transfer_consumables` guarda o enviado, o recebido, o item da nota e o destino da diferença. Os movimentos
  `transfer_out` e `transfer_in` saem por `consumable_post`, com as travas na ordem da seção 11.

## 13. Nota recebida vira conta a pagar a conferir (parte 3.3, contratos 0.72.0)

A conta nasce **a conferir**: ninguém paga nada só porque uma nota chegou. O Financeiro confere a categoria, o vencimento e o
valor; outra pessoa aprova, como nas demais contas.

- **NFS-e do Ambiente Nacional: automática.** A busca lança a conta na mesma transação em que guarda a nota. Vale para a nota
  recebida, válida, de um prestador de fora da rede e emitida a partir de um dia de corte por CNPJ. Nos CNPJs já ligados, o corte é
  o dia em que a migração entra no ar; nos novos, o dia em que a busca é ligada pela primeira vez. As notas anteriores ao corte
  ficam sem conta, com o botão **Lançar conta a pagar** na nota e o filtro "Só as recebidas sem conta a pagar". Motivo do corte:
  as notas antigas já podem ter sido pagas.
- **Valor:** o líquido da nota. A partir da competência de 2027, o total da nota com a CBS e o IBS por fora, quando a nota o traz.
- **Vencimento:** a NFS-e não traz. A conta nasce sem ele, e a tela o pede na conferência.
- **NF-e de compra que não passou pelo estoque: pelo botão.** Uma conta por duplicata do XML, com o vencimento de cada uma; sem
  duplicata, uma conta sem vencimento pelo total. A soma que não fecha com o total da nota lança e avisa.
- **Nunca em dobro.** Uma nota tem um só conjunto de contas valendo (índices únicos no banco). A nota que já virou conta não gera
  outra quando entra no estoque, e a que entrou no estoque não gera outra pelo botão. A chave da nota trava os dois caminhos. Conta
  cancelada no Financeiro libera a nota para lançar de novo.
- **Possível duplicada:** a conta lançada à mão para o mesmo CNPJ, com o mesmo valor, perto da data da nota, ou com o mesmo número
  do mesmo fornecedor, ganha um aviso na conta nova. O aviso não impede nada.
- **Nota cancelada ou substituída:** a conta sem baixa é cancelada pelo sistema, com o motivo. A conta já paga, inteira ou em parte,
  fica como está e ganha o aviso "Nota cancelada ou substituída com a conta já paga", que também aparece nos alertas.
- **Entre CNPJs da rede não há conta por aqui:** o acerto mensal (ADR-0030) cuida disso, e a transferência da mesma empresa não é
  compra.
- **Permissões:** `finance.write` na rede para a NFS-e, que é do CNPJ, e na unidade que guardou a nota para a NF-e. Quem não lê o
  Financeiro não vê a seção Contas a pagar.
- **Unidade da conta:** a primeira unidade ativa do CNPJ, pelo nome, na NFS-e; a unidade que guardou a nota, na NF-e.

## 14. Créditos de CBS e IBS das compras (parte 3.3, contratos 0.73.0)

Tela **Créditos de CBS e IBS** (`/fiscal/creditos`, grupo Fiscal). Cada item de NF-e de compra e cada NFS-e recebida nasce com uma
**sugestão**. O crédito só existe depois que o Financeiro confirma, e só nessa hora conta nos totais.

- **O CRM não calcula alíquota.** O valor é sempre o destacado na nota. O que ela não informa fica "Não informado", nunca zero, e a
  confirmação não passa do destacado. Por menos, só com a observação.
- **A regra e a vigência ficam gravadas** com a sugestão, e a tela mostra as duas com a base legal. Mudança de lei entra como regra
  nova, com a vigência dela; o crédito já sugerido guarda a regra com que nasceu.

| Regra (LC 214/2025, com a LC 227/2026) | Sugestão |
|---|---|
| Nota de 2026, o ano de teste (arts. 343, 346 e 348, § 1º) | Sem crédito |
| Vacina com alíquota zero (arts. 49 e 146, § 1º, III) | Sem crédito |
| Vacina com CBS ou IBS cobrados na nota | A conferir com o fornecedor |
| CBS e IBS zerados na nota (arts. 47, § 2º, I, e 49) | Sem crédito |
| Hotel e parque de diversões (art. 283) | Sem crédito |
| Plano de saúde (arts. 57, § 3º, IV, f, e 238) | A conferir |
| Fornecedor do Simples Nacional ou MEI (art. 47, §§ 3º e 9º, II) | A conferir |
| Possível uso pessoal: bebida, tabaco, joia, arma, arte, estética, academia (art. 57) | A conferir |
| Nota sem a CBS e o IBS (arts. 47, §§ 1º e 2º, e 48) | A conferir |
| CBS e IBS destacados por fornecedor do regime regular (arts. 47 e 48) | Com direito |

- **Quando nasce:** na mesma transação que guarda a NF-e de compra, e ao fim de cada busca da NFS-e, em lotes. Uma falha na sugestão
  não desfaz a busca: o que faltar entra na rodada seguinte. Transferência e nota entre CNPJs da mesma empresa não entram
  (art. 6º, II).
- **Decisões:** confirmar (um ou vários sugeridos), recusar, estornar em parte ou por inteiro. A recusa e o estorno pedem o motivo, e
  os dois se desfazem confirmando de novo. O estorno por **correção** é do saldo inteiro e devolve o crédito à sugestão.
- **Perda de insumo (art. 47, § 6º):** a perda registrada em Insumos e a falta de transferência dada como perdida aparecem na aba
  **Perdas** quando a compra tem crédito confirmado. A proposta sai das compras mais recentes anteriores à perda, na proporção das
  unidades, e nunca conta de novo a unidade já estornada. O Financeiro estorna o proposto, ou mantém o crédito com o motivo. Cada
  perda é decidida uma vez. A perda desfeita depois do estorno se acerta com o estorno por correção e uma nova confirmação.
- **Nota de serviço cancelada ou substituída:** não se confirma. Se já estava confirmada, a tela pede o estorno.
- **Permissões:** `fiscal.read` numa unidade do CNPJ para ver; `finance.write` numa unidade do CNPJ para decidir. O Gerente vê o CNPJ
  da unidade dele e não decide.
- **Banco:** `fiscal_credits`, `fiscal_credit_entries` (razão, só inclusão) e `fiscal_credit_loss_reviews`. O razão e o saldo só mudam
  pela função `fiscal_credit_post`, que trava a linha e confere a versão, o teto e a situação. Um gatilho confere a sugestão com a
  nota guardada.
- **Privacidade:** a NFS-e entra como "Serviço tomado", sem a descrição, que pode trazer dado pessoal. A auditoria guarda a nota, a
  regra e os valores, nunca a descrição do item nem a observação.

**O que a tela não faz, e a pessoa confere:**

- O CRM não acompanha o recolhimento do imposto pelo fornecedor, do qual o crédito depende (art. 47). A confirmação lembra disso.
- O CRM não acompanha o cancelamento da NF-e de compra. O estorno é manual, com o motivo "Nota cancelada".
- Restaurante, serviço financeiro e devolução ao fornecedor não têm regra automática.
- Perda de vacina com crédito confirmado (só existe quando a nota cobrou CBS ou IBS) tem estorno manual.
- As regras supõem a empresa no regime regular da CBS e do IBS.
- A apuração do mês, com os débitos das notas emitidas, fica para a etapa fiscal seguinte do plano.
