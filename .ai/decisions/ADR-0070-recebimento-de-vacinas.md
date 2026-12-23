# ADR-0070 — Recebimento de vacinas: conferência por item, identificação explicada e recusa por item

- **Situação:** na `develop` desde 23/12/2026, com o OK do proprietário; falta publicar. Pedido do proprietário de 23/12/2026 (`Prompt_Claude_Recebimento_de_Vacinas_CCA_Saude.txt`).
  Desligada por padrão; ligar é outra decisão dele, por unidade.
- **Apoia-se em:** ADR-0061 (conferência guardada e tela nova do estoque), ADR-0054 (XML guardado e insumos), ADR-0053 (custo médio),
  ADR-0045 (códigos do fornecedor e controle duplo), ADR-0060 (catálogo e busca).
- **Não muda:** o livro do estoque, as rotas, as permissões, o controle duplo, o preço de venda, as conferências já guardadas e a tela atual
  de quem estiver com a variável desligada.

## 1. O problema e a causa

Numa nota, os itens apareciam "Sem apresentação", e a lista "Apresentação que chegou" não trazia as vacinas. Reproduzido com uma nota fictícia de
dois itens, antes de mudar o código:

1. **O catálogo não tinha apresentação ativa daquelas vacinas** (comprovado no teste; em produção, é a causa mais provável, porque o T-0098 registrou
   29 vacinas sem apresentação, e **falta validar no login do proprietário**). A tela já lia todas as páginas do catálogo: a paginação não é a causa. O
   defeito é não explicar: a lista vazia parecia erro.
2. **A apresentação desativada com o mesmo GTIN não aparecia nem era citada** (comprovado).
3. **A sugestão pelo nome quase nunca aparecia** (defeito comprovado). A nota exigia metade das palavras do nome comercial somado ao nome da vacina, que é
   longo: "MARCALFA SERP 0,5ML" não sugeria a apresentação "Marcalfa".
4. **O GTIN da caixa (`cEAN`) e o da unidade tributável (`cEANTrib`) eram tratados como o mesmo**, e um GTIN inválido sumia sem aviso (comprovado na
   leitura do código).
5. **Quantidade e validade vazias no formulário: não reproduzido** em Chromium e Firefox, ao abrir, alternar, voltar, recarregar e retomar. A lista mostra
   a quantidade da nota e o formulário mostra a da conferência; se alguém limpar o campo, os dois ficam diferentes sem explicação. A tela nova mostra
   os dois lado a lado e a origem de cada um.

## 2. Decisões

### 2.1 Uma chave por unidade, sem segundo fluxo
`RECEIVING_REDESIGN_UNITS`, com os ids separados por vírgula, desligada por padrão. Só vale na unidade que já usa a tela nova do estoque
(`STOCK_REDESIGN_UNITS`), porque é a mesma rota, a mesma conferência guardada e a mesma gravação. A regra da conferência (rascunho, casamento,
salvamento, confirmação) fica num lugar só e serve às duas telas. Uma nota começada numa continua na outra.

### 2.2 "Identificado" não é "Conferido"
Identificado: o item tem apresentação. Conferido: uma pessoa concluiu a conferência do item. A marca guarda uma assinatura do que foi conferido
(apresentação, fator, unidade, quantidade, lotes, retenção, recusa, bonificação, pedido e custos). Mudou qualquer um deles, inclusive o fator no
catálogo, a marca cai e a tela pede nova conferência. "Confirmar entrada" só libera com todos os itens conferidos.

### 2.3 Como o item é identificado
1. GTIN da caixa na nota, ou lido na caixa, com uma só apresentação ativa.
2. Código do fornecedor já confirmado antes (e registro ANVISA, como já era).
3. Sugestões por texto, com o motivo de cada uma. **Texto nunca escolhe.**

O preenchimento automático para e pede confirmação (`review`) quando o vínculo existe, mas algo mudou: o GTIN da nota não é o da apresentação, o volume
da descrição difere do cadastro ou da última nota, ou a unidade da nota mudou. O GTIN tributável só vale como o da caixa quando a unidade e a
quantidade tributáveis são iguais às comerciais; fora disso, é sugestão. A apresentação desativada é citada, nunca escolhida.

A regra é uma função pura em `@sl/contracts` (`receipt-match.ts`), usada pela API e pela API fictícia dos testes.

### 2.4 Caixa lida diferente da nota
O item para com o quadro dos dois lados. A pessoa lê de novo, ignora a leitura ou diz que a vacina é a da caixa. Nada é trocado sozinho.

### 2.5 Memorizar é escolha
Cada item tem "Usar este vínculo nas próximas notas", ligado por padrão (é o que já acontecia). Desligado, a correção vale só para esta entrada, e o
vínculo anterior continua. O vínculo passa a guardar a descrição, o GTIN e a unidade da nota em que foi confirmado, para perceber mudança. Os vínculos
antigos ficam sem esses dados até a próxima confirmação: nada é preenchido por suposição.

### 2.6 Recusa por item
Antes, a recusa era uma lista solta no fim da nota, sem ligação com o item, e a pessoa tinha de diminuir a quantidade e refazer o custo à mão. Agora o item leva
a quantidade e o custo **da linha inteira da nota** e quantas doses foram recusadas (`refusal`). A API calcula:
- aceito = quantidade × fator − recusado; os lotes somam o aceito;
- custo do aceito = custo da linha × aceito ÷ total, com arredondamento meio para cima, e cada parcela (produto, desconto, frete…) fecha com ele;
- recusa total: nenhum lote, nenhum movimento e nenhum custo; fica só o registro da recusa;
- o pedido de compra só conta o aceito; a conferência com o XML e com o total da nota usa a linha inteira.
O aceito que não fecha em embalagens inteiras é gravado em doses. As recusas soltas antigas continuam valendo.

### 2.7 A versão da conferência vai na confirmação
`POST /stock/receipts` aceita `draft: { id, version }`. Se outra pessoa salvou depois, 409 `resource.version_conflict`, e nada entra. A nota repetida é
verificada antes, e a mesma `Idempotency-Key` devolve a mesma resposta.

### 2.8 Volume na apresentação
Coluna nova e opcional `volume_ml` ("Volume do frasco ou da seringa, em mL"), só para identificar. **Nunca entra no cálculo de doses.** Apresentações antigas
ficam sem volume até alguém preencher.

### 2.9 Quantas doses vêm na caixa
Continua no cadastro da apresentação (frascos por embalagem × doses por frasco). A tela não aceita um fator avulso no item: seria uma segunda verdade para
o mesmo produto. Quando a caixa não confere com o cadastro, a pessoa escolhe ou cadastra a apresentação certa sem sair do recebimento.

## 3. Banco
Migração `20261225090000_estoque_recebimento_por_item`, só de acréscimo: `vaccine_products.volume_ml`; `stock_supplier_codes.invoice_description`,
`invoice_gtin` e `invoice_unit`; `stock_receipt_refusals.invoice_item_number` e `doses`. Tudo nulo no que já existe. Não há tabela nova.

## 4. Consequências
- Voltar é tirar a unidade da variável e reiniciar. As colunas ficam sem uso, e as conferências abrem na tela atual; campos que ela não conhece
  (recusa por item e marca de conferido) não valem lá, e a pessoa confere de novo.
- Valem para as duas telas: a sugestão por nome corrigida e a separação entre GTIN da caixa e GTIN tributável.
