# Revisão da T-0009 (Claude): estoque de vacinas, recebimento e cadeia de frio

**Parecer: aprovada na rodada 3 (13/11/2026).**

## Rodadas

| Rodada | O que houve |
|---|---|
| 1 | A execução parou às 10:39, com o fechamento do aplicativo, sem relatório. O parcial (mock com livro-razão, 13 páginas e 48 testes) foi salvo no WIP `7a09489`. |
| 2 (`T-0009-r2`) | Continuação, e o formulário de recebimento passa a usar `stock.receiptOptions` (contratos 0.4.3). Saíram 966 testes. O E2E fora do sandbox teve 170 de 183 aprovados. |
| 3 (`T-0009-r3`) | As 13 falhas do E2E e os 19 achados da revisão independente foram corrigidos. Saíram 1.004 testes, com 182 de 183 aprovados no E2E (a falha é instável e não é desta tarefa; ver abaixo). |

## Conferido pelo Claude (rodada 3, WIP `dad82a6`)

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --branch`) | ✅ 35 arquivos, todos no escopo; fachadas, `lib/**`, contratos e API intactos |
| Lint, tipos, prettier | ✅ |
| Vitest | ✅ 1.004 de 1.004 (estoque: 159 casos) |
| E2E com mocks e axe (fora do sandbox, porta 3209) | ✅ 36 de 36 cenários de estoque (2 temas × 375, 768 e 1440 px). No total, 182 de 183. |
| Falha restante | `patients.spec.ts` 1440 px claro, `color-contrast` nos botões de consentimento. Não foi tocado pela T-0009, e repetido 3 vezes passou nos 33 casos: é o axe medindo durante uma animação. O helper desse spec ainda não usa `toPass`; fica para a integração. |

### Leitura dirigida
- **Recebimento (LGPD):**
  - usa só `stock.receiptOptions`, o catálogo e os equipamentos; não chama fornecedores nem compras;
  - `suppliers.list` aparece só com `suppliers.read` (devolução avulsa), e nunca `get`;
  - o XML não é guardado nem enviado.
- **Contagem cega:** o esperado e a diferença só aparecem fora da situação aberta, e não aparecem em atributos (teste cobre `title`, `aria-*`, `data-*` e `value`).
- **Inventário:**
  - aplica o registro devolvido por salvar, submeter, aprovar e cancelar;
  - as ações ficam desabilitadas durante a recarga;
  - inventário de outra unidade abre só para leitura.
- **Lote em recolhimento:**
  - a liberação é recusada com `stock.lot_recalled`;
  - a perda rejeitada e a sobra de inventário ficam no recolhimento;
  - recolhimento duplicado é recusado;
  - o fabricante é comparado sem diferenciar maiúsculas.
- **Erros por unidade:** iguais aos da API (`access.forbidden` na unidade ativa; `validation_failed` em `unitId` no corpo).

## Revisão independente (só leitura, rodada 2)

Nenhum achado ALTO.
- **MÉDIOS:**
  - fornecedor sumia ao reimportar o XML;
  - contagem usava os lotes da unidade ativa;
  - cancelamento e alertas divergiam da API;
  - fabricante do recolhimento diferenciava maiúsculas;
  - erro da excursão no campo errado;
  - mensagem de resultado perdida;
  - consulta a cada tecla.
- **BAIXOS:** "UN", hash na URL, recolhimento (reservas, duplicado), validade copiada, códigos de erro, rótulos, erros engolidos e testes vacuamente verdadeiros.

Todos foram corrigidos na rodada 3 (prompt `T-0009-r3`, itens 3 a 18).

## Corrigido pelo Claude na API (achado pela revisão)

`daa9737`: a API deixava liberar um bloqueio manual ou de temperatura de um **lote em recolhimento ativo**, e a perda rejeitada e a sobra de inventário voltavam ao disponível. O mock do Codex já recusava. Agora:
- a liberação responde **`stock.lot_recalled`** (409, contratos 0.4.3);
- a perda rejeitada e a sobra ficam num bloqueio novo do recolhimento;
- o encerramento do recolhimento libera esses bloqueios.

Testes: `stock.e2e.test.ts` e `stock-more.e2e.test.ts`. A suíte da API tem 743 testes verdes.

## Para a C-11
- **Fachadas na API real:** paridade de erros, controle duplo, contagem cega e opções do recebimento.
- **Excursão em vários lotes:** hoje são várias chamadas. Uma rota em lote pode entrar se a operação real pedir.
- **Horário do alerta de temperatura atrasada:** continua em 12 h, provisório até o responsável técnico definir.
