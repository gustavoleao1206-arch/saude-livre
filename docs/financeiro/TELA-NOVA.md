# Financeiro novo: como ligar, conferir e voltar atrás (ADR-0064, T-0101)

## São duas coisas separadas

| | Como entra | Vale onde |
|---|---|---|
| **Leitura do documento** em Contas a pagar | Junto com a publicação, sem ligar nada | Na tela de hoje e na nova, em todas as unidades |
| **Telas novas** (as dez) | Desligadas, por `FINANCE_REDESIGN_UNITS` | Só nas unidades que forem ligadas |

As duas versões da tela leem e gravam os mesmos registros.

## O que muda na rotina

- **Anexar o documento** (PDF, foto ou XML) mostra o arquivo de um lado e os campos do outro. Nada é lançado antes de confirmar.
- Se a conta já existe, como a nota que entrou sem vencimento, o sistema mostra a conta e oferece **completar**. Dois boletos viram duas parcelas da
  mesma conta. O total não muda.
- **O menu do Financeiro** fica em quatro grupos: Visão geral, Recebimentos e pagamentos, Bancos e Administração. Os botões repetidos no topo das telas
  saem. Os endereços são os mesmos.
- **Cada conta mostra um botão**, o próximo passo: Conferir, Aprovar ou Pagar. O resto fica no detalhe, que abre ao lado. Quando a aprovação cabe a
  outra pessoa, porque você lançou, conferiu ou mudou o valor, a lista diz "A aprovar por outra pessoa" e o botão é "Abrir".
- **Ninguém ganhou nem perdeu permissão.** Quem lança continua sem poder aprovar a própria conta.

## Publicar

1. Backup do banco. São três migrações, só de acréscimo: `20261222120000`, `20261222160000` e `20261222170000`. Entram na subida.
2. Publicar com `FINANCE_REDESIGN_UNITS` vazia. A tela continua a de hoje, com a leitura corrigida.
3. Conferir a leitura (abaixo) antes de ligar as telas.

### Conferir a leitura (5 minutos)

1. Em Contas a pagar, "Ler documento". Enviar um boleto em PDF baixado do banco: vencimento, valor, fornecedor e código aparecem preenchidos.
2. Clicar em **Cancelar**: nenhuma conta nova na lista.
3. Enviar a foto de um boleto, de perto e reta: vencimento, valor e código vêm do código de barras. O resto é à mão.
4. Enviar o boleto de uma nota que já entrou sem vencimento: a tela diz "Encontramos a conta deste documento". Conferir antes de confirmar.

## Ligar as telas novas

No Coolify, a variável do web `FINANCE_REDESIGN_UNITS` (sem segredo): os ids das unidades separados por vírgulas, ou `*` para todas. Vazia, vale a
tela anterior. Só o web lê. Depois, reiniciar o web.

Ligar **uma** unidade primeiro (sugestão: a Serraria) e a outra só com novo OK. Funciona com ou sem o PDV ligado.

### Conferir depois de ligar (10 minutos, sem gravar)

1. O menu do Financeiro mostra os quatro grupos. Em outra unidade, continua como era.
2. **Contas a pagar:** o total e a quantidade em aberto são os mesmos de antes. Clicar em "Vencidas": a lista soma o valor do indicador.
3. Abrir uma conta, fechar com Esc: a busca, a ordem e a posição da lista continuam.
4. **Contas e extratos:** o saldo de cada conta é o mesmo de antes. O extrato importado em 21/12 está lá.
5. **Conciliação:** os lançamentos ignorados de dezembro continuam ignorados.
6. **Adiantamentos:** o total do fim do mês é o mesmo da tela anterior.
7. **Acerto entre CNPJs:** vazio é o esperado. Matriz e Filial da mesma empresa não cobram uma da outra (ADR-0054).
8. No celular: cada conta é um bloco, sem rolar para o lado.

## Voltar atrás

- **Uma pessoa, na hora:** "Usar a tela anterior do Financeiro". Vale para aquela aba do navegador. "Voltar à tela nova" desfaz.
- **A unidade inteira:** tirar o id dela da variável (ou esvaziar) e reiniciar o web.

Nada se perde: contas, baixas, arquivos anexados, transferências e acertos continuam nas duas telas. Duas ações só existem na tela nova, e o que já foi
feito com elas continua valendo na anterior: abater o crédito de uma empresa e registrar o acerto entre CNPJs. A despesa fixa pausada se retoma nas duas.

**Voltar a versão do sistema** (não só a tela) é outra coisa: as migrações ficam, porque são de acréscimo. Uma despesa fixa pausada ou uma conta dividida
em parcelas usa campos que a versão antiga não conhece. Antes disso, retomar as despesas pausadas.

## Opcional: ler o texto das fotos (OCR)

Está pronto e **desligado**. Sem ele, a foto e o PDF escaneado trazem só o que está no código de barras: vencimento, valor e código.

- Usa o Tesseract, um programa livre, no próprio servidor. Sem chave, sem custo por documento e sem enviar nada a terceiros.
- Ligar exige os dois: montar a imagem com `INSTALL_OCR=true` e pôr `DOCUMENT_OCR=tesseract` na API.
- A imagem cresce, e a leitura usa processador do servidor por alguns segundos por página.
- Desligar é tirar a variável.

## Capturas

Em `capturas/`, com dados fictícios: `antes-*` é a tela anterior e `depois-*`, a nova, com o mesmo banco. Computador (1440 px) e celular (390 px).
