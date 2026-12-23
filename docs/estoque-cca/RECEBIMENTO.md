# Recebimento de vacinas novo: ligar, homologar e voltar

Decisões no [ADR-0070](../../.ai/decisions/ADR-0070-recebimento-de-vacinas.md). Testes no [parecer da T-0107](../../.ai/reports/T-0107-review.md). A
publicação depende de autorização do proprietário, com backup.

## O que muda na publicação

- **Uma migração**, `20261225090000_estoque_recebimento_por_item`. Ela só acrescenta seis colunas vazias em três tabelas (`vaccine_products`,
  `stock_supplier_codes` e `stock_receipt_refusals`). Nenhuma linha gravada muda.
- **API:** nenhuma rota nova. As de recebimento aceitam mais campos, todos opcionais.
- **Web:** a entrada continua na conferência de hoje até a variável ser ligada.

**Vale nas duas telas, mesmo com a variável vazia:**

- a sugestão pelo nome da vacina, que quase nunca aparecia, passa a aparecer. Continua só sugerindo;
- o código de barras da caixa e o da unidade de imposto são lidos em separado, e um não passa pelo outro;
- corrigir o número do único lote não apaga mais as doses;
- a apresentação ganha o campo opcional "Volume do frasco ou da seringa (mL)" no catálogo.

## Ligar

1. Publique com `RECEIVING_REDESIGN_UNITS` vazia ou ausente. A equipe continua na conferência de hoje.
2. No Coolify, preencha `RECEIVING_REDESIGN_UNITS` com o id da unidade (ou `*` para todas) e reinicie o aplicativo.
3. Entre de novo e abra **Estoque e lotes → Nova entrada**. O título passa a ser "Recebimento de vacinas".

A variável só escolhe a tela, só o web a lê e ela não dá permissão a ninguém. Só vale na unidade que também está em `STOCK_REDESIGN_UNITS`. Desde
23/12/2026, às 12h56, são a Serraria e a Ponta Verde. Comece pela Serraria, com o id dela.

```bash
STOCK_REDESIGN_UNITS='*' RECEIVING_REDESIGN_UNITS='*' pnpm dev
```

## Homologar sem mexer no estoque

Nada do que está nesta lista muda o saldo. O saldo só muda em "Confirmar entrada".

| Passo | Certo quando |
|---|---|
| 1. Abra a nota que já está em conferência | As quantidades, os lotes e as validades são os que estavam guardados |
| 2. Leia o motivo em cada item não identificado | Ele diz se a nota não traz o código, se o código não está no catálogo ou se a apresentação está desativada |
| 3. Toque em **Buscar no catálogo** e procure a vacina | A busca olha o catálogo inteiro. Se não achar, a apresentação não está cadastrada |
| 4. Se faltar, toque em **Cadastrar apresentação** | O recebimento continua aberto, e a vacina já fica escolhida no item. **Isto grava no catálogo** |
| 5. Confira na caixa quantas doses vêm | A conta aparece: "20 embalagens × 1 dose por embalagem = 20 doses" |
| 6. Toque em **Salvar e sair** e depois em **Retomar conferência** | Tudo volta como estava |
| 7. Abra a **Revisão** | As doses, os lotes e o custo por dose são os da nota |

## A primeira entrada de verdade

1. Confira item por item e toque em **Conferir e avançar**. "Identificado" quer dizer que o sistema sabe qual é a vacina. "Conferido" quer dizer que
   alguém olhou a caixa.
2. Na **Revisão**, informe a temperatura, marque a confirmação e toque em **Confirmar entrada**.
3. No comprovante, abra **Ver o lote** e compare as doses com a caixa.

Se a conexão cair ao confirmar, a tela avisa que a entrada pode ter sido registrada. Toque em **Confirmar entrada** outra vez: a entrada não se repete, e
o comprovante aparece.

## Voltar à conferência anterior

Tire o id da unidade de `RECEIVING_REDESIGN_UNITS`, ou deixe a variável vazia, e reinicie o aplicativo. Nada é desfeito:

- as entradas feitas continuam valendo, e as notas em conferência abrem na tela anterior;
- a marca de "conferido" não existe lá: a pessoa confere de novo;
- um item com doses recusadas mostra um aviso. A recusa passa para "Recusado na porta", no fim da lista.

Se o problema estiver na API, corrija para a frente. A migração não precisa ser desfeita: a versão anterior da API ignora as colunas novas.
