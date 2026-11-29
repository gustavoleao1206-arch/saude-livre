# Revisão da T-0017 (Claude): ajustes da revisão da T-0014-r3

**Parecer: aprovada (19/11/2026).** Commit `9ae564c`, mesclado no `develop`.

A T-0017 corrige os achados do revisor independente na rodada 3 da T-0014, com os contratos 0.6.4.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --files`) | ✅ 16 arquivos, todos no escopo da T-0017 |
| Lint, tipos, Prettier, OpenAPI, segredos, auditoria | ✅ |
| Vitest | ✅ contratos 155, web 1.719, API 958 |
| E2E com mocks e axe (fora do sandbox, porta 3216) | ✅ 215 de 215, na primeira tentativa |

O Prettier acusou na primeira verificação `packages/contracts/src/sales.ts`, por uma linha em branco a mais do commit dos contratos 0.6.4 (do Claude, não do Codex). A correção foi feita no `develop` (`4207f87`).

## Achados da T-0014-r3, um a um

| # | Achado | Como ficou |
|---|---|---|
| 1 | A fila de aprovações lia todas as vendas da unidade para achar as de empresa | Nenhuma leitura de venda: o cartão e o diálogo usam `customerKind`, `invoice` e `total` do pedido. A fatura e a redução aparecem a partir do próprio pedido |
| 2 | Quem recebeu o pagamento via "Aprovar" no cancelamento com devolução | Escondido por `refundPlan[].receivedById` (cancelamento) e `payment.received.userId` (correção). A explicação aparece mesmo sem elegibilidade |
| 3 | Aviso de fatura em venda a pessoa | Só no cancelamento de empresa com a fatura vazia |
| 4 | A confirmação do depósito com diferença ficava escondida só por CSS | Formulário próprio: o botão não é renderizado, e o envio pelo Enter confere o valor de novo e não chama a API |
| 5 | "Aprovar pagamento" para quem mudou o valor | Escondido por `amountChangedBy`, com a explicação |
| 6 | A sugestão de multa e juros podia ser refeita a cada renderização | Seleção memoizada; o formulário é identificado pelos títulos escolhidos e guarda a edição em curso |
| 7 | Leitura de venda por linha na troca de forma da devolução | A venda é lida só ao abrir a troca, com carregamento, erro e a checagem de quem pediu ou decidiu |

**Demais itens do prompt:**
- "Cancelar título" agora fica escondido só para quem lançou (a API aceita quem conferiu);
- os textos dos alertas do mock seguem os da API;
- a revelação da chave PIX no mock segue a API;
- o teste instável de CNPJ e unidade (`tests/admin/screens.test.tsx`) refaz a consulta dentro do `waitFor`.

## Segurança e LGPD

- Nenhum dado pessoal novo na tela nem na URL.
- A fila deixou de ler vendas, o que também reduz o que trafega.
- O depósito mantém a confirmação explícita, o `detail` da recusa (`finance.self_approval`) e a proteção contra envio duplicado.
- A decisão continua sendo da API: as telas só escondem o botão que seria recusado.

## Observações sem bloqueio

- O aviso "Você alterou o valor deste título" aparece também depois da aprovação, enquanto `approvalRequired` for verdadeiro. É só texto; fica para a próxima tarefa de telas do financeiro.
- O formulário de baixa guarda os títulos da abertura. Se outra pessoa mudar um título com o formulário aberto, a API responde com conflito de versão, e basta reabrir.
