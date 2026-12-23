# ADR-0064 — Financeiro: leitura do documento da conta e tela nova

- **Situação:** aceita e construída na branch `feature/claude-financeiro-redesenho`. Pedido do proprietário de 22/12/2026 (arquivo
  `PEDIDO-FINANCEIRO.md`, fora do repositório). Não integrada nem publicada. As telas novas entram **desligadas**.
- **Apoia-se em:** ADR-0037 (leitura de documentos), ADR-0045 (controle duplo), ADR-0054 (nota de entrada), ADR-0055 (receita na dose e
  adiantamento), ADR-0056 (contábil), ADR-0059 (conciliação e cartões), ADR-0061 a ADR-0063 (liberação por unidade).
- **Não muda:** as permissões, o controle duplo, os livros-razão (só INSERT, correção por estorno), a regra da receita na aplicação, a
  confirmação dos créditos pelo Financeiro e nenhum valor já gravado.

São duas entregas na mesma branch. A leitura do documento está nos primeiros commits (até `e41af074`) e pode ir ao ar sozinha.

---

## Parte 1 — A leitura do documento em Contas a pagar

### 1. A causa

Medida em 22/12/2026, com 15 arquivos fictícios enviados pela tela, a API de verdade e `DOCUMENT_READER=disabled`, como na produção:

| O que acontecia | Por quê |
|---|---|
| O arquivo chegava à API até 5 MB, mas a tela ficava em branco | Sem a IA, a leitura só usava o código de barras, a chave da NF-e e os CNPJs. Vencimento, valor, número, emissão e descrição impressos eram descartados |
| Foto e PDF escaneado não traziam nada | Só a IA lia imagem, e ela está desligada na produção |
| Boleto de banco (PDF travado para edição) não trazia nada | Todo PDF cifrado era recusado, mesmo sem pedir senha para abrir |
| Foto de celular acima de 5 MB nem saía do navegador | A redução prevista no ADR-0037 não valia para arquivo já grande |
| De dois boletos, só o primeiro entrava | O leitor parava no primeiro código |
| A nota sem vencimento virava outra conta quando o boleto chegava | Não havia vínculo entre o documento e a conta que já existia. O arquivo original também não ficava guardado |

O envio, a rota e a permissão estavam certos. A falha era de extração, de mapeamento e de vínculo.

### 2. Decisões

1. **Ler o texto do PDF por inteiro, pela posição na página.** `pdf-layout.ts` e `document-fields.ts` leem todas as páginas, acham o rótulo e o
   valor ao lado ou embaixo e devolvem fornecedor, documento, emissão, vencimento, valor, descrição, código e parcelas. Sem serviço externo.
2. **PDF travado só para edição é lido** (`pdf-crypt.ts`, RC4 e AES com a senha de usuário vazia, que o padrão do PDF prevê). O que pede senha
   para abrir continua recusado, com o motivo na tela.
3. **Foto e página escaneada: o código de barras é lido no próprio navegador** (`barcode.ts`), de graça e sem enviar nada a terceiros. Dele saem o
   vencimento, o valor e o código. A foto grande é reduzida antes do envio.
4. **O código de pagamento vale mais que o texto impresso.** Divergência aparece em "conferir", nunca é escondida. Campo incerto vem marcado.
5. **O documento completa a conta que já existe.** A busca compara número, fornecedor, valor, vencimento, código e chave. `exact` e `duplicate`
   exigem mais que fornecedor e valor iguais, que sozinhos dão só "pode ser". A pessoa escolhe: completar, dividir em parcelas ou lançar outra.
   Completar não muda o valor. Dividir exige que a soma feche.
6. **Nada é lançado sem confirmação.** Sair no meio não cria título, e o arquivo de quem desiste não fica guardado.
7. **O arquivo original fica na conta** (`finance_title_attachments`): só inclusão, RLS, fora do papel de leitura, dentro da exportação e da
   eliminação da rede. O nome vai em cabeçalho, nunca na URL.
8. **Reconhecimento do texto de fotos (OCR) pronto e desligado.** `DOCUMENT_OCR=tesseract` usa um programa livre no próprio servidor, sem chave nem
   custo por documento. Exige montar a imagem com `INSTALL_OCR=true`. Só liga com o OK do proprietário.
9. **A espera cabe no limite do proxy.** A leitura pela IA, se um dia for ligada, desiste antes dos 30 s do proxy e devolve o motivo.
10. **CSP:** entra `frame-src blob:`, só para mostrar o PDF ao lado dos campos. Nenhuma origem externa. É a única mudança em arquivo sensível do web
    (`src/lib/security/csp.ts`, ADR-0005).
11. **O PDF é aberto numa linha de execução à parte** (`document-parser.ts`), uma de cada vez, com 10 s, 192 MB e tetos de páginas, textos e imagens. Um
    arquivo malicioso ou quebrado encerra só a leitura dele, com o motivo na tela, e não atrasa quem está usando o sistema.
12. **Carnê ou nota com várias parcelas anexada a uma conta só:** a tela pergunta qual parcela é a desta conta. Só já vem marcada quando uma única pode
    ser (pelo código, pela data com o valor, pelo valor ou pelo número da parcela).
13. **Enquanto o arquivo sobe, o formulário sai da tela.** A conta já foi lançada: um segundo clique lançaria outra. Trocar o arquivo limpa o que veio do
    anterior.

A leitura **vale nas duas versões da tela**: o painel é o mesmo, com a tela nova ligada ou desligada.

### 3. O que muda de regra

- O mesmo código de pagamento com valor fixo não entra em duas contas abertas (`finance.payment_code_in_use`).
- Dividir a conta tira dela o código de pagamento do valor inteiro: cada parcela fica com o do boleto dela, ou sem código.
- Quem lançou ou mudou o valor de qualquer parcela de um lançamento não aprova nenhuma delas. Sem isto, dividir abriria um atalho no controle duplo.
- A conta sem vencimento (nota de compra, lançamento manual) recebe a data digitada, sem precisar do boleto. A nota recebida continua exigindo a data
  na conferência.
- A nota de serviço passa a poder ter uma conta por parcela, como a NF-e já tinha.
- A conta dividida perde a dispensa de aprovação que tinha pelo pedido de compra: cada parcela volta a precisar de outra pessoa. É a opção
  conservadora.

---

## Parte 2 — As dez telas

### 4. O problema

As telas repetiam o menu em onze botões no topo. Contas a pagar abria com sete filtros, três caixas de marcar e dez colunas por linha. O fluxo de caixa
listava um dia por linha, inclusive os zerados. Com onze contas no celular, Contas a pagar tinha 8.647 px de altura; a nova tem 2.257 px.

### 5. Decisões de interface

1. **Uma navegação.** O menu lateral passa a ter quatro grupos no Financeiro: Visão geral, Recebimentos e pagamentos, Bancos e Administração. Saem os
   botões repetidos no topo. Os dez endereços não mudam, e os parâmetros antigos continuam valendo.
2. **Um cabeçalho.** Título, unidade ou "Todas as unidades", período quando existe e uma ação principal. Trocar de unidade é no seletor do topo do
   sistema. O consolidado só consulta: lançar pede uma unidade.
3. **Indicadores que abrem a lista que somaram.** As janelas de vencimento não se sobrepõem e usam o saldo em aberto. O filtro aplicado aparece e pode ser
   retirado.
4. **Três filtros à vista** (busca, período, situação). O resto fica em "Mais filtros", com contador. O texto buscado nunca vai para o endereço.
5. **Um botão por linha, o próximo passo** (Conferir, Aprovar, Pagar). O detalhe abre ao lado, e fechar devolve a mesma busca, ordem e posição.
6. **O desenho segue a largura da área útil**, não a da janela: com o menu aberto em 1158 px, a lista já usa o arranjo certo. No celular, cada conta vira
   um bloco com vencimento, nome, saldo, situação e ação.
7. **Botões de lote só depois da seleção**, com quantidade, soma e conta de saída antes de confirmar.

### 6. Decisões de regra, tela a tela

| Tela | Decisão |
|---|---|
| Fluxo de caixa | O saldo do dia é o realizado até hoje e o previsto depois. O a pagar vencido entra hoje. O a receber vencido fica à parte, porque não se sabe quando chega. O saldo some para quem não lê a rede numa conta dividida, e para quem está com o próprio caixa aberto (fechamento cego) |
| Contas a pagar | A baixa em parte deixa na previsão só o que falta. O débito da maquininha não tem vencimento: aparece como "descontado no repasse" |
| Adiantamentos | O crédito por cliente soma entradas, usos, devoluções e estornos. O crédito de **empresa** abate uma fatura dela do mesmo CNPJ (ver 7) |
| Despesas fixas | Pausar não apaga nem gera. Retomar vale de hoje em diante: os meses parados não nascem depois. A edição mostra antes quais vencimentos muda |
| Contas e extratos | A importação do OFX fica só aqui. Saldo do sistema e do banco lado a lado, com a diferença explicada. A linha diz quem pagou ou recebeu |
| Transferências | A tarifa do banco nasce junto, como despesa já paga, a conferir. Estornar a transferência não estorna a tarifa, que o banco cobrou |
| Conciliação | Banco e sistema lado a lado, com o porquê do par. No cartão: vendido, taxa e líquido. Procurar vem antes de criar |
| Configurações | Cada regra tem um lugar só, com o alcance e o valor de hoje. As outras telas apontam para cá |
| Acerto entre CNPJs | "Quem deve a quem, quanto e por quê". O acerto, inteiro ou em parte, registra os dois lados. Se um lado já foi pago, a tela pede só o outro |

### 7. Encontro de contas e baixas ligadas

- Abater o crédito de uma empresa numa fatura são **duas baixas ligadas**, pela conta em trânsito do CNPJ, que volta a zero na mesma transação. Não
  há entrada no caixa nem no banco. O banco de dados confere no commit que os dois lados existem, com o mesmo valor e no mesmo dia.
- Estornar um lado estorna os dois. O limite é o crédito disponível e o saldo da fatura, com trava nas duas contas.
- Com o crédito numa unidade e a fatura em outra do mesmo CNPJ, o abatimento não entra no saldo por unidade do fluxo de caixa: nenhum dinheiro mudou de
  lugar.
- A fatura abatida conta como paga, como em qualquer baixa: o efeito na nota fiscal é o que já valia para pagamento.
- **Crédito de pessoa não paga outra venda.** Continua a regra do ADR-0055 (o adiantamento vira receita quando a dose daquela venda é aplicada) e a decisão de
  22/11/2026 (M09: não há crédito do cliente). O pedido fala em aplicar o crédito "a uma venda ou título elegível": para pessoa, isso criaria uma forma de
  pagamento nova no balcão, com efeito em CBS e IBS. Fica como pergunta.

### 8. Contratos, banco e liberação

- Contratos 0.85.0 (documento) e 0.86.0 (telas). Os campos novos vêm ao lado dos antigos: a tela anterior não percebe.
- Três migrações, só de acréscimo: `20261222120000`, `20261222160000` e `20261222170000`. A última troca a função que confere a linha da baixa, com uma exceção
  estreita: a conta em trânsito só aceita baixa ligada.
- `FINANCE_REDESIGN_UNITS` (web): ids separados por vírgula ou `*`. Vazia, vale a tela anterior. Só o servidor lê; ao navegador vão os ids da própria
  sessão. Cada pessoa também pode voltar à tela anterior naquela aba.
- As duas telas leem e gravam os mesmos registros. Desligar não perde nada.
- **O que muda na tela anterior, com a variável vazia:** a leitura do documento (parte 1); o vencimento opcional ao conferir a nota de compra; Pausar e
  Retomar na despesa fixa, para que uma pausa feita na tela nova possa ser desfeita na anterior; a prévia do extrato OFX, que passa a dizer quantos
  lançamentos já existem; e o foco do teclado, que volta ao lugar certo quando uma janela fecha. O resto é igual.
- O extrato e os lançamentos do fluxo de caixa mostram "Cliente" no lugar do nome da pessoa para quem não lê vendas. É a mesma regra dos adiantamentos.

### 9. Perguntas ao proprietário (a opção conservadora já está adotada)

1. **Ligar o reconhecimento de texto de fotos?** Sem ele, a foto traz só o que está no código de barras. Adotado: desligado.
2. **Qual unidade liga primeiro?** Sugestão: a Serraria. Adotado: nenhuma.
3. **O crédito de uma pessoa pode pagar outra venda dela?** Adotado: não.
4. **O papel Financeiro pode ver o nome da pessoa?** Nos adiantamentos, no extrato e no fluxo de caixa ele vê "Cliente", porque não lê vendas. Na lista e no
   detalhe das contas o nome já aparecia antes desta entrega e continua. Adotado: não abrir o nome em lugar novo.

**Respostas do proprietário (23/12/2026):** "pode manter as três como estão" (perguntas 1, 3 e 4). A Serraria ligou primeiro (pergunta 2). Não
perguntar de novo.

### 10. O que ficou de fora

- Matriz e Filial da mesma empresa não têm cobrança entre si (ADR-0054): na produção, Acerto entre CNPJs tende a ficar vazio, e a tela explica por quê.
- Transferência de dinheiro entre CNPJs não existe no sistema: o acerto registra o pagamento dos dois lados.
- A leitura da DANFE no estoque tem outro tempo de espera para a IA, maior que o do proxy. Só importa se a IA for ligada; é outra tarefa.
