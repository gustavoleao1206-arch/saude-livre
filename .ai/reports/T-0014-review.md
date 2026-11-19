# Revisão da T-0014 (Claude): telas da Etapa 4b — empresas e contratos, venda à empresa e financeiro

**Parecer: aprovada na rodada 3 (18/11/2026).** Commit `9b9e030`, mesclado no `develop` em `9ec4e96`. Os ajustes da fila de aprovações e do depósito seguem na T-0017.

## Rodadas

| Rodada | O que houve |
|---|---|
| 1 | Entrega completa sobre os mocks, sem commits: 53 arquivos, 1.608 testes, E2E escrito (o sandbox bloqueou a porta). O Claude salvou a entrega no WIP `207e547`, corrigiu `/empresas` no `session-gate` (`d2c73ea`), mesclou o `develop` com os contratos 0.6.1 (`256d67e`) e fez um ajuste mínimo no mock para compilar (`9eafa04`). |
| 2 (`T-0014-r2`) | Interrompida pelo limite de uso do Codex em 15/11 (WIP `076e384`). |
| 3 (`T-0014-r3`) | Conclusão da rodada 2, decisões 28 a 32 e regras da revisão independente (contratos 0.6.2 e 0.6.3), depois da mescla do `develop` (`84af913`). Aprovada. |

## Conferido pelo Claude (rodada 1)

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --branch`) | ✅ 53 arquivos, todos no escopo de T-0014 |
| Lint, tipos, prettier | ✅ |
| Vitest | ✅ contratos 149, web 1.608 (com o `session-gate` corrigido), API 950 |
| OpenAPI em dia, auditoria de dependências | ✅ |
| E2E com mocks e axe (fora do sandbox, build de produção) | ❌ 210 aprovados e **5 falhas** em `commerce-4b.spec.ts`. Os testes procuram o filtro pelo rótulo exato, mas o nome do campo inclui a opção escolhida. O axe da 4b passou nas 6 combinações. |

## Pedidos do Codex (relatório, seção 5)

| Pedido | Decisão |
|---|---|
| `/empresas` na lista de rotas com sessão | Feito pelo Claude (`d2c73ea`). |
| Histórico de baixas e regra do cartão no título | Contratos 0.6.1: o detalhe do título traz `settlements`. A regra do cartão não é copiada no título: o banco guarda a taxa e o líquido, que já estão no contrato. |
| Multa e juros do contrato (N24) | Contratos 0.6.1: `lateCharges` na fatura e `suggestLateCharges()`. |
| Serviços no contrato para o Financeiro | Contratos 0.6.1: `GET /sale-services` aceita `companies.manage`. |
| Conta bancária sem unidade para a unidade (S11) | Sem mudança: só a rede a vê na lista. A rede define a unidade padrão da conta quando a unidade precisa do extrato. |
| Razão social na lista de vendas | Contratos 0.6.1: `companyName` traz a razão social. |

## Revisão independente

**Segurança e LGPD (só leitura).** Nenhum vazamento encontrado. Foram conferidos:
- as 12 páginas novas com `requireSession()`;
- nenhuma vacina nas telas do financeiro;
- o contato da empresa só para quem gere;
- nada pessoal na URL;
- a chave PIX só no estado local, saindo do DOM ao fechar;
- o controle duplo;
- dinheiro em centavos inteiros.

Ajustes que vão para a rodada 2:
- escrita pela unidade do título;
- "Baixar" na conta sem aprovação;
- seletores de unidade só com as unidades permitidas;
- leituras de venda desnecessárias (uma por linha);
- duplicatas velhas no recebimento;
- filtros sem a opção vazia;
- o atalho do Financeiro para a conferência de caixas.

**Mock contra a API (só leitura).**
- **Igual à API:** a maioria das regras, de contratos a fatura, títulos, baixas, transferências, fluxo, alertas e razão.
- **Diferenças, levadas à rodada 2:**
  - estorno com crédito;
  - "não recebido" com a devolução que já está com o Financeiro;
  - `companies.read` na venda à empresa;
  - data do débito do adquirente;
  - visão do título;
  - códigos de erro.
- **Achados que eram da API**, corrigidos pelo Claude em `7cfc0f2`:
  - o estorno que deixaria o pago abaixo do devolvido dava 500;
  - aceitava linha de baixa negativa fora do débito do adquirente;
  - o alerta de vencido usava o dia UTC;
  - o texto do crédito saía "da da venda".

## Para o proprietário

**Respostas de 15/11/2026:**
- a rodada 2 espera o limite do Codex voltar (18/11). A rodada parcial está salva no WIP `076e384`, com 10 erros de tipo pendentes;
- a decisão 28 foi **estendida**, como descrito abaixo, e já está implementada pelo Claude (`C-14-execucao.md`).

- **Decisão 28, caso de borda:**
  - Hoje o "não recebido" cancela só a devolução **pendente** sobre o pagamento.
  - Se a devolução por PIX já estava com o Financeiro (o PIX tinha sido baixado e a baixa foi estornada depois), a devolução e o título a pagar continuam abertos.
  - Decidido e implementado: a devolução que ainda não foi paga é cancelada junto, com o título a pagar dela. Se ela já foi paga, a marcação é recusada (a baixa da devolução não se estorna) e o Financeiro cobra o cliente por conta a receber.

## Conferido pelo Claude (rodada 3)

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --files`, 32 arquivos) | ✅ todos no escopo de T-0014 |
| Lint, tipos, prettier, OpenAPI, auditoria | ✅ |
| Vitest | ✅ contratos 155, web 1.706, API 958 |
| E2E com mocks e axe (fora do sandbox, porta 3216) | ✅ 215 de 215, os 13 da 4b incluídos, na segunda tentativa (a primeira parou no aviso de versão do Next.js) |
| Revisor independente (só leitura) | LGPD, `canAt`, decisões 28 a 31, filtros e leituras de venda conferidos. Achados que vão para a T-0017: (1) a fila de aprovações lê todas as vendas da unidade para achar as de empresa; (2) quem recebeu o pagamento vê "Aprovar" no cancelamento com devolução (a API recusa); (3) aviso de fatura em venda a pessoa; (4) a confirmação do depósito com diferença fica escondida só por CSS; (5) "Aprovar pagamento" não se esconde de quem mudou o valor (o contrato não trazia o campo); (6) frágil: a sugestão de multa e juros pode ser refeita; (7) leitura de venda por linha na troca de forma da devolução |

Contratos 0.6.4 (Claude): o pedido de venda traz `customerKind`, `invoice` e `refundPlan[].receivedById`; o título traz `amountChangedBy`. Com isso, a T-0017 resolve os achados 1, 2, 3 e 5 sem ler vendas.
