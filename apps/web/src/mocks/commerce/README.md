# Comércio em memória — T-0012 / T-0014

API fictícia usada pelas fachadas de vendas, caixa, empresas e financeiro do Claude. Dados exclusivamente sintéticos, sem rede própria, sem storage. A loja por tenant é compartilhada no processo; nos E2E, o adaptador HTTP conserva um mundo por contexto de navegador. Não usar como armazenamento de produção.

## Organização

- `store.ts`: autorização por unidade/rede, versões, paginação, relógio, transação síncrona com rollback e `post`, único escritor do livro-razão. Valores são derivados das referências de negócio; não são parâmetros livres do lançamento. Caixa, cofre e trânsito não ficam negativos. Leituras retornam cópias.
- `companies.ts`: CNPJ normalizado/único, contato restrito e leitura auditada, contratos numerados, preços substituídos só no rascunho, transições e vigência pelo dia da unidade. Encerrar preserva direitos de dose.
- `sales.ts` e `sale-rules.ts`: regras 4a, preço contratual, beneficiário opcional para empresa, confirmação, alçadas, cancelamento e devolução. `invoice.ts` emite parcelas e reduz da última parcela sem baixa para a primeira; excesso pago gera crédito antes de reduzir o total.
- `cash.ts`: sessão, abertura, suprimento, sangria pelo trânsito, despesas, contagem cega e conferência. A sessão em uso não expõe esperado/saldo. Quem recebeu não aprova correção; quem decidiu não redireciona devolução.
- `finance.ts`: contas, saldos iniciais, configurações, adquirentes/taxas e categorias; compõe as operações 4b.
- `titles.ts`: títulos, filtros, edição, conferência/aprovação, cancelamento, decisão 28 e revelação auditada de chave com titular. `not_received` cancela o título, anula o pagamento e cancela devoluções pendentes em uma transação.
- `settlements.ts`: baixa simples/agrupada, débito negativo do adquirente, ajuste, estorno por outra pessoa, transferências/depósitos, confirmação e extrato. Um lote gera um movimento; estorno acrescenta outro. S11 mantém o saldo bancário oculto fora da rede.
- `reports.ts`: realizado sem transferências/trânsito, previsto por líquido, vencidos anteriores, trânsito e saldo de vendas a pessoas somente agregado; nove classes de alertas.
- `seed.ts` e `seed-4b.ts`: massa 4a e empresas/contratos, fatura de três parcelas, cartões, PIX atrasado, débito antigo, notas a conferir, aprovação dispensada, contas manuais, devolução e depósito em trânsito. Catálogo/fornecedores são apenas importados das lojas existentes; não criam títulos no M04.

Todos os cálculos financeiros usam centavos `bigint` e as funções de `@sl/contracts`. Parcelas colocam o resto na primeira. Datas mensais preservam o dia original, limitando ao último dia de cada mês.

## Dados pessoais

As respostas financeiras não contêm vacinas. PIX a confirmar usa contraparte genérica e E2E/documento. Lista de empresas não contém contato; detalhe autorizado registra só referência/ator na auditoria. Dados pessoais não entram nos eventos de auditoria.

`paymentKeys` é armazenamento privado do **servidor fictício**, separado das respostas públicas. Guarda apenas chaves sintéticas para simular `revealPaymentKey`, nunca cifragem de produção. Rejeição ou retirada de pedidos, troca de forma, não recebimento e pagamento integral apagam a chave correspondente. No frontend, a chave revelada existe somente no estado local do diálogo e é apagada ao esconder/fechar, nunca em contexto global, storage, URL ou log. O teste inspeciona todo o DOM, inclusive atributos.

## Controles de teste

```ts
resetCommerceStore();
commerceMockControls.latencyMs = 0;
commerceMockControls.now = '2026-11-14T15:00:00Z';
commerceMockControls.memberships[userId] = [
  { roleId: roleIds.unit_manager, unitId },
  { roleId: roleIds.network_admin, unitId: null },
];
```

`getCommerceStore(session)` é acesso de teste ao servidor fictício. `tests/commerce/fixtures.ts` confere saldos contra razão, baixas contra linhas sem estorno, totais de fatura/crédito contra venda, valor do lote e movimentos correspondentes. Testes 4b verificam cada mutação com essas invariantes. Não preparar confirmação bancária alterando status diretamente: usar `createSettlement`.

## Integração com Claude

Fachadas, contratos e adaptador HTTP não foram editados. O relatório T-0014 lista os dados ainda ausentes no contrato: baixas do detalhe do título, regra copiada de cartão e taxas contratuais para sugerir mora. O Financeiro não tem acesso a `sales.services`; opções de itens para gerir contratos precisam de um endpoint permitido a `companies.manage`. A leitura de catálogo também deve respeitar esse perfil, sem ampliar acesso a vendas ou dado de saúde.

Mantidos os comportamentos 4a: alçada efetiva calculada na confirmação; reedição conserva descontos salvos como valores consolidados por item; recibos limitam identificação de terceiros; dias úteis excluem também 24/12 e 31/12. Relatórios de caixa respeitam a contagem cega. Os mocks não são autorização de produção.

## Frente 1 do financeiro — T-0033

- O caixa tem receitas extras com limite/categoria/comprovante, estornos decididos por outra pessoa e retirada de suprimento pendente. Pedidos pendentes impedem submissão, fechamento forçado e recebimento da sangria. `post` acrescenta a receita ou os movimentos inversos; os lançamentos originais ficam no histórico.
- Receita recebida e despesa já paga criam título e baixa na mesma transação. `recordSettlement` é o caminho síncrono compartilhado com a baixa existente, incluindo razão, extrato e rollback. A despesa já paga não pode deixar nem a conta bancária negativa e exige conferência posterior de outra pessoa.
- Modelos mensais ficam em `recurring`: rascunho, a aprovar, ativo, encerrado ou cancelado. Alterar o ativo exige nova aprovação e preserva os títulos. A geração usa o dia original, ajusta meses curtos, respeita início/fim e não repete modelo/vencimento. O mock simula o job na aprovação e nas consultas de modelos ativos, com o relógio `commerceMockControls.now`; não existe temporizador em segundo plano.
- Os alertas `paid_upfront_to_review` e `recurring_to_approve` são acrescentados em `finance.ts`, após as verificações e os alertas existentes de `reports.ts`.
- `front-one.test.ts` cobre as regras e invariantes; `front-one-screens.test.tsx` troca as fachadas no próprio arquivo e cobre os fluxos de interface. Fachadas, contratos e adaptador E2E continuam sob responsabilidade do Claude.

## Exclusão com histórico — T-0034 / contratos 0.23.0

- `reverseTransfer` exige `finance.approve` em ambas as contas (rede para a conta sem unidade); falta de alcance responde `resource.not_found`. Só outra pessoa, que não registrou nem confirmou, estorna uma transferência concluída ou um depósito em trânsito/concluído.
- `post("transfer_reversal")` acrescenta estornos do último movimento ao primeiro: destino, saída do trânsito, diferença, entrada no trânsito e origem. Cada estorno referencia o movimento original e aparece no extrato com a transferência e o novo carimbo. O rollback preserva o registro e o razão se algum saldo protegido ficaria negativo.
- `cancelPrice` exige gestão de preços de rede, aceita só preço futuro e é idempotente quando já cancelado. O preço permanece no histórico, mas não participa do preço vigente nem ocupa a vigência para um novo cadastro.
- Os testes `tests/commerce/record-deletion*.test.*` exercitam permissões, situações, carimbos, concorrência, razão, diferenças de chegada e fachadas das telas.

## Ações do financeiro e fluxo realizado — T-0049

- As telas usam `RecordActions` e `DeleteDialog`, preservando as operações das fachadas. As ações indisponíveis explicam situação, autoria ou permissão. Rascunho de despesa fixa usa a transição de cancelamento disponível, com motivo; o registro permanece no histórico.
- O fluxo realizado exclui saldo inicial, transferências e estornos vinculados a transferências. Quando o estorno referencia um pedido de sangria, o vínculo é encontrado pelo movimento original. Na conta de trânsito entram somente a diferença de chegada e seu estorno, que devolve a perda ou sobra sem contar a volta entre contas.
- `tests/commerce/finance-record-actions.test.tsx` cobre as telas com fachadas espionadas; `record-deletion.test.ts` verifica transferências, depósitos com diferença para menos/mais e estorno da sangria no fluxo realizado.
