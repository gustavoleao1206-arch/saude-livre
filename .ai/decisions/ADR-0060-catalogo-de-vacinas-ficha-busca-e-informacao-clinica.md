# ADR-0060 — Catálogo de vacinas: ficha, busca e informação clínica

- **Situação:** aceita para construção. O proprietário pediu a modernização do catálogo em 20/12/2026 (arquivo
  `Prompt_Catalogo_Vacinas_CCA_Saude.txt`). No ar desde 20/12/2026 às 15h58 (publicação 132,
  `producao` a5aebd15), com o backup e o OK dele, e ligado
  na Serraria às 16h32 do mesmo dia, por escolha dele, e validado por ele às 17h51. Ligado também na Ponta Verde às 18h33, com o OK dele.
- **Apoia-se em:** ADR-0045 (Central do estoque), ADR-0053 (custo médio por CNPJ), ADR-0054 (catálogo fiscal e insumos), ADR-0013 e ADR-0014
  (aplicação e envio à RNDS).
- **Diagnóstico e matriz de equivalência:** `.ai/reports/T-0097-diagnostico.md`.

## 1. O problema

A recepção não abre o catálogo, e quem abre vê cerca de dois registros por tela. Não dá para achar "gripe", comparar marcas, ver preço e
saldo juntos nem saber o que falta no cadastro. "0 apresentações ativas" não diz se faltou cadastrar ou se tudo foi desativado.

## 2. Decisões

### 2.1 As entidades não mudam

Vacina, apresentação e insumo continuam nas tabelas e nos endereços de hoje. As rotas antigas ficam iguais, e a tela antiga continua
funcionando sobre elas. O que é novo entra em tabelas próprias ou em coluna opcional.

### 2.2 Uma leitura só para lista, indicadores e filtros

- A API monta os **fatos** de cada vacina da rede com poucas consultas por conjunto e aplica sobre eles a busca, os filtros, a ordem e a
  contagem. A regra mora em `@sl/contracts` (`catalog-rules.ts` e `catalog-search.ts`) e serve à API, à tela e à API fictícia dos testes.
- Assim, o número do indicador é, por construção, o tamanho da lista que ele abre.
- O catálogo de uma rede tem dezenas ou centenas de itens. O teste de desempenho usa 600 vacinas e 1.200 apresentações. Acima de alguns
  milhares, a busca precisaria ir para o banco.

### 2.3 Cada fonte falha sozinha

Catálogo, estoque, preços e integração são lidos em transações separadas. Se uma falhar, a resposta diz `unavailable` para ela e mostra o
resto. Se a pessoa não pode ver uma fonte, a resposta diz `restricted`. Nenhum dos dois vira zero. Um filtro que depende de fonte fora do ar
não devolve lista parcial: avisa.

### 2.4 Dois modos, separados na API

|                            | Atendimento                             | Gestão                                                |
| -------------------------- | --------------------------------------- | ----------------------------------------------------- |
| Quem entra                 | `stock.read` ou `sales.read` na unidade | `stock.read` na unidade (quem já via o catálogo)      |
| Vacinas                    | só as ativas                            | ativas e desativadas                                  |
| Preço                      | com `sales.read` ou `stock.costs.read`  | igual                                                 |
| Custo e margem             | nunca                                   | com `stock.costs.read`                                |
| Contratos (empresa, preço) | nunca                                   | com `companies.read`                                  |
| Pendências, fiscal, SI-PNI | nunca                                   | sim                                                   |
| Clínica                    | só o publicado                          | o publicado; rascunhos, só para quem gere ou publica  |
| Histórico                  | nunca                                   | `stock.catalog.manage` ou `admin.audit.read`, de rede |

O modo é um parâmetro da consulta, e a API monta a resposta de cada um. Trocar o botão na tela não dá permissão a ninguém. A Recepção e o
Caixa já veem, na venda, as vacinas, os preços e as doses livres da unidade; por isso o Atendimento não precisou de permissão nova.

### 2.5 Disponível é o número oficial do estoque

Disponível = saldo menos reserva, bloqueio, vencido, sobra vencida de frasco aberto e lote recolhido: a mesma partição usada pela venda
(`saleLotSplit`). Tudo em **doses**. O cadastro pendente do saldo inicial aparece à parte, fora do disponível. A venda ainda desconta o que já
foi vendido no dia para aplicar; por isso ela confere de novo.

### 2.6 O preço é da vacina

Preço, pacote, contrato, venda e agenda guardam a vacina. A tela diz "Preço da vacina, vale para todas as apresentações". A escolha da
apresentação só muda o que depende dela: estoque, lote, bula e foto. Preço por apresentação mudaria venda, contrato, pacote e nota, e
precisaria de decisão do proprietário.

### 2.7 Os seis indicadores

| Indicador                | Regra                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Vacinas cadastradas      | As da situação escolhida. Ao lado, as ativas e as desativadas da rede toda                                                       |
| Com estoque disponível   | Alguma apresentação com dose disponível na unidade                                                                               |
| Sem apresentação ativa   | Nenhuma cadastrada, ou todas desativadas (separadas)                                                                             |
| Pendências de integração | Falta o código do SI-PNI (na vacina e em alguma apresentação ativa), falta o fabricante na RNDS, ou há envio com erro registrado |
| Sem preço definido       | Vacina ativa sem preço na unidade nem na rede, ou fora do contrato escolhido                                                     |
| Cadastros incompletos    | Sem apresentação ativa, ou apresentação ativa sem NCM                                                                            |

"Incompleto" usa só o que o CRM já cobra: sem apresentação não há pedido, recebimento nem lote; sem NCM, o catálogo já avisava (ADR-0054). A
lista é curta de propósito e se amplia num lugar só. O banco não aceita preço zero; se um dia aceitar, zero conta como preço definido.

### 2.8 Busca

- Ignora acento, maiúscula, espaço e hífen. Compara nome, sigla, nomes alternativos, marca, fabricante, linha do cartão, nome oficial do
  SI-PNI, códigos (SI-PNI, GTIN, ANVISA) e o identificador interno.
- Ordem: código exato; sigla ou nome exatos; nome alternativo exato; equivalência (linha do cartão, nome oficial); começo de palavra; trecho.
- "Gripe" acha as de influenza porque a linha do cartão se chama "Influenza (gripe)". Nada foi cadastrado por conta própria.
- **Nomes alternativos** ficam em tabela própria, revisáveis, separados do nome oficial. Cada resultado diz por que apareceu.
- Siglas iguais a menos da maiúscula (dTpa e DTPa) aparecem juntas, com aviso para conferir.

### 2.9 Informação clínica

- Cada ficha vale para a vacina ou para uma apresentação e tem **revisões**: rascunho → em revisão → publicada → substituída. A publicada não
  muda mais; corrigir é publicar a próxima.
- Para ir à revisão, a fonte e a data dela são obrigatórias. O CRM não escreve nem sugere conteúdo clínico.
- Escrever: `stock.catalog.manage`. Publicar ou devolver: permissão nova `stock.clinical.publish`, de rede e sensível (MFA), **e** registro
  profissional cadastrado. O registro fica gravado na publicação.
- A permissão nasce só com o Administrador da rede. O responsável técnico recebe um papel com ela. Ninguém cadastra o próprio registro (regra
  de usuários que já existia): quem administra preenche o do responsável técnico.
- Quem escreveu pode publicar, se for o responsável técnico; a ficha mostra os dois nomes. É uma rede pequena, e exigir duas pessoas
  travaria o fluxo. O proprietário pode mudar esta regra.

### 2.10 Bula e foto

- **Bula:** um link `https` por apresentação, com a versão, a data e quem conferiu. Salvar pede confirmar que a pessoa abriu o link; trocar o
  link desfaz a confirmação.
- **Foto:** PNG, JPEG ou WebP até 500 KB, guardada no banco e servida pela própria API. Salvar pede declarar de onde veio a autorização de
  uso. Sem foto, um ícone neutro. A API retira os metadados antes de guardar: a foto do celular costuma levar o local e o aparelho.
- **Duas pessoas ao mesmo tempo:** foto e bula não têm versão. Quem troca ou tira manda `seen`, a hora do que estava vendo. Se outra pessoa
  mudou antes, a API recusa (409) e a tela pede para recarregar.

### 2.11 Tipo de imunizante

Coluna nova e opcional em `vaccines`: vacina, anticorpo monoclonal, imunoglobulina ou soro. Fica vazia até alguém informar. O roxo só
aparece com o tipo confirmado.

### 2.12 Histórico

Vem da auditoria que já existe: vacina, apresentação, nomes alternativos, foto, bula, fichas clínicas e preço da vacina. Não há histórico
antes do primeiro registro, e a tela diz isso. O texto clínico não entra na auditoria, porque as revisões já ficam guardadas.

### 2.13 Voltar ao catálogo anterior

- `CATALOG_WORKSPACE_UNITS` liga a tela nova por unidade (lista de ids ou `*`), como `STOCK_CENTRAL_UNITS`. Vazia, vale a tela antiga.
- Com a tela nova ligada, quem tem `stock.read` pode voltar à anterior pelo menu da página. A escolha fica no navegador.
- As duas telas gravam nas mesmas tabelas. Voltar não desfaz nada. A tela antiga não mostra o que é novo, e não apaga.

### 2.14 Atalhos só levam

Os oito atalhos abrem a tela oficial preenchida, com identificadores na URL e nada pessoal. Nenhum grava. A unidade vai junto: se a unidade
ativa for outra, a tela de destino avisa e não preenche. Só o endereço marcado com `de=catalogo` é tratado como atalho.

## 3. Alternativas recusadas

- **Busca em SQL com `unaccent` e trigramas:** o número do indicador e a lista teriam duas regras, e faltaria extensão no servidor.
- **Copiar o catálogo para uma tabela de busca:** mais um dado para manter em dia, sem ganho neste tamanho.
- **Sinônimos fixos no código:** a equipe não poderia revisar.
- **Preço por apresentação:** fora do pedido e com efeito em venda, contrato, pacote e nota.

## 4. Consequências

- Contratos 0.79.0, migração `20261221090000_m04_catalogo_fichas` (só acrescenta: uma coluna, quatro tabelas, dois índices) e uma permissão
  nova. Quem criou, conferiu ou publicou aponta para `users`, e a eliminação da rede apaga as quatro tabelas antes das pessoas.
- A Recepção e o Caixa passam a ver o item Catálogo no menu nas unidades com a tela nova ligada.
- O responsável técnico precisa de um papel com `stock.clinical.publish` e do registro profissional no cadastro de usuário.
