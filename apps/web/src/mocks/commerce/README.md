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
