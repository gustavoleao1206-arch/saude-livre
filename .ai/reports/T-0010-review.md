# Revisão da T-0010 (Claude): ajustes da revisão final da Etapa 3

**Parecer: aprovada na rodada 1 (13/11/2026).**

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --branch`) | ✅ 13 arquivos, todos no escopo |
| Lint, tipos, prettier | ✅ |
| Vitest | ✅ 1.109 testes (28 casos novos) |
| E2E com mocks e axe (fora do sandbox, porta 3210) | ✅ 183 de 183 |

## Leitura dirigida
- **Aprovações (achado ALTO F1):** o cartão mostra:
  - a validade atual e a nova, com o aviso de que vale para a rede;
  - a chave da NF de devolução;
  - o motivo da perda;
  - o link do recebimento no estorno;
  - a apresentação de cada linha do saldo inicial.

  A correção de validade não mostra doses.
- **Erros:** `SupplyError` mostra o `detail` do Problem.
- **Cadeia de frio:** a leitura fora da faixa, ainda sem correção, oferece o bloqueio por excursão também depois de recarregar. O horário da correção vem fixo da leitura original.
- **Mock igual à API:**
  - recolhimentos sucessivos guardam o recebimento de origem;
  - correção de validade com `stock.adjust` em todas as unidades com saldo;
  - falta sai do disponível e depois dos bloqueios;
  - total com recusas;
  - correção de leitura antiga;
  - visão da rede com unidade zerada;
  - alertas de recebimento para quem aprova ajustes, com bonificação.

## Pedidos do Codex, atendidos pelo Claude (`abc5505`, contratos 0.4.4)
1. **`StockRequest.supplier`:** a devolução sem recebimento vinculado mostra o fornecedor. Na integração, o mock e o cartão passaram a usá-lo.
2. **`holdForRecall` guarda o `receiptId`:** com dois recolhimentos sobre uma entrada fora da faixa, o segundo encerramento ainda devolve as doses ao bloqueio de qualidade. Teste na API.
