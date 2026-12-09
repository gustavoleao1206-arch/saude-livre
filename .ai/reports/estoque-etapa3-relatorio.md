# Estoque de vacinas — relatório da etapa 3, inteligência comercial e financeira (09/12/2026)

Pedido do proprietário: "analisar, modernizar e aprimorar integralmente o módulo de estoque de vacinas", em cinco
etapas (ADR-0045). A etapa 3 (seções 23 a 34 do pedido) cobre:
- as compras inteligentes e a correção da sugestão de compra (erro 7);
- o estoque mínimo automático e a previsão de ruptura;
- a sugestão de transferência entre unidades;
- o comparativo de fornecedores e as cotações;
- os custos, as margens por CNPJ, o simulador de preço e a curva ABC.

**Regra da etapa:** tudo é leitura e sugestão. Nenhuma compra, preço, transferência ou mínimo muda sem uma pessoa: as
telas preenchem os formulários de sempre e alguém confirma.

**Onde está:** branch `feature/claude-estoque-inteligente`, levada à `develop` e à `main` em 09/12/2026 depois da CI verde. Não está em produção: publicar precisa do OK do proprietário e do backup antes da migração `20261209100000`.

## 1. Funcionalidades que já existiam

- **Sugestão de compra** (M14b, `/compras/sugestao`): por unidade e vacina, com a cobertura de 7 a 180 dias, a média
  de 90 dias, o mínimo, os pedidos em aberto e as transferências a caminho; cria o rascunho do pedido, que segue a
  alçada.
- **Mínimo, ideal e máximo** cadastrados à mão por unidade (etapa 1).
- **Pedidos de compra** com alçada de aprovação, envio, recebimento e encerramento (M14).
- **Transferências** entre unidades (M10) e entre CNPJs com o repasse (M10c), pedidas ou enviadas à mão.
- **Custo de entrada** por lote no recebimento (produto, desconto, frete, seguro, outras despesas, IPI e ICMS-ST) e a
  central do estoque com o capital empatado (etapa 1, `stock.costs.read`).
- **Tabela de preços de venda** (M04b), alterada só por quem tem `sales.prices.manage` da rede, e as taxas de cartão
  por adquirente (M06).

## 2. Funcionalidades preservadas

- **Saldo:** `stock_post()` segue como a única função que escreve o saldo; o razão só recebe INSERT. A etapa 3 não
  lança movimento nenhum.
- **Pedido de compra:** o rascunho gerado (pela sugestão ou pela cotação) segue a mesma alçada; nada é aprovado nem
  enviado sozinho, e o pedido não conta como estoque.
- **Mínimos:** gravados só pelo `PUT /stock/minimums` (`stock.settings.manage`); a sugestão só preenche o formulário.
- **Transferência:** pedida ou enviada pelo formulário de sempre, com as regras do envio (lote com mais de 2 dias de
  validade, nada reservado ou bloqueado).
- **Preço de venda:** só na tabela de preços, por quem pode. O simulador e o "preço para a meta" não gravam.

## 3. Funcionalidades melhoradas

- **Sugestão de compra corrigida (erro 7):**
  - **saída líquida:** aplicações menos estornos de aplicação (antes, o estorno não descontava);
  - **agenda:** só de hoje em diante (antes, agendamentos passados ainda contavam);
  - **pacotes:** só as doses ainda dentro do prazo de uso;
  - **lotes:** só as doses que dá para usar antes de vencer (pelo FEFO e pela saída média);
  - **sem contar duas vezes:** a demanda é a MAIOR entre a média e o comprometido (agenda + vendidas), nunca a soma.
- **Sugestão de compra ampliada:** saídas de 30, 60, 90 e 365 dias; o histórico curto avisado; o mesmo período do ano
  anterior (informação); o prazo de entrega real; o fornecedor do último recebimento; o custo estimado (com
  `stock.costs.read`); a data da ruptura, o risco de faltar antes de chegar, o último dia para pedir e a cobertura
  depois da compra; e as doses que outras unidades podem mandar, que saem da compra.

## 4. Funcionalidades novas

As telas foram feitas pelo Codex (T-0078 e T-0079) e revisadas pelo Claude; os pareceres estão em
`.ai/reports/T-0078-review.md` e `T-0079-review.md`.

**Compras e reposição (T-0078)**
- **Sugestão de compra corrigida** (`/compras/sugestao`):
  - a conta da API à vista: demanda, usáveis (sem o que vence antes do uso), pedidos à parte do físico, o que dá
    para transferir, a sugestão antes e depois da transferência e a cobertura depois da compra;
  - a saída em 30, 60, 90 e 365 dias, o histórico curto, a data de ruptura e o "pedir até";
  - o fornecedor e o prazo do último recebimento;
  - os custos só com `stock.costs.read`;
  - "Pedir cotação" abre o diálogo da cotação já preenchido.
- **Cotações** (`/compras/cotacoes`, nova e detalhe):
  - os itens, até 10 fornecedores e o prazo de resposta;
  - a planilha (CSV) e a impressão sem preços, para a clínica mandar por e-mail ou WhatsApp. O sistema não envia;
  - o registro de cada proposta (ou "não cotou"), com frete, prazo, pagamento e validade;
  - a grade comparativa com o menor preço por item e o fornecedor mais barato para tudo;
  - os atalhos de escolha e os rascunhos dos pedidos, um por fornecedor, só depois da confirmação;
  - o cancelamento com motivo.
- **Comparativo de fornecedores** (`/compras/comparativo`): o custo por dose de cada fornecedor nos recebimentos, com
  gráficos e tabelas equivalentes. É só leitura.
- **Mínimo, ideal e máximo sugeridos** (`/estoque/minimos`, painel "Sugestão do sistema"): o nível de serviço, o
  ciclo e o prazo de entrega. "Usar a sugestão" só copia os números para o formulário; quem grava é o "Salvar".
- **Sugestões de transferência** (`/estoque/transferencias/sugestoes`):
  - a origem com sobra ou com doses que venceriam, e o destino com falta;
  - os lotes por validade (FEFO) e os motivos;
  - a compra evitada (estimativa, só com custos);
  - "Pedir estas doses" e "Enviar estes lotes" só preenchem o formulário de sempre;
  - os pares de CNPJs diferentes ficam de fora enquanto a transferência entre CNPJs estiver desligada.

**Resultados (T-0079), um grupo novo no menu do estoque**
- **Rentabilidade** (`/estoque/rentabilidade`, `stock.costs.read`):
  - o realizado do período: receita, CMV, taxa do cartão, tributos, comissões, outros custos, lucro bruto,
    contribuição e as margens. As estimativas levam o selo "Estimativa";
  - o potencial do estoque por vacina: preço vigente, custo médio e último, capital empatado, valor de venda, margem
    bruta, markup, margem de contribuição, preço para a meta (sugestão), situação e alertas;
  - os recortes por unidade, forma de pagamento, avulsa × pacote, mês (gráfico) e fabricante.
- **Simulador de preço**, na própria tela:
  - o custo médio, o último ou um digitado;
  - os percentuais do CNPJ ou digitados, com a origem de cada um;
  - as taxas do débito, do crédito e do parcelado (pela clínica ou pelo emissor) das regras cadastradas;
  - o preço mínimo, o preço recomendado por forma de pagamento e o maior desconto que mantém a margem mínima.
  - Ele não grava nada.
- **Margens e tributos** (`/estoque/margens`): os percentuais por CNPJ, com a versão. A configuração fiscal aparece só
  como referência.
- **Curva ABC** (`/estoque/curva-abc`):
  - os critérios em doses para todos; os em dinheiro só com `stock.costs.read`;
  - as classes, o Pareto e a tabela equivalente.

## 5. Arquivos criados

- **Contratos:** `packages/contracts/src/stock-intelligence.ts` (e o teste), `purchase-quotes.ts`.
- **Banco:** `apps/api/prisma/migrations/20261209100000_estoque_etapa3_compras_e_margens/migration.sql`.
- **API:**
  - `apps/api/src/modules/stock/stock-planning.ts` (as contas de demanda, histórico, prazo e transferência);
  - `stock-intelligence.service.ts` e `stock-intelligence.controller.ts`;
  - `apps/api/src/modules/purchases/purchase-quotes.service.ts` e `purchase-quotes.controller.ts`;
  - os testes `apps/api/test/supplies/stock-intelligence.e2e.test.ts` e `purchase-quotes.e2e.test.ts`.
- **Web, fachada e API fictícia:** `apps/web/src/features/purchases/quotes-data.ts`,
  `apps/web/src/mocks/supplies/stock-intelligence.ts` e `purchase-quotes.ts`, e o teste
  `tests/stock/intelligence-mock.test.ts`.
- **Web, telas:**
  - rotas `compras/cotacoes` (lista, `nova` e `[id]`), `compras/comparativo`, `estoque/transferencias/sugestoes`,
    `estoque/rentabilidade`, `estoque/margens` e `estoque/curva-abc`;
  - `features/purchases/quotes/` (`common`, `create`, `list`, `detail`, `response`, `comparison`, `quotes.css`) e
    `features/purchases/comparison/page.tsx`;
  - `features/stock/replenishment/` (`minimums.tsx`, `transfers.tsx`, `prefill.ts`);
  - `features/stock/profitability/` (`common`, `dashboard`, `simulator`, `settings`, `abc`, `charts`);
  - os testes `tests/supplies/quotes-workflow`, `quotes-accessibility`, `supplier-comparison`,
    `tests/stock/replenishment-transfers` e `profitability-screens`.
- **Documentação:** os prompts, escopos e tarefas T-0078 e T-0079; os handoffs e pareceres; este relatório e
  `estoque-etapa3-conciliacao.sql`.

## 6. Arquivos modificados

- **API:** `purchase-suggestions.service.ts` (o erro 7 e os campos novos), `purchases.service.ts` (o rascunho criado
  pela cotação, com `quote_id`), `purchases.module.ts`, `stock.module.ts`, `schema.prisma`, `core/audit/masking.ts`,
  `core/pagination/cursor.ts` e a purga da rede (`scripts/platform/tenant-purge.ts`, `scripts/lib/tenant-data.sh`).
- **Testes da API:** a matriz de isolamento (`test/isolation/routes.ts`, as 13 rotas novas), RLS, purga (70 tabelas)
  e fixtures.
- **Contratos:** `purchase-suggestions.ts`, `audit.ts`, `problems.ts`, `index.ts`, o OpenAPI gerado e o `package.json`
  (0.53.0).
- **Web:** `features/stock/data.ts` (7 rotas), `src/test/setup.ts`, os mocks do estoque, a API fictícia dos E2E e o
  teste da camada de dados.
- **Web, telas que já existiam:**
  - `features/purchases/list.tsx` e `suggestions/page.tsx` e `table.tsx`;
  - `features/stock/operations.tsx`, `shared.tsx` (o grupo "Resultados") e `transfers/create.tsx` e `list.tsx`;
  - as rotas `estoque/transferencias/pedir` e `enviar` (os parâmetros de preenchimento);
  - os testes `suggestions/page`, `minimums` e `transfers/screens`.
- **E2E:**
  - `e2e/stock.spec.ts`: o teste "resultados" (margens, rentabilidade, simulador e curva ABC);
  - `e2e/supplies.spec.ts`: as telas de compras e reposição e o fluxo da cotação até os rascunhos;
  - `e2e/purchase-suggestions-real.spec.ts`: a cotação pela sugestão e as telas novas contra a API real.

## 7. Alterações no banco

- **Cotações** (tabelas novas, todas com `tenant_id`, RLS forçada e na purga da rede):
  - `purchase_quotes`: a cotação (número por rede, unidade, situação, prazo de resposta, versão);
  - `purchase_quote_items`: as apresentações e embalagens, e o fornecedor escolhido;
  - `purchase_quote_suppliers`: a proposta de cada fornecedor convidado (frete, prazo, condição, validade);
  - `purchase_quote_prices`: o preço por embalagem de cada item na proposta.
  - **Gatilhos:** a cotação só anda para a frente (aberta → pedidos gerados ou cancelada), não se apaga e a versão
    sobe de 1 em 1; com ela fechada, itens, propostas e preços não mudam — **nem por SQL direto**.
- **`purchase_orders.quote_id`:** a cotação de onde o rascunho veio; preenchida só na criação e imutável (gatilho).
- **`stock_margin_settings`:** tributos, comissões, outros custos variáveis e as metas de margem por CNPJ, com versão
  e quem alterou.
- **Permissões do papel da API:** só as colunas que mudam podem ser atualizadas; nada pode ser apagado, menos os preços
  de uma proposta registrada de novo (a auditoria guarda o antes e o depois).

## 8. Migrações

- **O que é:** só a `20261209100000_estoque_etapa3_compras_e_margens`, aditiva. Não muda saldo, movimento, preço,
  pedido nem mínimo.
- **Conciliação:** <<seção 20>>.
- **Produção:** precisa do backup do dono da VPS. A migração da etapa 2 (`20261208160000`) já está no ar desde 09/12,
  01:32.

## 9. APIs

Todas pela sessão, com a unidade validada e a permissão conferida no servidor:
- `GET /purchase-suggestions` (`purchases.write`): corrigida e ampliada (item 3).
- `GET /stock/minimums/suggestions` (`stock.read`): o mínimo, o ponto de reposição, o ideal e o máximo sugeridos, com
  todas as entradas da conta; `canApply` diz se a pessoa pode gravar.
- `GET /stock/transfer-suggestions` (`stock.read` nas duas unidades): sobra × necessidade pelo FEFO, com a compra
  evitada (só com `stock.costs.read`) e `canRequest`/`canDispatch`.
- `GET /stock/supplier-comparison` (`stock.costs.read`): custos, prazos, validade, pagamento e ocorrências por
  fornecedor e vacina, dos recebimentos.
- `GET /stock/margin-settings` e `PUT /stock/margin-settings/:legalEntityId` (gravar: `sales.prices.manage` da rede,
  com versão).
- `GET /stock/profitability` (`stock.costs.read`): o potencial por vacina, o realizado do período e os recortes.
- `GET /stock/abc` (`stock.read`; os critérios em dinheiro pedem `stock.costs.read`).
- `GET` e `POST /purchase-quotes`, `GET /purchase-quotes/:id`, `PUT /purchase-quotes/:id/responses/:supplierId`,
  `POST /purchase-quotes/:id/orders` (gera os rascunhos) e `POST /purchase-quotes/:id/cancel` (`purchases.write`;
  criar exige a `Idempotency-Key`).

## 10. Integrações

- **Compras:** a cotação gera os rascunhos pela mesma rotina do pedido de compra; a alçada, o envio e o recebimento não
  mudaram.
- **Vendas e financeiro:** a rentabilidade lê os preços vigentes, as vendas confirmadas, os pagamentos e as taxas de
  cartão cadastradas. Não escreve nada nesses módulos.
- **Envio da cotação ao fornecedor:** manual (planilha CSV ou impressão). O canal integrado (WhatsApp, e-mail) depende
  da decisão E3; **nada foi simulado**.
- **Configuração fiscal:** aparece como referência nos parâmetros do CNPJ e não entra sozinha na conta (a CBS e o IBS
  de 2026 são alíquotas de teste, e a carga do regime não está lá).

## 11. Automações

- As contas (média, desvio, prazo de entrega, ruptura, sobra, FEFO, margens, curva ABC) são refeitas a cada leitura,
  com os dados do momento. Não há rotina agendada nem cópia de saldo.
- **Nenhuma ação sozinha:** a sugestão não cria pedido; a cotação só gera rascunhos quando a pessoa escolhe; a
  transferência sugerida só preenche o formulário; o mínimo sugerido só preenche o formulário; o preço não muda.
- Ficam na auditoria: a cotação criada, a proposta registrada (com o antes e o depois), os pedidos gerados, a
  cotação cancelada e os parâmetros de margem alterados.

## 12. Testes executados

Todos foram executados em 09/12/2026 com dados sintéticos. O banco era o de teste do estoque
(`sl_integ_estoque_test`); o `sl_test`, o `sl_dev` e a produção não foram tocados.

- **Contratos:** a bateria do vitest, com as funções puras da etapa (`demandOf`, `ruptureDateOf`, `stockLevelsOf`,
  `simulatePrice`, `abcOf`) e os esquemas novos.
- **API:** a bateria completa. Os testes novos:
  - `stock-intelligence.e2e.test.ts`: a sugestão de compra corrigida, os mínimos, as transferências, o comparativo,
    as margens com versão, a rentabilidade e a curva ABC, com as permissões e os dados em dinheiro;
  - `purchase-quotes.e2e.test.ts`: a cotação inteira, a cotação fechada que não muda (nem pelo banco), o 409 e a
    idempotência;
  - a matriz de isolamento entre redes (as 13 rotas novas), o RLS das 5 tabelas e a eliminação de rede (70 tabelas).
- **Web:** a bateria completa do vitest, com:
  - os testes das telas novas: `quotes-workflow`, `quotes-accessibility`, `supplier-comparison`,
    `replenishment-transfers` e `profitability-screens`, mais os ajustes de `minimums`, `suggestions/page` e
    `transfers/screens`;
  - a API fictícia (`intelligence-mock.test.ts`) e a camada de dados (13 casos novos);
  - lint, typecheck e Prettier.
- **E2E com a API fictícia:** todos os specs, no Chromium e no Firefox. Os testes novos rodam em 375, 768 e 1440 px,
  nos temas claro e escuro, com o axe (acessibilidade) e sem rolagem horizontal:
  - "resultados": a rentabilidade sem margens, o cadastro das margens, a rentabilidade, o simulador e a curva ABC. O
    Aplicador não vê a rentabilidade, as margens nem os critérios em dinheiro;
  - "compras e reposição": as cotações, a nova cotação, o comparativo, as sugestões de transferência e os mínimos.
    O teste falha se uma tela cair num estado de erro. "Usar a sugestão" preenche o mínimo sem gravar;
  - "da cotação aos rascunhos dos pedidos" (375 e 1440 px).
- **E2E de ponta a ponta:** a API de produção, o banco de teste e o navegador, com todos os specs. O teste novo
  passa por:
  - "Pedir cotação" na sugestão;
  - a proposta do fornecedor;
  - a geração dos rascunhos pela cotação, conferida pela API (a cotação "ordered" e o pedido em rascunho);
  - as sete telas novas lendo a API real sem estado de erro;
  - o axe e a rolagem nas três larguras e nos dois temas.
- **Segurança:**
  - o scope guard: os 12 arquivos da T-0079 e os 32 da T-0078 estão no escopo;
  - o gitleaks em cada commit;
  - o `pnpm audit --prod --audit-level high`: 1 aviso baixo e os 3 já ignorados. A etapa não trouxe dependência nova;
  - a revisão do diff: nada no storage, nada no console, nenhum paciente nas telas, só ids e doses na URL.
- **Conciliação dos saldos** antes e depois da migração (item 20).

## 13. Resultados

| Bateria | Resultado |
|---|---|
| Contratos | 424 testes passaram (29 arquivos) |
| API | 1.684 passaram e 30 foram ignorados (os de sempre), em 158 arquivos |
| Web (vitest) | 3.406 testes passaram (196 arquivos) |
| E2E com a API fictícia | 372 de 373 na rodada completa. A falha é a corrida do CEP em `organization-receita`, fora do estoque (abaixo). Depois da última correção de texto, os 8 de compras e reposição de novo, todos verdes |
| E2E de ponta a ponta | 96 passaram e 4 foram pulados (condições do dia e do ambiente, fora do estoque), em 9,5 min |
| Conciliação | nenhuma diferença (item 20) |

**O que a verificação achou e já está corrigido:**
1. **Crédito parcelado no simulador** (revisão da T-0079): buscava as faixas nas regras do crédito à vista, que é
   sempre 1 parcela. Agora usa o parcelado pela clínica (faixas) ou pelo emissor (taxa única).
2. **Lista de definições inválida** no realizado (axe, `definition-list`): a nota das estimativas virou `<dd>`.
3. **Rolagem horizontal da página:**
   - os textos para leitor de tela (posição absoluta) dentro das tabelas com rolagem escapavam do contêiner;
   - aconteceu na tabela por vacina (2.641 px numa tela de 1.440) e, com os dados reais, nas tabelas dos recortes da
     rentabilidade sem margens, em 375 px;
   - os contêineres das tabelas do estoque e das cotações agora são `relative`;
   - o E2E com a API fictícia passou a abrir a rentabilidade antes de cadastrar as margens.
4. **Nome da vacina na sugestão de compra:** fica num elemento próprio, ao lado do selo do histórico. O E2E de ponta a
   ponta não achava o nome.
5. **Singular e plural:**
   - "1 vacina" e "1 dose" na curva ABC;
   - "Cotou 1 de 1 item" na comparação das propostas;
   - "Será criado 1 pedido" e "1 de 1 item selecionado" na confirmação dos rascunhos.

**Fora do estoque:** o teste da unidade com endereço (`organization-receita.spec.ts`, "endereço da unidade") falhou
na rodada completa e em 2 de 3 repetições isoladas. A consulta do CEP preenche o logradouro depois que o teste já o
digitou. É a mesma corrida registrada na etapa 2. A branch não mexe em nada que o teste usa; fica como pendência da
tela de unidades.

## 14. Limitações

- **Prazo de entrega:** medido só nos pedidos aprovados que já chegaram no último ano. Sem eles, a sugestão pede o
  prazo na tela e diz que é informado.
- **Capacidade da geladeira:** não está cadastrada; o máximo sugerido não considera o espaço físico (a tela avisa).
- **Sazonalidade:** o mesmo período do ano anterior aparece como informação e não entra na conta (sem um ano de
  histórico, não aparece).
- **Taxa do cartão no realizado:** vem dos títulos do cartão das vendas; o simulador usa as regras cadastradas.
- **Margem de contribuição:** fica vazia, com o motivo, até o gestor cadastrar os tributos e os custos variáveis de
  cada CNPJ (decisão 5 do proprietário).
- **Cotação:** o envio ao fornecedor é manual, e a proposta é digitada por quem recebeu a resposta.

## 15. Dependências externas

Nenhuma nova. Nenhum serviço pago, pacote novo ou chamada externa.

## 16. Pendências técnicas

- **Etapas seguintes:** 4 (gestão sanitária) e 5 (inteligência gerencial), cada uma com o OK do proprietário.
- **Decisões do proprietário** (ADR-0045): os tributos, taxas e custos variáveis de cada CNPJ (decisão 5); o canal
  para enviar cotações (E3); a consulta na SEFAZ (certificado A1); o custo do repasse entre CNPJs (decisão 7).
- **Publicação da etapa 3:** a migração `20261209100000` e as telas, com o OK do proprietário e um backup novo.

## 17. Como usar

1. **Comprar:** em Compras → Sugestão de compra.
   - Abra "Como calculamos" para ver a conta.
   - Ajuste as embalagens.
   - Escolha entre "Criar rascunho do pedido" (com o fornecedor) e "Pedir cotação".
2. **Cotar:**
   - Na cotação, baixe a planilha ou imprima e mande aos fornecedores.
   - Registre cada proposta que chegar.
   - Compare na grade e escolha o fornecedor de cada item (os atalhos ajudam).
   - Gere os rascunhos e confirme. Eles seguem a alçada de sempre.
3. **Comparar fornecedores:** em Compras → Comparativo de fornecedores. Filtre a vacina e o período.
4. **Mínimos:** no menu do estoque → Mínimo, ideal e máximo.
   - Informe o prazo de entrega, se não houver histórico.
   - Use a sugestão de uma vacina ou de todas.
   - Revise e salve.
5. **Transferir:** em Transferências → Sugestões de transferência.
   - Na unidade de destino, "Pedir estas doses".
   - Na de origem, "Enviar estes lotes".
   - Confira e confirme no formulário.
6. **Margens:** no menu do estoque → Resultados → Margens e tributos. Cadastre os percentuais de cada CNPJ.
7. **Rentabilidade e preço:** em Resultados → Rentabilidade.
   - Escolha a unidade e o período.
   - Abra "Ver realizado" de uma vacina.
   - Use "Simular preço" para testar um preço ou um desconto.
   - Mudar o preço continua na tabela de preços (Vendas).
8. **Curva ABC:** em Resultados → Curva ABC. Escolha o critério.

## 18. Evidências (computador e celular)

As capturas vêm do E2E com a API fictícia (dados sintéticos), na branch integrada, com o perfil Administrador, em
1440, 768 e 375 px, nos temas claro e escuro:
- **Rentabilidade** (computador; celular no tema escuro): o resumo com as estimativas marcadas, o potencial por vacina
  com a situação e os alertas, e os recortes;
- **Simulador de preço:** a origem de cada número (da API, do cadastro do CNPJ ou digitado), as taxas do cartão e o
  crédito parcelado pela clínica;
- **Margens e tributos** (celular): os percentuais do CNPJ, com "Parâmetros salvos. Nenhum preço foi alterado.";
- **Curva ABC:** as classes, o Pareto e a tabela;
- **Mínimo, ideal e máximo:** o painel "Sugestão do sistema";
- **Sugestões de transferência** e o **comparativo de fornecedores** (celular);
- **Cotação:** a confirmação dos rascunhos (computador) e os pedidos gerados (celular).

O teste de ponta a ponta confere as mesmas telas com a API real. As imagens foram enviadas ao proprietário junto com
este relatório.

## 19. Medidas de integridade

- **Sem saldo negativo e sem movimento sem auditoria:** a etapa não lança movimento; as regras do saldo e do razão
  continuam.
- **Sem compra automática:** a sugestão e a cotação só criam rascunhos com uma pessoa; o pedido segue a alçada.
- **Sem transferência automática:** a sugestão só preenche o pedido ou o envio.
- **Sem preço alterado sozinho:** o simulador e o preço para a meta não gravam; o preço muda só na tabela de preços.
- **Pedido não é estoque:** os pedidos em aberto entram na conta da compra como "a caminho", nunca como disponível.
- **Reserva não é saída:** as reservas ficam fora da saída média (só aplicações menos estornos).
- **Sem previsão fictícia:** sem histórico suficiente, sem prazo de entrega ou sem custo, o campo fica vazio com o
  motivo; nenhuma média inventada.
- **Sem integração simulada:** o envio da cotação é manual e dito na tela.
- **Cotação fechada não muda**, nem pelo banco (gatilhos), e a cotação não se apaga.
- **Dados pessoais:** nenhuma tela desta etapa mostra paciente; ids e números são os únicos parâmetros de URL.
- **Nenhuma sugestão de aplicar vacina para evitar perda** (pedido, seção 34).

## 20. Conciliação antes e depois da migração

**Onde:** no banco que o E2E de ponta a ponta deixou em 09/12 (`sl_integ_estoque_test`, dados sintéticos de
recebimentos, aplicações, transferências, perdas, inventários, vendas e das etapas 2 e 3).

**O que a etapa 3 gravou ali:**
- 1 cotação, com 1 proposta e 1 preço cotado;
- 1 pedido em rascunho gerado pela cotação (`quote_id`);
- nenhum parâmetro de margem (o teste de ponta a ponta abre a rentabilidade sem margens; o cadastro é coberto pelos
  testes da API e pelo E2E com a API fictícia);
- 5 preços de venda (R$ 620,00 somados), que a etapa só lê.

**Como:** numa transação desfeita no fim (o banco não mudou):
1. a fotografia com a migração;
2. a migração desfeita (o gatilho e a função da cotação no pedido, a coluna `quote_id`, as cinco tabelas novas e as
   funções de guarda), e a fotografia "antes";
3. a migração aplicada de novo pelo próprio arquivo, e a fotografia "depois".

| Fase | Redes | Unidades | Saldos | Físico | Reservado | Bloqueado | Movimentos | Divergências | Inválidos | Pedidos (total) | Doses pedidas | Mínimos (soma) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Com a migração | 1 | 5 | 6 | 49 | 1 | 2 | 25 | 0 | 0 | 3 (R$ 780,00) | 80 | 1 (20) |
| Antes | 1 | 5 | 6 | 49 | 1 | 2 | 25 | 0 | 0 | 3 (R$ 780,00) | 80 | 1 (20) |
| Depois | 1 | 5 | 6 | 49 | 1 | 2 | 25 | 0 | 0 | 3 (R$ 780,00) | 80 | 1 (20) |

**Resultado:**
- **Unidade a unidade:** não há diferença entre as três fases, nos saldos, no razão, nos bloqueios, nos pedidos (e
  nos itens) e nos mínimos.
- **Saldo e razão:** nas 5 unidades, o saldo é igual à soma do razão, no físico, no reservado e no bloqueado.
- **Bloqueios:** nas 5 unidades, o bloqueado é igual à soma dos bloqueios abertos.
- **Preços de venda:** 5 preços e R$ 620,00, iguais com a migração e depois de refazê-la.
- **Conferências:** a `stock_ledger_divergences()` não acha nada, e nenhum saldo é negativo ou impossível.

A migração não mexe em saldo, no razão, nos mínimos nem nos preços. Ela faz três coisas:
- cria as tabelas da cotação e dos parâmetros de margem;
- liga o pedido à cotação;
- cria as guardas da cotação fechada.

O script fica em `.ai/reports/estoque-etapa3-conciliacao.sql`. Na produção, a mesma conferência vale antes e depois
da migração, com o backup do dono da VPS.
