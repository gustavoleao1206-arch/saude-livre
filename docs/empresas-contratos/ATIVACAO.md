# Empresas e contratos, com importação do contrato em PDF: como ligar, testar e voltar atrás (ADR-0067, T-0104)

## O que muda na rotina

**Importar o contrato**

- "Importar contrato em PDF" está no topo das duas abas (Empresas e Contratos) e dentro da ficha da empresa. São três passos: anexar, conferir e salvar.
- Na conferência, o PDF fica à esquerda e os campos à direita. Clicar num campo mostra de onde ele saiu, com o trecho marcado na página. No celular, um botão alterna
  entre o PDF e os campos.
- Cada campo diz a origem: extraído do PDF, já cadastrado, padrão do sistema, preenchido por alguém ou não localizado. O que tem dúvida aparece como "Revisar".
- Dá para sair no meio. A importação fica em "Importações para revisar", com o que já foi conferido.
- O mesmo PDF não entra duas vezes: o sistema leva ao contrato que ele já criou.

**Contrato, convênio e aditivo**

- **Ativar o contrato é de outra pessoa.** Quem lançou ou alterou o rascunho não ativa. No lugar do botão, a tela diz que outra pessoa que cuida das empresas precisa ativar. Vale para o
  contrato importado e para o cadastrado à mão.
- Um contrato pode atender as duas unidades. Dose avulsa e pacote têm preços separados.
- "Ativo" e "vale hoje" são coisas diferentes: a tela mostra "Começa em…" ou "Terminou em…".
- O aditivo parcial muda só o que está nele. Ele **espera a aprovação de outra pessoa** e começa a valer na data escrita. Os aditivos entram em ordem: um com data
  anterior à do último aprovado é recusado, com a explicação.
- O sistema avisa antes do fim, do reajuste e do prazo do aditivo. Ele nunca renova sozinho.

**Venda**

- Na venda à pessoa aparece o campo "Convênio", só com os contratos aprovados e que valem hoje naquela unidade. Quem vende confere o direito da pessoa e marca que conferiu.
- O preço do convênio não aceita outro desconto. Cada item guarda o contrato de onde veio o preço.
- Trocar a pessoa na venda pede de novo a conferência do direito.

**O que não muda:** o cadastro manual, o CNPJ da empresa (não se altera), a venda faturada à empresa, as retenções, os contratos já ativos e as vendas já feitas. Importar não lança
nada no caixa, no estoque, nas contas a receber nem nas notas.

## Antes de publicar

1. **Backup.** Há duas migrações. A `20261223090000_m05_contratos_importacao_e_aditivos` cria sete tabelas e seis colunas vazias nas vendas. A
   `20261223110000_m05_ativacao_por_outra_pessoa` cria uma coluna vazia nos contratos e a trava da ativação. O proprietário faz o backup do banco no Coolify antes, como nas
   publicações anteriores.
2. **Duas pessoas para ativar.** Conferir em Administração › Usuários se há pelo menos duas pessoas ativas com o papel **Administrador da rede** ou **Financeiro** na rede toda. Com uma só,
   nenhum contrato novo pode ser ativado.
3. Publicar com `COMPANIES_REDESIGN_UNITS` vazia. As telas anteriores continuam iguais.

**O que já aparece ao publicar, mesmo com a variável vazia:**

- O menu passa a dizer "Empresas e contratos".
- Ativar um contrato já exige outra pessoa, também na tela anterior e nas duas unidades. Os contratos que já estão ativos continuam valendo.
- A central de avisos lembra, 30 dias antes, o fim dos contratos ativos que já existem. Um contrato que já terminou e continua ativo aparece como vencido. Para o aviso
  sair, encerre o contrato ou lance o aditivo.

## Como ligar

A variável do **web** `COMPANIES_REDESIGN_UNITS` (no Coolify, sem segredo) liga por unidade:

- os ids das unidades separados por vírgulas, para ligar só nelas;
- `*`, para todas;
- vazia ou ausente, para continuar com as telas anteriores.

Ela liga três coisas juntas: as telas novas, a importação e o campo "Convênio" na venda. Sugestão: começar pela Serraria.

### Leitura do PDF: o que precisa configurar

| Tipo de PDF | O que precisa |
|---|---|
| PDF com texto (gerado no computador) | Nada. Funciona ao publicar |
| PDF escaneado ou foto | Montar a imagem com `INSTALL_OCR=true` **e** pôr `DOCUMENT_OCR=tesseract` na API |

O reconhecimento usa o Tesseract, um programa livre, no próprio servidor. Não tem chave nem custo por documento, e nada é enviado a terceiros. **Sem ele, o PDF escaneado
fica guardado e a tela pede para completar à mão**, com a explicação. A mesma variável liga o reconhecimento das fotos em Contas a pagar.

Contrato não vai para a leitura por IA, mesmo com `DOCUMENT_READER` ligado.

## O que conferir depois de ligar

### Sem gravar (5 minutos)

1. Comercial › Empresas e contratos: as empresas e os contratos que já existiam aparecem iguais, com os mesmos preços.
2. Clicar em cada um dos quatro quadros do topo: a lista mostra só aquilo. "Limpar filtros" volta.
3. Abrir um contrato: prazos, preços, documentos e histórico.
4. Uma venda nova à pessoa: sem convênio cadastrado, tudo como antes. Sair sem salvar.
5. No celular: as listas viram cartões, sem rolar para o lado.

### Com um contrato de verdade (10 minutos)

1. Importar o PDF e conferir campo por campo, com atenção a CNPJ, início, fim, quem paga e preços.
2. Em cada preço, conferir a vacina ou o pacote escolhido. Um nome que serve a mais de um item (por exemplo, "Hepatite A") fica esperando a escolha.
3. "Confirmar cadastro": o contrato nasce como **rascunho** e ainda não vale no caixa.
4. A outra pessoa abre a ficha (na lista de Contratos, filtro "Rascunho"), confere com o PDF e clica em "Ativar contrato". Se achar um erro, ela **pede a correção a quem lançou**: quem
   salva uma mudança também deixa de poder ativar. A tela avisa antes.
5. Numa venda, escolher o convênio e ver se o preço bate com o contrato. Se não for uma venda de verdade, descartar o rascunho.

## Como voltar atrás

**Só as telas:** tirar o id da unidade de `COMPANIES_REDESIGN_UNITS` (ou esvaziar) e reiniciar o web. Empresas, contratos, documentos e vendas continuam no banco.

| Situação | Com a variável desligada |
|---|---|
| Contrato importado ou com aditivo | Aparece na tela anterior, com as vacinas e os serviços da tabela que vale hoje. Pacote, documentos e aditivos só na tela nova |
| Importação pela metade | Fica guardada e reaparece quando religar |
| Venda aberta com convênio | O campo "Convênio" continua nela, para poder terminar |
| Avisos de prazo | Continuam, porque são calculados na API |

**Para parar de usar um convênio sem desligar a tela:** encerrar o contrato, na ficha dele.

**Voltar a versão inteira do sistema** é outra coisa, e só com o backup em mãos. A migração fica, porque é de acréscimo, mas a versão antiga não lê a tabela de preços por vigência: um
contrato importado ficaria **sem preço** nela. Antes de voltar, encerrar esses contratos ou cadastrar os preços à mão. A trava da ativação também fica no banco: na versão antiga, quem
lançou veria um erro sem explicação ao tentar ativar, e outra pessoa ativaria normalmente.

**Voltar atrás quando:** um preço da venda não bater com o contrato; um contrato antigo aparecer diferente; ou alguém perder um acesso que tinha.

## Limites conhecidos

- A leitura é por regras, sem IA. Contrato com redação muito diferente traz menos campos, e o que faltar fica como "Não localizado".
- Assinatura, carimbo e texto escrito à mão não são lidos.
- Cada arquivo pode ter até 15 MB e 80 páginas, e cada importação, até 8 arquivos. Word e foto solta não entram: precisa ser PDF.
- PDF com senha não abre. A tela pede o arquivo sem a senha.
- A venda faturada à empresa continua sem pacote.
- A renovação automática escrita no contrato vira aviso. Quem decide é uma pessoa, com um aditivo.
- O PDF de uma importação descartada fica guardado, fora das telas.
- Página escaneada é lida uma por vez, na mesma fila das fotos de Contas a pagar. Um contrato longo pode levar alguns minutos, e dá para sair da tela enquanto isso.
- Só há um aditivo esperando aprovação por contrato.
- A central de avisos não lembra que há contrato ou aditivo esperando a outra pessoa. É preciso avisar quem vai ativar.
- O mesmo PDF não entra de novo depois que o contrato dele é cancelado. Se as duas pessoas já mexeram no rascunho, uma terceira ativa, ou o contrato é cancelado e cadastrado à mão.

## Capturas

Em `capturas/`, com empresas, CNPJ e valores inventados.
