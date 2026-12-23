# Tela nova do estoque: ligar, conferir e voltar

Decisões no [ADR-0061](../../.ai/decisions/ADR-0061-estoque-tela-nova-e-conferencia-guardada.md). Testes no
[parecer da T-0098](../../.ai/reports/T-0098-review.md). A publicação depende de autorização do proprietário, com backup.

O recebimento de vacinas tem uma tela mais nova, com chave própria: [RECEBIMENTO.md](./RECEBIMENTO.md).

## O que muda na publicação

- **Uma migração**, `20261221180000_estoque_conferencia_da_nota`. Ela só cria a tabela `stock_receipt_drafts`. Nenhum lote, movimento, saldo,
  custo ou cadastro é alterado.
- **API:** rotas novas em `/api/v1/stock/receipt-drafts`. `POST /stock/receipts/match` passa a aceitar a nota de um fornecedor sem cadastro. As
  outras rotas continuam iguais.
- **Web:** `/estoque` e `/estoque/recebimentos/novo` continuam com as telas de hoje até a variável ser ligada.

## Ligar

1. Publique com `STOCK_REDESIGN_UNITS` vazia ou ausente. A equipe continua na tela de hoje.
2. No Coolify, preencha `STOCK_REDESIGN_UNITS` e reinicie o aplicativo:
   - um ou mais ids de unidade, separados por vírgulas, para começar por uma unidade; ou
   - `*` para todas.
3. Entre de novo e abra **Estoque e lotes**.

A variável só escolhe a tela e só vale onde `STOCK_CENTRAL_UNITS` também está ligada. Ela não dá permissão a ninguém, e só o web a lê. No
desenvolvimento, sem a variável, também vale a tela anterior.

```bash
STOCK_REDESIGN_UNITS='*' pnpm dev
```

## Conferir depois de ligar, sem gravar nada

| O quê | Onde | Certo quando |
|---|---|---|
| Saldo | "Disponíveis" e "Reservadas" no topo | São iguais aos da central anterior na mesma unidade |
| Composição | Clique numa vacina com dose | As partes somam o saldo físico, e os lotes são os mesmos de **Lotes e restrições** |
| Sem saldo | "Sem saldo" no fim da lista | O total é o de vacinas ativas sem dose |
| Custo | Um login do Aplicador | Não aparece custo nem margem |
| Unidade | Troque a unidade na tela | A lista, os avisos e as notas em conferência são os da outra unidade |

Enviar um XML em "Nova entrada" **grava** a conferência, sem mexer no saldo. Para desfazer: Opções da conferência → **Descartar conferência**.

## A primeira entrada de verdade

1. **Nova entrada → Enviar a nota**, com o XML.
2. Resolva as pendências de cada item. Em "Sem unidade definida", confira na caixa se "UN" ou "SER" é embalagem, frasco ou dose.
3. Em **Revisão**, informe a temperatura e confirme.
4. Compare as doses em **Estoque** com a caixa.

Se a conexão cair, a tela avisa "Ainda não guardada". Pode sair da conferência e voltar pela lista, mas não feche nem recarregue a aba antes de
aparecer "Guardada".

As vacinas sem apresentação cadastrada aparecem como "Sem apresentação". Quem gere o catálogo cadastra dali mesmo, e a conferência continua
guardada. Doses por frasco e frascos por embalagem não vêm da nota: quem cadastra informa.

## Voltar à tela anterior

- **Uma pessoa:** Mais ações → **Usar a central anterior**. Vale só naquele navegador. Na central, o mesmo menu traz a tela nova de volta.
- **Uma unidade ou todas:** tire o id da lista, ou deixe a variável vazia, e reinicie o aplicativo.

Voltar não desfaz nada. As duas telas usam os mesmos dados. Uma conferência aberta fica guardada e reaparece quando a tela nova for ligada outra
vez. Se a nota entrar pela tela anterior, a conferência dela some sozinha.

Se o problema estiver na API, corrija para a frente. A migração não precisa ser desfeita: a versão anterior da API ignora a tabela nova.
