# C-14 (Etapa 4b) — plano de execução

_Início em 14/11/2026, autorizado pelo proprietário ("Pode começar"). A proposta é `.ai/architecture/M05-M06-vendas-financeiro.md` (seções 2.1 itens 13–19 e 21, 2.3, 2.4.9–2.4.14, 3.1, 4.1, 4.4 a 4.6). Este arquivo guarda as decisões de implementação e o andamento, para não se perderem entre as sessões._

## Partes

| Parte | Conteúdo | Situação |
|---|---|---|
| 1 | Contratos 0.6.0 (empresas e contratos), permissões `companies.read` e `companies.manage` com o seed, migração das empresas e contratos, API `/client-companies` e `/company-contracts`, isolamento e testes | feita (migração `20261114210000_m05_empresas_contratos`; `test/commerce/companies.e2e.test.ts`) |
| 2 | Venda à empresa pelo contrato: preço do contrato, beneficiário opcional (decisão 9), sem pagamento no balcão, fatura na confirmação (títulos `sale_invoice` pelas parcelas e pelo prazo), cancelamento reduz os títulos da última parcela; o já baixado vira crédito a pagar à empresa | feita, menos o crédito do já baixado (vai com a baixa, na parte 4); migração `20261114220000_m05_venda_empresa`; `test/commerce/company-sales.e2e.test.ts` |
| 3 | Títulos: lista, detalhe, lançamento manual (a receber e a pagar), conferência (`to_review` → `open`), aprovação (outra pessoa, decisão 12), cancelamento (`finance.approve`), chave PIX da devolução (`payment-key`, auditada) | feita (migração `20261114230000_m06_titulos`; `test/commerce/finance-titles.e2e.test.ts`) |
| 4 | Baixas: lote simples e agrupado (empresa ou adquirente, com débitos do adquirente e linha de ajuste), estorno por outra pessoa; transferências entre contas do mesmo CNPJ e depósito pelo trânsito; extrato da conta | feita, com o crédito da empresa e a devolução concluída pela baixa (migração `20261115000000_m06_baixas`; `test/commerce/settlements.e2e.test.ts`) |
| 5 | Contas a pagar das notas do M04 (duplicatas do XML, marcas, aprovação dispensada pela decisão 12, estorno do recebimento cancela os não pagos); fluxo de caixa; alertas da 4b; conferência do razão completa; pendências da 4a (N2 PIX que não chegou, N8 devolução com o Financeiro, S5 titular da chave, S12 NSU do estorno) | feita; N8 e S5 nas partes 3 e 4, S12 pelo alerta do débito do adquirente; N2 pela decisão 28 (migração `20261115010000_m06_pix_nao_recebido`, `POST /finance/titles/:id/not-received`) |

Depois: T-0014 (telas da 4b, Codex), C-15b (fachadas, API fictícia, E2E de ponta a ponta, roteiro), revisão da 4b e homologação.

## Decisões de implementação (parte 1)

- **Empresas** (`client_companies`): CNPJ único na rede (numérico ou alfanumérico, `CnpjSchema`); razão social; nome fantasia, inscrições estadual e municipal, e-mail de cobrança, endereço e contato opcionais. Lista mínima (CNPJ, razão social, nome fantasia, situação) para `companies.read`; o contato só no detalhe, para `companies.manage`, com a leitura auditada (`client_company.contact_viewed`).
- **Busca:** `GET /client-companies?q=` (CNPJ ou nome). A proposta previa `POST /search` para não pôr dado na URL, mas CNPJ e razão social de empresa não são dado pessoal; o filtro por texto fica na URL como nos fornecedores.
- **Contratos** (`company_contracts` + `company_contract_prices`): número por tenant (trava consultiva + maior + 1); unidade responsável; vigência (início e fim opcional); prazo em dias (0–180); parcelas (1–12); multa (%) e juros de mora (% ao mês) só sugeridos na baixa; modalidade `prepaid` (o pós-pago vem com as aplicações, decisão 8); preço por item, único por item.
  - Situações: `draft` → `active` → `ended`; `draft`/`active` → `cancelled` só sem venda (`contract.has_sales`). Edição só no rascunho (preços incluídos). Ativar exige ao menos um preço e a empresa ativa.
  - Quem vê: `companies.read` na unidade do contrato (ou de rede). Quem gere: `companies.manage` (rede).
- **Número do contrato:** sequência por rede (o da venda é por unidade).
- **Banco (`company_contracts_guard`):** transições; termos e carimbo da ativação só mudam no rascunho; a ativação exige preço e trava a empresa para leitura (a desativação simultânea espera); o cancelamento conta as vendas `awaiting_approval`, `confirmed` e `cancelled` (o rascunho não prende o contrato: a confirmação dele é que confere o contrato, na parte 2). Preços: só com o contrato em rascunho (`company_contract_prices_guard`), sem UPDATE (a lista é substituída).
- **FKs da 4a:** `sales.company_id`, `dose_entitlements.company_id`, `finance_titles.company_id` e `finance_titles.contract_id` ganham as FKs; a venda leva a empresa do próprio contrato (FK composta `(tenant_id, contract_id, company_id)`).
- **Encerramento pela data:** não há rotina que encerre o contrato vencido. O contrato ativo fora da vigência aparece com `inForce` falso e recusa venda (`contract.inactive`, parte 2); "encerrado" é sempre um ato de alguém, com motivo.
- **Fica para a parte 2:** o teste de `contract.has_sales` com venda de verdade (a venda à empresa nasce lá).


## Decisões de implementação (parte 2)

- **Pedido da venda:** `customerKind` (`person`, o padrão, ou `company`). Venda a pessoa: `payerPersonId` obrigatório, `contractId` nulo. Venda à empresa: `contractId` obrigatório, `payerPersonId` nulo. O tipo e o contrato não mudam no rascunho (crie outra venda).
- **Beneficiário:** obrigatório na vacina vendida a pessoa; opcional na venda à empresa (decisão 9). O direito de dose fica com o beneficiário, quando há, ou com a empresa (o CHECK da 4a não aceita os dois).
- **Quem vende:** `sales.write` e `companies.read` na unidade da venda. O contrato é da mesma unidade, ativo, na vigência (dia da unidade) e com a empresa ativa; senão `contract.inactive` ou `company.inactive`.
- **Preço:** o do contrato; item fora do contrato → `contract.item_not_covered`. O desconto segue a alçada, sobre o preço do contrato.
- **Confirmação:** trava o contrato para leitura (o encerramento e o cancelamento esperam) e confere tudo de novo. Também na aprovação do desconto.
- **Fatura (decisão 8):** títulos `sale_invoice` a receber da empresa.
  - O total é dividido nas parcelas do contrato, com os centavos que sobram na primeira.
  - Vencimento: o dia da confirmação (na unidade) mais o prazo; as parcelas seguintes, de mês em mês (no último dia do mês quando ele for mais curto).
  - Conta prevista: a de recebimento da unidade.
  - Descrição gerada pelo servidor, sem as vacinas.
  - Cortesia (total zero) não gera título.
- **Cancelamento:**
  - Total, sem nada baixado: `POST /sales/:id/cancel` (`sales.write`) cancela os títulos em aberto.
  - Parcial, ou com algo baixado: pedido de cancelamento com o plano de devolução vazio, aprovado por outra pessoa (`sales.approve`). A aprovação reduz a fatura a partir da última parcela: o título que some é cancelado, e o que fica menor é cancelado e substituído por outro com o valor que sobra (o valor do título não muda depois de lançado).
  - O que já foi baixado e passa do novo total vira conta a pagar à empresa: com a baixa, na parte 4.
- **Troca de itens** na venda à empresa: não nesta etapa (cancelamento e venda nova).
- **Alertas e filtros** de venda sem pagamento: só a venda de balcão.
- **Banco:**
  - o título `sale_invoice` exige a empresa e o contrato;
  - a contraparte "empresa" exige `company_id`;
  - a conferência do razão ganha a soma da fatura × o total da venda.

## Decisões de implementação (parte 3)

- **Lista:** por vencimento (os sem vencimento por último), das unidades com `finance.read`. Filtros por id (empresa, fornecedor, adquirente, venda); "vencido" pelo dia de cada unidade.
- **Lançamento manual:** a receber (categoria de receita) ou a pagar (de despesa); contraparte fornecedor, empresa ou texto; parcelas de 1 a 60, com os centavos na primeira e vencimentos mês a mês. Nasce "em aberto". A idempotência guarda só o id (a contraparte em texto pode ser uma pessoa).
- **Edição:** só os títulos do Financeiro (manual, nota de vacina, sistema anterior), sem baixa; o valor só "a conferir". Fatura, cartão, PIX e devolução mudam pela origem. A edição não desfaz a aprovação (o valor do aprovado não muda).
- **Conferência:** "a conferir" → "em aberto", com a categoria (`finance.category_required`). A aprovação dispensada da nota (decisão 12) entra na parte 5.
- **Aprovação:** só a pagar manual, de nota ou do sistema anterior; outra pessoa, que não lançou nem conferiu (no serviço e no CHECK da 4a).
- **Cancelamento:** manual e sistema anterior, sem baixa, por outra pessoa com `finance.approve` e motivo.
- **Chave PIX da devolução:** `finance.write` na unidade do título; vem com o nome de quem deve recebê-la (S5); auditada sem a chave.
- **Banco:** o sl_app passa a editar o conteúdo e os carimbos; o gatilho limita conteúdo, conferência (uma vez) e aprovação (uma vez, só a pagar).

## Decisões de implementação (parte 4)

- **Lote:** um movimento na conta (`finance_post('settlement')`), com a unidade da conta (caixa e cofre) ou a dos títulos quando é uma só (o extrato por unidade vê a baixa). Conta bancária ou cofre do CNPJ dos títulos; o cofre só para títulos da unidade dele.
- **Agrupada:** só de uma mesma empresa, fornecedor ou adquirente. Na do adquirente, os débitos dele entram negativos (só o principal) e o ajuste tem categoria pelo sinal (despesa se negativo) e nota acima de R$ 1,00.
- **Valor baixado e situação do título:** gatilho das linhas (dono das tabelas); sem nada baixado, volta a "aprovado" (aprovado ou com aprovação dispensada) ou "em aberto".
- **Estorno:** por linha, por outra pessoa com `finance.approve`, com motivo; movimento novo no dia da unidade. A devolução paga não se estorna.
- **Venda à empresa:** o "pago" vem da baixa da fatura; o crédito em aberto é a devolução pendente, e a baixa dele é o devolvido. No cancelamento, a parcela com baixa não se mexe e o que passar vira crédito (`sale_credit`), criado antes de o total cair (o CHECK de totais vale a cada passo). O pedido de cancelamento da venda à empresa não tem plano de devolução.
- **Devolução por PIX ou transferência:** a baixa inteira do título a pagar conclui a devolução e apaga a chave (N8, S8).
- **Transferência:** banco e cofre do mesmo CNPJ; o depósito é só do cofre para o banco, pelo trânsito, e a confirmação com valor diferente exige nota. O caixa só se movimenta pela sessão.
- **Extrato (S11):** quem lê de uma unidade vê só os movimentos dela; o saldo da conta bancária só para a rede (o do caixa e do cofre, para quem lê a unidade).
- **Conferência do razão:** totais da venda à empresa pelas baixas, fatura menos crédito, lote × movimento, título × linhas e estorno × movimento.
- **`finance_apply`:** ganhou as referências do lote e da linha (parâmetros com padrão; as chamadas da 4a seguem iguais). A `finance_post` foi recriada a partir da definição do banco, com os dois ramos novos.

## Decisões de implementação (parte 5)

- **Contas a pagar da nota:** criadas na transação do recebimento, "a conferir", com a contraparte fornecedor e o documento `número/duplicata`. A resposta do recebimento não muda (S20). O leitor do XML do web lê `cobr/dup`; o formulário passa as duplicatas adiante na T-0014 (até lá, a nota entra com um título sem vencimento).
- **Aprovação dispensada (decisão 12):** marca `approval_waived` quando todos os itens pagos têm pedido aprovado e a soma não passa do preço do pedido mais 5 %; a conferência leva direto a "aprovado", e o estorno da baixa volta a "aprovado".
- **Marcas:** recusa na porta e quarentena ou bloqueio na criação; devolução ao fornecedor aprovada nas notas dos lotes devolvidos; estorno do recebimento com título pago.
- **Estorno aprovado do recebimento:** cancela os títulos não pagos (em ordem de id, depois da trava do recebimento).
- **Fluxo de caixa:** realizado pelos movimentos (sem as transferências entre contas e sem a conta de trânsito), previsto pelos títulos em aberto (o cartão pelo líquido), vencidos antes do período, trânsito (sangria e depósito) e as vendas a pessoas só somadas. Sem unidade: as unidades em que a pessoa lê; os movimentos sem unidade, só para a rede.
- **Alertas:** os nove tipos de `FINANCE_ALERT_KINDS`; a divergência do razão só para a rede.
- **S12 (NSU do estorno):** o estorno no cartão gera o débito do adquirente; se ele não aparece no depósito, o título fica em aberto e vira alerta depois de 30 dias.

## Decisão do proprietário (aprovada em 15/11/2026, "aprovo")

| # | Questão | Recomendação |
|---|---|---|
| 28 (N2) | **PIX ou transferência do balcão que nunca chegou** (código errado, PIX não feito): hoje o pagamento fica "a confirmar" para sempre; a devolução que depende dele espera, e a correção do pagamento só vale com a sessão aberta. | O Financeiro (outra pessoa com `finance.approve`, que não recebeu o pagamento) marca o título como **"não recebido"**: o título é cancelado, o pagamento é anulado como uma correção (a venda volta a ter saldo em aberto) e a devolução pendente sobre ele é cancelada junto. O alerta `counter_pix_unconfirmed` (3 dias) avisa antes. Fica auditado. |

**Implementação da decisão 28:** `POST /finance/titles/:id/not-received` (`finance.approve`, rede). Na mesma transação (venda → título → pagamento): o título do PIX ou da transferência é cancelado com a marca `not_received`; num comando só, a devolução pendente sobre o pagamento é cancelada (situação nova `cancelled`, com a chave apagada) e o pagamento é anulado como correção (`not_received_title_id`). O banco confere que o título é do pagamento, foi cancelado como "não recebido" por quem grava a anulação e que essa pessoa não recebeu o pagamento.


## Ajustes da revisão da T-0014 (contratos 0.6.1, 15/11/2026)

- **Pedidos do Codex** (relatório da T-0014, seção 5), conferidos:
  - o detalhe do título traz as linhas de baixa (com o id para o estorno) e, na fatura de empresa, a multa e os juros do contrato (`lateCharges`); a conta sugerida fica em `suggestLateCharges()` nos contratos;
  - `GET /sale-services` aceita `companies.manage`, para quem monta os contratos;
  - a venda à empresa mostra a razão social na lista (o nome fantasia fica no detalhe);
  - a regra do adquirente não é copiada no título (o banco guarda a taxa e o líquido), e a conta bancária sem unidade padrão continua só para a rede (S11).
- **Achados da revisão independente do mock** que eram da API:
  - **estorno:** o estorno da baixa que deixaria o pago da venda abaixo do devolvido e do pendente (fatura com crédito) dava 500 no CHECK `sales_totals_check`; agora é `finance.invalid_transition` com a explicação;
  - **linha da baixa:** só o débito do adquirente entra negativo; desconto e retenções que passam do valor da linha são recusados (`lines.N.discount`);
  - **alerta `title_overdue`:** usa o dia de cada unidade, como o `overdue` do título (antes, o dia UTC);
  - **texto do crédito:** "Crédito do cancelamento da venda nº N" (antes saía "da da").

## Decisão 28 estendida (aprovada em 15/11/2026, "estender")

- **Caso:** o PIX do balcão foi baixado, a devolução por PIX foi executada (ficou "com o Financeiro") e a baixa do PIX foi estornada depois. Na marcação de "não recebido", a devolução e o título a pagar dela continuavam abertos, e o sistema devolveria um dinheiro que não entrou.
- **Regra:**
  - a devolução ainda não paga (`pending`, ou `sent_to_finance` com o título a pagar sem baixa) é cancelada junto;
  - o título a pagar dela é cancelado antes, com a marca `not_received`;
  - a devolução já paga (feita, ou com o título baixado em parte) impede a marcação: `finance.invalid_transition`, com a orientação de cobrar o cliente por conta a receber. A baixa da devolução não se estorna (2.4.10).
- **Banco:** migração `20261115020000_m06_nao_recebido_devolucao`. A trava da devolução aceita `sent_to_finance` → `cancelled` só com o título a pagar dela cancelado como "não recebido" e sem baixa.
- **Testes:** `test/commerce/settlements.e2e.test.ts`, no bloco da decisão 28.

## Revisão independente da API da 4b (15/11/2026)

- **Relatório:** `.ai/reports/etapa4b-revisao.md`. Três revisores só de leitura; cada achado foi conferido pelo Claude.
- **Correções:** migração `20261115030000_m06_revisao_4b` (em transação) e os serviços da API. As principais:
  - extrato do caixa em uso: `cash.session_active`;
  - decisão 12 blindada: a dispensa cai com o valor, e quem mudou não aprova;
  - cancelamento com parcela paga em parte: recusado;
  - lote lançado não recebe linha nova;
  - devolução por PIX só com o pagamento confirmado;
  - alertas por tipo;
  - travas do banco no tipo da conta, na inclusão do título e nos gatilhos deferidos.
- **Decisões pendentes do proprietário:** seção 3 do relatório. São elas: teto de juros, multa e desconto; controle duplo do depósito com diferença; abatimento; busca de MEI; reparcelamento.

## Decisões 29 a 32 (aprovadas em 15/11/2026, "aprovo recomendações"; contratos 0.6.2)

- **29, teto da baixa:**
  - **Livre na conta a pagar:** nenhum juro nem multa (fornecedor e nota não trazem encargos).
  - **Livre na conta a receber:** desconto + retenções até 5 % do principal.
  - **Acima do livre:** a linha exige a autorização no título, dada **antes** por outra pessoa com `finance.approve` (valor máximo e motivo), e quem registra a baixa não pode ser quem autorizou.

  A baixa continua numa operação só; a aprovação depois da baixa exigiria um lote "pendente" no razão. O serviço e a trava da linha no banco conferem a regra, e os encargos e descontos entram na auditoria.
- **30, depósito com diferença:** confirmado por outra pessoa, que não o registrou (API e CHECK).
- **31, abatimento:**
  - `POST /finance/titles/:id/write-off`, só nos títulos do Financeiro pagos em parte;
  - quem faz é outra pessoa com `finance.approve`, que não lançou o título nem registrou baixa dele;
  - o título fica "baixado" com o abatido à parte (`written_off_*`), e a baixa dele não se estorna depois.
- **32, empresa:**
  - a busca por texto vai em `POST /client-companies/search`; a fachada do web escolhe a rota sozinha;
  - na auditoria, o CNPJ aparece mascarado.
- **Migração:** `20261115040000_m06_decisoes_29_32`, em transação.
- **Telas:** com o Codex na T-0014-r3.
- **33, reparcelamento:** fica para depois da homologação.

## Pendências baixas da revisão da 4b (16/11/2026; contratos 0.6.3)

- **S6:** `Idempotency-Key` obrigatória nas transições de título, contrato e empresa, com repetição pelo id (o padrão da 4a).
- **S7:** a idempotência das transferências guarda só o id (`getTransfer`).
- **S8:** CNPJ da unidade em todo evento da auditoria (migração `20261116000000_audit_cnpj`).
- **N12:** total à parte dos títulos sem vencimento no fluxo de caixa.
- **D9:** texto do ADR-0011 com a ordem real das travas.
- **Decididos sem mudança:**
  - **N8:** a conta com unidade padrão é daquela unidade.
  - **"Vendido × recebido" das empresas:** o recebido da empresa fica no fluxo de caixa.
- **Seguem pendentes:**
  - **S9:** o contato da empresa nas respostas de cadastro e edição;
  - **D5 e S11:** cancelamento por origem e marcas além da dispensa, só pela API;
  - **D12:** estorno do ajuste do adquirente;
  - **devolução `pending` → `cancelled`:** só o CHECK de totais segura, sem condição no banco.

## Pendências da revisão da 4b (17/11/2026)

- **S9:** a desativação e a reativação da empresa devolvem o contato; a leitura entra na auditoria (`client_company.contact_viewed`), como no detalhe.
- **D5/S11:** as marcas do título só crescem; a única que sai é a dispensa da aprovação, quando o valor muda.
- **D12, em parte:** a devolução pendente só se cancela com o título do PIX ou da transferência cancelado como "não recebido" (decisão 28).
- **Migração:** `20261117000000_m06_travas_marcas_devolucao`.
- **Seguem pendentes, de propósito:**
  - **D12, ajuste do adquirente:** não tem estorno. Estornar todas as linhas de um repasse deixa o ajuste na conta. O estorno dele pede um tipo novo de lançamento no razão para um caso raro; fica para depois da homologação. **Resolvido na 0.78.0 (ADR-0059 §3.6):** o ajuste volta junto com a última linha estornada, no mesmo lançamento.
  - **D5, cancelamento por origem:** só na API. A venda, o cartão, a devolução e a nota cancelam os títulos por caminhos legítimos diferentes, e a regra no banco teria de repetir cada um.
