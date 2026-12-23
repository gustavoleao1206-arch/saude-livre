# Boletos vinculados à nota: como ligar, conferir e voltar atrás (ADR-0071, T-0108)

## A regra

Uma compra é uma conta só. Os boletos dividem o saldo dessa conta em parcelas, com os vencimentos. **O total não muda.** Vincular
não aprova, não paga, não lança despesa e não mexe no estoque, na nota nem na contabilidade.

## O que muda na rotina

**Pelo documento:** Contas a pagar › Ler documento (ou Nova despesa › Vincular boletos).

1. Enviar o PDF, as fotos ou vários arquivos de uma vez. Também dá para colar a linha digitável ou preencher à mão.
2. O sistema mostra a nota que achou e **como** achou: pela chave da nota, pelo CNPJ e número, ou por escolha sua.
3. Um clique em "Vincular 3 boletos à NF…". A conta passa a ter três parcelas.

**Pela conta:** abrir a nota › Parcelas e boletos.

- **Vincular boletos:** o mesmo caminho, já com a nota escolhida.
- **Parcelar saldo:** cria as parcelas antes de os boletos chegarem. Depois, cada boleto entra na parcela dele.
- **Trocar** o boleto vencido pela segunda via, **Tirar** o boleto errado e **Desfazer** a última mudança. Os três pedem o motivo, e o
  anterior fica no histórico.

**Na conferência**

- O papel fica de um lado e os boletos do outro. No celular, em duas abas.
- O que o sistema não conseguiu ler aparece como "Falta conferir…", com o campo aberto. Ele nunca inventa data nem valor.
- "Salvar para conferir" guarda tudo. A conferência reaparece na conta e em "Conferências de boletos para continuar".
- Valor e fornecedor iguais só **sugerem** a nota. Quem escolhe é a pessoa. Se os boletos são de notas diferentes, dá para escolher a nota
  de cada um.
- "Não é esta nota" tira os boletos da nota achada, e ela não volta sozinha.
- Qualquer diferença, até de um centavo, precisa de uma decisão. O valor do boleto não é ajustado.

**Aprovação.** Quem lançou a conta, dividiu ou aceitou uma divergência não a aprova. Numa rede com duas pessoas autorizadas, a mesma
pessoa recebe a nota e vincula os boletos, e a outra aprova. A tela avisa antes de confirmar. **Desfazer não devolve a permissão:** quem já
dividiu a conta continua sem poder aprová-la. Se as duas pessoas mexerem na mesma conta, só uma terceira pessoa autorizada aprova.

## O que vale ao publicar, mesmo com a variável vazia

Nas duas unidades, porque são regras do servidor:

- **Compra repetida:** ao lançar uma despesa com o mesmo fornecedor e o mesmo número de uma conta que já existe, a tela mostra essa conta.
  Sem número, compara o valor com o total e com o saldo das contas ainda sem vencimento. Para lançar assim mesmo, é preciso dizer que é
  outra compra.
- **Ler documento:** o boleto de uma conta "em aberto", já conferida, também completa ou divide essa conta. Antes, só a conta "a conferir"
  se dividia.
- **Conta aprovada com boleto:** só quem pode aprovar troca ou apaga o código dela, em qualquer tela.
- O resto das telas fica como está.

## Antes de publicar

1. **Backup do banco** no Coolify, feito pelo proprietário, como nas publicações anteriores.
2. **Uma migração**, `20261226090000_m06_boletos_vinculados`, na subida. Cria quatro tabelas e duas funções, e atualiza duas travas. Nenhuma
   linha existente muda, e a versão anterior do site funciona com o banco novo.
3. **Anotar, antes:** o total de Contas a pagar, a quantidade de contas e o valor em "Sem vencimento", de cada unidade.
4. Publicar com `BOLETO_LINKING_UNITS` vazia.
5. **Conferir, depois:** os três números iguais aos anotados.

## Como ligar

No Coolify, a variável do **web** `BOLETO_LINKING_UNITS` (sem segredo): os ids das unidades separados por vírgulas, ou `*` para todas.
Vazia, continua como antes. Depois, reiniciar o web. Vale na tela nova e na anterior do Financeiro.

Sugestão: ligar primeiro na Serraria e, depois da primeira vinculação de verdade, na Ponta Verde.

## Homologação

### Sem gravar (5 minutos)

1. Contas a pagar: total, quantidade e "Sem vencimento" iguais aos anotados.
2. Abrir uma nota sem vencimento: aparece "Uma compra, 1 parcela · nenhuma com boleto".
3. "Vincular boletos", enviar o PDF e conferir a prévia: saldo atual, total dos boletos, diferença e saldo depois. "Descartar" no fim.
4. Voltar à lista: os números do item 1 continuam iguais.

### A primeira de verdade (10 minutos)

Com uma nota só, e o boleto em papel ao lado.

1. Enviar o PDF. Conferir em cada boleto o vencimento, o valor e os seis últimos números do código.
2. Conferir que a **diferença é zero** e que o saldo depois é igual ao saldo atual.
3. Confirmar. A lista mostra a mesma conta em parcelas, e o total de Contas a pagar continua o mesmo.
4. "Sem vencimento" cai exatamente o valor da nota.
5. A outra pessoa abre a conta, confere com o papel e aprova cada parcela.
6. Enviar o mesmo PDF de novo: aparece "Já vinculados".

## Como voltar atrás

| O que aconteceu | O que fazer |
|---|---|
| Vinculou a nota errada | Na conta, "Desfazer esta mudança", com o motivo. Vale enquanto nada foi pago e o código não mudou depois |
| Um boleto errado | "Tirar o boleto". A parcela continua, sem boleto |
| A tela atrapalhou | Tirar o id da unidade de `BOLETO_LINKING_UNITS` e reiniciar o web |
| Um total mudou sem explicação | Desligar a variável e **não pagar** nada. O histórico da conta mostra o antes e o depois |

Com a variável desligada, as parcelas criadas continuam valendo: são contas normais, com vencimento, código e aprovação. As conferências
guardadas esperam no banco e reaparecem quando religar.

**Voltar a versão inteira do site:** a migração fica, porque só acrescenta. A versão antiga mostra e paga as parcelas normalmente. Ela não
mostra o quadro "Parcelas e boletos". O backup só é necessário para desfazer a própria migração.

**Se houver parcela paga ou conciliada**, a mudança não se desfaz por aqui. Primeiro se estorna a baixa, como sempre.

## Contas antigas

- As contas que já existem não mudam sozinhas. Nada é parcelado, juntado ou cancelado na publicação.
- Boleto lançado antes desta entrega aparece como "com boleto", pelo código da conta, sem os dados do papel.
- Se duas contas parecem a mesma compra, o quadro mostra "Contas parecidas" para revisar. O sistema não junta nem cancela.

## Limites conhecidos

- **Página escaneada sem código de barras nítido** precisa do preenchimento à mão. A leitura por IA e a de imagens continuam desligadas.
- **Um boleto que cobra várias notas juntas** (consolidado) fica pendente na conferência. Ele não se divide entre notas.
- **Nota com retenção prevista** não se divide. O boleto único pelo valor líquido completa a conta.
- **Despesa fixa e guia de imposto** aceitam só o boleto único.
- **Lista da tela anterior:** as parcelas aparecem dentro da conta. Abrir e fechar na própria lista só existe na tela nova.
- **O recebimento da nota pelo Estoque** ainda não avisa que a compra já estava lançada à mão. O quadro da conta mostra "Contas parecidas".
- **Código que já estava na conta sem os dados do boleto:** se a conta for dividida e depois desfeita, ele precisa ser digitado de novo.
- "Ler documento" lê o arquivo duas vezes quando ele é um boleto: uma para reconhecer e outra na conferência.
- Cada arquivo pode ter até 5 MB. A foto maior é reduzida no aparelho.
