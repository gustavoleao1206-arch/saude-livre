# Comércio em memória — T-0012

API fictícia usada pelas três fachadas do Claude, sem rede própria e sem persistência. Tudo é sintético. Cada tenant tem uma loja; as fachadas compartilham a mesma instância no mesmo ambiente JavaScript. No navegador, navegações Next por links conservam a loja; recarregar o documento reinicia a demonstração. Nos testes, alternar a sessão conserva o tenant. Não usar como armazenamento de produção.

- `store.ts`: autorização por unidade/rede, validação dos contratos, transações síncronas com rollback, relógio, paginação e único escritor do razão (`post`). Os valores de cada lançamento vêm de registros de negócio. Saldos são sempre derivados da soma dos movimentos; as respostas não compartilham objetos mutáveis com o chamador.
- `sale-rules.ts`: preço, rateio do desconto, alçadas, direitos de dose, cancelamento proporcional, devolução e previsão de recebíveis em dias úteis.
- `sales.ts`: serviços/preços/alçadas, venda, recebimentos, pedidos com versão e controle duplo, trocas, devoluções, recibos e alertas.
- `cash.ts`: sessão, abertura em revisão, sangria em trânsito, recebimento no cofre, suprimento, despesas, fechamento cego, recontagem e conferência.
- `finance.ts`: contas, saldo inicial, configurações por unidade, adquirentes/taxas e categorias. Categorias do sistema são imutáveis. A tabela de alçadas é substituída por inteiro.
- `seed.ts`: caixas/cofres, bancos/trânsito, taxas, preços, serviços, vendas em diferentes situações, sessões e sangria pendente. Pacientes são resolvidos pela loja M02; vacinas pela loja de suprimentos M03. Nenhum CPF é copiado para a venda. Chave PIX é descartada após gerar a máscara; o mock não simula armazenamento cifrado de dados reais.

## Controles para testes

```ts
resetCommerceStore(); // limpa tenants, vínculos sobrescritos e relógio
commerceMockControls.latencyMs = 0;
commerceMockControls.now = '2026-11-14T15:00:00Z';
commerceMockControls.memberships[userId] = [
  { roleId: roleIds.unit_manager, unitId },
  { roleId: roleIds.network_admin, unitId: null },
];
```

O relógio respeita o fuso da unidade; o dia do caixa é fixado na abertura. `getCommerceStore(session)` expõe a loja apenas para montar cenários e conferir invariantes nos testes. Uma confirmação bancária da futura etapa 4b pode ser preparada no teste marcando o título original com `status = 'settled'` e `remaining = '0.00'` (a resposta deriva `bankConfirmation` dos títulos); a interface 4a não possui botão para falsificar essa confirmação. Contas a receber/pagar e baixas permanecem fora desta etapa.

`tests/commerce/fixtures.ts` confere o razão independentemente das funções que atualizam os totais, inclusive pagamento/estorno/devolução em dinheiro e os sinais dos movimentos. O operador recebe `CashSessionMine`; consultas de relatório e saldo também recusam a própria sessão de um gerente que opere caixa. O teste de DOM examina texto, todos os atributos e valores de inputs.

## Integração pendente com o Claude

- As fachadas não foram modificadas. Para uso real, continuar a integração C-15a e levar os mocks ao servidor fictício E2E, caso seja necessário compartilhar a loja entre abas ou manter dados após recarga.
- O contrato atual não expõe a alçada efetiva da pessoa nem os vínculos dela à tela de nova venda. A tela informa o percentual efetivo e os padrões; o mock usa os vínculos e a tabela vigente na confirmação. Exibir um aviso antecipado exato para alçadas personalizadas exige dado adicional na fachada/contrato.
- `SaleItem.discountAmount` inclui o rateio e não devolve a entrada original do desconto por item. Na reedição, os valores salvos são conservados como desconto em reais por item e o desconto global começa em zero, explicado no formulário.
- O perfil `caixa` já está no servidor fictício (incluído pelo Claude); os cenários E2E de caixa usam esse perfil.

## Alinhamento da rodada 2

O comportamento segue a API de vendas/caixa integrada em `692e1ec` e as decisões do Claude no prompt T-0012-r2. Pagamentos e troca de beneficiário podem desatualizar pedidos: `saleVersion` é a versão gravada no pedido. Rascunhos aceitam pagador sem CPF/telefone; a confirmação exige os dados. A alçada da troca considera apenas os itens novos.

Planos de devolução aceitam pagamentos ainda não confirmados. Cartão executa sem confirmação bancária: cancela parcelas abertas inteiras da última para a primeira; a sobra vira título a pagar `acquirer_debit`. PIX/transferência ficam pendentes até a execução, que exige a confirmação do pagamento original e cria o título a pagar ao pagador (`origin: refund`), com estado `sent_to_finance`. Apenas devoluções em dinheiro possuem comprovante numerado, como a API. Numeração de recibos de pagamentos e devoluções é separada por unidade. A chave é guardada somente como máscara e apenas nas formas bancárias; títulos guardam direção e contraparte da devolução.

Referências de pagamentos corrigidos são liberadas; NSU é único por adquirente/dia e E2E entre os pagamentos vigentes. A revisão de abertura mantém `openingCounted` e `openingReviewedCounted` na loja. O contrato de resposta atual expõe apenas a contagem original, assim como a API. Fechamento forçado só aceita sessão aberta/em recontagem. Sessão submetida não bloqueia nova abertura em outro caixa. Financeiro consulta sessões/relatórios e recebe sangrias com as permissões correspondentes, excluindo sua própria sessão da conferência cega.
