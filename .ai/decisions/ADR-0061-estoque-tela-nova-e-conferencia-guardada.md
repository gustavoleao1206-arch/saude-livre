# ADR-0061 — Estoque: tela nova, entrada por etapas e conferência guardada

- **Situação:** aceita para construção. O proprietário pediu a reformulação do módulo de estoque em 21/12/2026 (arquivo
  `Redesign_Estoque_CCA_Saude.txt`). No ar desde 21/12/2026 às 20h33 (publicação 142, producao `7a5ddb9d`), com backup e OK dele, e
  ligada só na Serraria desde as 20h41 de 21/12/2026, com o OK dele (`STOCK_REDESIGN_UNITS`, reinício 143).
- **Apoia-se em:** ADR-0045 (Central do estoque e controle duplo), ADR-0037 (leitura da DANFE), ADR-0053 (custo médio), ADR-0054 (notas de
  entrada, insumos e transferência), ADR-0060 (liberação por unidade).
- **Não muda:** o livro do estoque, o cálculo do saldo, o custo, as permissões, o controle duplo e as rotas que já existem.

## 1. O problema

1. A entrada da nota era uma página só, com todos os campos de todos os itens abertos. A pendência do sétimo item ficava a várias telas de
   distância do aviso.
2. Depois de importar o XML, os campos de fornecedor e apresentação mostravam só "Selecione". A mesma palavra aparecia para quatro casos
   diferentes: lista carregando, consulta com falha, falta de acesso e nenhum cadastro. Reproduzido com dados fictícios:
   - sem fornecedor cadastrado, a busca das apresentações pelos códigos nem era chamada;
   - com o catálogo sem apresentação, nada explicava a lista vazia;
   - a falha de uma consulta travava o formulário inteiro.
3. A conferência vivia só na tela. Quem saísse perdia o que já tinha conferido, e ninguém mais via que a nota tinha chegado.
4. A lista da Central era por apresentação, com muitos indicadores, e números que podem contar a mesma dose apareciam lado a lado.

## 2. Decisões

### 2.1 A conferência fica guardada na API

- Tabela `stock_receipt_drafts`, com RLS e chave por rede, unidade e nota. A mesma nota tem uma conferência por unidade: a segunda pessoa
  encontra a da primeira, em vez de conferir tudo de novo.
- **Ela não é estoque.** Não cria lote, movimento, saldo nem custo. O saldo só muda no `POST /stock/receipts`, que confere tudo de novo e apaga a
  conferência na mesma transação. Os três indicadores do topo não a enxergam.
- O formulário guardado aceita o preenchimento pela metade e só limita tamanho. A nota lida (`source`) não muda depois de criada: é a referência
  da conferência.
- **Por que não no navegador:** a nota tem fornecedor e valores, e o projeto não guarda isso no aparelho (seção 5 do `CLAUDE.md`). No servidor, a
  conferência também continua em outro computador.
- **Quem abre:** quem recebe na unidade (`stock.receive`) e começou a conferência, ou vê os custos (`stock.costs.read`), porque os valores da nota
  estão no formulário. Quem só lê o estoque vê que a nota está em conferência, com o número, o fornecedor e as pendências, sem o valor.
- **Concorrência:** cada gravação leva a versão lida. Se outra tela gravou antes, a resposta é 409 e a tela oferece abrir o ponto mais recente.
  Nada é sobrescrito. Descartar também leva a versão: a pessoa só descarta o que viu.
- **A entrada encerra a conferência da nota na rede inteira**, também a que ficou aberta em outra unidade. A nota só pode dar entrada uma vez.
- **Resposta perdida não é conflito:** a primeira gravação repete a mesma chave, e, na seguinte, a tela compara o que está guardado com o que ela
  mesma enviou antes de culpar outra tela.
- **Sem conexão, o que falta guardar fica na memória da aba**, nunca no armazenamento do navegador. Sair da conferência ou do módulo não perde: a
  lista mostra "ainda não guardada" e retoma dali. Fechar ou recarregar a aba pergunta antes.
- Começar e descartar ficam na auditoria. Cada salvamento automático não fica: seriam centenas de registros sem valor.

### 2.2 A unidade da nota nunca é presumida

"CX", "FR" e "DOSE" dizem o que são. "UN", "SER" e outras siglas não dizem se são embalagem, frasco ou dose: o item fica em "Sem unidade
definida" até a pessoa escolher, e as doses só aparecem com a conversão completa. A unidade da última entrada daquele fornecedor aparece como
sugestão, com um botão ("Usar dose"): nunca é aplicada sozinha. Quando a nota diz uma unidade e a última entrada usou outra, a pessoa também
escolhe. A tela anterior aplicava essa unidade sozinha e só avisava; ela continua assim. A soma dos lotes da nota é comparada com a quantidade do item mesmo antes da conversão.

### 2.3 Três etapas, um item por vez

- **Nota:** o que veio do XML é documento fiscal, e a tela mostra sem deixar trocar. Na nota digitada, ou lida de PDF e foto, os campos são
  editáveis.
- **Itens:** uma linha por item, vacinas e insumos juntos, na ordem da nota. Os filtros são as próprias pendências, com o total de cada uma. O
  item abre num painel ao lado (tela inteira no celular), com a próxima pendência a um toque. Quantidade diferente da nota é avisada no item, na
  lista e na revisão, sem impedir. O item tirado da entrada fica à vista, em "Fora da entrada", e volta como estava.
- **Revisão:** o que entra, o que impede e a confirmação. Cada impedimento leva ao campo que resolve. Com impedimento, não há como confirmar.

### 2.4 Uma confirmação, uma entrada

A tela manda a mesma `Idempotency-Key` enquanto os dados forem os mesmos. Se a resposta se perder, a pessoa confirma de novo e recebe a mesma
entrada. "Entrada confirmada" só aparece depois da resposta do sistema. A chave da nota já impedia a segunda entrada e continua impedindo.

### 2.5 Cada cadastro falha sozinho

Fornecedor, apresentações, insumos e equipamentos são consultados em separado. Cada campo diz qual é o caso: carregando, falha (com "Tentar de
novo"), sem acesso ou nenhum cadastro (com o cadastro ali mesmo, para quem pode). Nada do que foi preenchido se perde. A busca pelos códigos da
nota passa a funcionar sem o fornecedor cadastrado, pelo GTIN, pelo registro na Anvisa e pelo nome (`supplierId` nulo em
`POST /stock/receipts/match`). Sugestão pelo nome nunca escolhe sozinha.

### 2.6 A lista é por vacina

- Três números: **disponíveis**, **reservadas** e **a vencer em até 30 dias**. Cada um filtra a lista. Uma dose pode estar em mais de um, então a
  tela nunca os soma e avisa disso.
- "Abaixo do mínimo" aparece na linha da vacina, não como quarto número.
- As contas são as da Central (`linesOf`). A tela nova só junta as apresentações da mesma vacina.
- Vacina sem saldo fica recolhida, com o total. A busca a encontra.
- A nota em conferência e o cadastro pendente do saldo inicial são coisas diferentes e aparecem separados.
- Sem nenhuma dose, a tela mostra a próxima ação que serve: continuar a conferência, conferir a transferência a caminho, pedir transferência (na
  Filial, porque a compra entra pela Matriz) ou nova entrada.

### 2.7 Liberação por unidade

`STOCK_REDESIGN_UNITS` liga a tela nova por unidade, só onde a Central já está ligada. Vazia, continua a Central, também no desenvolvimento.
Cada pessoa pode voltar à Central em "Mais ações", só naquele navegador. As telas usam os mesmos dados, e voltar não desfaz nada. Transferências,
saídas, perdas, inventário, análises, custos, aprovações e cadastro pendente continuam nas telas de hoje.

## 3. Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Criar o recebimento com situação "rascunho" | Poria linha incompleta na tabela que alimenta o livro, o custo e o fiscal |
| Guardar no navegador | Valores e fornecedor no aparelho, e a conferência não seguiria para outro computador |
| Trocar a Central sem chave de liberação | Não haveria volta rápida se a equipe estranhasse |
| Presumir "UN" como dose | Uma embalagem com dez doses entraria como uma. O pedido proíbe |

## 4. Consequências

- **Migração** `20261221180000_estoque_conferencia_da_nota`: só cria uma tabela. A versão anterior da API ignora a tabela.
- Contratos 0.81.0. A busca de apresentações aceita fornecedor nulo; o resto é acréscimo.
- A tabela nova entra na exportação e na eliminação da rede (ADR-0034 e seguintes).
- O defeito do "Selecione" está corrigido na tela nova. A tela anterior continua como era, para comparar e voltar.
