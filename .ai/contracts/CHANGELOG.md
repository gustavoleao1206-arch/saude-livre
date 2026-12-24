# Changelog dos contratos (`@sl/contracts` / OpenAPI)

## 0.97.0 — 2026-12-23 (sala de vacinação por atendimento e Visão geral da gestão)

ADR-0074, T-0111, pedido do proprietário de 23/12/2026. Migração `20261228090000_m08_transferencia_do_atendimento`: uma tabela nova, vazia.
Nenhuma linha existente muda. Só acréscimos: quem usa a 0.96.0 continua funcionando.

### Novo (`vaccination-room.ts`)
- `POST /vaccination-center/room/query`: a sala, uma linha por atendimento da agenda, com as doses agrupadas. Etapas `waiting`, `in_service`,
  `expected`, `purchase` (compra de hoje fora de qualquer atendimento; com `appointmentId` quando a pessoa já tem um hoje) e `started` (iniciados no
  período, até um ano). `counts` são os totais da unidade; `matches`, os da busca e dos filtros; `next`, o primeiro da fila.
- `GET /vaccination-center/attendances/:id`: o atendimento por inteiro, com permissões, alertas, vendas, transferências e, em `purchases`, o que a pessoa
  comprou hoje e ficou fora dele. Leitura auditada.
- `POST /vaccination-center/attendances/:id/transfer` (`Idempotency-Key`): outra pessoa assume, com a versão e um motivo da lista.
- `GET /vaccination-center/doses/:id/outcome?unitId=`: o que houve com uma gravação sem resposta. Só leitura.
- `GET /vaccination-center/professionals`: as opções do filtro de profissional.
- `POST /vaccination-center/overview` e `POST /vaccination-center/overview/revenue`: os números da gestão, por unidade, e a lista que justifica o
  faturamento (`dashboard.management.read`). `VACCINATION_OVERVIEW_METRICS` diz quais filtros mudam cada número.
- Problemas `attendance.not_in_service` (409), `attendance.taken` (409) e `attendance.mismatch` (422).
- Auditoria: `vaccination_center.attendance_viewed` e `appointment.service_transferred`.

### Mudou (acréscimos opcionais)
- `ApplicationCreateRequest.appointmentId`: com ele, a API confere o atendimento, a pessoa, a unidade e o responsável. Sem ele, como antes.
- `VaccinationQueueRequest.origin` aceita também `private` e `company`; `VaccinationDose.originKind` diz a origem.
- `VaccinationHistoryRequest` ganha `professionalId`, `origin` e `payment`.

## 0.96.0 — 2026-12-23 (Pacientes: a lista com a busca junto)

ADR-0073, T-0110, pedido do proprietário de 23/12/2026. Sem migração. Só acréscimos: nenhuma rota ou formato existente muda.

### Novo
- `POST /patients/directory` (`patients.read`) → `PatientDirectoryPage`: a lista e a busca numa consulta só. O corpo é o de `GET /patients`
  (`page`, `pageSize`, `status`, `initial`, `registeredUnitId`) mais `query`, opcional: nome, CPF, CNS ou telefone da pessoa **ou do
  responsável com vínculo ativo**. O termo vai no corpo, nunca na URL. `total` sai da mesma consulta da página.
  - Com `patients.list` na unidade: o termo é opcional, com todas as páginas.
  - Só com `patients.read`: o termo é obrigatório (400 em `query`), vêm até 50 (`truncated`) e não há página seguinte (400 em `page`).
- `PatientDirectoryItem`: o item da lista mais `pendingIssues` (as pendências do cadastro, com o texto), `pendingIssuesChecked` (`false` quando
  alguma conferência não foi feita: a tela diz "Não informado", e não "Sem pendências") e `guardianMatch`.
- `PatientGuardianMatch`: por que a pessoa apareceu quando o termo não é dela. `guardian` traz o nome, o parentesco e se é responsável legal;
  `mother_on_record` é o nome da mãe escrito na ficha do menor, que não é vínculo.

### Limites e auditoria
- Cada consulta conta uma busca no limite por hora, como `GET /patients` e `POST /patients/search`. A busca por identificador sem resultado
  conta no limite do dia.
- Auditoria: `patient.listed` (sem termo) ou `patient.searched` (com termo), com o tipo do termo, a quantidade e os filtros usados. Nunca o
  termo nem nomes.

## 0.95.0 — 2026-12-23 (DATASUS: a correção como retificação oficial e o prazo no sino)

ADR-0072, T-0109. Migrações `20261227090000` (duas colunas vazias em `rnds_outbox`, regras do banco) e `20261227100000` (dois CHECKs da central
de avisos). As versões 0.93.0 e 0.94.0 são de outras entregas (recebimento de vacinas e boletos nas notas).

### Novo
- `RectificationOptions.officialEffect` (`GET /applications/:id/rectification`): o que a correção faz com o registro oficial da dose, para
  a tela dizer antes de gravar: `first_send`, `replace`, `checking`, `already_replaced`, `other_system`, `before_start` ou nulo (dose sem
  envio). Os textos estão em `RECTIFICATION_OFFICIAL_EFFECT_MESSAGES`.
- Situação `corrected` ("Corrigida por outro registro") no envio ao DATASUS: o registro aceito que depois foi corrigido na Central. Sem
  grupo: não pede ação nem entra em "Confirmadas".
- `OfficialRecordDetail.correctedById`: em `corrected`, o registro que nasceu da correção.
- Evento `unchanged`: a correção não mudou nenhum dado oficial, e nada foi enviado.
- Central de avisos: origem `official_records` ("Envio ao DATASUS"), tipos `send_late` e `send_due_soon`, e as rotinas
  `official_record_late` e `official_record_due_soon`, ligadas e sem prazo próprio (vale o oficial).

### Mudou
- `OfficialRecordDetail.localId`: na correção que vai como retificação, é o identificador do registro original, que a RNDS já conhece.
- `OfficialRecordDetail.versions`: as versões do registro na RNDS, mesmo quando nasceram de aplicações diferentes.
- `POST /applications/:id/rectification`: a dose já aceita gera uma retificação oficial, e não mais um pedido de exclusão e um registro novo.
  O pedido e a resposta não mudam.

### Corrigido
- `StockCenter.kpis.money.grossProfit` aceita valor negativo. A API já o devolvia com sinal quando o preço não cobria o custo, e a tela
  recusava a resposta inteira.

### Atenção
- `PUT /notification-settings` pede todas as rotinas: agora são 13.

## 0.94.0 — 2026-12-23 (boletos vinculados à nota em Contas a pagar)

ADR-0071, T-0108, pedido do proprietário de 23/12/2026. Migração `20261226090000_m06_boletos_vinculados`: quatro tabelas, duas funções e
duas travas atualizadas. Nenhuma linha existente muda. A 0.93.0 é do recebimento de vacinas (T-0107).

### Novo (`boleto-linking.ts` e `boleto-plan.ts`)
- **A conferência guardada:** `BoletoDraft`, com os arquivos, os boletos e a prévia calculada (`groups`, `unassigned`, `totals`).
  `GET` e `POST /finance/boleto-drafts`, `GET` e `PUT /finance/boleto-drafts/:id`, `POST …/files` (o corpo é o arquivo),
  `DELETE …/files/:fileId?version=`, `GET …/files/:fileId/file`, `POST …/discard` e `POST …/confirm`.
- **A compra inteira:** `FinanceObligation` em `GET /finance/titles/:id/obligation`, por qualquer parcela: parcelas, boletos, histórico
  e contas parecidas.
- **Parcelar e corrigir:** `POST /finance/titles/:id/schedule`, `POST /finance/title-operations/:id/undo`, `POST /finance/boletos/:id/removal`
  e `POST /finance/boletos/:id/replacement`.
- **Busca manual:** `POST /finance/boleto-targets`. O número, o fornecedor e o CNPJ vão no corpo.
- `planBoletoLinks` e `describeBoletoPlan`: as regras da prévia, as mesmas na API e na API fictícia do site. A soma e as linhas saem do
  mesmo cálculo, e `planKey` muda quando uma conta muda.
- `BoletoDraftRow.rejectedIds`: as contas que a pessoa recusou para o boleto ("Não é esta nota"), até 20. Não voltam como prova nem como
  sugestão; a escolha explícita (`targetId`) continua valendo.
- `FinanceBoletoReplacementRequest.dueConfirmed` (padrão `false`): o vencimento informado é diferente do que está no código e foi
  conferido no papel. Sem ele, 400 em `dueOn`.
- Problemas novos: `finance.possible_duplicate` (com `existingId`), `finance.preview_changed`, `finance.boleto_pending`,
  `finance.boleto_draft_closed`, `finance.boleto_draft_limit`, `finance.schedule_total`, `finance.schedule_locked`,
  `finance.boleto_paid`, `finance.operation_undone` e `finance.operation_not_last`.

### Mudou, sem quebrar
- `FinanceTitleCreateRequest.acknowledgeDuplicate` (padrão `false`): "é outra compra". Sem ele, a despesa com o mesmo fornecedor e número de
  uma conta existente volta 409 `finance.possible_duplicate`.
- `FinanceTitleSummary.accounts`: quantas compras diferentes há em aberto. `open.count` continua contando parcelas.
- `POST /finance/titles/link-document` divide também a conta "em aberto", pela mesma função da conferência.
- `PATCH /finance/titles/:id` e `link-document`: mudar ou apagar o código da conta aprovada que tem boleto pede `finance.approve` (403).
  Mudar o valor da conta "a conferir" encerra o boleto dela.
- O número do documento é comparado inteiro, com o que vem depois da barra ("2026/11" não é "2026/12").
- Auditoria: ações dos boletos, com contagens e ids, nunca o código.

### Atenção
- Todo `POST` que grava pede `Idempotency-Key`, inclusive o do arquivo. A busca de contas não pede.

## 0.93.0 — 2026-12-23 (recebimento de vacinas: identificação explicada, conferência e recusa por item)

ADR-0070, T-0107. Migração `20261225090000_estoque_recebimento_por_item`, só de acréscimo (colunas vazias em `vaccine_products`,
`stock_supplier_codes` e `stock_receipt_refusals`). Tudo é opcional: um cliente da 0.92.0 continua funcionando igual.

### Novo
- `receipt-match.ts`: a regra que identifica o item da nota, numa função pura usada pela API e pela API fictícia (`matchReceiptItem`,
  `suggestReceiptProducts`, `readReceiptGtin`, `volumesInText`).
- `acceptedCostParts` (`money.ts`): o custo do que foi aceito, parcela por parcela, fechando no centavo.
- `VaccineProduct.volumeMl` (e na criação e na alteração): volume do frasco ou da seringa. Só ajuda a reconhecer a caixa.

### Alterado (compatível)
- `POST /stock/receipts`: cada item aceita `refusal: { doses, reason, note }`, com a quantidade e o custo da linha inteira; `lots` vazio só
  quando o item foi recusado por inteiro; `rememberSupplierCode` (padrão `true`, como já era), `invoiceDescription` e `invoiceUnit`. O corpo
  aceita `draft: { id, version }`: conferência alterada por outra tela responde 409 `resource.version_conflict`.
- `StockReceipt.refusals[]`: `doses` e `invoiceItemNumber`, nulos nas recusas sem item.
- `POST /stock/receipts/match`: os itens aceitam `commercialUnitText` e `taxableGtin`; a resposta traz `gtinStatus`, `review` (o que mudou desde
  a última confirmação), `inactive` (desativadas com o mesmo código), `linkConfirmedAt` e, em cada sugestão, `reasons` e `cautions`.
- `NfeDraftItem`: `invalidGtin` e `taxable`. `gtin` passa a ser só o da embalagem comercial; o da unidade tributável só vale quando ela é a mesma.
- `StockReceiptDraftForm`: campos opcionais da conferência por item (`identifiedBy`, `conferredSignature`, recusa, `rememberSupplierCode` e
  `boxReading`); nos insumos, só `conferredSignature`.

### Atenção
- A sugestão pelo texto mudou para as duas telas: antes, exigia metade das palavras do nome da vacina e quase nunca aparecia.

## 0.92.0 — 2026-12-23 (central de avisos: título vencendo e sugestão de compra da semana)

ADR-0025, item 4 (M14c). Migração `20261224110000`: só amplia três CHECKs.

### Novo (`notifications.ts`)
- Rotinas `title_due_soon` (de 1 a 30 dias, padrão 7) e `purchase_suggestion_weekly` (sem prazo).
- `NOTIFICATION_ROUTINE_CATALOG[r].enabledByDefault`: a sugestão de compra da semana nasce desligada; as outras, ligadas.
- Origem `purchases` ("Compras"), com o tipo `purchase_suggestion`, também na chave do aviso.
- `NotificationFinanceKindSchema`: os alertas do Financeiro mais `title_due_soon`. `GET /finance/alerts` não muda.

### Atenção
- `PUT /notification-settings` pede todas as rotinas: agora são 11.

## 0.91.0 — 2026-12-23 (pacientes: o sexo pelo primeiro nome)

ADR-0069, T-0106, pedido do proprietário em 18/12/2026. Sem migração: a rotina só grava a coluna `sex` que já existe, nos cadastros em que ela
está nula.

### Novo (`patients.ts`)
- `SexBackfillPreview`, `SexBackfillApplyRequest` e `SexBackfillResult`, com `SEX_BACKFILL_PER_REQUEST` (1.000):
  `GET /patients/sex-backfill/preview` (só contagens, nenhum nome) e `POST /patients/sex-backfill`
  (`Idempotency-Key`, `expectedFillable` da prévia exibida).
- Permissões iguais às das mães (ADR-0040): `admin.data.import` de rede + `patients.write` na unidade ativa.
- Problema `patient.sex_backfill_changed` (409): o número mudou desde a prévia e nada foi gravado.
- Auditoria: `patient.sex_backfill_applied` (só contagens) e uma linha `patient.updated` por cadastro, com
  `{ fields: ['sex'], source: 'first_name' }`.

## 0.90.0 — 2026-12-24 (Central de Vacinação)

ADR-0068, T-0105. Migração `20261224100000_m08_central_de_vacinacao`, só de acréscimo: `dose_forecasts`, `vaccination_schedule_approvals`,
`adverse_events`, `adverse_event_entries` e quatro colunas vazias em `vaccine_applications`.

### Novo
- `POST /vaccination-center/summary` e `POST /vaccination-center/doses/query` (`applications.read`, `applications.write` ou
  `sales.read` com `appointments.manage`): os indicadores e a fila. Cada dose contratada aparece uma vez; cada número usa o filtro da lista
  que ele abre. A busca (nome com ou sem acento, código da pessoa, venda e CPF completo com `patients.read`) vai no corpo. O pagamento só
  vem com `sales.read` na unidade. `elsewhereLimited`: quem procura chegou ao limite de buscas por hora, e as outras unidades não foram
  procuradas; a fila da unidade continua respondendo.
- `GET /vaccination-center/doses/:id?unitId=` (`applications.write`): o contexto do painel, com o que impede a aplicação e como resolver.
  `siblings[].sameItem` diz se a outra dose é do mesmo item da compra, para a próxima dose não ser a de outra venda.
- `POST /vaccination-center/applications/query`, `GET /vaccination-center/applications/:id` e
  `POST /vaccination-center/applications/:id/document`: histórico por lote, unidade, pessoa e período, um registro por inteiro e o comprovante
  ou a etiqueta. Nenhum deles mexe no estoque.
- `POST /vaccination-center/returns/query`, `POST /vaccination-center/forecasts`, `…/forecasts/suggestion` e
  `…/forecasts/:id/cancellation`: os aprazamentos. Data do calendário só é validada com a versão das regras aprovada
  (`GET /vaccination-center/schedule-rules` e `POST …/schedule-rules/decision`, `stock.clinical.publish` com registro profissional).
- `POST /vaccination-center/reactions/query`, `GET /vaccination-center/reactions/:id`, `POST /vaccination-center/reactions` e
  `…/reactions/:id/entries`: reações, só por inclusão. O relato só abre para quem aplica ou corrige na unidade.
- `POST /vaccination-center/people/query` e `GET /vaccination-center/people/:id`: a pessoa para abrir a carteira, com as doses contratadas, as
  previsões e a linha do tempo.
- `GET /applications/:id/rectification` e `POST /applications/:id/rectification` (`applications.reverse`, `Idempotency-Key`): corrige
  o registro de uma dose que foi mesmo aplicada. O original fica guardado, e a dose usada não volta ao saldo.

### Alterado (compatível)
- `ApplicationCreateRequest`: `appliedAt`, `backdateReason`, `notes` e `guidance`, opcionais.
- `ApplicationReversalRequest`: `doseOutcome` opcional. Ausente, vale a regra de antes (`lossReason` descarta; sem ele, a dose volta).
- `ApplicationOptions.lateLots`, opcional: lotes cujo resto está num frasco aberto que já venceu. Só valem com `appliedAt` anterior a
  `openVial.expiresAt`, para registrar com atraso, e ficam fora da ordem de validade (FEFO). A tela anterior ignora o campo.
- `STOCK_OPEN_VIAL_CLOSE_REASONS` ganha `not_opened`: o frasco que só existia pelo registro errado, corrigido para outro lote.
- Erros novos: `application.backdate_not_allowed`, `application.nothing_to_rectify`, `application.rectification_lot_unavailable`,
  `forecast.changed`, `forecast.rules_not_approved`, `forecast.other_unit` e `reaction.changed`.

## 0.89.0 — 2026-12-23 (Empresas e contratos: importação do PDF, preço por vigência e convênio na venda)

ADR-0067, T-0104. Migração `20261223090000_m05_contratos_importacao_e_aditivos`, só de acréscimo: `company_contract_units`, `company_contract_terms`,
`company_contract_imports`, `company_contract_amendments`, `company_contract_documents`, `company_contract_price_tables`, `company_contract_price_items` e
seis colunas nulas em `sales` e `sale_items`. Migração `20261223110000_m05_ativacao_por_outra_pessoa`: `company_contracts.editor_ids` e o gatilho da ativação.

### Novo
- **Importação** (`/company-contract-imports`, tudo com `companies.manage` de rede):
  - `POST /files?importId=&companyId=&contractId=&replaces=&kind=`: um PDF por pedido, no corpo (`application/pdf`, até 15 MB), com o nome em `X-File-Name`. O mesmo
    arquivo (SHA-256) devolve a importação ou o contrato que já existe. A leitura segue depois da resposta.
  - `GET /` e `GET /:id` → `ContractImport`: campos com origem (documento, página, trecho e posição), partes, contratos parecidos, preços e o resumo.
  - `PATCH /:id` (`version`): correções da pessoa. O mesmo valor confirma o que pedia revisão, `null` é "não consta" e `reset` volta ao que foi lido.
  - `POST /:id/reread`, `POST /:id/documents/:documentId/remove`, `POST /:id/discard`.
  - `POST /:id/confirm` (`Idempotency-Key`): empresa, contrato em rascunho ou aditivo, unidades, condições, preços e documentos numa transação só.
- **Contratos:** `POST /company-contracts/search` e `POST /client-companies/search` (o texto fica fora da URL), `GET /company-contracts/summary`,
  `GET /company-contracts/responsibles`, `PUT /company-contracts/:id/responsible`, histórico e documentos da empresa e do contrato, e
  `GET /company-contracts/documents/:documentId/file` (cabeçalho anti-CSRF na leitura e registro na auditoria).
- **Aditivos:** `POST /company-contracts/:id/amendments/:amendmentId/approve` e `/reject`. Quem lançou não aprova (403 `contract.self_approval`), e só há um pendente
  por contrato (409 `contract.amendment_pending`).
- **Convênio na venda:** `GET /sales/agreements?unitId=` (`sales.write`): os convênios que valem hoje na unidade, com os preços.
  `SaleCreateRequest.agreement` e `SaleUpdateRequest.agreement` (`contractId` e `eligibilityConfirmed`): **ausente mantém** o que a venda tem, e **nulo tira**. `Sale.agreement` e
  `SaleItem.priceSource` guardam o contrato, a tabela e o preço da clínica no dia.
- `CompanyContract`: `validity`, `units`, `externalNumber`, `payer`, `terms`, `priceTables`, `amendments` e `deadlines`. `ClientCompany`: `contractsInForce` e
  `nextEndsOn`. Na criação e na edição do rascunho: `unitIds`, `terms` e `priceItems` (com pacote e preço por unidade).
- Funções únicas, usadas pela API, pela tela e pelos dados fictícios: `priceTableOn`, `contractPriceFor`, `contractValidity`, `contractDeadlines`, `contractAlert`,
  `importFieldText` e `importSummaryLabel`.
- Avisos da fonte `companies`: `contract_renewal`, `contract_ends` e `contract_adjustment`.
- Problemas `contract_import.*`, `contract.agreement_discount`, `contract.payer_mismatch`, `contract.self_approval` e `contract.amendment_pending`. Ações de
  auditoria `contract_import.*`, `contract_amendment.*`, `company_contract.responsible_changed` e `company_contract.document_viewed`.

### Mudou
- `POST /company-contracts/:id/activate`: quem lançou ou alterou o rascunho não ativa (403 `contract.self_approval`), depois das travas de preço e de empresa ativa.
  `CompanyContract.activationNeedsOther` diz se é o caso de quem está vendo. Vale também para o contrato cadastrado à mão.
- `CompanyContract.prices` passa a ser a parte avulsa (vacinas e serviços) da tabela que vale hoje. No contrato que já existe, é a mesma lista de antes.

## 0.88.0 — 2026-12-22 (Envio ao DATASUS)

ADR-0066, T-0103. Migração `20261222230000_m08_envio_datasus`, só de acréscimo: colunas em `rnds_outbox` e as tabelas `rnds_events`,
`rnds_versions` e `rnds_unit_settings`. As rotas anteriores (`GET /official-records`, `…/retry` e `…/official-record/*`) continuam.

### Novo
- `POST /official-records/overview` (`applications.read`) → `OfficialRecordOverview`: totais por grupo contando aplicações distintas, atrasadas e
  perto do prazo, a conexão de cada unidade, o ambiente e a última confirmação. A busca vai no corpo: pode ser o nome de uma pessoa.
  `revision` muda quando algum envio muda: a tela consulta só o resumo e relê a lista, que é auditada, quando a marca é outra.
- `POST /official-records/applications/search` (`applications.read`; auditada) → `OfficialRecordApplicationPage`: uma linha por aplicação, com o
  que exige ação e o que está perto do prazo primeiro, e **uma** ação por linha, já filtrada pela permissão de quem lê.
- `GET /official-records/applications/:id` (auditada) → `OfficialRecordDetail`: a sequência do que aconteceu, os motivos com o cadastro que
  resolve cada um, os identificadores, as versões aceitas e o que mudou desde a última.
- `POST /official-records/applications/:id/resume` (`applications.write`; `Idempotency-Key`): `retry` devolve à fila o que pode ser enviado;
  `check` antecipa a consulta do resultado incerto. O confirmado recebe 409 `application.official_record_not_retryable`.
- `POST /official-records/resume` (`applications.write`; `Idempotency-Key`): até 100 aplicações paradas de uma unidade voltam à fila. O que mudou de
  situação ou só pode ser conferido fica em `skipped`, sem erro.
- `POST /official-records/applications/:id/decision` (`applications.reverse`; `Idempotency-Key`; motivo e confirmação): `replace`, `exclude` (com
  a causa da NT 9/2021), `keep`, `external` e `release`. Nenhuma dose é excluída da RNDS sem isto. `keep` também encerra a exclusão ou a retificação que a
  RNDS recusou (ação `keep_record`).
- `POST /official-records/external` (`applications.reverse`): até 100 aplicações anteriores ao início do envio, já registradas por outra via.
- `GET /official-records/settings`, `PUT /official-records/settings/:unitId` e `POST …/:unitId/test` (`admin.units.manage`): a credencial, o CNES
  autorizado, o início do envio e a conferência de cada unidade. O teste de conexão não cria dose. Nenhum segredo entra nem sai.
- `rndsPrivateDose`, `RNDS_PRIVATE_DOSES` e `RNDS_PRIVATE_COMBINATIONS`: as doses que a planilha do PNI (versão 5, 27/11/2026) admite para cada
  vacina no serviço privado. Sem correspondência, `null`: nunca um código parecido. `RNDS_TERMINOLOGY` guarda as versões e quando conferir de novo.
- `ApplicationOptions.ria` (o que a tela já pode preencher) e `RiaClinicalContext.leprosyContact`, que o perfil oficial exige só na BCG.
- `OfficialSend.resolution` e `awaitingDecision`, `ApplicationOfficialRecord.replacement`, `OfficialRecordKind` com `replace` e
  `OFFICIAL_RECORD_KIND_LABELS`. Todos opcionais: a tela anterior continua valendo.
- Situação `previous_record` e `OfficialRecordDetail.previousApplicationId`: a dose estornada e aplicada de novo espera o registro anterior sair da RNDS.
- Seis códigos `official_record.*` e quatro ações de auditoria.

### Muda
- `RNDS_IMMUNOBIOLOGICALS`: 68, 73 e 92 passam a inativos, como na tabela oficial 1.0.0, e entra o 119 (clesrovimabe). A vacina já cadastrada com
  um código inativo continua no catálogo, mas a dose dela fica pendente até a troca do código.
- O estorno de dose já confirmada não sai mais sozinho: `cancellation.awaitingDecision` fica verdadeiro até a decisão de uma pessoa.
- `officialRecordLabel` aceita `resolution` e `awaitingDecision`.

## 0.87.1 — 2026-12-22 (Quem pode aprovar a conta, já na lista)

ADR-0064, T-0101. Sem migração.

### Novo
- `FinanceTitleListItem.approvalNeedsOther` (também no detalhe): a conta espera aprovação, mas não a de quem está lendo, que lançou, conferiu ou
  mudou o valor dela ou de outra parcela dela. É a mesma regra que recusa `POST /finance/titles/:id/approve` com `finance.self_approval`.

## 0.87.0 — 2026-12-22 (Contratação e termo de cada pacote)

ADR-0065, T-0102. Migração `20261222190000_m09_contratacao_e_termo`, só de acréscimo: `package_contracts`, `package_term_documents`,
`package_term_signers` e `package_term_settings`. Os números 0.84.0 a 0.86.0 são do redesenho do Financeiro (ADR-0064), que anda em outra branch.

### Novo
- `SaleItemRequest.parties` (só em pacote): `contractorPersonId`, `legalRepresentativePersonId` e `debtAssumedByPersonId`. **Ausente mantém** as
  escolhas já gravadas do mesmo pacote e beneficiário (as telas antigas não as enviam); **nulo limpa**. A mesma pessoa do contratante em
  `debtAssumedByPersonId` vale como nulo: não há segundo devedor.
- `SaleItem.package.parties` (nomes e `version` própria) e `SaleItem.package.term` (`sent`, `signed` ou `cancelled`).
- `GET /sales/:id/items/:itemId/term` (`sales.read` na unidade da venda) → `PackageTermView`: a prévia preenchida pelo cadastro e pela
  contratação, as pendências com o lugar exato que resolve cada uma (`target` e `personId`), quem assina com o destino mascarado, o que mudou
  desde a conferência, o documento que vale e os envios cancelados. CPF e contato sempre mascarados. O total e as doses
  são os contratados; o cancelamento aparece como pendência (`package_doses_cancelled`, `package_cancelled`), também no documento enviado.
- `PUT /sales/:id/items/:itemId/parties` (`sales.write`): grava as escolhas no rascunho ou na venda confirmada, com a versão da contratação.
  No rascunho, sobe também a versão da venda (`saleVersion`): o carrinho aberto em outra aba recebe 409 `resource.version_conflict`.
  Com convite enviado ou termo assinado, 409 `package_term.locked`.
- `POST /sales/:id/items/:itemId/term/print` (`sales.write`): o documento para o papel. Da venda confirmada, com o CPF completo, e fica na
  auditoria; do orçamento, a prévia mascarada e sem número. `documentId` reimprime o que foi guardado, igual ao original. A impressão
  com CPF gasta a cota do "Mostrar completo" (429 quando acaba).
- `POST /sales/:id/items/:itemId/term/send` (`sales.write`; `Idempotency-Key`): recebe o `fingerprint` do que foi conferido. Recusa com 409
  `package_term.changed` se algo mudou, 422 `package_term.incomplete` com pendência e 409 `package_term.signature_unavailable` sem provedor.
- `POST /sales/:id/items/:itemId/term/cancel` (`sales.write`): invalida os convites e guarda o documento e as evidências. O assinado não se
  cancela (409 `package_term.not_cancellable`).
- `GET /patients/:id/package-contracts` (`sales.read`) → `PackageContractList`: os pacotes em que a pessoa é beneficiária, contratante, pagadora
  ou responsável financeira, só das unidades em que a sessão tem a permissão. Como toda leitura de paciente, pede o
  cabeçalho anti-CSRF.
- `GET /package-term-settings` e `PUT /package-term-settings/:unitId` (`packages.manage`, rede): o representante da clínica e o contato de
  cada unidade no termo.
- `PACKAGE_TERM_MODEL_CLAUSES`/`PACKAGE_TERM_MODEL_BODY`: o texto oficial das nove cláusulas, com a razão social no campo `{{razao_social}}`.
  `isPackageTermModel` diz se o termo publicado é o oficial, sem mudança de palavra.
- `PACKAGE_TERM_FIELDS`, `fillTermFields`, `unknownTermFields` e `hasTermFields`: os campos `{{…}}` aceitos no texto.
- `termContent`, `termPendencies` e `termSigners` (`package-term-build.ts`): a montagem única do termo, usada pela API e pela API fictícia.
- `packagePartySuggestions` e `oneClickParties`: a regra única de sugestão pelo cadastro. O vínculo encerrado, o de pessoa inativa e o que
  deixou de valer não entram; sem nascimento (`birthDateMissing`), ninguém é tratado como adulto; com mais de um representante, a
  tela pede a escolha; o vínculo financeiro nunca vira dívida sozinho.
- `maskPhone` e `maskEmail`.
- Ações de auditoria `package_contract.*` e `package_term.printed|sent|signed|send_cancelled|settings_changed`.

### Mudou
- `PackageTermDraftRequest`: um campo `{{…}}` desconhecido no texto é recusado. Sairia impresso com as chaves.

## 0.86.0 — 2026-12-22 (Financeiro, tela nova: busca, resumo, saldo projetado, crédito por cliente e acerto dos dois lados)

ADR-0064, T-0101. Migrações `20261222160000_m06_financeiro_tela_nova` e `20261222170000_m06_encontro_de_contas`, só de acréscimo. Nenhum número
que já existia muda: os campos novos vêm ao lado dos antigos.

### Novo
- `POST /finance/titles/search` (`finance.read`): a lista com texto (contraparte, documento, descrição e número da venda, sem acento nem maiúscula), janela
  de vencimento (`overdue`, `today`, `next7`, `later`, `no_due`, sem sobreposição), período, `openOnly`, `approvalPending` e a ordem. O texto vai no corpo
  porque pode ser o nome de uma pessoa.
- `GET /finance/titles/summary?direction=&unitId=` (`finance.read`): quantidade e saldo em aberto em cada janela, a conferir e a aprovar.
- `CashFlow.projection`: o saldo dia a dia, com o realizado até hoje (`cutoff`) e o previsto daí em diante, o primeiro dia negativo e o motivo quando o saldo
  não aparece (`network_account`, `cash_session`). O a pagar vencido entra hoje; o a receber vencido fica à parte.
- `GET /finance/movements` (`finance.read`): os lançamentos que explicam o fluxo, com a mesma regra do realizado. O caixa em uso fica de fora (decisão 20).
- `POST /finance/customer-advances/customers/search` e `GET /finance/customer-advances/customers/:kind/:id` (`finance.read`): o crédito por cliente e o extrato
  dele. O nome da pessoa só vem para quem tem `sales.read` na unidade da venda.
- `POST /finance/customer-advances/offsets` (`finance.write`; `Idempotency-Key`): o crédito de uma empresa abate uma fatura dela, do mesmo CNPJ. São duas baixas
  ligadas pela conta em trânsito, sem dinheiro no caixa nem no banco.
- `GET /finance/intercompany/position` (`finance.read`, rede): quem deve a quem, com o que falta fechar e o que falta pagar.
- `POST /finance/intercompany/closings/:id/settlements` (`finance.write`, rede; `Idempotency-Key`): paga na conta do devedor e recebe na do credor, inteiro ou
  em parte. A conta a pagar continua precisando da conferência e da aprovação de outra pessoa.
- `POST /finance/recurring-payables/:id/pause` e `/resume` (`finance.write`): situação `paused`, com `paused` e `resumed`. Os meses parados não são gerados.
- `BankSuggestion.card` (nulo fora do cartão): o vendido, a taxa e o líquido do repasse sugerido.
- `FinanceTransferListQuery` ganha `accountId` (qualquer um dos lados), `from` e `to` (o dia em que o dinheiro saiu).
- `FinanceTransferCreateRequest.fee` e `FinanceTransfer.fee`: a tarifa do banco nasce junto, como despesa já paga, e se estorna na própria conta.
- `FinanceStatement.items[].titles` e `titlesCount`: as contas que o movimento baixou, para o extrato dizer quem pagou ou recebeu, como no fluxo.
- `FinanceStatement.period` (inicial, entradas, saídas e final), `SettlementBatch.link`, `FinanceTitleSettlement.linkKind`, `IntercompanyClosingPair.receivable` e
  `payable`, `otherLegalEntityId` no extrato do acerto e a função `recurringDueDates`.
- Ações de auditoria `finance.recurring_paused`, `finance.recurring_resumed`, `finance.credit_offset_recorded` e `intercompany.settled`.

### Mudou
- `POST /finance/settlements/:id/reversal`: a baixa ligada desfaz os dois lados juntos.

## 0.85.0 — 2026-12-22 (Leitura do documento da conta a pagar e vínculo com a conta que já existe)

ADR-0064, T-0101. Migração `20261222120000_m06_documento_da_conta`, só de acréscimo. A 0.84.0 ficou reservada para a frente de caixa
(ADR-0063), que não precisou dela: o número não existe.

### Novo
- `POST /finance/titles/document-matches` (`finance.write`) → `FinanceDocumentMatchList`: as contas a pagar que podem ser as do documento lido, com o
  nível (`duplicate`, `exact`, `possible`), os motivos e o que dá para fazer (`link`, `split`, `none`). Só leitura. Fornecedor e valor iguais, sozinhos,
  dão no máximo `possible`.
- `POST /finance/titles/link-document` (`finance.write`; `Idempotency-Key`) → `FinanceTitleList`: completa o vencimento, o código de pagamento e o número da
  conta, ou divide a conta "a conferir" nas parcelas dos boletos, com a mesma origem. O valor total não muda, e repetir não muda nada.
- `GET` e `POST /finance/titles/:id/attachments` e `GET /finance/titles/attachments/:id/file`: o arquivo original da conta (PDF, JPG, PNG, WebP ou XML; até 5 MB;
  até 10 por conta). Só inclusão. O nome vai no cabeçalho `X-File-Name` (`encodeURIComponent`), nunca na URL.
- `FinanceTitleDocumentDraft`: `supplier.cpfMasked`, `supplierSuggestions`, `series`, `issuedOn`, `documentTotal`, `parcels`, `uncertain`, `conflicts`, `payer`, `pages` e
  `method`. O código de pagamento vale mais que o valor impresso, e a diferença vai em `conflicts`.
- `DocumentReadingStatus.ocrEnabled`: o reconhecimento de texto das fotos está ligado no servidor.
- `FinanceTitleCreateRequest`: `issuedOn` (a competência passa a ser a da emissão) e `parcels` (vencimento, valor e código de cada boleto).
- Problemas `finance.payment_code_in_use` (409), `finance.attachment_invalid` (422) e `finance.attachment_limit` (409).
- Ações de auditoria `finance.title_document_linked` e `finance.title_attachment_added`.

### Mudou
- `POST` e `PATCH /finance/titles`: o código de pagamento com valor fixo não entra em duas contas; a cancelada não conta (`finance.payment_code_in_use`).
- `DocumentReadingWarning`: avisos novos (senha, arquivo com defeito, PDF sem texto nem imagem (`pdf_without_text`), foto sem reconhecimento, ilegível, páginas não lidas, mais de um boleto, mais de um fornecedor,
  soma das parcelas, documento de outra unidade ou de outra empresa).

## 0.83.0 — 2026-12-21 (Tabela da tela de preços: o vigente, o agendado e a busca)

ADR-0062, T-0099. Sem migração. Só leitura: nada muda no cadastro de preço nem nas rotas que já existem.

### Novo
- `GET /sale-prices/table?unitId=` (`sales.read` na unidade, como `/sale-prices/current`) → `SalePriceTable`: `unitId`, `evaluatedAt` (a hora
  do servidor) e `items`, em ordem de nome. Cada `SalePriceTableRow` traz `current` (o preço que a venda usa agora: a mesma função de
  `/sale-prices/current`, o da unidade antes do da rede, com `unitPriceOlderThanNetwork`), `scheduled` (a próxima troca nesta unidade, pela
  mesma regra aplicada no instante em que o agendado começa: um preço da rede agendado não troca nada na unidade com preço próprio; o
  cancelado não conta) e, só nas vacinas, `catalog` (sigla, nomes alternativos, linha do cartão, código do SI-PNI e as apresentações ativas,
  com nome comercial, fabricante, GTIN e registro na Anvisa). Sem custo nem estoque.
- Entram os itens ativos com preço vigente ou agendado. Item só com agendado vem com `current` nulo: nunca R$ 0,00.
- `salePriceSearchDocument(row)` e `matchSalePrice(texto, documento)`: a busca da tela, com a regra do catálogo (`catalog-search.ts`) nas
  vacinas e só o nome nos serviços e pacotes. Ignora acento e maiúscula; "meningo" acha as meningocócicas, "triplice" acha "Tríplice".

## 0.82.0 — 2026-12-21 (Nota de teste: as três regras do município)

ADR-0049 §4.11. Sem migração e sem rota nova. A nota de teste da Serraria de 21/12/2026 voltou com E0037, e a tela só explicava a E0039.

### Mudou
- `FiscalNationalTest.municipalityBlocked` vale quando a recusa só traz regras do município emissor: E0037 (fora do cadastro de convênio do sistema
  nacional), E0038 (convênio não ativo) ou E0039 (município sem os emissores nacionais). Antes, só a E0039.
- `FISCAL_MUNICIPALITY_BLOCK_CODE` (só a E0039) deu lugar a `FISCAL_MUNICIPALITY_BLOCK_CODES` e ao tipo `FiscalMunicipalityBlockCode`.

### Novo
- `fiscalMunicipalityBlock(errors)`: a primeira regra do município na recusa, na ordem do Anexo I v1.02, para a tela dizer o que falta à prefeitura.

## 0.81.0 — 2026-12-21 (Conferência da nota de entrada guardada até a confirmação)

ADR-0061, T-0098. Migração `20261221180000_estoque_conferencia_da_nota`, só de acréscimo: a tabela `stock_receipt_drafts`.

### Novo
- `GET /stock/receipt-drafts?unitId=` (`stock.read` na unidade) → `StockReceiptDraftList`: as notas em conferência, com o número, o fornecedor, os
  itens pendentes, quem começou e `canResume`. `total` só vem para quem começou a conferência ou tem `stock.costs.read`; para os demais, nulo.
- `GET /stock/receipt-drafts/:id`, `POST /stock/receipt-drafts` (`Idempotency-Key` obrigatória), `PUT /stock/receipt-drafts/:id` (com a `version`
  lida) e `DELETE /stock/receipt-drafts/:id?version=` → 204 (409 `resource.version_conflict` se outra tela salvou depois). Pedem `stock.receive` na unidade; abrir, salvar e descartar, também ter começado a
  conferência ou `stock.costs.read` (403). Sem acesso à unidade, 404. Corpo de até 512 KB.
- Nada disso movimenta o estoque. O `POST /stock/receipts` da mesma nota apaga a conferência na mesma transação, em qualquer unidade da rede.
- `POST` e `PUT` da nota que já deu entrada: 409 `stock.receipt_duplicate`, com o `existingId` do recebimento.
- Os textos guardados perdem os caracteres de controle e os invisíveis (`draftText`).
- `MAX_RECEIPT_LINES` (50) e `MAX_RECEIPT_LOTS` (20): os limites que a entrada já tinha, agora com nome, para a tela avisar antes.
- Problemas `stock.receipt_draft_exists` (409; `existingId` só para quem pode continuar) e `stock.receipt_draft_limit` (409; 100 por unidade).
- Ações de auditoria `stock.receipt_draft_started` e `stock.receipt_draft_discarded`; entidade `stock_receipt_draft`.
- `receiptDraftHeader` e `receiptDraftSource`: o resumo da lista e a nota lida com limite de tamanho, iguais na API, na tela e na API fictícia.

### Mudou
- `POST /stock/receipts/match`: `supplierId` aceita nulo, para a nota de fornecedor ainda sem cadastro. Sem ele, valem o GTIN, o registro na
  Anvisa e o nome. `orderChecks` continua pedindo o fornecedor.
- `POST /stock/receipts/match`: até 100 itens por pedido (eram 50), o mesmo limite da conferência guardada.

## 0.80.0 — 2026-12-21 (Nota de teste na Produção Restrita, por CNPJ)

ADR-0049 §4.11. Sem migração e sem mudança nos campos que já existem.

### Novo
- `POST /fiscal/settings/:legalEntityId/national-test` (`fiscal.settings.manage`, rede; `Idempotency-Key` obrigatória; sem corpo) →
  `FiscalNationalTest`: monta uma DPS fictícia de R$ 1,00 com a configuração salva do CNPJ, sem tomador, assina com o A1 dele e envia à
  Produção Restrita da Sefin Nacional. Não cria nota, não passa pela fila e não muda o ambiente, a emissão automática nem a numeração de
  produção. Cada envio gasta um número da série de homologação.
- `outcome`: `accepted` (com a chave e o número), `rejected` (com os códigos e a descrição da Sefin em `errors`) ou `unavailable`. A recusa é um
  resultado, não um erro HTTP. `municipalityBlocked` é verdadeiro quando a Sefin só apontou a E0039 (`fiscalMunicipalityBlocked`).
- Problemas `fiscal.national_test_certificate` e `fiscal.national_test_incomplete` (422; o segundo traz em `errors` o que falta). Sem
  tributos aproximados (IBPT ou digitados) nada é enviado: percentual zerado ou inventado não entra na DPS.
- Ação de auditoria `fiscal.national_test_sent`, com o resultado, o Id da DPS e os códigos.

## 0.79.0 — 2026-12-20 (Catálogo de vacinas: lista, indicadores, ficha, comparação e informação clínica)

ADR-0060, T-0097. Migração `20261221090000_m04_catalogo_fichas`, só de acréscimo: uma coluna opcional, dois índices e quatro tabelas.

### Novo
- Permissão `stock.clinical.publish`, só de rede e com MFA: publicar ou devolver a informação clínica. Só o Administrador da rede a recebe.
- `GET /catalog/vaccines` e `GET /catalog/products` (`stock.read` ou `sales.read` na unidade da consulta; cursor) → `CatalogVaccinePage` e
  `CatalogProductPage`: busca em todo o conjunto, filtros combináveis, disponibilidade na unidade e nas outras da pessoa e o preço da vacina.
  `mode=management` pede `stock.read` e traz as pendências; no Atendimento, `presentation=none` e `inactive` são recusados. `sources` diz
  como está cada fonte (`ok`, `unavailable` ou `restricted`); com um filtro que depende de fonte fora do ar, `items` vem vazio, `total` nulo e
  `blockedBy` com o motivo.
- `GET /catalog/indicators` (`stock.read`) → `CatalogIndicators`: os seis indicadores, pela mesma regra da lista que cada um abre
  (`CATALOG_INDICATOR_FILTERS`).
- `GET /catalog/vaccines/:id` (topo e aba Geral), `/stock`, `/commercial`, `/integrations` (`stock.read`), `/clinical` e `/history`
  (`stock.catalog.manage` ou `admin.audit.read`, rede): a ficha, uma aba por rota. Custo e margem só na Gestão e com `stock.costs.read`;
  lotes só na Gestão e com `stock.read`; contratos (empresa e preço combinado) só na Gestão e com `companies.read`; envios ao DataSUS só em
  números e com `applications.read`. `CatalogCommercial.sources` diz como está cada parte (`costs`, `packages` e `contracts`).
- `GET /catalog/compare`: de 2 a 4 apresentações ou vacinas, sem custo para qualquer perfil. `GET /catalog/similar`
  (`stock.catalog.manage`): cadastros parecidos, para conferir antes de salvar.
- `PUT /catalog/vaccines/:id/aliases`: os nomes alternativos da busca. `GET`, `PUT` e `DELETE /catalog/products/:id/image`: a foto, com a
  autorização de uso (PNG, JPEG ou WebP, até 500 KB; a API retira os metadados). `PUT` e `DELETE /catalog/products/:id/leaflet`: o link
  conferido da bula. As quatro escritas levam `seen`, a hora do que a pessoa estava vendo: se outra mudou antes, 409
  `resource.version_conflict`.
- `POST /catalog/vaccines/:id/clinical-sheets` (`Idempotency-Key`), `PATCH /catalog/clinical-sheets/:id` e `/submit`, `/return`, `/publish`
  e `/discard`: a informação clínica em revisões, com fonte e data. Publicar e devolver pedem `stock.clinical.publish`, e publicar, também o
  registro profissional de quem publica.
- `catalogSearchDocument`, `matchCatalog`, `listCatalogVaccines`, `listCatalogProducts`, `catalogIndicators`, `similarCatalogRecords` e
  `clinicalSheetGaps`: as regras usadas pela API, pela tela e pela API fictícia.
- Problemas `catalog.image_invalid`, `catalog.sheet_open`, `catalog.sheet_transition`, `catalog.sheet_incomplete` e
  `catalog.registry_required`, o tipo de registro `vaccine_sheet` e onze ações de auditoria.

### Campos novos
- `Vaccine.immunizerType`: vacina, anticorpo monoclonal, imunoglobulina ou soro. Nulo até alguém confirmar; opcional no cadastro e na edição.

### Mudança de comportamento
- Nenhuma. `/vaccines`, `/vaccine-products` e `/consumables` continuam iguais, e a tela anterior segue funcionando com elas.

## 0.78.0 — 2026-12-20 (Conciliação bancária e de cartões)

ADR-0059 (Lucro Real, etapa 7). Migração `20261220160000_m06_conciliacao_bancaria`. Nenhuma permissão nova: ver pede `finance.read`, e
enviar, conciliar e desfazer, `finance.write`. A conta bancária sem unidade é da rede.

### Novo
- `POST /finance/bank-reconciliation/statements?accountId=` (corpo `application/x-ofx`, até 2 MB) → `BankStatementUploaded`: lê o extrato,
  confere o banco e a conta e inclui só os lançamentos que ainda não existiam. O mesmo arquivo volta com `created: false`.
  `GET /finance/bank-reconciliation/statements?accountId=` → `BankStatementImportPage`.
- `GET /finance/bank-reconciliation/accounts` → `BankReconciliationAccountList`: cada conta com o que falta conciliar, os dias sem extrato e o
  saldo do banco comparado ao do CRM, com a diferença explicada.
- `GET /finance/bank-reconciliation/lines` (cursor) → `BankStatementLinePage`, `GET /finance/bank-reconciliation/lines/:id/options` →
  `BankLineOptions` (`truncated` diz quais listas foram cortadas; `cardDebits` são os débitos da adquirente, que ela desconta de um repasse
  qualquer; o repasse com mais de `MAX_SETTLEMENT_LINES` parcelas vem só com a soma; `counterpartyId` diz quais contas podem ir na mesma
  baixa), `GET /finance/bank-reconciliation/movements` (cursor) → `BankPendingMovementPage` e
  `GET /finance/bank-reconciliation/suggestions` → `BankSuggestionList`. A busca é por data e valor: nada pessoal na URL.
- `POST /finance/bank-reconciliation/reconciliations` (`Idempotency-Key`; até 50, tudo ou nada) → `BankReconciliationList`. Destinos:
  `match`, `settlement`, `deposit`, `transfer`, `entry`, `offset` e `ignored`. `GET …/reconciliations/:id` e
  `POST …/reconciliations/:id/undo` (`Idempotency-Key`) → `BankReconciliation`.
- `GET /finance/card-receivables?month=` → `CardReceivablesReport`: o que vence e o que entrou de cada adquirente, com a taxa contratada e a
  efetiva.
- `GET /finance/missing-documents?month=` (cursor) → `MissingDocumentPage`: despesas do mês sem documento fiscal.
- `readBankStatement`, `joinBankStatements`, `bankStatementMismatch`, `newBankLines`, `matchBankLines`, `bankTitleMatch`, `withinBankWindow`,
  `statementGaps` e `maskBankText`: as contas usadas pela API, pela tela e pela API fictícia.
- Seis problemas (`finance.bank_statement_invalid`, `finance.bank_statement_other_account`, `finance.reconciliation_mismatch`,
  `finance.bank_line_reconciled`, `finance.movement_reconciled` e `finance.reconciliation_undone`) e três ações de auditoria.

### Campos novos
- `FinanceTransferCreateRequest.movedOn` e `FinanceDepositConfirmRequest.receivedOn`, opcionais: o dia em que o dinheiro andou. Sem eles, hoje.
  `FinanceTransfer.movedOn` e `receivedOn` na resposta.
- `BankTitleOption.withholdings`: as retenções combinadas na conta, para a baixa já vir com elas.
- Duas pendências no fechamento do mês (avisos, não impedem): `bank_unreconciled` e `bank_statement_missing`, com o alvo `bank_account`.

### Mudança de comportamento
- O estorno de uma baixa, transferência ou depósito já conciliado é recusado com `finance.movement_reconciled`, até a conciliação ser desfeita.
- O ajuste da adquirente volta junto com a última linha estornada da baixa, no razão e no diário. Antes ele ficava na conta.

## 0.77.0 — 2026-12-19 (Imobilizado e depreciação)

ADR-0058 (Lucro Real, etapa 6). Migração `20261220140000_m06_imobilizado`. Nenhuma permissão nova.

### Novo
- `GET /accounting/fixed-assets` (`accounting.read`, rede; cursor) → `FixedAssetPage`: os bens de um CNPJ ou da empresa no mês, com a
  depreciação anterior, a do mês, a acumulada, o valor contábil e os totais do filtro. Sem situação, vêm os da empresa e os baixados no
  próprio mês, que somam só na quota.
- `GET /accounting/fixed-assets/options` → `FixedAssetOptions`: as compras de imobilizado que ainda não viraram bem e os equipamentos da
  cadeia de frio livres. `GET /accounting/fixed-assets/:id` → `FixedAsset`: a ficha, com o histórico (incluídas as
  baixas desfeitas), o que a compra lançou no Imobilizado, a soma dos bens dela e a depreciação de cada ano.
- `POST /accounting/fixed-assets`, `PATCH /accounting/fixed-assets/:id`, `POST /accounting/fixed-assets/:id/moves`, `/:id/disposal`,
  `/:id/disposal/undo` e `/:id/cancel` (`accounting.manage`; `Idempotency-Key` nos `POST`). Todas devolvem a ficha atualizada.
- `GET /accounting/fixed-assets/export` (`fiscal.export`, rede; CSRF na leitura): o mapa do mês em CSV ou Excel, com os bens baixados no mês.
- `depreciationOf`, `depreciationYears`, `suggestedLifeMonths`, `fixedAssetNotices` e `lifeLabel`: as contas usadas pela API, pela tela e
  pela API fictícia.
- Problemas `accounting.asset_purchase_exceeded`, `accounting.asset_equipment_taken` e `accounting.asset_invalid_transition`, e sete ações
  de auditoria.

### Campos novos
- Categorias de sistema `fixed_asset_purchases` ("Compra de imobilizado") e `fixed_asset_sales` ("Venda de imobilizado").
- `TITLE_ONLY_EXPENSE_CATEGORY_KEYS`: a compra de imobilizado só entra como conta a pagar. Na despesa do caixa e no ajuste da baixa, a API
  recusa.
- Origens novas no diário e três pendências no fechamento do mês (avisos, não impedem): `assets_to_register`, `assets_over_purchase` e
  `assets_outside_purchases`.
- `AccountingAccount.acceptsAccounts`: o grupo que aceita conta da rede. O do Imobilizado não aceita (`ACCOUNTING_CLOSED_GROUPS`).

### Mudança de comportamento
- `GET /dashboard/management`: `expenses` e `net_revenue` deixam de fora as categorias ligadas a contas do ativo, do passivo e do patrimônio.
  `expenses` passa a somar a depreciação e o valor contábil dos bens baixados.
- `PUT /accounting/mappings`: uma categoria já pode ser ligada à conta Imobilizado.

## 0.76.0 — 2026-12-19 (Apuração de CBS e IBS e retenções na fonte)

ADR-0057 (Lucro Real, etapa 8). Migrações `20261220120000_m06_retencoes_na_fonte` e `20261220130000_m13_apuracao_cbs_ibs`.

### Novo
- Permissões `fiscal.assessment.read` e `fiscal.assessment.manage`, só de rede e com MFA. O Administrador e o Financeiro recebem as duas, o
  Auditor só a leitura, e o Gerente de unidade nenhuma.
- `GET /fiscal/assessments` (`fiscal.assessment.read`) → `FiscalAssessment`: a apuração do mês de uma empresa (a raiz do CNPJ), com a parte
  de cada CNPJ, as pendências, os ajustes, os valores da Receita, as contas geradas e o histórico. Os meses de 2026 só se consultam.
- `POST /fiscal/assessments/closings` e `POST /fiscal/assessments/closings/:id/reopen`, `POST /fiscal/assessments/adjustments` e
  `/:id/revoke` (`fiscal.assessment.manage`; `Idempotency-Key`), e `PUT /fiscal/assessments/official`. Todas devolvem a apuração atualizada.
- `GET /fiscal/assessments/split` → `AssessmentSplit`: a comparação do imposto com a vacina separada da aplicação. Só consulta.
- `GET /fiscal/withholdings` (`fiscal.read`) → `FiscalWithholdingReport`: o que os clientes retiveram e o que a empresa reteve no mês, com
  o evento da EFD-Reinf e o vencimento. `GET /fiscal/withholdings/export` (`fiscal.export`, rede; CSRF na leitura): CSV ou Excel.
- `PUT /company-contracts/:id/withholding` (`companies.manage`): a retenção do contrato. O padrão é sem retenção, e ligar pede o motivo.
- `assessTax`, `assessmentDueRule`, `assessmentBalance`, `suggestWithholdings` e `contractWithholdingNotices`: as contas usadas pela API,
  pela tela e pela API fictícia.
- Seis problemas (`fiscal.assessment_month_closed`, `fiscal.assessment_blocked`, `fiscal.assessment_changed`, `fiscal.assessment_not_last`,
  `fiscal.assessment_title_partial` e `finance.withholding_exceeds`) e sete ações de auditoria.

### Campos novos
- `CompanyContract.withholding`: a retenção que vale agora, ou nulo.
- `FinanceTitleListItem.withholdingAmount`, `FinanceTitle.withholdings` (o que falta reter na conta, ou a sugestão do contrato) e
  `withholdings`, opcional, em `POST /finance/titles` e `PATCH /finance/titles/:id`, só na conta a pagar e antes da aprovação.
- `Settlement.withholdings` e `withholdings` em cada linha da baixa: o valor de `withheld` separado por tributo. A soma precisa ser igual.
- `FiscalCredit*.month` e `openMonth`: o mês da apuração em que o crédito ou o estorno entra. `month` é opcional na confirmação, na
  confirmação em lote e no estorno.
- Origem `tax_assessment` no título e no diário, categoria de sistema `consumption_taxes`, pendência contábil `tax_assessment_open` e
  destino `assessment`.

### Muda o significado
- A baixa com `withheld` maior que zero pede `withholdings`. Na conta a pagar, a retenção vai até o previsto e aprovado em cada tributo, e
  deixa de contar no limite de 5% (decisão 29); na conta a receber, o limite continua.
- A conta que nasce de uma nota de serviço recebida passa a ser pelo valor **bruto**, com as retenções da nota. Antes era pelo líquido.
- O título de origem `tax_assessment` só muda no vencimento, na conta prevista, no documento e no código de pagamento.
- A categoria "Tributos retidos" aponta para "Retenções na fonte a recolher", e não mais para despesa.
- `AUTOMATIC_EXPENSE_CATEGORY_KEYS`: a categoria `consumption_taxes` é recusada em conta a pagar, despesa fixa, despesa do caixa e ajuste de
  baixa lançados à mão, e não vem nas opções do caixa.
- `GET /dashboard/management`: as despesas passam a somar a conta da apuração e a conta de serviço de nota recebida já conferida, e deixam de
  somar a guia dos tributos retidos.

## 0.75.0 — 2026-12-19 (Contábil)

ADR-0056 (Lucro Real, etapa 5). Migrações `20261220100000_m06_contabil` e `20261220110000_m06_contabil_lancamentos`, aditivas.

### Novo
- Permissões `accounting.read`, `accounting.manage` e `accounting.close`, só de rede e com MFA. O Administrador e o Financeiro recebem
  as três, o Auditor só a leitura, e o Gerente de unidade nenhuma.
- `GET /accounting/context` (`accounting.read`) → `AccountingContext`: o início, o mês aberto, as empresas com os CNPJs e os centros de
  custo. `PUT /accounting/settings` (`accounting.manage`): o mês de início, até o primeiro fechamento.
- `GET` e `POST /accounting/accounts`, `PATCH /accounting/accounts/:id`: o plano de contas.
- `GET` e `POST /accounting/cost-centers`, `PATCH /accounting/cost-centers/:id`. O centro da unidade é a própria unidade, só de leitura.
- `GET` e `PUT /accounting/mappings`: a conta de cada categoria financeira, caixa e banco, com a sugestão pelo nome
  (`suggestAccountingKey`).
- `GET /accounting/income-statement` → `AccountingStatement`: a DRE de um CNPJ (`legalEntityId`) ou da empresa inteira (`company`, a raiz
  do CNPJ), de 1 a 12 meses, com o total indedutível.
- `GET /accounting/entries` (cursor) → `AccountingEntryPage`: o diário do mês; com `accountId`, o razão da conta.
- `GET /accounting/trial-balance` → `AccountingTrialBalance`.
- `GET /accounting/closings` → `AccountingClosingOverview`: o mês a fechar, com as pendências, as dispensas e os fechamentos.
  `POST /accounting/closings` e `POST /accounting/closings/:id/reopen` (`accounting.close`; `Idempotency-Key`).
- `POST /accounting/document-waivers` e `/:id/revoke` (`accounting.manage`; `Idempotency-Key`): a despesa aceita sem documento fiscal.
- `GET /accounting/losses` (cursor) e `POST /accounting/losses/disposals/:id/review` (`accounting.manage`; `Idempotency-Key`): a perda de
  vacina só vira dedutível com o laudo da autoridade sanitária, a prova da inutilização e a conferência.
- `GET /accounting/journal-export` (`fiscal.export`, rede; CSRF na leitura): o diário em CSV ou Excel, um débito e um crédito por linha. O
  par com a mesma conta e o mesmo centro de custo dos dois lados não sai, porque não muda saldo nenhum.
- Onze problemas `accounting.*` e doze ações de auditoria `accounting.*`.
- `buildAccountingStatement`, `pairAccountingLines`, `compareAccountingCodes` e `accountingMonths`: as contas usadas pela API e pela API
  fictícia.

### Campos novos
- `FinanceTitle.competence` (o mês em que a conta entra no resultado), e `competence` opcional em `POST /finance/titles`,
  `PATCH /finance/titles/:id` e `POST /finance/titles/paid`.
- `StockAttachment.document` (`sanitary_report`, `destruction_proof` ou `other`; nulo nos arquivos de antes) e `document`, opcional, em
  `POST /stock/attachments`, só no descarte. Os arquivos de antes, sem tipo, não contam no limite de cinco (`stockAttachmentsCounted`).

### Muda o significado
- No painel, as despesas do Financeiro entram no **mês de competência**, não mais no da emissão. Sem competência informada, vale a data da
  emissão, e a despesa fixa usa o mês do vencimento.
- `PATCH /finance/titles/:id` aceita a competência e o número do documento que faltava também depois da baixa. A competência da conta que
  já entrou num mês fechado não muda: `accounting.month_closed`.
- A despesa fixa guarda o mês do modelo: adiar o vencimento não muda a competência nem gera outro título para o mesmo mês.

## 0.74.0 — 2026-12-19 (Pacotes: caixa x competência)

ADR-0055 (Lucro Real, etapa 4). Migrações `20261219230000_m06_receita_por_dose_aplicada` e
`20261220000000_m13_nota_do_pacote_por_dose`.

### Novo
- `GET /finance/customer-advances` (`finance.read`) → `CustomerAdvanceSummary`: o adiantamento de clientes no mês, por unidade, com o
  que está vencido sem uso.
- `GET /finance/customer-advances/sales` (cursor) → `CustomerAdvanceSalePage`: venda a venda, nas situações `advance`, `expired` e
  `receivable`. Nenhuma das duas traz pessoa.
- `GET /fiscal/advance-taxes` (`fiscal.read`) → `FiscalAdvanceTaxSummary`: CBS e IBS do pagamento antecipado no mês, por CNPJ.
- `GET /fiscal/advance-taxes/sales` (cursor) → `FiscalAdvanceTaxSalePage`.
- `GET /fiscal/sales/:saleId/notes` (`fiscal.read` na unidade da venda) → `FiscalSaleNotes`: a nota da venda, a de cada dose aplicada, as
  que faltam e as doses que ainda esperam a aplicação.
- `advanceTaxMovements`, `advanceTaxDebit` e `addAdvanceTax`: a conta da antecipação, usada pela API e pela API fictícia.

### Campos novos
- `FiscalEstablishment.packageNoteTiming` (`payment` ou `application`), opcional na leitura e na gravação. Sem valor, é `payment`.
- `FiscalDocument.dose` (a dose da nota) e `FiscalDocument.review` (o que conferir na nota autorizada: `dose_reversed`,
  `application_changed` ou `amount_changed`).
- `entitlementId`, opcional, em `POST /fiscal/documents` e `POST /fiscal/previews`: a nota de uma dose aplicada.
- Indicadores do painel `sales_total` (Total vendido) e `customer_advances` (Adiantamento de clientes).

### Muda o significado
- No painel, `net_revenue`, `result` e `margin` seguem a **dose aplicada e o serviço**, não mais a venda confirmada. O custo da dose
  estornada sai no dia do estorno.
- `net_revenue` deixa de se abrir por `payment_method`; quem se abre por forma de pagamento é `sales_total`.
- `POST /fiscal/documents/:id/retry` recalcula o valor da nota pelo que a venda ou a dose tem agora.

## 0.73.0 — 2026-12-19 (Créditos de CBS e IBS)

ADR-0054 §14 (Lucro Real, etapa 3, parte 3.3). Migração `20261219210000_m13_creditos_cbs_ibs`, aditiva.

### Novo
- `GET /fiscal/credits` (`fiscal.read`; cursor) → `FiscalCreditPage`. Filtros: unidade, situação (`pending` junta o que espera
  decisão) e período da nota.
- `GET /fiscal/credits/summary` → `FiscalCreditSummary`.
- `GET /fiscal/credits/:id` → `FiscalCreditDetail`, com o histórico.
- `POST /fiscal/credits/confirm` (`finance.write`; `Idempotency-Key`): até 100 sugeridos, ou todos, ou nenhum.
- `POST /fiscal/credits/:id/confirm`, `/refuse` e `/reverse` (`finance.write`; `Idempotency-Key`) → `FiscalCreditDetail`.
- `GET /fiscal/credits/losses` → `FiscalCreditLossList`: as perdas de insumo com crédito confirmado, sem decisão.
- `POST /fiscal/credits/losses/:source/:id/review` (`finance.write`; `Idempotency-Key`): estorna o proposto ou mantém o crédito.
- Problemas `fiscal.credit_state` (409) e `fiscal.credit_loss_changed` (409).
- `fiscalCreditRule`, `FISCAL_CREDIT_RULE_INFO` e `creditReversalProposal`: a regra, a vigência, a base legal e a conta do estorno,
  usadas pela API e pela tela.
- Auditoria: cinco ações `fiscal.credit_*` e o tipo de entidade `fiscal_credit`.

## 0.72.0 — 2026-12-19 (Nota recebida vira conta a pagar)

ADR-0054 §13 (Lucro Real, etapa 3, parte 3.3). Migração `20261219180000_m13_nota_recebida_conta_a_pagar`, aditiva.

### Novo
- `POST /fiscal/distribution/notes/:id/payable` (`finance.write`, rede; `Idempotency-Key`) → 201 `FiscalDistributionNoteDetail`.
- `POST /fiscal/nfe-documents/:id/payable` (`finance.write` na unidade da nota; `Idempotency-Key`) → 201 `NfeDocumentDetail`.
- Problemas `fiscal.note_payable_exists` (409) e `fiscal.note_not_payable` (422).

### Campos novos
- `FiscalDistributionNoteDetail.payables` e `NfeDocumentDetail.payables` → `FinanceNotePayable[]`, nulo para quem não lê o
  Financeiro.
- `FiscalDistributionSync.payablesFrom`: o dia a partir do qual a nota recebida vira conta sozinha.
- `GET /fiscal/distribution/notes?withoutPayable=true`: as recebidas e válidas sem conta.
- `FinanceTitle.note`: a nota que deu origem à conta (só no detalhe).

### Muda o formato
- Origem de título `received_note` ("Nota recebida"), editável e cancelável, com aprovação.
- Avisos de título `possible_duplicate` e `note_cancelled`.
- Título criado ou cancelado pelo sistema tem `userId` nulo e nome vazio no carimbo.

## 0.71.0 — 2026-12-19 (Insumo na transferência)

ADR-0054 §12 (Lucro Real, etapa 3, parte 3.2). Migração `20261219150000_m10_insumos_na_transferencia`, aditiva. Nenhuma rota nova.

### Campos novos
- `StockTransferDispatchCreateRequest.consumables` e `StockTransferDispatchRequest.consumables`: insumo, quantidade na unidade de
  controle e `noteItemNumber`, o item da NF-e. Vazio por padrão.
- `StockTransferReceiveRequest.consumables` (contagem) e `StockTransferResolveRequest.consumables` (destino da diferença). Vazios por
  padrão.
- `StockTransfer.consumables` → `StockTransferConsumable`. `quantitySent` vem nulo na conferência cega.
- `StockTransferFiscalIssue.consumables`: quantos insumos diferentes foram atingidos.
- `ConsumableMovement.transfer` e os tipos `transfer_out` e `transfer_in`.
- Problema `stock.transfer_consumables_other_company` (422).

### Muda o formato
- `temperature` do envio e do recebimento aceita nulo. Continua obrigatória quando há vacina.
- `lines` do envio, `counts` do recebimento e `lines` da resolução podem vir vazios quando há insumo.
- `StockTransferFiscalIssue.doses` pode ser zero.

## 0.70.0 — 2026-12-19 (Insumos no estoque)

ADR-0054 §11 (Lucro Real, etapa 3, parte 3.2). Migração `20261219120000_m04_insumos`, aditiva.

### Novo (`consumables.ts`)
- `GET`/`POST /consumables`, `GET`/`PATCH /consumables/:id`, `POST /consumables/:id/deactivate` e `/reactivate`: o cadastro da
  rede. Ler pede `stock.read`; gerir pede `stock.catalog.manage`. A unidade de controle trava no primeiro movimento.
- `GET /consumables/:id/note-hint` (`stock.catalog.manage`) → `ItemNoteHint`: a classificação da última nota com o insumo.
- `GET /stock/consumables?unitId=` (`stock.read`) → `ConsumableStock`: saldo, custo médio e valor por insumo.
- `GET /stock/consumables/movements` (`stock.read`) → `ConsumableMovementPage`: o histórico da unidade.
- `POST /stock/consumables/outputs` (`stock.loss`), `/openings` (`stock.receive`) e `/counts` (`stock.count`), e
  `POST /stock/consumables/movements/:id/reverse` (`stock.adjust`), todos com `Idempotency-Key` → `ConsumableMovements`.
- Problemas `consumable.name_duplicate`, `consumable.gtin_duplicate`, `consumable.unit_locked`, `consumable.inactive`,
  `consumable.insufficient`, `consumable.opening_exists`, `consumable.cost_unknown`, `consumable.count_changed` e
  `consumable.not_reversible` (409).
- Ações da trilha `consumable.*` e `stock.consumable_*`.

### Campos novos
- `StockReceiptCreateRequest.consumables`: os insumos da mesma nota, vazio por padrão. `StockReceipt.consumables`,
  `StockReceiptListItem.consumableCount` e `StockRequest.consumables` (pedido de estorno).
- `StockReceiptMatch.items[].consumable`: o insumo identificado pelo código do fornecedor ou pelo GTIN.

### Muda o formato
- `arrivalTemperatureC` do recebimento aceita nulo, no pedido e na resposta: só a nota com vacina exige a temperatura.
- `items` do recebimento pode vir vazio quando a nota traz insumo.

### Muda sem mudar o formato
- `withoutOrderReason` também é gravado quando a nota só tem bonificação. Antes, a tela pedia o motivo e ele se perdia.
- O alerta "recebida com bonificação ou doação" vale também para insumo.

## 0.69.0 — 2026-12-19 (Catálogo fiscal)

ADR-0054 §10 (Lucro Real, etapa 3, parte 3.2). Migração `20261219090000_m04_catalogo_fiscal`, aditiva.

### Novo (`tax-catalog.ts`)
- `GET /vaccine-products/:id/note-hint` (`stock.catalog.manage`) → `ItemNoteHint`: NCM, CEST e classificação da última nota em
  XML com a apresentação. Nada é gravado.
- `GET /suppliers/:id/note-hint` (`suppliers.manage`) → `SupplierNoteHint`: UF, inscrição estadual e regime da última nota.
- `NcmSchema`, `CestSchema`, `TaxClassCodeSchema`, `formatNcm` e `formatCest`.

### Campos novos
- `VaccineProduct` e os pedidos de criar e alterar: `ncm`, `cest` e `taxClassCode`, nulos por padrão.
- `Supplier` e os pedidos de criar e alterar: `uf`, `stateRegistration` e `taxRegime`, nulos por padrão.

## 0.68.0 — 2026-12-18 (Notas de entrada em XML e transferência Matriz → Filial com NF-e)

ADR-0054 (Lucro Real, etapa 3, parte 3.1). Migração `20261218230000_m13_notas_de_entrada_em_xml`, aditiva.

### Novo (`nfe-documents.ts`)
- `POST /fiscal/nfe-documents?unitId=` (`stock.receive`, `stock.transfer` ou `fiscal.write`; corpo `application/xml`, até 2 MB)
  → `NfeDocumentStored`: lê a NF-e, guarda o XML cifrado e os impostos de cada item. O mesmo arquivo de novo devolve a nota
  já guardada (`created: false`).
- `GET /fiscal/nfe-documents`, `GET /fiscal/nfe-documents/:id` e `GET /fiscal/nfe-documents/:id/xml` (`fiscal.read` numa unidade
  do CNPJ; o XML pede o CSRF e fica na auditoria).
- `GET /fiscal/nfe-documents/pending`: recebimentos sem o XML e transferências com a nota a ajustar.
- `POST /stock/transfers/:id/fiscal-issues/:issueId/resolve` (`fiscal.write`) → `StockTransfer`: diz como a nota foi ajustada.
- `cnpjCompanyRoot`, `isSameCompany` e `commercialUnitFromText`.
- Problemas: `fiscal.nfe_file_invalid`, `fiscal.nfe_not_authorized`, `fiscal.nfe_other_recipient` (422), `fiscal.nfe_key_conflict`,
  `fiscal.nfe_blind` (409), `stock.receipt_branch_reason_required`, `stock.receipt_own_note`, `stock.receipt_xml_mismatch`,
  `stock.transfer_nfe_xml_required`, `stock.transfer_nfe_mismatch` (422) e `stock.transfer_issue_resolved` (409).
- Ações da trilha `fiscal.nfe_stored`, `fiscal.nfe_xml_downloaded` e `stock.transfer_note_adjusted`.

### Campos novos
- `StockTransfer`: `sameCompany`, `nfeDocumentId`, `fiscalIssues` e `can.adjustNote`. `StockTransferUnitOption`: `companyRoot`.
- `StockReceiptCreateRequest`: `branchReason` e `items[].invoiceItemNumber`, opcionais. `StockReceipt`: `branchReason` e
  `xmlStored`. `StockReceiptOptions`: `branchPurchase` e `ownNote`.

### Muda sem mudar o formato
- **Transferência entre CNPJs da mesma empresa** (mesma raiz): não depende mais da chave de rede do ADR-0030, exige o XML da nota
  já enviado e não lança acerto. Entre empresas diferentes, nada muda.
- **Recebimento com o XML guardado:** data, total e custo de cada item ligado são conferidos contra a nota.
- **Recebimento na Filial:** com Matriz ativa na rede, `branchReason` é obrigatório. Nota emitida pela própria rede é recusada.

## 0.67.0 — 2026-12-18 (Estoque: custo médio por produto e CNPJ, gravado em cada saída)

ADR-0053 (Lucro Real, etapa 2). Migração `20261218190000_estoque_custo_medio_por_cnpj`, aditiva.

### Novo (`stock-costs.ts`)
- `GET /stock/costs` (`stock.costs.read`) → `StockCostList`: a média por apresentação e CNPJ, o valor, as unidades e os lotes
  com doses sem custo.
- `POST /stock/costs/inform` (`stock.adjust` e `stock.costs.read`, com `Idempotency-Key`) → `StockCostPosition`: o custo por
  dose das doses sem custo de um lote, com motivo.
- Problemas `stock.cost_not_pending` e `stock.cost_changed` (409).
- Ações da trilha `stock.cost_informed` e `stock.cost_divergence`.
- `StockOutflow.dosesWithoutCost`: doses da saída sem custo gravado.
- `unknownCostDoses` no dinheiro de cada lote da central e da área de trabalho.

### Muda sem mudar o formato
- **Saídas, perdas e custo das vacinas:** o custo gravado em cada saída. Antes, a média dos recebimentos do lote, refeita a
  cada consulta.
- **Valor do estoque, margens e curva ABC:** a média do CNPJ. Lotes diferentes da mesma apresentação passam a ter o mesmo
  custo por dose.
- **Rentabilidade:** o custo gravado na aplicação; a dose ainda não aplicada entra pela média de hoje, com aviso.
- **REL-02 e gráficos por mês:** a média do CNPJ no fim do período. Período anterior à etapa fica sem custo, com aviso.

## 0.66.0 — 2026-12-18 (Matriz ou filial pelo CNPJ; sai o estoque em uma data)

ADR-0052. Sem migração. O proprietário cancelou a etapa 0: sai tudo o que a 0.64.0 trouxe, que não foi publicado.

### Novo
- `cnpjEstablishment(cnpj)` (`head_office` ou `branch`, pelo número de ordem) e `CNPJ_ESTABLISHMENT_LABELS`.

### Muda sem mudar o formato
- Mensagem de `data_import.unit_required`: não cita mais o topo da tela, porque o seletor fica no menu lateral.

### Removido
- Relatório `stock-position`, `period: 'as_of'`, agrupamento `ncm`, `REPORT_STOCK_ORIGINS`, `formatNcm` e `formatAccessKey`.
- `GET /reports/:code/spreadsheet`.
- `NfeDraftItem.pisCst` e `cofinsCst`.

## 0.65.0 — 2026-12-18 (NFS-e: nota substituta depois da devolução parcial)

ADR-0052, etapa 1. Sem migração. Nenhum campo mudou.

### Muda sem mudar o formato
- `saleAcceptsFiscalDocument(sale)`: regra única para a API e a tela. Aceita a venda confirmada, com total maior que zero e
  `paymentStatus` `paid` ou `partially_refunded`.
- `POST /fiscal/documents` e `POST /fiscal/previews`: aceitam a venda com devolução parcial concluída, pelo valor que
  ficou. Antes respondiam 422 `fiscal.sale_not_paid`. Com a nota original ainda autorizada, continua 409
  `fiscal.document_exists`; com a devolução total (venda cancelada), continua 422 `fiscal.sale_not_paid`.
- Papel **Gerente de unidade**: as leituras dele passam a ser uma lista. Código `.read` novo não entra mais sozinho. As
  permissões de hoje não mudam.

## 0.64.0 — 2026-12-18 (Relatórios: estoque em uma data e planilha para o contador) — retirada na 0.66.0

ADR-0052, etapa 0. Sem migração. Nenhum campo existente mudou.

### Novo
- Relatório `stock-position` (`/relatorios/estoque-em-uma-data`): o estoque no fim de um dia, por lote, NCM, vacina, CNPJ
  ou unidade. Por lote, traz custo, origem, NCM, fornecedor, notas e chaves.
- `ReportDefinition.period: 'as_of'`: uma data só, em `to`. `from` é recusado na entrada, e a consulta resolvida repete a
  data nele. Data futura: 400 `validation_failed`.
- Agrupamento `ncm`; `REPORT_STOCK_ORIGINS` e os rótulos; `formatNcm` e `formatAccessKey`.
- `GET /reports/:code/spreadsheet` (`reports.export`, MFA) → `ReportTable`, para a planilha montada no navegador. Auditada
  como `report.exported` com `format: 'spreadsheet'` e contada no limite de 30 por hora.
- `NfeDraftItem.pisCst` e `cofinsCst` (opcionais): o CST que o fornecedor informou no XML. Só o navegador usa; a API ainda
  não guarda.

## 0.63.0 — 2026-12-18 (NFS-e: tributos aproximados pela tabela do IBPT)

ADR-0049, etapa 2. Migração `20261218120000_m13_tributos_aproximados_ibpt`, aditiva: `fiscal_ibpt_settings` e
`fiscal_ibpt_rates`, com RLS forçada e sem nenhuma linha gravada. Nenhum campo existente mudou.

### Novo (`fiscal-ibpt.ts`), tudo com `fiscal.settings.manage` de rede
- `GET /fiscal/settings/:legalEntityId/ibpt` → `FiscalIbptState`: ligado ou não, se há token (nunca o token), a tabela em
  uso, a situação (`valid`, `expiring`, `expired`, `missing`), a última consulta e as 30 cargas mais recentes.
- `PUT …/ibpt` (`FiscalIbptUpdate`, com `version`): liga, desliga e troca o token. Sem `token`, o guardado fica; `null` apaga.
- `POST …/ibpt/sync` (`{ mode: 'test' | 'sync' }`) → `FiscalIbptSync`: testa a conexão ou guarda a tabela nova.
- `POST …/ibpt/import`: o CSV oficial como corpo (`text/csv`, até 5 MB), com o nome original em `X-File-Name`.
- `POST …/ibpt/rates` (`FiscalIbptManualRate`, com `Idempotency-Key`): preenchimento manual autorizado, com motivo.
- `POST …/ibpt/restore` (`FiscalIbptRestore`, com `Idempotency-Key`): volta à tabela automática.
- `ufOfMunicipality` (código IBGE → estado) e `ufOfIbptFileName`.
- Problemas `fiscal.ibpt_*`: `token_required`, `config_incomplete`, `token_rejected`, `code_not_found`, `unavailable` (503),
  `file_invalid`, `file_other_uf`, `table_expired` e `no_manual_rate`.
- Auditoria: `fiscal.ibpt_settings_updated`, `fiscal.ibpt_checked`, `fiscal.ibpt_rate_saved` e `fiscal.ibpt_rate_restored`.
  Em todos, `entityId` é o CNPJ: o histórico da configuração não mistura matriz e filial. A linha da carga vai em `rateId`.

### Muda sem mudar o formato
- `approximate` da prévia e do retrato: com a tabela do IBPT vigente, `source` é "IBPT" e `version` traz a versão dela. Sem
  tabela, continua "tabela informada pelo administrador".
- `FiscalDiagnostics`, verificação `approximate_taxes`: traz a fonte, a versão e o prazo da tabela.

## 0.62.0 — 2026-12-18 (NFS-e: notas emitidas e recebidas no Ambiente Nacional)

ADR-0050, pedido do proprietário em 18/12/2026. Migração `20261218100000_m13_busca_das_notas_no_ambiente_nacional`,
aditiva: duas tabelas com RLS forçada (`fiscal_distribution_syncs` e `fiscal_distribution_documents`), sem nenhuma linha
gravada. A busca nasce desligada em todos os CNPJs e não muda a emissão.

### Novo (`fiscal-distribution.ts`)
- `FiscalDistributionSync` e `FiscalDistributionUpdateRequest`: `GET /fiscal/distribution`,
  `PUT /fiscal/distribution/:legalEntityId` (liga e desliga, com `version`) e `POST /fiscal/distribution/:legalEntityId/run`
  (202, "buscar agora").
- `FiscalDistributionNote`, `FiscalDistributionNoteDetail` e `FiscalDistributionSummary`: `GET /fiscal/distribution/notes`
  (cursor; CNPJ, papel, situação, número e período), `GET /fiscal/distribution/summary`,
  `GET /fiscal/distribution/notes/:id` e `GET /fiscal/distribution/notes/:id/xml`.
- Ver, buscar e baixar: `fiscal.read` num vínculo de **rede**. Ligar: `fiscal.settings.manage`. O CPF sai sempre mascarado;
  a descrição do serviço de uma pessoa não sai no detalhe (`serviceDescriptionHidden`); não há busca por nome.
- Problemas `fiscal.distribution_certificate_required` (422) e `fiscal.distribution_disabled` (409).
- Auditoria: `fiscal.distribution_updated`, `_requested`, `_fetched` e `_xml_downloaded`; entidades `fiscal_distribution` e
  `fiscal_distribution_document`.

## 0.61.0 — 2026-12-16 (NFS-e, numeração e reenvio da DPS)

- `FiscalDpsHistoryItem.environment` admite `null` quando a reserva antiga ficou sem ambiente identificado.
  A interface exibe “Não identificado”. Os ambientes das sequências continuam obrigatórios.
- A configuração e as sequências usam a série numérica sem zeros à esquerda. A função `canonicalDpsSeries`
  normaliza uma série já validada. O histórico conserva a grafia original da reserva.
- O reenvio exige o mesmo ambiente da reserva. Os códigos de rejeição `dps_environment_unknown` e
  `dps_environment_mismatch` indicam, respectivamente, origem desconhecida e divergência de ambiente.

## 0.60.0 — 2026-12-15 (NFS-e: descrição automática, retrato fiscal, numeração da DPS e IBS/CBS por vigência)

ADR-0049, pedido do proprietário em 15/12/2026 (etapa 1 de 4). Migração `20261216100000_m13_descricao_retrato_e_regras_fiscais`,
aditiva: seis tabelas com RLS forçada (`fiscal_description_settings`, `fiscal_dps_sequences`, `fiscal_tax_rates`,
`fiscal_tax_classifications`, `fiscal_document_snapshots` e `fiscal_document_snapshot_items`, as duas últimas só com
INSERT), as colunas `fiscal_documents.snapshot_id` e `fiscal_documents.dps_environment` e as colunas do estabelecimento
em `fiscal_settings`. Nenhum número de DPS, certificado ou configuração em produção muda: a sequência nasce do maior
número já usado. Nenhum dado real da empresa entra no repositório; os CNPJs e as inscrições entram só pela tela.

### Novo (`fiscal-description.ts`)
- **Motor da descrição** (`buildFiscalDescription`): o texto padrão do serviço e as vacinas vendidas (nome, quantidade,
  lote, validade, valor unitário, desconto e total), uma linha por lote; agrupamento opcional; versão compacta quando a
  completa passa de 2.000 caracteres e, se ainda não couber, a divisão com o restante nas informações complementares
  (o lote e a validade nunca somem calados). "Vacinas aplicadas" só com a aplicação registrada.
- Variáveis `{{…}}` (`FISCAL_NOTE_VARIABLES`, `FISCAL_ITEM_VARIABLES`), modelos padrão, campos (`FISCAL_DESCRIPTION_FIELDS`)
  com os dados do paciente desligados por padrão (`FISCAL_DESCRIPTION_SENSITIVE_FIELDS`, LGPD) e `validateFiscalTemplates`.
- **Tributos:** `computeIbsCbs` (base sem o ISS, redução da classificação, CBS, IBS estadual e municipal, em centavos e
  com arredondamento conferido; regressão de R$ 580,00 → ISS 17,40, base 562,60, CBS 2,03, IBS UF 0,23, total 2,26),
  `fiscalInfoLine` (informações complementares numa linha, em Latin-1, como o XSD pede) e `formatFiscalCpf`.

### Novo (`fiscal-config.ts`)
- **Descrição automática por CNPJ:** `FiscalDescriptionConfig` e `FiscalDescriptionConfigUpdate` (com `version`) para
  `GET/PUT /fiscal/settings/:legalEntityId/description`.
- **Numeração da DPS:** `FiscalDpsState` (sequências por ambiente e série, o último número usado e o autorizado, a última
  transmissão e o histórico) para `GET /fiscal/settings/:legalEntityId/dps`.
- **IBS/CBS por vigência:** `FiscalTaxRate`, `FiscalTaxClassification` (com `nbsCodes`), as criações e `FiscalTaxRevoke`
  para `GET /fiscal/tax-rules`, `POST /fiscal/tax-rates`, `POST /fiscal/tax-rates/:id/revoke`,
  `POST /fiscal/tax-classifications` e `POST /fiscal/tax-classifications/:id/revoke` (só inclusão e revogação; nenhuma
  alíquota fixa no código).
- **Retrato e prévia:** `FiscalNoteLine`, `FiscalNoteTaxes`, `FiscalDocumentContent` (`GET /fiscal/documents/:id/content`)
  e `FiscalPreview` (`POST /fiscal/previews`, sempre `preview: true`, sem valor fiscal, com o CPF mascarado).
- **Diagnóstico:** `FiscalDiagnostics` com 15 verificações por CNPJ e a situação (`ok`, `warning`, `error`, `disabled`)
  para `GET /fiscal/diagnostics`.

### Alterado (`fiscal.ts`)
- **Série da DPS:** a faixa do aplicativo próprio é 1 a 49999 (Anexo I, regra E0010; até a 0.59.0 aceitava até 89999).
  `FISCAL_DPS_OWN_APP_MAX_SERIES`.
- **Estabelecimento (`FiscalEstablishment`):** CNAE, código de tributação municipal (cTribMun), ISS retido, natureza da
  operação, município de incidência, canal de emissão (`national_api` ou `municipal_system`, sem integração) e a espera
  pela aplicação (0 a 1.440 minutos). Entra na configuração fiscal e na atualização (`establishment`, opcional).

### Alterado (`audit.ts`, `problems.ts`)
- Ações `fiscal.description_updated`, `fiscal.tax_rate_created`, `fiscal.tax_rate_revoked`,
  `fiscal.tax_classification_created` e `fiscal.tax_classification_revoked`; entidades `fiscal_description_settings`,
  `fiscal_tax_rate` e `fiscal_tax_classification`.
- Problemas `fiscal.tax_rule_overlap` (409), `fiscal.tax_rule_revoked` (409) e `fiscal.preview_unavailable` (422).

## 0.59.0 — 2026-12-15 (consulta de CPF: o sexo e o e-mail)

ADR-0048, pedido do proprietário em 15/12/2026 ("Falta incluir o sexo e o e-mail atualizado"). Sem migração. A consulta
continua só com o CPF e a finalidade 1; só a leitura da resposta aumenta.

### Alterado (`patients.ts`)
- **`PatientCpfLookupResult`** ganha dois campos, sempre presentes: `sex` (`female`, `male` ou `null`; nunca
  `not_informed`) e `email` (e-mail em minúsculas, até 254 caracteres, ou `null`). Com `matched: false`, vêm `null`.

## 0.58.0 — 2026-12-15 (consulta de CPF: a mãe, os telefones e o endereço)

ADR-0047, pedido do proprietário em 15/12/2026 ("Quando digitar o cpf deverá também cadastrar o nome da mae os dados
telefonicos e endereco mais recente"). Sem migração. A consulta continua só com o CPF e a finalidade 1; só a leitura da
resposta aumenta.

### Alterado (`patients.ts`)
- **`PatientCpfLookupResult`** ganha três campos, sempre presentes: `motherName` (texto ou `null`), `phones` (lista de
  `Phone`, com `number` em E.164 e `whatsapp`, no máximo `PATIENT_PHONES_MAX` = 2) e `address` (`Address` ou `null`).
  Com `matched: false`, vêm `null`, `[]` e `null`.
- O esquema passou para depois de `PhoneSchema` e `AddressSchema`, que ele usa (sem mudança nesses dois).

## 0.57.0 — 2026-12-14 (estoque: cadastro pendente no saldo inicial)

ADR-0045, seção "cadastro pendente no saldo inicial", aprovada pelo proprietário em 14/12/2026 ("Criar a pendência"),
para a carga da Ponta Verde (MCZ-02). Migração `20261214100000_estoque_cadastro_pendente`, aditiva: três tabelas com RLS
forçada (`stock_pending_items`, `stock_pending_movements` só com INSERT, `stock_inventory_pending_counts`), as colunas
`stock_requests.pending_lines` e `stock_requests.pending_item_id` e o tipo de pedido `pending_completion`. Nenhum saldo
de lote muda (conciliação em `.ai/reports/estoque-cadastro-pendente-conciliacao.sql`).

### Alterado (`stock.ts`)
- **Saldo inicial (`StockOpeningRequest`):** ganha `pendingLines` (`StockPendingOpeningLineSchema`: `vaccineId`,
  `sourceDescription`, `legacyCode`, `lotNumber` e `expiresOn` opcionais, `doses`, `unitCostPerDose` opcional); `lines`
  passa a ter padrão `[]`, e o pedido exige ao menos uma linha no total.
- **Pedidos (`StockRequest`):** ganham `pendingLines` (`StockRequestPendingLineSchema`, sem o custo) e `pendingItem`
  (no pedido de completar). Tipo novo `pending_completion` ("Completar cadastro pendente").
- **Completar:** `StockPendingCompletionRequestSchema` (`reason` e de 1 a 20 `lines` com `productId`, `lotNumber`,
  `expiresOn`, `manufacturedOn` e `doses`, sem o mesmo lote duas vezes) para `POST /stock/pending-items/:id/completion`
  (`stock.receive`; outra pessoa com `stock.adjust` aprova).
- **Inventário:** `StockInventory` ganha `pendingCounts` (`StockInventoryPendingCountSchema`, a mesma regra de revelar o
  esperado) e `uncountedPendingItems`; `StockInventoryCountsRequest` aceita `{ pendingItemId, countedDoses }` (zero
  encerra o pendente na aprovação).
- **Alertas:** tipo `registration_pending` ("Cadastro pendente", por unidade e vacina) e `entityType`
  `stock_pending_item` (divergência do razão do pendente).

### Acrescentado (`stock-pending.ts`)
- `StockPendingItem`, `StockPendingItemDetail` (com `movements`), `StockPendingItemListQuery` (`unitId`, `vaccineId`,
  `status` com padrão `open`), `StockPendingItemPage` (com `totalDosesRemaining`), situações e tipos de lançamento com
  os rótulos. Rotas `GET /stock/pending-items` e `GET /stock/pending-items/:id` (`stock.read`).

### Alterado (`stock-center.ts`, `stock-management.ts`, `problems.ts`)
- **Central:** `pendingRegistration` na linha, no consolidado e nos indicadores (dentro do físico, fora do disponível);
  marca `registration_pending` (também como situação do filtro).
- **Regras e rotinas:** `registration_pending` no catálogo das regras, crítico e travado; a rotina `daily_integrity`
  conta `pendingRegistrationDoses` e `pendingLedgerDivergences`; o resumo do dia ganha `registrationPending`.
- **Problemas (409):** `stock.pending_item_closed`, `stock.pending_doses_exceeded`, `stock.pending_completion_open`.

## 0.56.0 — 2026-12-14 (consulta de CPF pela Assertiva, só com o CPF)

ADR-0046, que substitui a parte do fornecedor e da ordem da tela do ADR-0012. Sem migração. A rota continua
`POST /patients/cpf-lookup` (`patients.write`), com o CPF no corpo.

### Alterado (`patients.ts`)
- **`PatientCpfLookupRequest`:** `birthDate` passa a ser **opcional**. A consulta é só pelo CPF; a data fica aceita
  (e validada) apenas para a aba aberta antes da publicação. A API não a usa nem a envia ao fornecedor.
- **`PatientCpfLookupResult`:** ganha `birthDate` (`AAAA-MM-DD` ou `null`), a data de nascimento encontrada.
  `matched: false` passa a querer dizer "CPF não encontrado". `socialName` e `situation` (já anuláveis) ficam `null`
  com a Assertiva.
- **`CpfLookupSource`:** ganha `assertiva`.

## 0.55.0 — 2026-12-12 (estoque, etapa 5: inteligência gerencial)

Etapa 5 do pedido do proprietário de 08/12/2026 (ADR-0045, seção "Etapa 5"), aprovada em 12/12/2026. Migração
`20261212100000_estoque_etapa5_inteligencia_gerencial`, aditiva: três tabelas novas com RLS forçada
(`stock_alert_rules`, `stock_routine_runs`, `stock_scheduled_reports`). Nenhum saldo muda.
Nenhuma rotina movimenta estoque, compra, muda preço ou descarta; nada sai do servidor.

### Alterado (`stock.ts`)
- **Alertas com prioridade:** `StockAlert` ganha `priority` (crítico, alto, médio, informativo;
  `STOCK_ALERT_PRIORITIES`, `STOCK_ALERT_PRIORITY_LABELS`), `key` (`stockAlertKeyOf`: tipo, unidade e registro; uma só
  por chave na lista) e `vaccineId` (opcional). `severity` continua e passa a ser derivada da prioridade
  (`stockAlertSeverityOf`: alto e médio são "aviso"), para a central de avisos (M14) não mudar.
- **Nove tipos novos** (`STOCK_ALERT_KINDS`): `out_of_stock`, `rupture_forecast`, `above_maximum`,
  `package_coverage_gap`, `purchase_overdue`, `acquisition_cost_increase` e `margin_below_target` (os dois só com
  `stock.costs.read`), `no_movement` e `reservation_inconsistent`.

### Acrescentado (`stock-management.ts`)
- **Regras dos alertas:** `STOCK_ALERT_RULE_CATALOG` (prioridade padrão, travado, interruptor na central de avisos,
  limite e custo), `GET /stock/alert-rules` (`StockAlertRuleList`) e `PUT /stock/alert-rules/:kind`
  (`StockAlertRuleUpdate`, `stock.settings.manage` na rede toda, auditado; `409 stock.alert_rule_locked`).
  `stockAlertRuleProblem` confere o formulário e a API pela mesma regra.
- **Rotinas:** `STOCK_ROUTINES` (oito diárias, uma semanal, três mensais) e `STOCK_ROUTINE_CATALOG`;
  `GET /stock/routines` (`StockRoutineList`), `GET /stock/routines/runs` (`StockRoutineRunPage`) e
  `POST /stock/routines/:routine/run` (reprocessar; `stock.settings.manage` na rede toda; `409 stock.routine_not_due`,
  `stock.routine_done`, `stock.routine_running`). Cada execução guarda período, tentativa, situação, código do erro e
  contagens por unidade (`STOCK_ROUTINE_COUNT_KEYS`). Novas tentativas em 15 min, 1 h e 4 h.
- **Resumo gerencial diário:** `GET /stock/daily-summary` (`StockDailySummary`).
- **Relatórios programados:** `STOCK_SCHEDULED_REPORT_KINDS` e catálogo; `GET /stock/scheduled-reports`,
  `GET /stock/scheduled-reports/:id` (`StockScheduledReport`: colunas, linhas, totais, `costsHidden`, `unitsHidden`) e
  `GET /stock/scheduled-reports/:id/export` (CSV; `reports.export`, auditado).
- **Histórico das movimentações:** `GET /stock/audit/movements` (`StockAuditMovementPage`: saldo anterior e posterior,
  documento, justificativa, quem registrou e quem autorizou, estorno) e `GET /stock/audit/movements/export` (CSV;
  `reports.export`, auditado).

### Acrescentado (`stock-insights.ts`, seções 44 e 45; aprovados em 12/12/2026)
- **Gráficos gerenciais:** `GET /stock/insights` (`stock.read`; `StockInsights`): entradas × saídas por mês (o razão,
  com o saldo por tipo de movimento), físico, valor e custo médio no fim de cada mês (custo do lote: `LOT_COST_SQL`),
  preço médio de aquisição por mês, doses vendidas por mês (só nas unidades com `sales.read`) e previsão de saída e
  de compra para 30 dias (`STOCK_INSIGHT_FORECAST_METHOD`, marcada como estimativa). 6, 12 ou 24 meses; uma vacina
  ou todas. Valores de custo só com `stock.costs.read` em todas as unidades da consulta (`financial`). Margens, curva
  ABC e comparativo de fornecedores continuam nas rotas da etapa 3.
- **Assistente sem IA:** `STOCK_ASSISTANT_QUESTIONS` (as 14 perguntas da seção 45, lista fechada, sem texto livre) e
  `STOCK_ASSISTANT_CATALOG` (fonte, tela de origem e se precisa de custos); `GET /stock/assistant/:question`
  (`stock.read`; as seis de custo, `stock.costs.read`; `StockAssistantAnswer`: resposta em uma frase, fonte, método,
  período, unidades, colunas e até 20 linhas). Só informa e leva à tela de origem: não compra, não transfere, não
  ajusta. Nada sai do servidor e nada vai a um provedor. A pergunta livre com IA é a decisão 4 do proprietário.

## 0.54.0 — 2026-12-09 (estoque, etapa 4: gestão sanitária)

Etapa 4 do pedido do proprietário de 08/12/2026 (ADR-0045, seção "Etapa 4"). Migração
`20261209180000_estoque_etapa4_gestao_sanitaria`, aditiva: sete tabelas novas com RLS forçada
(`stock_block_evaluations`, `stock_block_appointment_items`, `cold_equipment_events`, `stock_lot_locations`,
`stock_disposals`, `stock_disposal_items`, `stock_attachments`), colunas novas que aceitam vazio em `cold_equipments` e
`stock_blocks`, e o CHECK dos motivos de perda ampliado. Nenhum saldo muda na migração. A rotina do vencido muda o
bloqueado (nunca o físico) e não descarta nada.

### Alterado (`stock.ts`)
- Motivos de perda novos: `damage`, `conservation_failure`, `transport_failure`, `missing` (extravio, sem descarte:
  `STOCK_LOSS_REASONS_WITHOUT_DISPOSAL`), `technical_loss` e `authorized_disposal`.
- **Doses comprometidas:** num bloqueio com pedido pendente (perda acima do limite ou devolução ao fornecedor), as
  doses do pedido ficam presas a ele. A avaliação, a liberação simples (`POST /stock/blocks/:id/release`), a perda e a
  devolução com esse bloqueio só usam o resto; acima disso, `409 stock.insufficient_available`.
- **Rótulo:** `broken` passa de "Quebra ou avaria" a "Quebra", porque a avaria (`damage`) agora é um motivo à parte. O
  código não muda; as perdas registradas antes como "Quebra ou avaria" passam a aparecer como "Quebra" (também no
  estorno da aplicação e no relatório de perdas).
- Quarentena com motivo (`STOCK_QUARANTINE_REASONS`): `POST /stock/blocks` aceita `origin: 'quarantine'` com
  `quarantineReason` e, se houver, `equipmentId` e `readingId`. Quem bloqueia: `stock.block` (ou
  `stock.quality.release`).
- `STOCK_EVALUATED_BLOCK_ORIGINS` (`quarantine`, `arrival_temperature`, `temperature_excursion`) e
  `isEvaluatedBlockOrigin`: esses bloqueios terminam só pela avaliação técnica. `POST /stock/blocks/:id/release` e
  `POST /stock/losses` com um deles respondem `409 stock.evaluation_required`.
- `StockBlock` ganha `quarantineReason`, `equipmentId`, `readingId`, `awaitingEvaluation` e `affectedAppointments`.
- `ColdEquipment` ganha o cadastro completo (`manufacturer`, `model`, `serialNumber`, `capacityLiters`, `location`,
  `installedOn`, `technicalResponsible`, `backupPower`, `contingencyPlan`; todos opcionais, também no cadastro e na
  alteração), `nextCalibrationOn`, `nextMaintenanceOn`, `calibrationDue`, `maintenanceDue`, `lotsStored` e
  `monitoring: 'manual'` (sem sensor, sem "tempo real").
- Alertas novos: `quarantine_awaiting_evaluation` (entidade `stock_block`) e `equipment_service_due`.

### Acrescentado (`stock-sanitary.ts`, novo)
- **`GET /stock/blocks/:id`** (`stock.read`) → `StockBlockDetail`: o bloqueio, as avaliações, os agendamentos que
  perderam a reserva (a reserva de agora, calculada na leitura; o nome da pessoa só com `patients.read`) e `canEvaluate`.
- **`POST /stock/blocks/:id/evaluations`** (`stock.quality.release`; idempotente) → `StockBlockEvaluationResult`:
  liberar (nunca lote vencido ou em recolhimento) ou descartar (a perda com o bloqueio; acima de 10 doses no dia, o
  pedido de perda), sempre com justificativa e a referência do documento.
- **`GET/POST /cold-equipments/:id/events`** (`stock.read` / `stock.temperature.record`; só inclusão; até 30 dias depois
  do início, senão `422 stock.event_out_of_window`) e **`GET /cold-equipments/:id/lots`** (lotes guardados no
  equipamento).
- **`PUT /stock/lot-locations`** (`stock.temperature.record`; auditado) → `StockLotLocation`.
- **`GET /stock/disposals/pending?unitId&days`**, **`GET /stock/disposals`**, **`POST /stock/disposals`**
  (`stock.loss`; idempotente; `422 stock.disposal_invalid`) e **`POST /stock/disposals/:id/cancel`** (`stock.adjust`;
  `409 stock.disposal_cancelled`).
- **`GET /stock/losses/summary?unitId&from&to`** → `StockLossSummary` (mês, ano, vacina, unidade, motivo e fornecedor;
  custo só com `stock.costs.read`; perdas ÷ (aplicações + perdas)).
- **`GET /stock/lots/:id/trace`** → `StockLotTrace` (as pessoas só com `applications.read`, auditado
  `stock.lot_traced`, até 2.000) e **`GET /stock/recalls/:id/report`** → `StockRecallReport` (as pessoas com telefone
  só com `applications.read` e `patients.read`, auditado `stock.recall_report_viewed`; sem aviso automático).
- **`POST /stock/attachments?ownerType&ownerId&fileName`** (o corpo é o próprio PDF, JPEG, PNG ou WebP, até 5 MB,
  conferido pela assinatura; até 5 por registro; `422 stock.attachment_invalid`, `409 stock.attachment_limit`),
  **`GET /stock/attachments?ownerType&ownerId`** e **`GET /stock/attachments/:id/file`** (sempre como anexo, com o
  cabeçalho CSRF).

### Alterado (`reports.ts`, `purchase-suggestions.ts`, `audit.ts`, `problems.ts`)
- Relatórios regulatórios novos: `temperature-log` (mapa de temperatura, equipamento × dia),
  `conservation-occurrences`, `quarantine` e `disposals`; o relatório de perdas agrupa também por `supplier`.
- `PurchaseSuggestion.expiryLoss` (`doses`, `percent`, `warning` acima de 10 %): a perda por vencimento dos últimos 90
  dias. É informação; a conta não muda.
- Auditoria: `stock.expired_quarantined`, `stock.block_evaluated`, `stock.lot_location_set`,
  `stock.disposal_registered`, `stock.disposal_cancelled`, `stock.attachment_added`, `stock.lot_traced`,
  `stock.recall_report_viewed` e `cold_equipment.event_recorded`; entidades `stock_disposal` e `stock_attachment`.
- Problemas: `stock.evaluation_required`, `stock.disposal_invalid`, `stock.disposal_cancelled`,
  `stock.attachment_invalid`, `stock.attachment_limit` e `stock.event_out_of_window`.

## 0.53.0 — 2026-12-09 (estoque, etapa 3: inteligência comercial e financeira)

Etapa 3 do pedido do proprietário de 08/12/2026 (ADR-0045, seção "Etapa 3"). Migração
`20261209100000_estoque_etapa3_compras_e_margens`: as tabelas `purchase_quotes`, `purchase_quote_items`,
`purchase_quote_suppliers`, `purchase_quote_prices` e `stock_margin_settings`, e a coluna `purchase_orders.quote_id`
(aceita vazio). Nenhum saldo, preço ou mínimo muda. Tudo é leitura, menos as cotações e os parâmetros do CNPJ.

### Alterado (`purchase-suggestions.ts`) — erro 7 corrigido
- A sugestão de compra usa a **saída líquida** (aplicações menos estornos), a agenda **de hoje em diante** (sem os
  agendamentos passados), só as doses vendidas **dentro do prazo de uso** e as doses que dá para **usar antes de
  vencer** (o FEFO no ritmo da unidade); com histórico curto, a média usa os dias que existem.
- `PurchaseSuggestion` ganha `outflow` (`d30`, `d60`, `d90`, `d365`), `historyDays`, `history` (`none` | `short` |
  `ok`), `dailyAverage`, `lastYearSamePeriod`, `demand` (a maior entre média × cobertura e o comprometido),
  `expiringBeforeUse`, `usable`, `transferable` (o que outras unidades podem mandar), `suggestedBeforeTransfers`,
  `ruptureOn`, `ruptureRisk` (rompe antes do prazo de entrega), `buyBy`, `coverageAfterDays`, `supplier` (o do último
  recebimento), `leadTime` (`LeadTime`: `days`, `samples`, `basis`), `lastCostPerDose` e `estimatedCost` (só com
  `stock.costs.read`). `usedLast90Days` passa a ser líquido.
- `PurchaseSuggestionList` ganha `today` e `financial`.

### Acrescentado (`stock-intelligence.ts`, novo)
- `STOCK_PLANNING_RULES` e as funções puras `demandOf`, `ruptureDateOf`, `stockLevelsOf` (segurança, ponto de pedido,
  ideal e máximo com o limite da validade), `simulatePrice` (preço mínimo, recomendado por forma de pagamento, margem
  atual, desconto máximo) e `abcOf` (A até 80 %, B até 95 %, C o resto).
- **`GET /stock/minimums/suggestions?unitId&serviceLevel&cycleDays&leadTimeDays&leadTimeOverride`** (`stock.read`) →
  `StockMinimumSuggestionList`: por vacina, o mínimo atual, a situação (`ok`, `insufficient_history`,
  `lead_time_unknown`, `no_outflow`), as entradas da conta e a sugestão; não grava (aplicar é o `PUT /stock/minimums`
  de sempre, `canApply`).
- **`GET /stock/transfer-suggestions?horizonDays&vaccineId&toUnitId`** (`stock.read` nas unidades) →
  `StockTransferSuggestionList`: falta × sobra por vacina, os lotes pelo FEFO, os motivos (`rupture`, `below_minimum`,
  `expiry_risk`), se é entre CNPJs (só com o repasse ligado; `skippedCrossEntity`) e a compra evitada (só com
  `stock.costs.read` nas duas unidades). Nada é solicitado.
- **`GET /stock/supplier-comparison?vaccineId&months`** (`stock.costs.read`) → `StockSupplierComparison`: por vacina e
  fornecedor, custo último/menor/maior/médio, evolução mensal, peso do frete, prazo de entrega real, validade na
  chegada, prazo de pagamento, recusas, variações de preço, chegadas fora da faixa, devoluções e `bestIn` (o melhor em
  cada critério, sem nota única).
- **`GET /stock/margin-settings`** (`stock.costs.read` ou `sales.prices.manage`) e **`PUT
  /stock/margin-settings/:legalEntityId`** (`sales.prices.manage` de rede; `version` para alterar; auditoria
  `stock.margin_settings_changed`) → `StockMarginSettings`: tributos, comissões, outros variáveis, meta e mínima de
  contribuição do CNPJ, com a configuração fiscal como referência.
- **`GET /stock/profitability?unitId&periodDays`** (`stock.costs.read`) → `StockProfitability`: por vacina, o potencial
  do estoque (preço, custo médio e último, capital, valor de venda, margem bruta, markup, contribuição, preço da meta,
  situação e alertas) e o realizado nas vendas confirmadas (avulsas e doses de pacote, CMV, taxa real do cartão,
  estimativas de tributos e comissões), mais os recortes por unidade, forma de pagamento, canal, mês e fabricante.
- **`GET /stock/abc?unitId&periodDays&criterion`** (`stock.read`; os critérios em dinheiro pedem `stock.costs.read`) →
  `StockAbc`.

### Acrescentado (`purchase-quotes.ts`, novo)
- **`GET/POST /purchase-quotes`**, **`GET /purchase-quotes/:id`**, **`PUT /purchase-quotes/:id/responses/:supplierId`**,
  **`POST /purchase-quotes/:id/orders`** (gera os RASCUNHOS dos pedidos, um por fornecedor escolhido, e fecha a cotação)
  e **`POST /purchase-quotes/:id/cancel`**, todas com `purchases.write` na unidade da cotação → `PurchaseQuote`,
  `PurchaseQuotePage`, `PurchaseQuoteOrderResult`. A comparação traz o fornecedor completo mais barato e a melhor
  combinação; a proposta vencida não entra.

### Acrescentado (`audit.ts`, `problems.ts`)
- Ações `purchase_quote.created`, `purchase_quote.response_registered`, `purchase_quote.ordered`,
  `purchase_quote.cancelled` e `stock.margin_settings_changed`; entidades `purchase_quote` e `stock_margin_settings`;
  `purchase_order.created` pode trazer `quoteId`.
- Problema `purchase_quote.closed` (409).

## 0.52.0 — 2026-12-08 (agenda: escolher a vacina ao agendar)

Pedido do proprietário de 08/12/2026: "No agendamento faltou incluir qual vacina ou vacinas o paciente vai tomar". A
tela de agendar só oferecia as doses compradas e as vacinas com preço vigente na unidade; sem uma nem outra, não havia o
que escolher, e a Recepção (que agenda) não lê o catálogo do estoque (`GET /vaccines` pede `stock.read`). Sem migração.

### Acrescentado (`appointments.ts`)
- **`GET /appointments/vaccine-options?unitId`** (`appointments.manage` na unidade) → `AppointmentVaccineOptions`
  (`unitId`, `items`): todas as vacinas ativas do catálogo da rede, pelo nome, cada uma com `price`, o preço vigente na
  unidade (o da unidade vence o da rede, `"123.45"`), ou `null` quando não há preço. O agendamento já aceitava qualquer
  vacina ativa; a falta de preço só pesa na venda, na chegada.
- `AppointmentVaccineOptionsQuerySchema`, `AppointmentVaccineOptionSchema`, `AppointmentVaccineOptionsSchema`.

## 0.51.0 — 2026-12-08 (estoque, etapa 2: automação operacional)

Etapa 2 do pedido do proprietário de 08/12/2026 (ADR-0045, seção "Etapa 2"). Migração
`20261208160000_estoque_etapa2_automacao`: colunas novas que aceitam vazio, a tabela `stock_supplier_codes`, a origem de
bloqueio `expired` e a função `stock_block_move`. Nenhum saldo muda.

### Acrescentado (`gs1.ts`, novo)
- `parseGs1(texto, hoje?)` → `Gs1Reading` (`gtin` com 14 dígitos, `lot`, `expiresOn`, `producedOn`, `serial`,
  `anvisaCode`, `format` e `problems`): GS1 DataMatrix e GS1-128 (com o separador GS ou os textos que os leitores usam no
  lugar dele, e o prefixo de simbologia), a forma com parênteses, o GS1 Digital Link do QR e o EAN/GTIN simples.
  Função pura, a mesma na tela e na API.
- `gs1Date` (AAMMDD → AAAA-MM-DD, dia 00 = último dia do mês, século pela regra da GS1) e `gtin14`.

### Acrescentado (`stock-automation.ts`, novo)
- **`POST /stock/scan`** (`stock.read` na unidade) → `StockScanResult`: a leitura, as apresentações com o GTIN e os lotes
  que conferem, com a situação na unidade (físico, disponível, reservado, bloqueado, vencido, dias para vencer, origens
  dos bloqueios, validade divergente) e os avisos `STOCK_SCAN_WARNINGS` (`gtin_unknown`, `lot_not_found`,
  `lot_not_in_unit`, `lot_expired`, `lot_blocked`, `expiry_mismatch`). Sem GS1 nem GTIN, o texto é o lote digitado.
  Não lança nada.
- **`POST /stock/receipts/match`** (`stock.receive` na unidade) → `StockReceiptMatch`: a apresentação de cada item da nota
  pelo código memorizado do fornecedor, pelo GTIN ou pelo registro ANVISA (`STOCK_MATCH_METHODS`); dois métodos que
  discordam não escolhem (`conflict`); o nome só sugere (`suggestions`).
- **`GET /stock/supplier-codes`** e **`DELETE /stock/supplier-codes/:id`** (`stock.catalog.manage`, de rede) →
  `StockSupplierCodeList` (até `STOCK_SUPPLIER_CODE_LIST_LIMIT`, 500). O vínculo nasce ou muda só no recebimento lançado.
- **`GET /stock/reservations`** (`stock.read`) → `StockReservationList`: as reservas ativas da agenda, com os avisos
  `STOCK_RESERVATION_ALERTS` (`past_appointment`, `appointment_inactive`, `expires_before_appointment`, `lot_blocked`),
  o resumo, as doses por vacina (reservadas, disponíveis, próximos 7 dias) e o reservado sem dono (`mismatches`). O nome
  do paciente só com `patients.read` na unidade. Até `STOCK_RESERVATION_ROWS_LIMIT` (500) linhas.
- **`GET /stock/outflows`** (`stock.read`) → `StockOutflowPage`: as saídas do físico (`STOCK_OUTFLOW_CLASSES`:
  aplicação, perda, ajuste, devolução, estorno de recebimento, transferência), com a origem, o custo (só com
  `stock.costs.read` em todas as unidades), os totais do período por tipo e os estornos de aplicação. Período padrão de
  30 dias; no máximo `STOCK_OUTFLOW_MAX_DAYS` (366).

### Mudado (`stock.ts`, `nfe.ts`, `audit.ts`)
- `STOCK_BLOCK_ORIGINS` ganha **`expired`** ("Vencido, aguardando descarte"): nasce quando a perda de um lote vencido é
  recusada (erro 6); não se libera, só se descarta (perda com o bloqueio, `stock.loss`).
- `StockReceiptLotRequest` ganha `holdReason` (retido na conferência: o lote entra bloqueado, origem `manual`).
- `StockReceiptItemRequest` e `StockReceipt.items` ganham `supplierCode` (`SupplierProductCodeSchema`), `gtin` (guardado
  com 14 dígitos), `ncm` e `cfop`, todos opcionais. `NfeDraftItem` ganha `supplierCode`, `ncm` e `cfop`.
- Auditoria: `stock.supplier_code_learned`, `stock.supplier_code_changed`, `stock.supplier_code_removed` (entidade
  `stock_supplier_code`); `stock.request_rejected` passa a registrar `expiredHold`.

## 0.50.0 — 2026-12-08 (central do estoque, etapa 1)

O proprietário pediu em 08/12/2026 a central inteligente do estoque de vacinas. A decisão está no ADR-0045. A 0.49.0
fica com a agenda (sessão paralela). Migração `20261208120000_estoque_central_etapa1`: só colunas novas que aceitam vazio.

### Acrescentado (`stock-center.ts`)
- **`GET /stock/center`** (`stock.read`) → `StockCenter`: `scope` (unidades, consolidado, período, `financial`),
  `kpis` (`quantity`, `money` ou `null`, `management`), `rows` (unidade × vacina), `vaccines` (consolidado por vacina,
  com mais de uma unidade), `expiryBands` e `units` (comparação). Consulta `StockCenterQuery` (`unitId` opcional;
  `periodDays` 30, 90, 180 ou 365, padrão 90).
- **`GET /stock/center/lots`** (`stock.read`) → `StockCenterLotList`: lote a lote, com faixa de validade, situação de cada
  dose, origens dos bloqueios, origem (`receipt`, `opening`, `transfer`, `unknown`, com nota e fornecedor), razão do
  lote, saída mensal, doses em risco de vencer e valores. Consulta `StockCenterLotsQuery` (`unitId`, `vaccineId`, `band`
  e `periodDays`, todos opcionais).
- Regras puras usadas pela API e pela tela: `coverageDaysOf`, `stockLevelOf`, `expiryBandOf`, `splitDoses`,
  `expiryRiskOf`; constantes `STOCK_CENTER_RULES`, `STOCK_CENTER_PERIODS`, `STOCK_LEVELS`, `STOCK_FLAGS`,
  `STOCK_EXPIRY_BANDS` e `STOCK_LOT_ORIGINS`, com os rótulos.
- Permissão **`stock.costs.read`** ("Ver custos, preços e margens do estoque"): sem ela em todas as unidades da consulta,
  `money` vem `null` (nas linhas, nos lotes, nas faixas e nas unidades) e as quantidades continuam.

### Mudado (`stock.ts`)
- `StockMinimum` ganha `idealDoses` e `maxDoses` (`null` = não definido).
- `StockMinimumsUpdateRequest`: `idealDoses` e `maxDoses` opcionais (padrão `null`), com mínimo ≤ ideal ≤ máximo
  (erros em `minimums.N.idealDoses` e `minimums.N.maxDoses`).

## 0.49.0 — 2026-12-08 (M07c: agenda automática, encaixe e fila de atendimento)

Pedido do proprietário de 08/12/2026: a agenda funciona desde o primeiro acesso, sem cadastro. A decisão está no
ADR-0044. Migração `20261208100000_m07c_agenda_automatica` (colunas novas, situações novas e as guardas revistas; nada
é apagado).

### Acrescentado
- **Feriados (`holidays.ts`, novo):** `HOLIDAY_RULES` (nacionais, de Alagoas e de Maceió, com a lei de origem),
  `holidaysOf(ano, lugar)`, `holidayOn(data, lugar)`, `hasMunicipalHolidays`, `cityKey`, `easterOf`, `HolidaySchema` e
  `HOLIDAYS_REVIEWED_ON`. Funciona sem rede e vale para qualquer ano.
- **Horário padrão da rede:** `NETWORK_DEFAULT_SCHEDULE` (seg–sex 08–18, sábado 08–12, 30 min, 1 vaga), `SUNDAY`,
  `agendaDayOf(grade, data, exceção, lugar)` → `AgendaDayPlan` (os horários, o motivo do fechamento e o feriado).
- **Tipo de atendimento:** `APPOINTMENT_KINDS` (`scheduled`, `fit_in`, `walk_in`) e os rótulos. `Appointment` ganha
  `kind`, `slotted`, `authorizedBy`, `serviceStarted` e `left`.
- **Situações:** `in_service` e `left`; `APPOINTMENT_IN_QUEUE_STATUSES` e `APPOINTMENT_QUEUE_STATUS_LABELS`.
- **Agenda:** `GET /appointments/agenda` → `Agenda` (`AgendaUnit`, `AgendaDay`, `AgendaEntry`), até 42 dias
  (`AGENDA_MAX_DAYS`), horários só até 7 (`AGENDA_SLOT_DETAIL_MAX_DAYS`); `agendaSummaryOf` → `AgendaSummary` (os
  indicadores do dia); `AGENDA_REFRESH_SECONDS` (20).
- **Fila:** `GET /appointments/queue` → `AppointmentQueue` (`QueueEntry`, `QueueSummary`); `queueKeyOf` e `buildQueue`
  (puras: a API e os mocks usam as mesmas); `QUEUE_DEFAULT_SERVICE_MINUTES` (15).
- **Próximo horário:** `GET /appointments/next-available` → `AppointmentNextAvailable` (`SuggestedSlot`);
  `NEXT_AVAILABLE_SEARCH_DAYS` (60) e `NEXT_AVAILABLE_SAME_DAY` (4).
- **Encaixe:** `POST /appointments/fit-in` (`AppointmentFitInRequest`: `mode` `slot`, `extra` ou `walk_in`; o motivo no
  extraordinário) → `AppointmentDetail` (201).
- **Andamento da fila:** `POST /appointments/:id/start`, `/complete` e `/leave` (`AppointmentVersionRequest`).
- **Voltar ao padrão:** `POST /appointment-schedules/:unitId/reset` (`AppointmentVersionRequest`) → `UnitSchedule`.
- **Permissões:** `appointments.attend` (Recepção, Aplicador, Gerente) e `appointments.fit_in_extra` (Gerente).
- **Erros:** `appointment.unit_closed` (422), `appointment.no_free_slot_today` (409), `appointment.patient_conflict`
  (409).
- **Auditoria:** `appointment.service_started`, `appointment.completed`, `appointment.left`,
  `appointment.schedule_reset`.

### Mudado
- `UnitSchedule.configured: false` agora quer dizer "vale o padrão da rede" (os valores vêm preenchidos, versão 0).
- `AppointmentAvailability.holiday` (novo) e os motivos `sunday` e `holiday`; `not_configured` não sai mais.
- `dayCapacity` recebe o lugar da unidade (domingo e feriado não oferecem vaga).
- **O agendamento e a remarcação não passam mais da vaga** (`appointment.slot_full`); `overbookReason` deles é
  ignorado. O encaixe fora da grade é o extraordinário. A mesma pessoa não tem dois horários no mesmo instante.
- `APPOINTMENT_ACTIVE_STATUSES` e `APPOINTMENT_OCCUPYING_STATUSES` incluem `in_service` (e `left` ocupa).
- O rótulo de `outside_schedule` vira "Unidade fechada ou fora do horário: remarcar".
- A ocupação conta só quem ocupa horário (`slotted`).
- `instantOf` e `localDateTimeOf` reaproveitam um `Intl.DateTimeFormat` por fuso, com o mesmo resultado. A agenda
  calcula milhares de horários por leitura, e criar o formatador a cada chamada levava cerca de 1,6 s por leitura
  com a grade de 5 em 5 minutos.

## 0.48.0 — 2026-12-06 (o cadastro autoriza a comunicação)

O proprietário decidiu em 06/12/2026 que o paciente, ao se cadastrar, já autoriza a comunicação. A decisão está no
ADR-0043. Sem mudança de esquema nem de rota, e sem migração: muda a regra.

### Mudado (`consents.ts`, `crm.ts`)
- **Sem registro, autorizado:** a pessoa sem registro da finalidade está autorizada em todos os canais (antes, opt-in).
  `PatientConsents.current` passa a trazer `authorized: true` nesses casos.
- **O registro vazio é o pedido para não receber**, sempre respeitado. O "não quer mais receber" do CRM funciona também
  sem registro anterior (gravado em nome do próprio titular).
- **O registro com canais** ainda limita enquanto quem o fez vale; depois, volta a valer o cadastro.
  `giver_no_longer_valid` não é mais devolvido (fica no enum).
- **CRM:** a lista de oportunidades (`vaccine_history_offers`) não depende mais do termo publicado; as listas partem das
  pessoas ativas. O menor sem registro é contatado pelo responsável legal efetivo com contato (a mãe primeiro).

## 0.47.0 — 2026-12-06 (melhoria A2 da análise do eAgenda: agendar o esquema inteiro)

O proprietário aprovou a A2 em 06/12/2026 (pergunta E2, "A5 e A2"). A decisão está no ADR-0042. Sem migração.

### Acrescentado (`appointments.ts`)
- **A proposta do esquema:**
  - `GET /appointments/:id/series` (`appointments.manage`, leitura auditada) → `AppointmentSeriesPlan`
    (`appointmentId`, `unitId`, `timezone`, `evaluatedOn`, `horizon`, `unavailable`, `items`);
  - `AppointmentSeriesDose`: a dose de origem (`sourceItemId`), a vacina, a linha do cartão, a dose, a base
    (`schedule` ou `package`), `dueFrom`, o estado (`proposed`, `beyond_horizon`, `no_slot`), o horário proposto
    (`startsAt`, `date`, `time`, `available`) e quem paga (`entitlementId`, `package`);
  - `APPOINTMENT_SERIES_BASES`, `APPOINTMENT_SERIES_STATES`, `APPOINTMENT_SERIES_STATE_LABELS` e
    `APPOINTMENT_SERIES_MAX_DOSES` (4 por vacina).
- **A marcação em lote:**
  - `POST /appointments/:id/series` (`appointments.manage`, `Idempotency-Key`, 201) com
    `AppointmentSeriesCreateRequest` (`appointments`: de 1 a `APPOINTMENT_SERIES_MAX_APPOINTMENTS` (8)
    `AppointmentSeriesEntry` `{ startsAt, items, overbookReason? }`, sem horário nem dose repetidos) →
    `AppointmentSeriesCreated` (`items`: os agendamentos criados);
  - os erros apontam o agendamento do lote: `appointments.N.…`;
  - `seriesEntries(doses)`: o corpo a partir da proposta (junta as doses do mesmo horário, até 10, em ordem, deixa de
    fora as sem horário e leva o motivo do encaixe que a recepção escolheu numa das doses do horário).

### Acrescentado em outros arquivos
- **`vaccination-schedule.ts`:** `seriesNextDose({ birthDate, group, doses })`, a dose seguinte do esquema a partir da
  última dose da linha (tomada ou agendada), sem a repetição (`every`).
- **`audit.ts`:** a ação `appointment.series_plan_viewed`; o `appointment.created` do lote leva `seriesOf`.

## 0.46.0 — 2026-12-06 (melhoria A5 da análise do eAgenda: faltas e ocupação à vista)

O proprietário aprovou a A5 em 06/12/2026 (pergunta E2, "A5 e A2"). A decisão está no ADR-0041. Sem migração.

### Acrescentado (`appointments.ts`)
- **As faltas da pessoa:**
  - `GET /appointments/attendance?unitId&patientId` (`appointments.manage`, leitura auditada) →
    `AppointmentPatientAttendance` (`patientId`, `since`, `noShows`, `attended`, `lastNoShowOn`), em toda a rede, nos
    últimos 12 meses;
  - `AppointmentAttendanceSchema`, `AppointmentAttendanceQuerySchema`, `APPOINTMENT_ATTENDANCE_DAYS` (365),
    `attendanceSince(today)`;
  - `attendanceNote(attendance)`: "Faltou N vezes nos últimos 12 meses", ou `null` sem falta.
- **A ocupação da grade:**
  - `GET /appointments/occupancy?unitId&from&to` (`appointments.read`, até 31 dias) → `AppointmentOccupancy`, com os
    totais (`capacity`, `occupied`, `confirmed`), as taxas (`occupancyRate`, `confirmationRate`) e os `days`;
  - `APPOINTMENT_OCCUPYING_STATUSES` (todos menos cancelado e remarcado), `dayCapacity(schedule, date, exception)` e
    `ratePercent(part, whole)`.
- **A falta na lista de pendências:**
  - o motivo **`no_show`** ("Faltou: remarcar"), do dia seguinte à falta até `APPOINTMENT_NO_SHOW_FOLLOW_UP_DAYS` (7)
    dias depois;
  - `AppointmentFollowUpItem.attendance` (obrigatório) e `AppointmentFollowUpList.noShowFrom`.
- **O contato sobre a falta:**
  - `NO_SHOW_CONTACT_OUTCOMES`, `NO_SHOW_CONTACT_OUTCOME_LABELS` ("cancelled" = "Não quer remarcar") e
    `NO_SHOW_RESOLVING_OUTCOMES`;
  - `contactOutcomeLabel(outcome, status)`.

### Acrescentado em outros arquivos
- **`audit.ts`:** a ação `appointment.attendance_viewed`.
- **`reports.ts`:** o REL-05 (`appointments`) ganha `confirmed`, `confirmationRate`, `capacity`, `occupied` e
  `occupancyRate`.

### Mudou
- `POST /appointments/:id/contacts` aceita o horário que faltou, só com `NO_SHOW_CONTACT_OUTCOMES`. Ali "Cancelou" não
  muda o horário; "Confirmou" responde `appointment.invalid_transition`.

## 0.45.0 — 2026-12-05 (a carteira de vacinas do adulto, T-0070)

Pedido do proprietário, com o PDF do modelo impresso: "melhore a caderneta dos pacientes coloque exatamente esta". A
decisão está no ADR-0014 ("Atualização de 05/12/2026"). Só funções e tipos de TypeScript: a API e o OpenAPI não mudam.
A 0.44.0, logo abaixo, é a da confirmação por telefone (A1).

### Acrescentado (`vaccination-card-adult.ts`)
- **`VACCINATION_CARD_MODELS`** (`child`, `adult`), `VaccinationCardModel` e `VACCINATION_CARD_MODEL_LABELS`
  ("Infantil" e "Adulto"). **`defaultVaccinationCardModel(birthDate, today)`:** o adulto a partir de 18 anos
  (`ADULT_AGE`); o infantil abaixo disso e sem a data de nascimento.
- **`ADULT_VACCINATION_CARD_SIDES`:** a frente (dTpa/dT 2, Pneumo 3, Meningo B 2, Meningo ACWY 2, Outras 1, Outras 1) e
  o verso (Hepatite A 2, Hepatite B 3, Tríplice Viral 2, Varicela 2, Febre Amarela 1, Herpes Zóster 3, Dengue 3,
  Influenza (Gripe) 4, HPV 3), em colunas `AdultCardColumn` (`key`, `title`, `groups`, `ungrouped`, `slots`).
  - `ADULT_VACCINATION_CARD_ROWS` = 4.
  - `ADULT_CARD_OTHER_GROUPS`: as linhas sem coluna, que vão para as duas "Outras".
- **Os espaços:** `adultCardSlots(column)` e `adultCardSlot(key)` (`adult:<coluna>:<n>`), e
  `adultCardColumnAccepts(column, cardGroup)`.
- **`placeOnAdultVaccinationCard(entries)`:** o encaixe pela data, qualquer dose, no formato de
  `placeOnVaccinationCard` (`{ slots, others }`).
- **`adultCardSlotDose(slot)`:** a dose sugerida pelo espaço vazio.
- **`VaccinationCardTarget`:** o alvo do "Adicionar" nos dois modelos.
  - Vem de `vaccinationCardSlotTarget(slot)` no infantil, que dá o mesmo comportamento de hoje, e de
    `adultCardSlotTarget(slot)` no adulto.
  - `vaccinationCardTargetAccepts(target, cardGroup)` diz se a vacina pode ser escolhida para o alvo.

## 0.44.0 — 2026-12-05 (melhoria A1 da análise do eAgenda: confirmar por telefone com o WhatsApp desligado)

Achado da análise do eAgenda de 05/12/2026 (seção 5 do relatório, na branch `feature/claude-analise-eagenda`) e
aprovado pelo proprietário ("Sim, corrigir A1"). No ar, o canal de mensagens está `disabled` até a contratação do
WhatsApp: o job da agenda põe a confirmação da véspera na fila, a fila não roda, e a lista de pendências não mostrava
esses horários. Ninguém era lembrado de ligar.

### Acrescentado
- **`APPOINTMENT_FOLLOW_UP_REASONS`** ganha **`confirm_by_phone`** ("Confirmar por telefone"). Com o canal
  `disabled`, o horário `scheduled` de hoje ou de amanhã cuja confirmação não saiu (nenhuma, `queued` ou `sending`)
  entra com esse motivo, no lugar do `no_whatsapp`. Confirmado (pelo contato da recepção), sai da lista; com um
  contato sem confirmação ("não atendeu"), continua, com o `lastContact` à vista. Com o canal simulado ou o oficial,
  nada muda. Vale também no filtro `GET /appointments/follow-up?reason=confirm_by_phone`.

## 0.43.0 — 2026-12-05 (ADR-0040: a mãe já cadastrada como responsável legal do menor)

Pedido do proprietário: "nos cadastros a responsável legal do menor é a mae cadastrada no sistema". Escolha: "Ligar a
mãe já cadastrada (Recomendado)".

### Acrescentado
- **`GET /patients/mother-links/preview`** (`previewMotherLinks`; `admin.data.import` de rede e `patients.write` na
  unidade ativa) → `MotherLinkPreview`: só contagens, nenhum nome. Os menores ativos sem responsável legal efetivo
  (`minorsWithoutLegalGuardian`), os sem o nome da mãe (`withoutMotherName`) e um número por resultado (`linkable`,
  `motherNotFound`, `ambiguous`, `motherMissingBirthDate`, `notEligible`), mais `checkedAt`. Nada é gravado.
- **`POST /patients/mother-links`** (`applyMotherLinks`; mesmas permissões; `Idempotency-Key` obrigatório):
  `MotherLinkApplyRequest` (`{ expectedLinkable }`, o `linkable` da prévia vista, ao menos 1) → `MotherLinkResult`
  (`linked`, `skipped` e a prévia de depois). Liga como **mãe, responsável legal e financeira**, até
  `MOTHER_LINKS_PER_REQUEST` (1.000) por chamada.
- **`Patient.motherSuggestion`** (`MotherSuggestion | null`): para o menor ativo sem responsável legal e com o nome da
  mãe, o resultado da procura e, em `linkable` e `mother_missing_birth_date`, a mãe (`PatientRef`). Nulo quando a
  regra não se aplica.
- **`MOTHER_MATCH_OUTCOMES`** (`linkable`, `mother_not_found`, `ambiguous`, `mother_missing_birth_date`,
  `not_eligible`), `MotherMatchOutcomeSchema` e `MOTHER_MATCH_OUTCOME_LABELS`.
- **`MOTHER_AGE_GAP_YEARS`** = `{ min: 12, max: 60 }`: a mãe plausível nasceu de 12 a 60 anos antes do menor.
- **Problema `patient.mother_links_changed`** (409): "Os números mudaram desde a prévia. Confira a prévia nova antes
  de ligar." Nada foi ligado.
- **Auditoria `patient.mother_links_applied`** ("Mães cadastradas ligadas como responsáveis"), com
  `expectedLinkable`, `linked`, `skipped` e `remaining`. O `patient.guardian_linked` de cada vínculo ganha
  `source: 'mother_name'`.

### Alterado (ADR-0039, consulta do CEP)
- **`CEP_LOOKUP_SOURCES`** ganha `awesomeapi`. O proprietário avisou em 05/12 que o CEP não preenchia o endereço: a
  BrasilAPI respondia "não encontrado" para CEPs que existem, e o ViaCEP parece recusar chamadas de servidores na
  nuvem. Em produção, a BrasilAPI, o ViaCEP e a AwesomeAPI (gratuita, sem chave) são consultados juntos, e vale o
  primeiro que traz o endereço. Só os 8 dígitos do CEP saem do servidor, como antes.

## 0.42.0 — 2026-12-04 (ADR-0039: consulta do CEP no cadastro de endereço)

Pedido do proprietário: "inicie com o cep onde ao digitar aparece o endereco do cep". Provedor: "BrasilAPI agora".
Onde: "os dois" (paciente e unidade).

### Acrescentado
- **`POST /addresses/cep-lookup`** (`lookupCep`; `patients.write` ou `admin.units.manage`): `CepLookupRequest`
  (`{ cep }`, com ou sem hífen) → `CepAddress` (`postalCode`, `street`, `district`, `city`, `uf`, `source`). O que o
  provedor não tem vem nulo; o CEP geral de uma cidade traz só a cidade e a UF. Nada é gravado.
- **`CEP_LOOKUP_SOURCES`** (`brasilapi`, `viacep`, `simulated`) e `CepLookupSourceSchema`.
- **`CEP_LOOKUPS_PER_HOUR`** = 120: consultas novas ao provedor por pessoa, por hora (o CEP do cache não conta).
- **Três problemas:**
  - `address.cep_not_found` (422): "CEP não encontrado. Confira o número ou preencha o endereço à mão.";
  - `address.cep_lookup_unavailable` (503): "A consulta do CEP não respondeu agora. Preencha o endereço à mão.";
  - `address.cep_lookup_limit_reached` (429, com `retryAfterSeconds`): "Você atingiu o limite de consultas de CEP
    desta hora. Preencha o endereço à mão."

## 0.41.0 — 2026-12-04 (ADR-0037, etapa 2: a DANFE pela foto ou pelo PDF no recebimento de estoque)

Decisão 7 da ADR-0037, aprovada pelo proprietário em 03/12/2026: receber o estoque pela foto ou pelo PDF da DANFE
quando não há o XML da nota.

### Acrescentado
- **`POST /stock/receipts/read-document`** (`stock.receive` na unidade ativa ou na do `X-Unit-Id`). O corpo é o
  próprio arquivo: PDF, JPEG, PNG ou WEBP, até 5 MB (acima, 413). Devolve `StockReceiptDocumentDraft`:
  - `reading`: a fonte (`local` ou `ai`), o tipo do documento e os avisos;
  - `nfe`: o mesmo `NfeDraft` da leitura do XML;
  - `productSuggestions`: o produto ativo do catálogo sugerido para cada item (pelo GTIN, pelo registro na ANVISA ou
    pelo nome comercial, quando só um bate), ou nulo.

  Nada é recebido: o recebimento continua por `POST /stock/receipts`, conferido pela pessoa. O arquivo inválido é
  `document.file_invalid` (422).
- **`GET /stock/receipts/read-document/status`** (`stock.receive`): o mesmo `DocumentReadingStatus` da conta a
  pagar. O limite do mês é da rede e vale para as duas telas.
- **`NfeDraftSchema` e `NfeDraftItemSchema`**: o rascunho da nota, que era só tipo, agora é esquema (o mesmo formato).
  Os tipos `NfeDraft` e `NfeDraftItem` continuam iguais.
- **Cinco avisos novos** em `DOCUMENT_READING_WARNINGS`, com o rótulo em `DOCUMENT_READING_WARNING_LABELS`:
  - `not_an_invoice`: o documento não parece uma DANFE;
  - `nfe_key_missing`: a chave de acesso não foi lida (a pessoa digita);
  - `nfe_fields_from_key`: o número, a série ou o emitente lidos diferiam da chave, e vale o da chave;
  - `nfe_items_missing`: os itens não foram lidos;
  - `nfe_lots_incomplete`: faltou o lote ou a validade de algum item.

### Regras
- A chave vem de graça do texto do PDF, conferida pelos dígitos verificadores. A da IA só vale se também passar.
- Com a chave, o número, a série e o emitente vêm dela. A data de emissão fora do mês da chave volta vazia.
- O lote é normalizado como no recebimento. A validade só com o mês vira o último dia do mês; a fabricação só com o
  mês vira o primeiro.
- O destinatário não lido é o CNPJ da unidade que recebe.
- `nfe.warnings` traz os avisos de cada campo em português (o item, nunca o valor lido).
- O custo da IA fica em `document_ai_reads` com `screen: 'stock_receipt'`. A auditoria `document.read` guarda só se a
  chave foi lida e quantos itens e lotes, além dos campos de sempre.

## 0.40.0 — 2026-12-03 (ADR-0038: conferência do estoque físico e o frasco multidose aberto)

Pedido do proprietário: "o estoque físico não bater com o do sistema". Escolha: "As duas de uma vez". A parte 1 é a
conferência do dia e os avisos ao gerente; a parte 2 é o controle do frasco multidose aberto.

### Acrescentado
- **A conferência do dia** é um inventário com `scope: 'daily'` (`STOCK_INVENTORY_SCOPES`, com
  `STOCK_INVENTORY_SCOPE_LABELS`).
  - `POST /stock/inventories` aceita `scope`; sem ele, vale `full`, o inventário de sempre.
  - `GET /stock/inventories` filtra por `scope`.
  - O inventário traz `scope`, `day` (o dia da abertura, no fuso da unidade) e `dayLots`: os lotes que movimentaram
    na unidade no dia, mais os lotes com frasco aberto. A conferência do dia exige contar todos eles.
- **A situação `closed`** ("Conferido sem diferença"): a conferência do dia em que tudo bateu fecha sozinha ao ser
  enviada.
- **`dayApplications`** em cada contagem: as aplicações do lote na unidade no dia do inventário. Vem só junto com o
  esperado (para quem aprova e não contou); nulo para os outros.
- **Quatro avisos novos no estoque** (`STOCK_ALERT_KINDS`):
  - `inventory_awaiting_approval`;
  - `daily_check_pending`;
  - `inventory_overdue`;
  - `open_vial_expired`.

  E três entidades novas em `StockAlert.entityType`: `stock_inventory`, `stock_open_vial` e `unit`. O aviso da
  unidade tem um id por dia, para o "visto" da central de avisos valer só naquele dia.
- **Três rotinas novas** em `NOTIFICATION_ROUTINES`: `daily_stock_check`, `inventory_overdue` (com prazo de 1 a 180
  dias, 30 por padrão) e `open_vial_expired`. A rotina desligada também tira o aviso de `GET /stock/alerts`.
- **O frasco multidose aberto:**
  - `StockOpenVial`;
  - `STOCK_OPEN_VIAL_STATUSES` (`open`, `used_up`, `discarded`), com `STOCK_OPEN_VIAL_STATUS_LABELS`;
  - `STOCK_OPEN_VIAL_CLOSE_REASONS`;
  - `GET /stock/open-vials` (`stock.read`; `unitId` e `status`, com `open` por padrão; paginado).
- **`ApplicationLotOption.openVial`**: `{ remainingDoses, expiresAt }` do frasco aberto e não vencido, ou nulo. O lote
  com frasco aberto vem primeiro.
- **`StockLossCreateRequest.openVialId`** (nulo por padrão): o frasco que a perda fecha. Sem ele, a perda com o motivo
  `opened_vial_expired` fecha o frasco vencido mais antigo do lote.
- **Problema `stock.daily_check_incomplete`** (422): "Conte todos os lotes do dia antes de enviar a conferência." O
  `detail` diz quantos lotes faltam.
- **Auditoria `stock.inventory_closed`.**

### Alterado
- `stock.inventory_open` agora diz "Já há um inventário aberto ou aguardando aprovação nesta unidade."
- `POST /stock/inventories/:id/cancel`: a contagem já enviada só é cancelada por quem tem `stock.adjust` e não contou
  (`stock.self_approval`). O banco também recusa.

## 0.39.1 — 2026-12-03 (cartão de vacinas: clicar no espaço vazio e adicionar)

Pedido do proprietário: "Verifique se no cartão de vacina ao cadastrar a vacina aparece o campo só para clicar e
adicionar, caso não apareça crie essa opção". Hoje, a dose de outro local se registra só pelo formulário, escolhendo a
vacina numa lista; a grade do cartão não tinha ação.

### Acrescentado
- `vaccinationCardSlotDose(slot)` (`vaccination-card.ts`): a dose sugerida ao registrar pelo espaço vazio do cartão.
  - Nos espaços com dose definida, vale a dose do espaço.
  - BCG e campanha ficam com a dose única; dTpa-VIP dos 4 anos e dTpa do adulto, com o reforço; influenza, com a dose
    anual.
  - COVID-19, pneumo 23 e VSR seguem a ordem do espaço: 1ª, 2ª e 3ª.

  É só a sugestão: o encaixe continua com `placeOnVaccinationCard`, e a pessoa pode trocar a dose.

Sem rota nova: a tela usa o `POST /patients/:id/external-doses` de sempre (ADR-0014).

## 0.39.0 — 2026-12-03 (ADR-0037: leitura de documentos para digitar o mínimo, primeira etapa)

Pedido do proprietário: "INCLUA NOS MODULOS BOTOES ONDE O OPERADOR DIGITE O MINIMO POSSIVEL. EXEMPLO: CONTAS A PAGAR
ELE ENVIARA O PDF OU FOTO E O SISTEMA IRÁ CADSTRAR DE FORMA AUTOMATICA". Escolha do proprietário: "Grátis + IA boa".
Esta versão cobre Contas a pagar, Despesas fixas e o Cadastro de fornecedor; o recebimento de estoque pela DANFE e o
cartão de vacina são as etapas 2 e 3.

### Acrescentado
- Leitura grátis, no web e na API (`payment-codes.ts`):
  - `parsePaymentCode(texto, hojeIso)`: boleto (código de barras de 44 dígitos ou linha digitável de 47) e conta de
    consumo ou tributo (48), com os dígitos verificadores, o valor e o vencimento (o fator do ciclo novo de 2025);
  - `formatDigitableLine`, `readNfeAccessKey` (a chave de 44 dígitos: UF, mês, CNPJ do emitente, modelo, série,
    número) e `findDocumentCodes` (os códigos, as chaves e os CNPJs válidos de um texto).
- `POST /finance/titles/read-document` (`finance.write` na unidade; corpo binário `application/pdf`, `image/jpeg`,
  `image/png` ou `image/webp`, até `DOCUMENT_READING_MAX_BYTES`, 5 MB) → 200 `FinanceTitleDocumentDraft`: o rascunho
  da conta a pagar (fornecedor, número, descrição, vencimento, valor, código de pagamento, categoria sugerida,
  parcelas), com `reading` (`source` `local` ou `ai`, `kind`, `warnings`), `filled` e, quando o fornecedor tem uma
  despesa fixa ativa na unidade, `recurringMatch` (o modelo e o título do mês em aberto). Nada é gravado; a tela
  confirma pela rota de sempre (`POST /finance/titles` ou `PATCH /finance/titles/:id`).
  - Primeiro a leitura grátis (o texto do PDF). A IA (Claude Opus 5.5) só entra quando falta o valor, o vencimento ou
    o fornecedor, e o que ela traz é conferido: o código só vale com os dígitos certos, e o valor e o vencimento do
    código valem mais que os dela.
  - Avisos (`DOCUMENT_READING_WARNINGS`, com `DOCUMENT_READING_WARNING_LABELS`): `ai_disabled`, `ai_network_limit`,
    `ai_user_limit`, `ai_unavailable`, `ai_refused`, `code_invalid`, `amount_from_code`, `due_date_from_code`,
    `supplier_not_registered`, `several_installments`, `nothing_found`, `pdf_unreadable`. A IA fora do ar ou no limite
    não é erro: volta o que a leitura grátis achou.
  - Limites: `DOCUMENT_AI_READS_PER_USER_HOUR` (30) por pessoa e o limite mensal da rede.
- `GET /finance/titles/read-document/status` (`finance.write`) → `DocumentReadingStatus`: `aiEnabled`, `monthlyLimit`,
  `usedThisMonth` e `estimatedCostUsd` do mês (horário de Brasília).
- `FinanceTitle.paymentCode` (a linha digitável, só dígitos, ou nulo). `POST /finance/titles` aceita `paymentCode`
  (`PaymentCodeInputSchema`: com ou sem máscara, ou o código de barras; sai como a linha), só na conta a pagar e de uma
  parcela. `PATCH /finance/titles/:id` aceita `paymentCode` (nulo apaga), só na conta a pagar manual, do recebimento
  ou da carga, sem baixa e não cancelada.
- `SecuritySettings.documentAiReadsPerMonth` (0 a 10.000, padrão `DEFAULT_DOCUMENT_AI_READS_PER_MONTH`, 300; 0
  desliga a IA na rede), em `PATCH /settings/security`.
- `POST /suppliers/cnpj-lookup` (`suppliers.manage`, rede; `SupplierCnpjLookupRequest`: `cnpj`) → 200
  `SupplierCnpjLookup`: `existing` (o fornecedor já cadastrado na rede, sem consultar a Receita) ou `receita` (razão
  social, nome fantasia, situação, cidade, UF e a fonte, pela consulta do ADR-0022). Nada é gravado. Até
  `SUPPLIER_CNPJ_LOOKUPS_PER_HOUR` (60) consultas à Receita por pessoa por hora.
- Problemas: `document.file_invalid` (422, campo `file`) e `supplier.cnpj_lookup_limit_reached` (429,
  `retryAfterSeconds`). A busca de fornecedor também usa `legal_entity.receita_not_found` (422) e
  `legal_entity.receita_unavailable` (503).
- Auditoria: `document.read` (entidade `document`), com a tela, o tipo e o tamanho do arquivo, a fonte, o tipo do
  documento, os avisos, os campos preenchidos e, com IA, o modelo, os tokens e o custo. Nunca o conteúdo.
  `finance.title_created` e `finance.title_updated` dizem se o código de pagamento foi lançado ou apagado (sem o
  código).

### Privacidade e custo
- O documento não é guardado: é lido na requisição e descartado, e não aparece em log. Quando a IA é chamada, ele vai
  à Anthropic com a instrução fixa de que o documento é dado, não ordem. A leitura de contas não leva dado de paciente.
- O custo fica em `document_ai_reads` (tokens e custo estimado, sem o documento), na exportação e na eliminação da
  rede.
## 0.38.0 — 2026-12-03 (lista completa de pacientes, ADR-0036)

Pedido do proprietário depois da carga de 2.364 pacientes: a tela de Pacientes só tinha a busca. Revê a decisão 7 do
M02 ("Sem 'listar todos'") para quem tiver a permissão nova.

### Acrescentado
- Permissão `patients.list` ("Ver a lista completa de pacientes da rede"), módulo `patients`, não sensível e não só de
  rede. Por padrão, só o Administrador da rede a recebe (o seed a concede uma vez aos administradores das redes
  existentes). O Gerente e a Recepção ficam sem ela, por exclusão explícita na regra do papel.
- `GET /patients` (`listPatients`, `patients.list`) → `PatientPage` (`items: PatientListItem[]`, `total`, `page`,
  `pageSize`). Query `PatientListQuerySchema`: `page` (a partir de 1), `pageSize` (25, 50 ou 100; padrão 50),
  `registeredUnitId` (unidade do cadastro, qualquer uma da rede; a de outra rede é recusada como inexistente, no campo),
  `initial` (A–Z, inicial do nome exibido sem acento) e `status` (`active` padrão, `inactive` ou `all`). Ordem pelo nome
  exibido sem acento, depois o id. Cada página conta uma busca no limite de buscas (`patient.usage_limit_reached`).
- Constantes `PATIENT_LIST_PAGE_SIZES`, `PATIENT_LIST_DEFAULT_PAGE_SIZE` e `PATIENT_LIST_INITIALS`.
- Evento de auditoria `patient.listed` ("Lista de pacientes consultada"): página, tamanho, quantidade, total, situação
  e se houve filtro de unidade e de letra. Nunca nomes, a unidade ou a letra.

## 0.37.0 — 2026-12-02 (correções da aplicação: a dose de outra unidade, o menor com o Aplicador e a rede suspensa)

Três defeitos achados ao escrever os roteiros de homologação.

### Acrescentado
- `GET /dose-entitlements` aceita `entitlementId` (`DoseEntitlementListQuery`): só aquela dose, se ela vale na unidade
  pedida (vendida nela ou, vendida em outra, entre as que valem nesta para a pessoa da dose: M09 Q1 e M10-2); senão, a
  página vazia. Mesma permissão de antes (`sales.read` ou `applications.write` na unidade). A fila da sala de vacina
  abre a dose do link da agenda (`/aplicacoes?entitlementId=`) com uma chamada, sem a pessoa na URL. Antes, a fila
  procurava a dose nas páginas da unidade sem a pessoa, e a dose vendida em outra unidade não aparecia ("Esta dose não
  está mais em aberto nesta unidade.").
- `ApplicationOptions.patient.guardians` (`ApplicationGuardianOption`: `id` da pessoa e `displayName`): os responsáveis
  ativos do menor (vínculo ativo e pessoa ativa), vazio para adulto. A API sempre envia; opcional no esquema só para os
  dados fictícios do web. A tela de aplicação deixa de ler a ficha do paciente (`patients.read`), que o Aplicador não
  tem de propósito (LGPD, mínimo necessário).

### Alterado (comportamento da API, sem mudança de esquema)
- `POST /applications`: o `guardianId` é conferido contra os mesmos responsáveis ativos (o vínculo ativo e, agora,
  também a pessoa ativa). Para o menor, fora da lista, `application.guardian_required`, como antes; para o adulto, um
  `guardianId` fora da lista passa a ser `validation_failed` no campo (antes era gravado sem conferência).

### Web
- `auth.tenant_suspended` passa a ser fim de sessão, como `auth.session_expired`: no servidor (GET /me) e no
  navegador, o web leva a `/login?suspensa=1` (só o valor fixo `1`) e o login mostra a mensagem do catálogo. Antes, a
  tela aberta caía em "Não foi possível carregar esta página".

## 0.36.0 — 2026-12-02 (ADR-0035: redefinição de senha por e-mail)

Pedido do proprietário: "atualize onde se eu esquecer a senha a senha pode ser redefinida por e-mail".

### Acrescentado
- `POST /auth/password/forgot` (público, `ForgotPasswordRequest`: `email`) → 202 `PasswordResetRequested`, sempre com a
  mesma mensagem (`PASSWORD_RESET_REQUESTED_MESSAGE`) e no mesmo tempo, exista ou não a conta. Cada conta ativa com o
  e-mail (uma por rede) recebe um link `<origem>/redefinir-senha#token=<token>` (o token no fragmento), válido por
  `PASSWORD_RESET_TOKEN_MINUTES` (30) e uma vez; o pedido novo invalida os anteriores; no máximo
  `PASSWORD_RESET_MAX_PER_HOUR` (3) e-mails por conta por hora (acima, o mesmo 202 sem e-mail).
- `POST /auth/password/reset` (público, `ResetPasswordRequest`: `token`, `newPassword`) → 204. Derruba as sessões e os
  dispositivos confiáveis da conta, libera os bloqueios de login e mantém o MFA. Não abre sessão.
- `PASSWORD_RESET_PATH` (`/redefinir-senha`), `PasswordResetTokenSchema` (só o tamanho: um token estranho é um link
  inválido como os outros).
- `PublicBrand.passwordResetByEmail` (opcional no esquema; a API sempre envia): a redefinição por e-mail está ligada no
  servidor. Desligada, o "Esqueci a senha" continua com `PASSWORD_HELP_MESSAGE`.
- Problemas:
  - `auth.password_reset_invalid` (400): link desconhecido, vencido, usado, substituído ou de conta desativada;
  - `auth.password_reset_unavailable` (503): o envio de e-mail está desligado no servidor.
- Auditoria: `auth.password_reset_requested` e `auth.password_reset_completed` (entidade `user`), sem o token, sem a
  senha e sem o e-mail.

## 0.35.0 — 2026-12-02 (as permissões de cada unidade na sessão)

Pendência das revisões da T-0053 e da T-0058, seguida a pedido do proprietário ("SIGA").

### Acrescentado
- `SessionUnit.permissions` (opcional no esquema; a API sempre envia): as permissões efetivas de cada unidade, com a
  mesma regra de `permissions` para a unidade ativa (os vínculos da unidade sem as `networkOnly`, mais os de rede).
  Os seletores do painel gerencial e do link do calendário podem oferecer as unidades em que a pessoa tem a
  permissão, sem trocar a unidade ativa. É UX: a API continua conferindo cada unidade (`requireUnit`, `unitsWith`).

## 0.34.0 — 2026-12-01 (ADR-0033: importação de planilhas pela tela; número provisório)

Pedido do proprietário: "crie o botão de enviar as planilhas e cadastrar de forma automática".

### Acrescentado
- `data-imports.ts`, com as rotas de rede (`admin.data.import`), sem nenhum dado pessoal nas respostas:
  - `POST /imports/{kind}` (`patients` ou `suppliers`): o corpo é o próprio arquivo (`text/csv` ou o tipo do XLSX), até 5 MB (acima, 413), e o nome vai no cabeçalho opcional `X-File-Name`, em percent-encoding. O formato e o cabeçalho são conferidos na hora. A resposta é 202 → `DataImport` em `checking`;
  - `GET /imports` → `DataImportList`, as da rede na memória da API, da mais nova;
  - `GET /imports/{id}` → `DataImport`:
    - o tipo, a situação (`checking`, `ready`, `running`, `done`, `failed`, `expired` ou `canceled`), o formato, o nome do arquivo, as linhas e a unidade dos pacientes;
    - o progresso, quem enviou e quando, o prazo (`expiresAt`), quem confirmou e o fim;
    - a prévia e o resultado (`DataImportCounts`: `PatientImportCounts` ou `SupplierImportCounts`);
    - as linhas com problema (`issues`, só a linha e os códigos, até 500, e `issuesTotal`);
    - o tipo do erro (`failureType`);
    - `can.confirm` e `can.cancel`;
  - `POST /imports/{id}/confirm` (`Idempotency-Key`): cadastra, só quem enviou e só com a prévia pronta;
  - `POST /imports/{id}/cancel`: descarta, de `checking` ou de `ready`.
- Os limites e os rótulos:
  - `DATA_IMPORT_MAX_BYTES`, `DATA_IMPORT_MAX_UNCOMPRESSED_BYTES`, `DATA_IMPORT_MAX_ZIP_ENTRIES`, `DATA_IMPORT_MAX_ROWS`, `DATA_IMPORT_MAX_COLUMNS`, `DATA_IMPORT_READY_MINUTES`, `DATA_IMPORT_SUMMARY_HOURS` e `DATA_IMPORT_MAX_ISSUES`;
  - `dataImportFileType()`, o tipo pela extensão;
  - os códigos dos motivos: `PATIENT_IMPORT_EXCLUSIONS`, `PATIENT_IMPORT_REVIEW_REASONS` e `PATIENT_IMPORT_FIELD_WARNINGS` (antes só na API, `legacy-import/rows.ts`), `SUPPLIER_IMPORT_INVALID_REASONS` e `SUPPLIER_IMPORT_FIELD_WARNINGS`;
  - `DATA_IMPORT_REASON_LABELS` e `dataImportReasonLabel()` (`erro:<problema>` usa o catálogo de problemas).
- Permissão `admin.data.import` (módulo `admin`, sensível: MFA, só de rede). Pela regra dos papéis, só o Administrador da rede a recebe; as redes existentes a recebem pelo seed (código novo).
- Problemas:
  - `data_import.file_invalid`, `data_import.header_invalid`, `data_import.no_rows`, `data_import.too_many_rows` e `data_import.unit_required` (422);
  - `data_import.real_data_not_ready` (409): pacientes só com o servidor preparado para dados reais;
  - `data_import.already_open`, `data_import.not_ready` e `data_import.not_cancelable` (409);
  - `data_import.not_owner` (403).
- Auditoria: `data_import.started`, `data_import.completed`, `data_import.failed` e `data_import.canceled`, com a entidade `data_import`, só com o tipo e os totais.

## 0.33.0 — 2026-12-01 (M10c, ADR-0030: operações entre CNPJs da mesma rede; número provisório)

Decisões M10-4 a M10-7 do proprietário. As perguntas Q1 a Q4 do ADR seguem a recomendação até a resposta.

### Acrescentado
- `finance-intercompany.ts`, com todas as rotas de rede e sem pessoa:
  - `GET /finance/intercompany/settings` (`finance.read` ou `admin.settings.manage`) → `IntercompanySettings`: a chave da rede (`crossEntityEnabled`, desligada por padrão), a taxa por dose (`feePerDose`, começa em zero), a versão (0 sem gravação) e quem mudou;
  - `PATCH /finance/intercompany/settings` (`IntercompanySettingsUpdate`, com `version`): a chave pede `admin.settings.manage` e a taxa `finance.settings.manage`. A taxa vai até R$ 1.000,00 e vale para as doses aplicadas depois;
  - `GET /finance/intercompany/entries` (`IntercompanyEntryListQuery`: `competence`, `legalEntityId`, `kind`, `open`, `closingId`) → `IntercompanyEntryPage`, o extrato: o tipo (`dose` ou `transfer`), o estorno, o mês, o credor e o devedor (CNPJ e unidade), o lote, as doses, o custo por dose, a taxa, o valor com sinal, o número da transferência e o fechamento valendo;
  - `GET /finance/intercompany/balances?competence=AAAA-MM` → `IntercompanyBalance`, a prévia: o saldo líquido de cada par de CNPJs em aberto até o mês, se o mês terminou e se dá para fechar;
  - `GET /finance/intercompany/closings` e `GET /finance/intercompany/closings/:id` → `IntercompanyClosing`, com os pares, as unidades e os dois títulos do M06;
  - `POST /finance/intercompany/closings` (`finance.intercompany.close`, `Idempotency-Key`; `IntercompanyClosingCreate`: `competence`, `dueOn`, `note`);
  - `POST /finance/intercompany/closings/:id/reverse` (`finance.approve`, outra pessoa, `Idempotency-Key`; `IntercompanyClosingReverse`: `version`, `reason`).
- Utilitários: `CompetenceSchema`, `intercompanyAmountCents()` (a conta do banco: `round(doses × custo, 2) + doses × taxa`), `competenceOf()` e `firstDayAfter()`.
- Permissão `finance.intercompany.close` (módulo `finance`, sensível, só de rede). Pela regra do papel, vai ao Administrador e ao Financeiro de rede.
- M06:
  - a origem de título `intercompany` e a contraparte `legal_entity` (o outro CNPJ da rede, com o id dele em `counterparty.id`);
  - as categorias do sistema `intercompany_income` ("Acerto entre CNPJs (a receber)") e `intercompany_expense` ("Acerto entre CNPJs (a pagar)"). A de receita entra em `SALE_INCOME_CATEGORY_KEYS`: a receita extra do caixa e a receita recebida não a aceitam;
  - o título a pagar do acerto pede a aprovação de outra pessoa (`approvalRequired`) e não se edita nem se cancela pelo M06.
- Auditoria: `intercompany.settings_changed`, `intercompany.closed` e `intercompany.closing_reversed`, com a entidade `intercompany_closing`.
- Problemas:
  - `stock.transfer_nfe_issuer_mismatch` (422): a chave não é do CNPJ da origem;
  - `stock.transfer_nfe_duplicate` (409): a mesma nota em duas transferências;
  - `stock.transfer_other_entity` (409): a transferência entre CNPJs com a chave da rede desligada, no pedido e no envio;
  - `intercompany.month_open`, `intercompany.already_closed`, `intercompany.nothing_to_close`, `intercompany.closing_state`, `intercompany.closing_settled` e `intercompany.no_unit` (409), e `intercompany.self_reversal` (403).

### Mudou
- `dose.other_entity` só sai com a chave da rede desligada. Ligada, a dose avulsa vale em qualquer unidade da rede, e a de pacote nas unidades que a versão autoriza.
- A transferência entre CNPJs passa a exigir a chave da rede ligada, a nota emitida pela origem e uma nota diferente por transferência.

## 0.32.0 — 2026-12-01 (M13, item 7: exportação contábil mensal por CNPJ — C-35, ADR-0032, decisão F6)

Número provisório: o `develop` está na 0.29.0 e as branches abertas usam a 0.30.x e a 0.31.0. Na junção, a versão segue a próxima livre.

### Acrescentado
- Permissão `fiscal.export` (módulo `fiscal`, sensível e só de rede). Pela regra dos papéis, vai ao Administrador e ao Financeiro; as redes existentes a recebem pelo seed (código novo). O Gerente e o Auditor ficam sem ela.
- `fiscal-export.ts`:
  - `GET /fiscal/accounting-export?legalEntityId&month` (`FiscalAccountingExportQuery`, mês `AAAA-MM` de 2020-01 até o corrente, com CSRF na leitura) → `application/zip` (`attachment`, `no-store`), com o nome `fiscalExportFileName(cnpj, month)`;
  - `GET /fiscal/accounting-export/options` → `FiscalExportOptions`: os CNPJs da rede com o mês mais recente aceito e o sugerido (o anterior), o primeiro mês e o limite por hora;
  - `FISCAL_EXPORT_CONTENTS` (os arquivos do pacote, para a tela), `FISCAL_EXPORTS_PER_HOUR` (10), `FISCAL_EXPORT_MAX_DOCUMENTS` (20.000), `previousFiscalMonth` e `fiscalMonthRange`.
- O pacote: `LEIA-ME.txt`, `notas-fiscais.csv`, `recebimentos.csv`, `contas-a-pagar.csv`, `livro-razao.csv`, `saldos-das-contas.csv` e `xml/autorizadas|canceladas/NFSe-<número>_<chave>.xml`. As colunas estão no ADR-0032 §5.
  - CSV com BOM UTF-8, `;`, CRLF, uma linha de cabeçalho, datas `AAAA-MM-DD`, vírgula decimal, CPF e CNPJ com máscara e proteção contra fórmula.
- Problemas `fiscal.export_limit_reached` (429, `retryAfterSeconds`) e `fiscal.export_too_large` (422).
- Ação de auditoria `fiscal.accounting_exported` (entidade `legal_entity`): o mês, as linhas de cada arquivo, os XML incluídos, as notas sem XML, o tamanho e o SHA-256 do ZIP. Nunca o conteúdo.

### Banco
- O domínio do contador de uso (`usage_counters.bucket`) ganha `fiscal_export`. Nenhuma tabela nova.

## 0.31.0 — 2026-11-30 (M07: calendário no sistema e link de assinatura .ics; número provisório)

Decisões CE1 a CE5 (`.ai/architecture/M07-calendario-externo.md`), aceitas pelo proprietário em 30/11/2026: "Aceito todas".

### Adicionado
- `calendar.ts`, com quatro partes:
  - **Contagem por dia:** `AppointmentCalendarQuery` e `AppointmentCalendar`, para `GET /appointments/calendar`. Até 42 dias, só contagens, sem nomes.
  - **Link de assinatura:** `CalendarFeedCreateRequest`, `CalendarFeed`, `CalendarFeedCreated` (o endereço aparece uma vez) e `CalendarFeedList`, com as constantes de validade (90 dias), de janela (de 7 dias atrás a 60 dias à frente) e do token.
  - **Gerador iCalendar à mão:** `buildIcs`, `icsText`, `icsDate` e `icsFold` (RFC 5545), sem dependência nova.
  - **Título do evento:** `calendarEventSummary`, que dá "Agendamento · <unidade>", sem nome (CE2).

## 0.30.4 — 2026-12-01 (M15e: limites por rede — ADR-0031; número provisório)

### Acrescentado
- `GET /settings/limits` (`admin.users.manage`, `admin.units.manage` ou `admin.settings.manage`) → `TenantLimits`. Para as unidades ativas e os usuários ativos, traz:
  - o uso (`active`) e o limite (`max`, nulo sem limite);
  - quanto falta (`remaining`, 0 = criar e reativar bloqueados);
  - o aviso `near`, a partir de 80% (`TENANT_LIMIT_NEAR_RATIO`).
- Problemas `tenant.unit_limit_reached` e `tenant.user_limit_reached` (409, com o uso no `detail`), em `POST /units`, `POST /units/:id/reactivate`, `POST /users` e `POST /users/:id/reactivate`.
- Os limites são gravados só pela plataforma (`platform tenant-limits`). Desativar e baixar o limite nunca tiram o acesso de ninguém.

## 0.30.3 — 2026-12-01 (M15d: marca por rede — ADR-0029; número provisório)

### Acrescentado
- `SessionContext.brand` (`Brand`: o nome de exibição ou o da rede, e o `logoUrl` versionado ou nulo) e `SessionContext.demonstration` (mostrar "Ambiente de demonstração"). A API sempre envia os dois; no esquema são opcionais só por compatibilidade com os dados fictícios dos testes do web.
- `GET /brand/logo` (qualquer sessão completa): o logotipo da rede da sessão, com cache privado de longo prazo (a URL muda com a versão) e ETag.
- `GET /public/brand?host=` (sem sessão) → `PublicBrand`, a marca do endereço para a tela de login.
  - `tenant` é nulo num endereço sem rede, e então vale a marca do produto.
  - `demonstration` vem junto.
  - A resposta nunca traz a rede.
  - O endereço é normalizado (minúsculas, sem porta); IP e curinga dão `validation_failed`.
- `GET /public/brand/logo?host=` (sem sessão): o logotipo do endereço, com cache público de 1 dia.
- `GET /settings/brand` e `PATCH /settings/brand` (`admin.settings.manage`, só de rede) → `BrandSettings`:
  - o nome da rede e o nome de exibição (`UpdateBrandSettingsRequest`: de 2 a 60 caracteres, ou nulo);
  - o logotipo (tipo, tamanho, dimensões, SHA-256 e URL);
  - os endereços, cadastrados pela plataforma, só para leitura.
- `PUT /settings/brand/logo`: o corpo é a própria imagem, PNG, JPEG ou WebP, até 200 KB, com lados de 16 a 4096 px.
  - O `Content-Type` precisa bater com os bytes; SVG não é aceito.
  - Fora disso, `brand.logo_invalid` (422). Acima de 256 KB, `validation_failed` (413).
- `DELETE /settings/brand/logo?sha256=` (`RemoveBrandLogoQuery`): tira o logotipo só se o SHA-256 for o do atual, como um If-Match; outro dá `resource.not_found`.
- Auditoria: `settings.brand_updated`, `settings.brand_logo_updated` e `settings.brand_logo_removed`.
- Constantes `BRAND_LOGO_MAX_BYTES`, `BRAND_LOGO_MIN_SIDE`, `BRAND_LOGO_MAX_SIDE` e `BRAND_LOGO_TYPES`, e a função `normalizeHostname`.

## 0.30.2 — 2026-12-01 (M15b: o mesmo e-mail em várias redes — ADR-0028, revê o ADR-0008; número provisório)

### Mudou
- O e-mail do usuário é único **por rede**. `identity.email_duplicate` (409) vale só dentro da rede, com a mensagem "Já existe um usuário com este e-mail nesta rede." O e-mail de outra rede é aceito como qualquer outro, sem revelar nada dela.
- `POST /auth/login` devolve `LoginResponse`, o `AuthStatusResponse` de sempre mais o passo `tenant_selection_required`.
  - Esse passo vem quando a senha confere em mais de uma rede com o mesmo e-mail.
  - `tenants` traz o id e o nome de **só** essas redes (2 a 5), em ordem de nome.
  - Nenhuma sessão é aberta nesse passo; a API grava o cookie `HttpOnly` da escolha, de 2 minutos.
  - A falha continua sempre `auth.invalid_credentials`, igual para nenhuma, uma ou várias contas.

### Acrescentado
- `POST /auth/login/tenant` (`SelectLoginTenantRequest`: `{ tenantId }`) → `AuthStatusResponse`.
  - Só com o cookie da escolha e só para uma rede da lista; fora disso, `auth.login_choice_expired` (401).
  - Daí em diante segue o login de sempre daquela conta: `auth.account_disabled`, `auth.tenant_suspended`, `auth.temporary_password_expired`, MFA e dispositivo confiável dela.
- Esquemas `LoginStatus`, `LoginTenantOption`, `LoginResponse` e `SelectLoginTenantRequest`; problema `auth.login_choice_expired`.

## 0.30.1 — 2026-12-01 (M15a e M15c: exportação completa da rede — ADR-0027; número provisório)

### Acrescentado
- Permissão `admin.data.export` (módulo `admin`, só de rede, sensível: MFA). Pela regra dos papéis, só o Administrador da rede a recebe.
- `GET /tenant-exports` → `TenantExportList`: as 20 últimas exportações da rede, da mais nova. Cada `TenantExport` traz:
  - a situação (`requested`, `ready`, `delivered`, `expired` ou `canceled`) e quem pediu;
  - o prazo do passo atual (`expiresAt`): 30 dias para a plataforma gerar e, depois de pronta, 72 horas para baixar;
  - o arquivo, só enquanto pronta (`file`: nome, tamanho, SHA-256, tabelas e linhas);
  - os downloads (até 5) e quem confirmou ou cancelou.
- `POST /tenant-exports` (`{ confirm: true }`) → `TenantExport` (201). Uma aberta por rede; a segunda recebe `tenant_export.already_open` (409).
- `POST /tenant-exports/:id/cancel` e `POST /tenant-exports/:id/confirm` → `TenantExport`. Os dois apagam o arquivo do servidor. A confirmação só vale depois de baixar (`tenant_export.not_downloaded`).
- `GET /tenant-exports/:id/file` → o ZIP cifrado (`application/zip`, `attachment`, `no-store`, `X-Content-SHA256`).
  - Exige o CSRF também na leitura, como o CSV dos relatórios.
  - É auditado. A partir do sexto download, a resposta é `tenant_export.download_limit_reached` (429).
- A senha do ZIP não passa pela API: a plataforma a entrega por telefone ou pessoalmente.
- Problemas `tenant_export.already_open`, `tenant_export.not_ready`, `tenant_export.not_open`, `tenant_export.not_downloaded` e `tenant_export.download_limit_reached`.
- Auditoria: as ações `tenant_export.requested`, `tenant_export.generated` (pela plataforma, sem pessoa), `tenant_export.downloaded`, `tenant_export.delivered` e `tenant_export.canceled`, e a entidade `tenant_export`.
- Constantes `TENANT_EXPORT_REQUEST_DAYS`, `TENANT_EXPORT_DOWNLOAD_HOURS`, `TENANT_EXPORT_MAX_DOWNLOADS` e `TENANT_EXPORT_STATUS_LABELS`.

## 0.30.0 — 2026-11-29 (M15a e M15c: comandos da plataforma — ADR-0026)

### Acrescentado
- Problema `auth.tenant_suspended` (403): a rede suspensa pela plataforma.
  - No login, só depois de a senha conferir (a senha errada recebe o `auth.invalid_credentials` de sempre).
  - Em qualquer rota com sessão: a sessão aberta é encerrada e a resposta é essa, inclusive para quem volta com a sessão já encerrada pelo comando.
  - Documentado nas rotas de sessão completa (`ADMIN_READ_PROBLEMS`) e em `/me`.
- Nenhuma rota nova: os comandos da plataforma (criar, suspender, reativar e listar as redes) rodam só no servidor (`pnpm --filter @sl/api platform`), com o papel de migração.

## 0.29.0 — 2026-11-29 (M06, frente 3: o painel gerencial — C-24, decisões 38 a 40)

### Acrescentado
- Permissão `dashboard.management.read` (módulo `dashboard`, sensível). Pela regra dos papéis, vai ao Administrador, ao Financeiro de rede e ao Gerente (as unidades do vínculo). O Auditor fica de fora (decisão 39), e a Recepção, o Caixa e o Aplicador não a recebem, por ser sensível.
- `GET /dashboard/management` (`DashboardManagementQuery`: `unitId?`, `from`, `to` até 400 dias, `groupBy` dia, semana ou mês, `compare` período anterior ou ano anterior) → `DashboardManagement`. Traz:
  - os 10 indicadores (`DASHBOARD_INDICATORS`) com o atual, o comparado e a variação;
  - as séries (receita, custo, despesas, resultado, doses vendidas e aplicadas);
  - o a receber vencido por faixa e o saldo das vendas a pessoas há mais de 30 dias;
  - o estoque de hoje: vacinas abaixo do mínimo e lotes vencendo em 30 e 60 dias, em doses e a custo.
  - Sem `unitId`, todas as unidades em que a pessoa tem a permissão: a rede, para quem a tem de rede; para o Gerente, o consolidado das unidades do vínculo (como no fluxo de caixa). A unidade sem a permissão dá `validation_failed` em `unitId`.
- `GET /dashboard/management/breakdown` (`indicator` e `dimension` pelas combinações de `DASHBOARD_BREAKDOWNS`) → `DashboardBreakdown`, com as linhas do maior para o menor e o total. Combinação fora da lista: `validation_failed` em `dimension`.
- Nenhuma resposta traz pessoa.

### Definições (competência, decisão 38)
- **Receita líquida:** o valor vigente das vendas confirmadas no período (a cancelada sai; a cancelada em parte entra pelo que restou), mais as receitas extras do caixa não estornadas e as receitas lançadas no Financeiro.
- **Custo das vacinas:** as doses aplicadas e não estornadas, pelo custo médio por dose do lote (ponderado pelos recebimentos), mais as perdas lançadas no razão, a custo. Lote sem custo entra a zero e vem marcado (`zeroCost`) no detalhamento.
- **Despesas:** as do caixa não estornadas, os títulos a pagar do Financeiro (manuais, fixos e já pagos, pela emissão, fora os cancelados) e as taxas de cartão. As notas de vacina não entram.
- **Resultado:** receita − custo − despesas. **Margem:** resultado ÷ receita. **Ticket médio:** a receita das vendas a pessoas ÷ o número delas.
- **Fora desta versão:** caixa por unidade e cartões (previsto × recebido). Eles já têm telas próprias (extrato e conferência).

## 0.28.1 — 2026-11-29 (M14b: sugestão de compra)

Decisão M14-2 do proprietário.

### Acrescentado
- `purchase-suggestions.ts`: `GET /purchase-suggestions?unitId&coverageDays` (`purchases.write`). Por vacina, traz:
  - o consumo de 90 dias e a necessidade na cobertura;
  - as agendadas, as vendidas sem agendamento e o mínimo;
  - o disponível, os pedidos em aberto e as transferências a chegar;
  - a sugestão em doses e em embalagens de cada apresentação ativa.
- O rascunho do pedido usa a rota de pedidos que já existe (`POST /purchase-orders`), com as alçadas de sempre.

## 0.28.0 — 2026-11-29 (M14a e M14c, ADR-0025: central de avisos e rotinas prontas)

### Acrescentado
- `notifications.ts`:
  - `Notification`, por fonte (`stock`, `finance`, `sales`), com o tipo do alerta do módulo, a chave `módulo:tipo:entidade`, a mensagem pronta, a entidade e o "visto";
  - `NotificationList`, com a contagem dos não vistos;
  - o catálogo das rotinas prontas (`NOTIFICATION_ROUTINE_CATALOG`) e os esquemas da configuração.
- Rotas:
  - `GET /notifications?unitId`, com a sessão completa (cada módulo entra só com a leitura dele na unidade);
  - `POST /notifications/seen`, com `Idempotency-Key`;
  - `GET` e `PUT /notification-settings`, com `admin.settings.manage`.
- Ação de auditoria `notifications.settings_updated`.

## 0.27.1 — 2026-11-29 (M13, ADR-0020 §5: o XML da NFS-e cifrado e o DANFSe sob demanda)

Pedido do proprietário de 27/11/2026, retomado em 29/11 ("Continue").

### Acrescentado
- `GET /fiscal/documents/:id/xml` (`fiscal.read` na unidade, CSRF na leitura): o XML autorizado da NFS-e (`application/xml`, `attachment`, `no-store`). Vem do banco, decifrado; se ainda não foi guardado, é consultado na Sefin e guardado cifrado na hora.
- `GET /fiscal/documents/:id/danfse` (a mesma permissão): o PDF do DANFSe, pedido ao ADN na hora e não guardado.
- Problema `fiscal.document_without_xml` (409): a nota não é do emissor nacional, não foi autorizada, ou a Sefin ou o ADN não a têm (o `detail` diz qual).
- Ações de auditoria `fiscal.document_xml_downloaded` (com `source`: `stored` ou `sefin`) e `fiscal.document_danfse_downloaded`, sem o conteúdo.

### Banco e segurança
- `fiscal_documents.nfse_xml_sealed` e `nfse_xml_stored_at`: o XML compactado e cifrado (AES-256-GCM, subchave HKDF `sl:fiscal-doc:v1` da `DATA_ENCRYPTION_KEY`, dados associados presos à rede, ao CNPJ e à nota). Gravado uma vez, na autorização ou no primeiro download; a guarda não deixa trocar nem apagar.
- Variáveis `NFSE_ADN_URL_HOMOLOGATION` e `NFSE_ADN_URL_PRODUCTION`.

## 0.27.0 — 2026-11-29 (M10a, ADR-0024: transferência de estoque entre unidades)

Decisões M10-1, M10-4 e M10-6 do proprietário (`.ai/architecture/M10-multiunidade.md`).

### Acrescentado
- `stock-transfers.ts`:
  - `StockTransfer`, as linhas por lote (`dosesSent` nulo na conferência cega) e os itens do pedido;
  - pedidos de criação, envio, recusa, cancelamento, recebimento com a contagem e resolução da diferença;
  - constantes da faixa da caixa térmica (2 °C a 8 °C) e do vencimento mínimo para transferir (2 dias).
- Rotas:
  - `GET /stock/transfers/units` (`StockTransferUnitOptionList`: as unidades ativas da rede, com o CNPJ, para escolher origem e destino);
  - `GET /stock/transfers` e `GET /stock/transfers/:id`;
  - `POST /stock/transfers/requests`, `POST /stock/transfers` (envio direto);
  - `POST /stock/transfers/:id/dispatch`, `/reject`, `/cancel`, `/receive` e `/resolve`.
- Permissões, pela regra do papel:
  - `stock.transfer` (Gerente e Aplicador);
  - `stock.transfer.request` (Gerente);
  - `stock.transfer.resolve` (Gerente, sensível).
- Problemas `stock.transfer_same_unit`, `stock.transfer_state`, `stock.transfer_temperature`, `stock.transfer_nfe_required`, `stock.transfer_lot_short_expiry`, `stock.transfer_counts_incomplete`, `stock.transfer_count_above_sent`, `stock.transfer_self` e `stock.transfer_resolution_invalid`.
- M10b (decisões M10-2 e M10-3):
  - `GET /sales/other-units` (`SaleOtherUnitQuery`, `SaleOtherUnitList`): o caixa acha a venda de outra unidade do mesmo CNPJ;
  - `POST /sales/:id/payments` aceita a unidade do caixa do mesmo CNPJ;
  - problema `dose.other_entity` (409) na agenda e na aplicação;
  - ação de auditoria `sale.viewed_from_other_unit`.
- O texto de `sale.unit_mismatch` mudou: a operação é na unidade da venda, mas o pagamento também pode ser recebido no caixa de outra unidade do mesmo CNPJ.
- Alertas do estoque `transfer_to_receive` e `transfer_discrepancy`, com a entidade `stock_transfer` (o link da visão geral veio na T-0047).

## 0.26.1 — 2026-11-29 (envio ao DataSUS/RNDS, F3: o painel dos envios)

A Portaria GM/MS 5.663/2024 pede o envio em até 24 horas. O painel mostra os envios da unidade, o que passou do prazo e reprocessa os erros em lote. As telas virão do Codex.

### Acrescentado
- `GET /official-records?unitId=` (`applications.read`), com a leitura auditada (`application.official_records_listed`, sem nomes):
  - a página dos envios (`OfficialRecordItem`), com a pessoa, a vacina, o vacinador, a situação, o erro e `late`;
  - filtros: situação, tipo (registro ou cancelamento), `late=true` e o período pela data da aplicação, no fuso da unidade.
- `GET /official-records/summary?unitId=`: as contagens por situação, os atrasados e a aplicação mais antiga sem confirmação.
- `POST /official-records/retry` (`applications.write`, `Idempotency-Key`), com `{ unitId, outboxIds }` (até 100):
  - devolve à fila só os envios com erro e conta os demais em `skipped`;
  - um envio de outra unidade ou rede dá `resource.not_found`;
  - auditoria `application.official_record_retried` com `batch: true`.
- `OFFICIAL_RECORD_DEADLINE_HOURS` (24).

## 0.26.0 — 2026-11-29 (envio ao DataSUS/RNDS, F2: o fabricante da apresentação)

O RIA-R exige o fabricante pela tabela BRFabricantePNI da RNDS, lida em 29/11/2026 no guia público da SES-GO (REDS-GO 1.1.0), como na 0.22.2.

### Acrescentado
- `RNDS_MANUFACTURERS` e `RndsManufacturerCodeSchema`: os 52 fabricantes de vacinas da tabela. Ficam de fora os laboratórios veterinários, de hemoderivados e de diagnóstico.
- `VaccineProduct.rndsManufacturerCode` (nulo por padrão), no cadastro e na edição da apresentação, com auditoria. A RNDS identifica o fabricante pelo detentor do registro ou pela fábrica (a GSK, por exemplo, tem códigos do Brasil, da Bélgica e da França), e quem cadastra escolhe o código certo.

## 0.25.0 — 2026-11-29 (M13, ADR-0020, C-21c e T-0048: envio, consulta e cancelamento no emissor nacional)

O adaptador `national` (TLS mútuo com o A1, DPS assinada, consulta antes de reenviar, cancelamento por evento), testado só contra uma Sefin falsa local. A emissão real depende da homologação do proprietário.

### Acrescentado
- `POST /fiscal/documents/:id/cancel` aceita `reasonCode` (cMotivo: `1` erro na emissão, `2` serviço não prestado, `9` outros; padrão `9`), com `FISCAL_CANCEL_REASON_LABELS`.
- Problema `fiscal.cancel_rejected` (422): a Sefin recusou o cancelamento; o `detail` traz o código e a mensagem dela (por exemplo, E0822, fora do prazo).

### Banco e segurança
- `fiscal_documents`: `dps_series`, `dps_number` e `dps_id` (único por rede), reservados uma vez pelo emissor nacional; a guarda aceita só essa reserva. Variáveis `NFSE_SEFIN_URL_HOMOLOGATION`, `NFSE_SEFIN_URL_PRODUCTION` e `NFSE_SEFIN_CA_FILE`.
- A fila roda mesmo com `FISCAL_PROVIDER=disabled`: a nota do CNPJ com o emissor nacional ligado vai ao adaptador `national`; as demais seguem o emissor padrão.

## 0.24.0 — 2026-11-29 (M13, ADR-0020, C-21b: o emissor nacional na configuração do CNPJ)

Pedido do proprietário de 27/11/2026 ("ao fazer a venda já sai a nota fiscal"), retomado em 29/11. Os campos da DPS v1.01 (Produção Restrita) que a configuração fiscal ainda não tinha. O código de tributação nacional (cTribNac) continua sendo o `serviceCode`, o município o `municipalityCode` e a inscrição municipal a `municipalRegistration`.

### Acrescentado
- `FiscalSettings.national` (`FiscalNationalSettings`), opcional no contrato para não quebrar clientes e mocks anteriores (a API sempre envia):
  - `environment`: `disabled` (padrão), `homologation` (Produção Restrita) ou `production`;
  - `nbsCode` (cNBS, 9 dígitos), `specialTaxRegime` (regEspTrib, `0` a `9`);
  - `dpsSeries` (até 5 dígitos, até 89999) e `dpsNextNumber` (até 15 dígitos; na mesma série só avança);
  - `sendIssRate` (pAliq na DPS, só quando o convênio do município não está ativo);
  - `approximateTaxes` (pTotTrib federal, estadual e municipal, Lei 12.741);
  - `ibsCbs`: `cst`, `classCode` (cClassTrib, começa pelo CST) e `operationIndicator` (cIndOp; sugerido `FISCAL_SUGGESTED_OPERATION_INDICATOR` = `030101`).
- `PUT /fiscal/settings/:legalEntityId` aceita `national` (`FiscalNationalSettingsUpdate`). Ausente: mantém o gravado. Fora do `disabled` exige NBS, série, tributos aproximados, CST e classificação, mais o município, o serviço e a descrição, e recusa o Simples Nacional.
- Problemas `fiscal.national_certificate_required` (422: ligar sem o A1 ativo) e `fiscal.national_production_locked` (422: a produção só liga com `NFSE_PRODUCTION_ENABLED=true` no servidor).
- Rótulos `FISCAL_NATIONAL_ENVIRONMENT_LABELS` e `FISCAL_SPECIAL_TAX_REGIME_LABELS`.

### Banco e segurança
- `fiscal_settings`: colunas do emissor nacional, com as guardas de formato e a `fiscal_settings_national_ready_check` (fora do `disabled`, a DPS tem tudo).
- Auditoria `fiscal.settings_updated`: ganha o ambiente, o NBS, a série, o próximo número e a classificação.
- Variáveis da API: `NFSE_PRODUCTION_ENABLED` (padrão `false`) e `NFSE_SIGNATURE_ALGORITHM` (`rsa-sha256`, padrão, ou `rsa-sha1`).

## 0.23.0 — 2026-11-29 (M06, frente 2: o "Excluir" que faltava na API — C-23, decisão 34)

Os três casos do mapa por tela (`.ai/architecture/M06-revisao-financeiro.md`, 5.2 e 5.3) que a API ainda não fazia. Nada é apagado: o livro-razão recebe o estorno e os cadastros ficam com a marca.

### Acrescentado
- `POST /finance/transfers/:id/reversal` (`finance.approve` nas contas, `Idempotency-Key` obrigatória, corpo `FinanceTransferReversalRequest` com `reason`): estorna a transferência entre contas ou o depósito, em trânsito ou já confirmado. Outra pessoa, que não registrou nem confirmou (`finance.self_approval`). Todos os lançamentos voltam por movimento `reversal`, do último ao primeiro; o cofre que ficaria negativo recusa (`finance.insufficient_balance`). A sangria e o suprimento do caixa continuam pelo caixa (0.16.0).
- `FinanceTransfer.reversed` (quem, quando e o motivo) e a situação `reversed` em `FinanceTransferStatus` (também no filtro da lista).
- `POST /sale-prices/:id/cancel` (`sales.prices.manage` de rede, sem corpo): cancela o preço agendado antes da vigência. Repetir devolve o mesmo preço. O preço em vigor recusa (`sale.price_in_effect`, 409). `SalePriceEntry.cancelled` traz a marca. O preço cancelado não vale para a venda e não ocupa a vigência: pode-se cadastrar outro para o mesmo início.
- `POST /crm/contacts/:id/void` (`crm.contact` na unidade, corpo `CrmContactVoidRequest` com o motivo de `CRM_CONTACT_VOID_REASONS`): anula o registro do contato. O autor anula o próprio nas primeiras 24 horas; depois, ou num registro de outra pessoa, só com `crm.void` (`crm.void_not_allowed`, 403). Repetir devolve o mesmo registro. O anulado fica no histórico (`CrmContact.voided`) e sai da lista e dos 30 dias fora da lista. A revogação gravada junto ("não quer mais receber") **não** volta.
- Permissão `crm.void` (módulo `crm`, sensível): pela regra dos papéis, vai ao Gerente e ao Administrador; a Recepção não recebe.
- Auditoria: `finance.transfer_reversed`, `sale_price.cancelled` e `crm.contact_voided`.
- Banco: migração `20261129100000_m06_frente2_estornos_e_anulacoes`. `finance_post` ganha `transfer_reversal`; `finance_transfers` ganha `reversed_*`; `sale_prices` ganha `cancelled_*` e uma guarda própria no lugar do só inclusão (o valor e a vigência não mudam); `crm_contacts` ganha `voided_*` e `void_reason`.

## 0.22.2 — 2026-11-29 (envio ao DataSUS/RNDS, F1: os códigos do SI-PNI no catálogo)

Fonte: os CodeSystems da RNDS (endereços canônicos `http://www.saude.gov.br/fhir/r4/CodeSystem/...`), lidos em 29/11/2026 no guia público da SES-GO (REDS-GO 1.1.0, https://fhir.saude.go.gov.br/r4/reds-go/), que os republica sem alteração. O projeto do Ministério no Simplifier pede login. Nenhum arquivo foi baixado.

### Acrescentado
- `rnds-terminology.ts`:
  - `RNDS_IMMUNOBIOLOGICALS`: as vacinas, sem as da covid-19, e os anticorpos monoclonais do BRImunobiologico;
  - `SipniCodeSchema`: aceita só os códigos ativos;
  - as traduções de dose (`RNDS_DOSE_CODES`), via (`RNDS_ROUTE_CODES`) e local (`RNDS_SITE_CODES`);
  - a estratégia "Serviço Privado" e os endereços dos CodeSystems.
- `Vaccine.sipniCode` e `VaccineProduct.sipniCode` (nulo por padrão), no cadastro e na edição. O da apresentação vale quando difere do da vacina, como na hepatite A infantil ou adulto, no vírus sincicial com ou sem adjuvante e no nirsevimabe de 0,5 ou 1,0 ml.
- `catalog:import-vaccines`: preenche o código das vacinas SBIm só onde ele ainda falta. Ficam sem código a hepatite A, a hepatites A e B, o VSR, a raiva (dois códigos ativos: 37 e 92) e os dois monoclonais (o clesrovimabe ainda não está na tabela).

### A conferir com o responsável técnico antes do envio real
- O mapeamento das 23 vacinas com código (`apps/api/src/scripts/catalog/sbim-2026.ts`).
- `DA`: no CRM é "Dose anual"; na RNDS é "Dose Adicional" (código 37).
- O braço da subcutânea, enviado como a face externa superior do braço.
- O nariz, enviado como "Outro".

## 0.22.1 — 2026-11-28 (envio ao DataSUS/RNDS, F1: o CNES único entre as unidades ativas)

O CNES identifica o estabelecimento no Registro de Imunobiológico Administrado. O campo `cnes` da unidade já existia desde o M01 (7 dígitos, com ou sem pontuação); agora não se repete na rede.

### Acrescentado
- Problema `organization.unit_cnes_duplicate` (409, campo `cnes`) em `POST /units`, `PATCH /units/:id` e `POST /units/:id/reactivate`: o CNES já está em outra unidade ativa da rede.
- Banco: índice único parcial `units_tenant_id_cnes_active_key` (`tenant_id`, `cnes`) só nas unidades ativas com CNES. A unidade desativada libera o número; reativá-la com o número em uso é recusado.

## 0.22.0 — 2026-11-28 (envio ao DataSUS/RNDS, F1: o CNS do vacinador)

Pedido do proprietário de 28/11/2026 ("quero que inclua o DataSUS"; `.ai/architecture/M08-datasus.md`, decisão Q1). O Registro de Imunobiológico Administrado identifica o profissional pelo CNS, lotado no CNES da unidade. A versão pula a 0.21.x, que é da frente do M12 (endereço da unidade e cartão CNPJ).

### Alterado
- `PUT /users/:id/professional-registry`: o registro de entrada (`ProfessionalRegistryInput`) aceita `cns`:
  - ausente: mantém o atual (a tela que só conhece o conselho não o apaga);
  - vazio ou `null`: remove;
  - valor: o CNS com a validação oficial (15 dígitos, com ou sem espaços).
- `ProfessionalRegistryView.registry` passa a ser `ProfessionalRegistryDetail`, com `cnsHint` (`••• •••• •••• ••34`, ou nulo). O CNS nunca volta inteiro.

### Banco e segurança
- `professional_registries.cns_ciphertext`: cifrado com a subchave dos dados pessoais, preso ao usuário (`professional:<tenant>:<usuário>:cns`).
- `vaccine_applications.vaccinator_cns_ciphertext`: a cópia do texto cifrado do registro em vigor na aplicação, conferida pela guarda do banco e imutável. Opcional: aplicar sem CNS continua permitido; a fila da RNDS é que vai esperar por ele.
- Auditoria `user.professional_registry_updated`: ganha `cnsChanged` (sim ou não), nunca o número.

## 0.21.0 — 2026-11-28 (ADR-0022: o cartão CNPJ pela Receita, o endereço da unidade e o relatório cadastral)

Pedido do proprietário de 28/11/2026: os dados do cartão CNPJ por consulta automática na Receita, com a BrasilAPI (gratuita), e o endereço de cada unidade.

### Acrescentado
- **O cartão CNPJ:**
  - `LegalEntity.receita` (`LegalEntityReceita`, nulo antes da primeira consulta): o endereço (`Address`), o CNAE principal e os secundários (`Cnae`), a situação e a data dela na Receita, a abertura, a natureza jurídica, o porte, a razão social e o nome fantasia na Receita, a data da consulta e a fonte (`CnpjLookupSource`: `simulated` ou `brasilapi`, com `CNPJ_LOOKUP_SOURCE_LABELS`);
  - **não traz** o quadro de sócios (QSA), o telefone nem o e-mail;
  - `POST /legal-entities/:id/receita-refresh` (`admin.units.manage`, de rede) → `LegalEntity`;
  - os problemas `legal_entity.receita_unavailable` (503) e `legal_entity.receita_not_found` (422);
  - a ação de auditoria `legal_entity.receita_refreshed`;
  - `formatCnae` (`8630506` → `8630-5/06`).
- **O endereço da unidade:**
  - `Unit.address` (`UnitAddress`: CEP, logradouro, número, complemento, bairro; a cidade e a UF já existiam);
  - `CreateUnitRequest` e `UpdateUnitRequest` aceitam `postalCode`, `street`, `number`, `complement` e `district`. Vazio vira nulo; o CEP com hífen vira dígitos.
- **O relatório `registry`** ("Cadastro das empresas e unidades", gerencial, sem período):
  - por CNPJ (o agrupamento novo `legal_entity`, com as colunas `cnpj` e `corporateName`), os dados do cartão e o número de unidades;
  - por unidade, o código, o CNPJ, o endereço, o CNES e a situação no sistema.
  - As colunas de texto e de data não somam no total.

## 0.20.2 — 2026-11-28 (M12 Relatórios, revisão da T-0040: as opções dos filtros)

Pedido na revisão da T-0040. O Financeiro lê relatórios, mas não tem `packages.read`: a lista de pacotes do filtro dava erro de permissão. Um papel só com `reports.read` também não leria as vacinas.

### Acrescentado
- `GET /reports/options` (`reports.read` em alguma unidade) → `ReportOptions` (`{ vaccines: [{ id, name }], packages: [{ id, name }] }`): as vacinas e os pacotes ativos da rede, só id e nome, para os filtros dos relatórios.

## 0.20.1 — 2026-11-28 (M12 Relatórios, C-30b: as rotas)

### Acrescentado
- As rotas dos relatórios, todas com a mesma consulta (`ReportQuerySchema`):
  - `GET /reports/catalog` (`reports.read`) → `ReportCatalog`;
  - `GET /reports/:code` (`reports.read`) → `ReportTable`;
  - `GET /reports/:code/print` (`reports.export`, CSRF também na leitura) → `ReportTable` para a página de impressão;
  - `GET /reports/:code/export` (`reports.export`, CSRF na leitura) → o CSV (`text/csv; charset=utf-8`, `Content-Disposition: attachment` com `reportFileName`, `no-store`).
- A impressão e o CSV gravam `report.exported` e contam no limite por hora (`report.export_limit_reached`, 429, com `retryAfterSeconds`).
- Respostas de erro: unidade fora do alcance `access.unit_not_allowed` (403); código desconhecido `resource.not_found` (404); regra do relatório `validation_failed`.
- `applyReportQueryRules(code, consulta)`: as regras do relatório sobre a consulta que o esquema genérico já validou. A API valida em dois passos.
- `ReportQueryInput`: o tipo da consulta depois do esquema genérico.

### Mudado (ainda sem consumidor)
- O formato saiu da consulta: `ReportExportQuerySchema` e `reportExportQuerySchema` foram retirados. A impressão e o CSV são rotas próprias, porque o CSV não passa pelo serializador de JSON. `REPORT_EXPORT_FORMATS` fica para a auditoria.

## 0.20.0 — 2026-11-28 (M12 Relatórios, C-30a: catálogo, envelope, exportação e permissão)

Pedido do proprietário de 28/11/2026 ("Em paralelo construa o módulo de relatórios"); decisões RL1 a RL4 e ADR-0021 (`.ai/architecture/M12-relatorios.md`, seção 16). Só agregados: nenhuma coluna traz nome, CPF, nascimento ou contato de paciente (RL4). As rotas entram na C-30b.

### Acrescentado
- `reports.ts`:
  - `REPORT_CATALOG` com os oito operacionais da 1ª entrega (RL1): `applied-doses`, `stock-movement`, `expiry`, `losses`, `appointments`, `cash-sessions`, `packages` e `package-demand`. Cada um traz o trecho da URL (`slug`), a categoria, o período (`range` ou `none`), uma ou várias unidades, os agrupamentos (o padrão primeiro), os filtros, a comparação e as medidas;
  - `reportColumns(code, groupBy, compare)`: as colunas de cada combinação. Com comparação, cada medida comparável ganha `<chave>Previous` e `<chave>Variation` (%);
  - `reportQuerySchema(code)` e `reportExportQuerySchema(code)` (`format`: `csv` ou `print`). Recusam o período fora de ordem ou acima de `REPORT_MAX_DAYS` (366), o período no relatório sem período, a 2ª unidade no relatório de uma unidade, o agrupamento ou o filtro que o relatório não aceita e a comparação com agrupamento de tempo;
  - `ReportTable`: o envelope comum, com a consulta resolvida, as unidades, as colunas tipadas, as linhas `{ key, values }`, os totais, as notas e `truncated` (acima de `REPORT_MAX_ROWS`). O esquema confere cada linha e os totais contra as colunas;
  - `ReportCatalog` (`GET /reports/catalog`): por relatório, as unidades em que a pessoa vê e em que exporta;
  - `reportComparedPeriod`, `reportVariation`, `reportPeriodDays`;
  - `reportToCsv` (BOM UTF-8, `;`, CRLF, vírgula decimal, datas brasileiras, proteção contra fórmula, cabeçalho com os filtros) e `reportFileName` (sem dado pessoal).
- Permissão `reports.export` (módulo `reports`, **sensível**, de unidade): exportar em CSV ou imprimir (RL3). O vínculo aos papéis do sistema vem na C-30b.
- Ação de auditoria `report.exported` e o tipo de entidade `report` (o id é o código do relatório).
- Problema `report.export_limit_reached` (429): o limite de `REPORT_EXPORTS_PER_HOUR` (30) exportações por pessoa em uma hora.

## 0.19.5 — 2026-11-28 (M06, frente 1: a conferência posterior e a despesa fixa na lista de títulos)

Pedido na revisão da T-0033: a tela de títulos lia o detalhe de cada título da página para mostrar o selo da conferência posterior e o vínculo com a despesa fixa e, com esses filtros, lia todas as páginas. A versão segue a maior do `develop` (0.19.4); o número 0.16.x desta frente ficou abaixo depois da integração.

### Alterado
- `FinanceTitleListItem` passa a trazer `postReviewed` (carimbo ou nulo) e `recurringPayableId` (id do modelo ou nulo), que eram só do detalhe. O detalhe (`FinanceTitle`) não muda.

### Acrescentado
- `GET /finance/titles?postReviewPending=true`: despesas já pagas (`paid_upfront`) ainda sem a conferência posterior, fora as canceladas.
- `GET /finance/titles?recurringPayableId=`: os títulos gerados por uma despesa fixa mensal.

## 0.19.4 — 2026-11-28 (M09: o pacote no item do agendamento)

Pedido na revisão da T-0036: a agenda mostrava "Coberto pelo pacote" com uma leitura das doses por atendimento, e quem só lê a agenda (`appointments.read`) não via o selo.

### Acrescentado
- `AppointmentItem.package` (`{ packageId, packageName }` ou nulo): a dose vem de um pacote. Está na agenda e no detalhe do agendamento, sem outra leitura; é nulo na dose avulsa e na vacina a vender na chegada.

## 0.19.3 — 2026-11-28 (M09 Pacotes, C-27b: envio oficial à RNDS com transmissor simulado)

Pedido do proprietário de 28/11/2026 (seção 4; teste 9) e decisão Q4. Fila `rnds_outbox` da ADR-0013.

### Acrescentado
- `VaccineApplication.officialRecord` (`ApplicationOfficialRecord`, nulo nas aplicações anteriores à fila):
  - a situação do envio do registro: `pending`, `processing`, `confirmed`, `error` ou `skipped`;
  - o ambiente, o identificador devolvido, as tentativas, o último erro (código e mensagem) e a data da confirmação;
  - `cancellation`: o mesmo para o cancelamento, depois de um estorno.
- `officialRecordLabel()`: o rótulo da tela. "Envio confirmado" só com a confirmação de um ambiente real; o simulado diz "Envio simulado (sem valor oficial)".
- `POST /applications/:id/official-record/retry` (`applications.write` na unidade da aplicação, `Idempotency-Key`): o envio com erro volta à fila na mesma linha, sem nova aplicação nem novo envio. Problema novo `application.official_record_not_retryable` (409).
- Ações de auditoria `application.official_record_confirmed` e `application.official_record_failed` (sem ator) e `application.official_record_retried`.

## 0.19.2 — 2026-11-28 (M09 Pacotes, C-27a: relatórios e a demanda para as compras)

Pedido do proprietário de 28/11/2026 (seção 5). Só contagens e valores, sem nomes de pessoas.

### Acrescentado
- `GET /package-reports/summary?unitId&from&to[&packageId][&vaccineId]` (`sales.read` ou `reports.read` na unidade) → `PackageReport`:
  - pacotes vendidos no período com o total, o recebido e o que falta receber;
  - doses aplicadas no período e, hoje, as pendentes, agendadas e vencidas;
  - pessoas a chamar: dose a aplicar, sem agendamento, com a previsão até o fim do período. Só a contagem; os nomes estão na lista "doses compradas" do CRM, que confere o consentimento;
  - os mesmos números por pacote e por vacina. Até `PACKAGE_REPORT_MAX_DAYS` (366) dias.
- `GET /package-reports/demand?from&to[&unitId][&vaccineId]` (`stock.read`, `sales.read` ou `reports.read`) → `PackageDemand`: por vacina, as doses a entregar (pacote e avulsa, sem as de pacote vencidas), as agendadas no período, o estoque disponível de cada unidade e o que falta para o agendado.

## 0.19.1 — 2026-11-28 (M09 Pacotes, C-26: "Meus pacotes", estorno com descarte, pessoas por lote e a origem da dose)

Pedido do proprietário de 28/11/2026 (seções 3, 4 e 5; teste 10). `.ai/architecture/M09-pacotes.md`, 6.6.

### Acrescentado
- `GET /patients/:id/packages?unitId=` (`sales.read` ou `applications.write` na unidade; leitura auditada `package.statement_viewed`) → `PatientPackageList`:
  - os pacotes da pessoa vendidos na unidade e os que valem nela (Q1, mesmo CNPJ), do mais recente ao mais antigo;
  - no topo de cada um: nome, compra (data e quem confirmou), pagador, contratadas, aplicadas, disponíveis e canceladas, próximo retorno (o agendamento mais próximo ou a menor previsão), o prazo e os valores (total, pago e a receber);
  - uma linha por dose (`PatientPackageDose`): vacina, "2ª de 2", situação, previsão, agendamento em aberto e, aplicada, data, unidade, lote e profissional.
- `ApplicationReversalRequest.lossReason` (opcional, `StockLossReason`): produto descartado sem aplicação. A pessoa recupera a dose e o lote registra a perda física (devolução +1 e perda −1 na mesma transação), no lugar de a dose voltar ao estoque.
- `VaccineApplication.productDiscarded` e `VaccineApplication.origin` (`ApplicationOrigin`: `package` com o nome do pacote, ou `single`), também no histórico (`GET /patients/:id/applications`).
- `GET /applications/by-lot?lotId=` (`applications.read`; leitura auditada `application.lot_patients_viewed`) → `ApplicationLotPatientList`: as pessoas vacinadas com o lote nas unidades de quem lê, com as estornadas e a origem.
- Ações de auditoria `package.statement_viewed` e `application.lot_patients_viewed` (só contagens).

## 0.19.0 — 2026-11-28 (M09 Pacotes, C-25: condições do modelo, prazo de uso e uso entre unidades)

Pedido do proprietário de 28/11/2026 (módulo completo) e decisões Q1 e Q2 (`.ai/architecture/M09-pacotes.md`, 6.3). As versões 0.15.x são do M13 e as 0.16–0.18, do financeiro, em outras branches.

### Acrescentado
- `VaccinePackageVersion` grava as condições comerciais com a composição, para valerem as da data da venda:
  - `usageMonths`: prazo de uso em meses a partir da confirmação (1 a 120; nulo = sem prazo, como no P3);
  - `units`: unidades autorizadas a aplicar e agendar, além da unidade da venda (até 50). Só valem as do mesmo CNPJ da unidade da venda; entre CNPJs, só depois da Etapa 7.
- `VaccinePackageCreateRequest` e `VaccinePackageVersionCreateRequest` aceitam `usageMonths` e `unitIds` (padrão: sem prazo e nenhuma unidade). Uma versão nova com a composição e as condições iguais às atuais é recusada.
- `POST /vaccine-packages/:id/duplicate` (`packages.manage`, `VaccinePackageDuplicateRequest`): um pacote novo com a composição e as condições da versão atual de outro, com outro nome.
- `GET /vaccine-packages/:id/pricing?unitId=` (`packages.read`) → `VaccinePackagePricing`: o preço avulso de cada vacina × as doses, a soma, o preço do pacote e o desconto em reais e percentual (zero quando o pacote custa mais que o avulso). Na unidade, pela versão atual.
- `packageUsableUntil()`: o último dia de uso (a data da confirmação mais os meses; no mês mais curto, o último dia dele).
- `DoseEntitlement.package.usableUntil` e `.expired` (prazo vencido no fuso da unidade da venda, com a dose a aplicar).
- Alerta `package_expired`: pacote com o prazo vencido e dose a devolver pelo cancelamento (P4). Substitui o de dose atrasada nessas doses.
- Problemas `package.expired` e `package.unit_not_allowed` (422), na aplicação (`/applications/options` e `POST /applications`) e no agendamento (criar; remarcar só o prazo).

### Mudado
- `GET /dose-entitlements` com `personId`: traz também as doses de pacote vendidas em outra unidade que valem na unidade pedida (o mesmo saldo nas duas).
- A dose de pacote é aplicada e agendada na unidade autorizada do mesmo CNPJ; a venda continua da unidade de origem e o lote baixado é o da unidade que aplica.

## 0.16.1 — 2026-11-28 (M06, revisão de 27/11, C-22b: receita recebida, despesa já paga e despesa fixa; decisões 36 e 37)

### Acrescentado
- Receita recebida e despesa já paga num passo só: `POST /finance/titles/received` e `POST /finance/titles/paid` (`FinanceTitleSettledCreateRequest`, `finance.write`) lançam o título manual (uma parcela) e a baixa na conta informada (banco ou cofre do CNPJ e da unidade), na data do dinheiro (até hoje), numa transação só. A receita recebida não aceita as categorias de venda. A despesa já paga nasce aprovada pela dispensa (`approval_waived`), com a marca nova `paid_upfront`.
- Conferência posterior da despesa já paga: `POST /finance/titles/:id/post-review` (`finance.approve`, outra pessoa que não lançou; uma vez). `FinanceTitle.postReviewed`.
- Despesa fixa mensal (`finance-recurring.ts`): `GET/POST /finance/recurring-payables`, `GET/PATCH /finance/recurring-payables/:id` e `POST …/:id/submit|approve|reject|end|cancel`; `FinanceRecurringPayable`, `FINANCE_RECURRING_STATUSES`, `FINANCE_RECURRING_LEAD_DAYS` (30). O modelo aprovado por outra pessoa (que não criou nem alterou por último) gera o título a pagar de cada mês 30 dias antes do vencimento, na aprovação e no job diário, já aprovado (`approval_waived`), com a origem `manual` e `FinanceTitle.recurringPayableId`; um título por modelo e vencimento. Alterar o ativo o devolve para "a aprovar".
- Alertas `paid_upfront_to_review` e `recurring_to_approve`; auditoria `finance.title_post_reviewed` e `finance.recurring_*`; tipo de entidade `finance_recurring_payable`.

### Mudado
- O título a pagar pode nascer "aprovado" quando já vem com a dispensa da aprovação (sem `approved_at`): a despesa já paga e o título da despesa fixa.

## 0.16.0 — 2026-11-28 (M06, revisão de 27/11, C-22a: receita extra e estorno no caixa; decisões 35 e 36)

A 0.15.x fica com a NFS-e (M13), em outra sessão.

### Acrescentado
- Receita extra em dinheiro no caixa: `POST /cash/sessions/:id/incomes` (`CashIncomeCreateRequest`, `sales.cash.operate`, só o dono, sessão aberta e no dia), até o limite da unidade (`cash.income_over_limit`, 422) e com categoria de receita que não é de venda (`SALE_INCOME_CATEGORY_KEYS`). `CashIncome`; `CashSessionMine.incomes` e `CashSessionReport.incomes`. A sessão com receita extra vai para a conferência, como a despesa.
- Pedido de estorno no caixa aberto (despesa, receita extra ou sangria ainda a receber): `POST /cash/sessions/:id/reversal-requests` (`CashReversalRequestCreate`), `GET /cash/reversal-requests` (`sales.approve`, cursor, sem os próprios), `GET /cash/reversal-requests/:id`, `POST /cash/reversal-requests/:id/approve|reject` (`CashReversalDecisionRequest`; outra pessoa; a recusa exige a nota) e `POST /cash/reversal-requests/:id/withdraw` (o autor). `CashReversalRequest`, `CASH_REVERSAL_TARGETS`, `CASH_REVERSAL_STATUSES` e rótulos; `CashSessionMine.reversalRequests` e `CashSessionReport.reversalRequests`. Problema `cash.reversal_pending` (409): o fechamento, o fechamento forçado e o recebimento da sangria esperam a decisão.
- `POST /cash/transfers/:id/cancel`: o operador retira o pedido de suprimento ainda não entregue.
- `CASH_TRANSFER_STATUSES` ganha `cancelled` (com `CASH_TRANSFER_STATUS_LABELS`); `CashTransfer.cancelled` (quem cancelou); `CashExpense.reversed`.
- `CashOptions.incomeCategories` e `CashOptions.cashIncomeLimit`; `FinanceUnitSettings.cashIncomeLimit` (padrão `DEFAULT_CASH_INCOME_LIMIT`, R$ 500,00) e `FinanceUnitSettingsUpdateRequest.cashIncomeLimit` opcional (sem o campo, não muda; acima de R$ 1.000,00, só o Administrador).
- Razão: o tipo `cash_income` (+) em `FINANCE_MOVEMENT_KINDS`; a categoria do sistema `other_income` ("Receitas extras"; o seed não falha se a rede já tem uma categoria com esse nome).
- Auditoria: `cash.income`, `cash.reversal_requested|reversal_approved|reversal_rejected|reversal_withdrawn` e `cash.supply_cancelled`.

### Mudado
- O realizado do fluxo de caixa deixa de fora o estorno da sangria (movimento entre contas, como a própria sangria).

## 0.15.0 — 2026-11-28 (M13: certificado A1 do CNPJ, ADR-0020)

Decisão F3 (22/11) e pedido do proprietário de 27/11 ("integração com o NFSe"): o certificado A1 de cada CNPJ, guardado cifrado, para o emissor nacional.

### Acrescentado
- `GET`, `POST` e `DELETE /fiscal/settings/:legalEntityId/certificate` (`fiscal.settings.manage`, rede):
  - `FiscalCertificateState` traz os metadados do certificado em uso, nunca o arquivo nem a senha;
  - `FiscalCertificateUploadRequest` recebe o `.pfx` em Base64 (até 64 KB) e a senha, com `Idempotency-Key`. Enviar outro certificado encerra o anterior;
  - `DELETE` remove o certificado em uso.
- `FiscalCertificate`: status `active`, `replaced` ou `removed`, CNPJ do certificado, titular, emissora, série, SHA-256, validade, `expiresInDays`, quem enviou e quem encerrou.
- Constantes `FISCAL_CERTIFICATE_STATUSES`, `FISCAL_CERTIFICATE_STATUS_LABELS`, `FISCAL_CERTIFICATE_EXPIRING_DAYS` (30) e `FISCAL_CERTIFICATE_MAX_BYTES`.
- Problemas `fiscal.certificate_invalid`, `fiscal.certificate_expired`, `fiscal.certificate_without_cnpj` e `fiscal.certificate_cnpj_mismatch`.
- `FiscalSettings.certificateExpiresAt` (opcional no contrato; a API sempre envia).

### Alterado
- `FiscalSettings.certificateConfigured` passa a refletir o certificado ativo. Antes era sempre `false`.

## 0.14.3 — 2026-11-27 (M09: as vacinas da troca para quem vende)

Achado na revisão da T-0027: o diálogo de troca de vacina lia o catálogo do estoque (`stock.read`), que a Recepção e o Caixa não têm.

### Acrescentado
- `GET /dose-entitlements/:id/package-swap-options` (`sales.write`) → `PackageSwapOptions`: as vacinas ativas da mesma linha do cartão da dose do pacote, menos a atual.

## 0.14.2 — 2026-11-27 (M09 Pacotes, C-19b: troca, cancelamento com devolução, avisos e alertas, ADR-0016)

### Acrescentado
- Cancelamento do pacote: no pedido `cancellation`, o item de pacote informa as doses que saem (`items[].entitlementIds`; `quantity` é o número delas). O valor segue `packageRefundCents()` (P4 e P7): as doses aplicadas e as que ficam valem pelo preço avulso, nunca acima do pago. A devolução sai pela forma do pagamento, como os outros cancelamentos.
- Troca de vacina (P6): `POST /sales/:id/package-swap` (`SalePackageSwapRequest`) cria o pedido `package_swap` (novo em `SALE_REQUEST_KINDS`), aprovado por outra pessoa em `/sale-requests/:id/approve`. A dose precisa estar pendente e a vacina nova tem de ser da mesma linha do cartão (`package.swap_other_line`, 422); o preço avulso e o rateio não mudam. `SaleRequest.swap` (opcional) mostra a dose e as duas vacinas.
- `packageDueDates()`: a previsão de cada dose (a 1ª de cada vacina a partir da venda; as seguintes, da anterior mais o intervalo). `DoseEntitlement.package.dueAt` traz a previsão.
- Alertas `package_dose_overdue` (previsão vencida há mais de 30 dias) e `package_stalled` (sem aplicação há mais de 90), com `PACKAGE_DOSE_OVERDUE_DAYS` e `PACKAGE_STALLED_DAYS`.
- Avisos do rascunho, sem bloquear: `SaleItem.package.warnings` com `age_out_of_range` e `vaccine_already_taken` (`PACKAGE_SALE_WARNINGS` e rótulos).

### Mudado
- A troca de vacina tem rota própria, em vez de `kind: package_swap` em `POST /sales/:id/requests` (como o ADR-0016 previa): o pedido de cancelamento e o de correção não mudam de forma.

## 0.14.1 — 2026-11-27 (M09 Pacotes, C-19a: o pacote no preço, na venda e na aplicação, ADR-0016)

### Acrescentado
- `SALE_ITEM_KINDS` ganha `package` (rótulo "Pacote de vacinação"): preço da rede e da unidade (`POST /sale-prices`, a lista vigente e o histórico) e item da venda a pessoa.
- `SaleItemRequest` do pacote: quantidade 1, sem `intent`, com o beneficiário (venda a pessoa). Na venda à empresa, o pacote é recusado (`saleDraftIssues`).
- `SaleItem.package` (opcional): a versão da composição e a do termo gravadas no item.
- `DoseEntitlement.package` (opcional): o pacote, a posição da vacina na composição, quantas doses ela tem, o preço avulso da data da venda e a parte do total do item. No pacote, `doseIndex` é a dose daquela vacina.
- Problemas `package.inactive`, `package.term_missing`, `package.vaccine_without_price` e `application.package_not_paid` (todos 422).
- `CONTRACT_ITEM_KINDS` e `ContractItemKindSchema`: os preços do contrato da empresa continuam só com vacina e serviço.

### Mudado
- `CompanyContractPrice` e `CompanyContractPriceInput` usam `ContractItemKindSchema` (mesmos valores de antes).

### Fica para a C-19b
- A troca de vacina (`package_swap`), o cancelamento com `packageRefundCents()`, os avisos da venda (faixa etária e dose já tomada) e os alertas. Até lá, o pacote fica fora do cancelamento por item e da troca sem devolução (`validation_failed`).

## 0.14.0 — 2026-11-27 (M09 Pacotes, C-18: catálogo, composição versionada e termo do pacote, ADR-0016)

Decisões P1–P7 aprovadas pelo proprietário em 22/11/2026; retomada pedida em 27/11/2026. `.ai/architecture/M09-pacotes.md`, seção 3.

### Acrescentado
- `packages.ts`:
  - catálogo da rede: `VaccinePackage` (com a composição atual), `VaccinePackageDetail` (com todas as versões), `VaccinePackagePage` e `VaccinePackageListQuery` (busca e situação);
  - composição versionada: `VaccinePackageVersion` e `VaccinePackageItem` (vacina, doses de 1 a 10 e o intervalo sugerido, só com mais de uma dose);
  - pedidos: `VaccinePackageCreateRequest` (com a primeira composição), `VaccinePackageUpdateRequest` (nome, descrição e faixa etária), `VaccinePackageVersionCreateRequest` (composição nova) e `VaccinePackageStatusRequest` (desativar e reativar);
  - termo do pacote (P9): `PackageTerm`, `PackageTermList`, `PackageTermDraftRequest` e as situações rascunho e publicado;
  - dinheiro do pacote, para a C-19 e a tela: `packageAllocationCents()` (rateio pelo preço avulso, pelo maior resto) e `packageRefundCents()` (a devolução do P4 e do P7).
- Permissão `packages.manage` (rede, sensível): o Administrador gere o catálogo e o termo. A Recepção e o Caixa passam a ter `packages.read`.
- Problema `package.name_duplicate` (409).
- Auditoria: `package.created`, `package.updated`, `package.deactivated`, `package.reactivated`, `package.version_created`, `package_term.drafted` e `package_term.published`; entidades `vaccine_package` e `package_term`.

### Fica para a C-19
- O tipo de item `package` na venda e na tabela de preços, os pedidos `package_swap` e os problemas da venda (`package.inactive`, `package.vaccine_without_price`, `package.term_missing`, `package.swap_other_line` e `application.package_not_paid`). Entram juntos para a tela de vendas não receber um tipo que ainda não sabe tratar.

## 0.13.2 — 2026-11-27 (M07a: próximas doses para agendar)

Entrou no `develop` depois da 0.14.0 do M09, no mesmo dia. O pacote segue na 0.14.0; esta entrada registra o que a 0.13.2 acrescentou.

Pendência da revisão da T-0028: a Recepção agenda, mas não tem `applications.read`, e a sugestão de data vinha do cartão de vacinas. Agora vem de uma leitura própria da agenda, que mostra só o necessário (LGPD).

### Adicionado
- `GET /appointments/next-doses?unitId&patientId` (`appointments.manage`, leitura auditada): `AppointmentNextDosesQuery`, `AppointmentNextDoses` e `AppointmentNextDose`. A resposta traz, para cada esquema, a linha do cartão, a dose, a situação (`due`/`upcoming`), `dueFrom`, a nota da regra e as vacinas ativas do catálogo naquela linha (`vaccineIds`). Não traz o histórico de aplicações, as doses de outro local nem os dados da pessoa.
- Ação de auditoria `appointment.next_doses_viewed` (só a contagem de linhas em `changes`).

### Mudado
- O aviso `before_due_date` do agendamento e a leitura nova usam o mesmo cálculo (`patientVaccinationStatus`, na API).

## 0.13.1 — 2026-11-23 (fornecedores sem AFE e sem licença sanitária)

Pedido do proprietário em 23/11/2026: "No cadastro de fornecedores pode excluir: Número da AFE, Número da licença sanitária e a validade da licença". A decisão 5 do M03/M04 (licença vencida recusa pedido e põe o recebimento em quarentena) fica revogada.

### Removido
- `Supplier`, `SupplierListItem`, `SupplierCreateRequest` e `SupplierUpdateRequest`: `afeNumber`, `licenseNumber`, `licenseValidUntil` e `licenseStatus`. No pedido, os campos antigos são ignorados.
- `SupplierListQuery.licenseStatus` (o filtro por situação da licença).
- `SUPPLIER_LICENSE_STATUSES`, `SupplierLicenseStatusSchema`, `SUPPLIER_LICENSE_STATUS_LABELS`, `SUPPLIER_LICENSE_EXPIRING_DAYS`, `supplierLicenseStatus()` e `isSupplierLicenseBlocking()`.
- `StockReceiptOptions.supplier.licenseStatus` e `.licenseValidUntil`.
- Alertas `supplier_license_expiring` e `supplier_license_expired`.
- Problema `supplier.license_expired`.

### Mantido como histórico
- `StockReceipt.quarantine` e a origem de bloqueio `quarantine` continuam, para os recebimentos e bloqueios antigos. Recebimentos novos vêm com `quarantine: false`.
## 0.13.0 — 2026-11-23 (M07a Agendamentos: agenda na unidade, reserva de estoque e WhatsApp, ADR-0018 e ADR-0019)

Fase A do M07 aprovada pelo proprietário em 23/11/2026 (AG1 a AG7); `.ai/architecture/M07-agendamentos.md`, seção 3. O M09 (pacotes), que tinha reservado a 0.13.0 na C-18 ainda não feita, passa para a **0.14.0**.

### Acrescentado
- `appointments.ts`:
  - horários no fuso da unidade: `instantOf`, `localDateTimeOf`, `weekdayOf`, `addDays`, `daysFrom`, `minutesOf`, `timeOf` e `TimeOfDaySchema`;
  - grade da unidade: `UnitScheduleUpdateRequest` → `UnitSchedule` (`PUT`/`GET /appointment-schedules/:unitId`), `openingHoursErrors`, `slotTimesOf` e as exceções por data (`ScheduleExceptionCreateRequest` → `ScheduleException`, lista e remoção);
  - disponibilidade: `AppointmentAvailabilityQuery` → `AppointmentAvailability` (horários, vagas e o estoque que vale na data);
  - agendamento: `AppointmentCreateRequest` (doses vendidas ou vacinas a vender), `AppointmentRescheduleRequest`, `AppointmentCancelRequest`, `AppointmentVersionRequest` (chegada e falta) → `AppointmentDetail` (com as mensagens, os contatos e os avisos); a lista `AppointmentListQuery` → `AppointmentList` (até 31 dias);
  - situações (`APPOINTMENT_STATUSES`), motivos do encaixe (lista fechada) e do cancelamento, a reserva de cada dose (`reserved`, `waiting`, `no_stock`) e os avisos que não bloqueiam (`before_due_date`, `overbooked`);
  - lista de pendências da recepção (`AppointmentFollowUpQuery` → `AppointmentFollowUpList`) com os motivos `APPOINTMENT_FOLLOW_UP_REASONS` e o modo do canal;
  - contato da recepção (`AppointmentContactCreateRequest` → `AppointmentContact`), sem texto livre;
  - mensagens (ADR-0019): `OUTBOUND_MESSAGE_TEMPLATES`, `OUTBOUND_MESSAGE_STATUSES`, `MESSAGE_REPLIES`, `MESSAGING_MODES`, `WHATSAPP_TEMPLATES` (os modelos para a Meta), `nextSendAt` e `inMessageWindow` (8h às 20h) e `firstNameOf`;
  - FEFO como função pura (F14 da Etapa 3): `fefoPick` e `fefoCompare`, com o lote que vale na data; `withinReservationWindow` (7 dias).
- Permissões `appointments.manage` (Recepção e Gerente) e `appointments.settings` (Gerente), de unidade e não sensíveis.
- Problemas `appointment.schedule_not_configured` (422), `appointment.slot_unavailable` (409), `appointment.slot_full` (409), `appointment.entitlement_unavailable` (409), `appointment.patient_unavailable` (422) e `appointment.invalid_transition` (409).
- Ações de auditoria `appointment.*` (grade, exceções, criado, remarcado, cancelado, chegada, falta, confirmado, contato, resposta, reservas liberadas e oposição às mensagens) e os tipos de entidade `appointment` e `schedule_exception`.
- Alerta de estoque `appointment_doses_unreserved` (doses agendadas nos próximos 7 dias sem estoque para reservar).
- `ApplicationLotOption.reserved`: o lote reservado pelo agendamento vem primeiro nas opções da aplicação (padrão `false`).
- Rotas públicas `GET` e `POST /webhooks/whatsapp` (só no modo real; a assinatura substitui o CSRF).

### Mudado
- `sale.entitlement_not_cancellable`: a dose agendada também se cancela (sai do agendamento junto); a mensagem diz isso.

## 0.12.0 — 2026-11-22 (M11 CRM, modo A: lista de contatos da recepção, ADR-0017)

Decisões C9 a C12 aprovadas pelo proprietário em 22/11/2026 ("Comece a trabalhar o módulo Pacotes e CRM"); `.ai/architecture/M11-chatbot.md`, seção 3.1.

### Acrescentado
- `crm.ts`:
  - as duas listas (`CRM_LISTS`: doses compradas e oportunidades) e a finalidade de cada uma (`CRM_LIST_PURPOSE`);
  - `GET /crm/contact-list` (`CrmContactListQuery` → `CrmContactListPage`): a pessoa, quem atende (ela ou o responsável que autorizou), os canais autorizados, as linhas do cartão que ela já pode tomar (com o preço vigente nas oportunidades ou os direitos pendentes nas doses compradas) e o último contato;
  - `POST /crm/contacts` (`CrmContactCreateRequest` → `CrmContact`), com os resultados `CRM_CONTACT_OUTCOMES`, sem texto livre;
  - `GET /crm/contacts` (`CrmContactHistoryQuery` → `CrmContactPage`);
  - `CRM_CONTACT_COOLDOWN_DAYS` (30) e `CRM_REACHED_OUTCOMES`.
- Finalidade de consentimento `vaccine_history_offers` (rótulo "Ofertas pelo histórico vacinal"; lembretes e ofertas pelo histórico de vacinas, decisão C4). Sem termo publicado dela, ninguém a autoriza.
- Origem de consentimento `crm_contact`: a revogação da finalidade inteira quando a pessoa diz no contato que não quer mais receber.
- Permissão `crm.contact` (unidade). `crm.read` passa a dar a lista e o histórico. As duas não são sensíveis (decisão C11: a Recepção trabalha a lista).
- Problemas `crm.not_in_list` (409) e `crm.channel_not_allowed` (422).
- Ações de auditoria `crm.contact_list_viewed` e `crm.contact_registered`.

## 0.8.0 — 2026-11-21 (M08 Registro de aplicações, ADR-0013; parte 1)

Decisões D1–D7 do M08 aprovadas pelo proprietário em 21/11/2026 ("aprovo"). As rotas entram com a API, na parte 2.

### Acrescentado
- `applications.ts`:
  - registro profissional (`ProfessionalRegistry`: conselho, número, UF) e o pedido que o altera;
  - doses nos códigos do Ministério da Saúde (`APPLICATION_DOSES`), locais anatômicos e rótulos;
  - triagem: `ScreeningQuestion` e `ScreeningQuestionnaire`, versionada;
  - opções da aplicação: lotes na ordem FEFO, a triagem em vigor e as doses anteriores;
  - `ApplicationCreateRequest`, `ApplicationReversalRequest`, `VaccineApplication` e a lista do histórico.
- Permissões:
  - `applications.write` (Aplicador e Gerente);
  - `applications.reverse`: aprovação, sensível, só o Gerente e o Administrador;
  - `applications.configure`: só de rede.
- Problemas `application.*`: dose indisponível, lote indisponível, triagem desatualizada ou que impede, registro profissional, responsável do menor, estorno pela mesma pessoa e já estornada.

## 0.7.0 — 2026-11-21 (consulta de CPF no cadastro, ADR-0012)

Decisão do proprietário em 21/11/2026: o CPF vem primeiro no cadastro novo, e a fonte é o Serpro (oficial).

### Acrescentado
- `POST /patients/cpf-lookup` (`patients.write`), com `PatientCpfLookupRequest` (CPF e data de nascimento) e `PatientCpfLookupResult`.
  - A resposta traz `matched`, `fullName`, `socialName`, `situation` e `source`.
  - `matched: false` quando o CPF e o nascimento não conferem.
- `CpfSituation` e `CPF_SITUATION_LABELS`; `CpfLookupSource` (`serpro` ou `simulated`).
- Problema `patient.cpf_lookup_unavailable` (503): a consulta está desligada, fora do ar ou demorou. O cadastro segue à mão.
- O limite próprio da consulta usa `patient.usage_limit_reached`, com `bucket: "cpf_lookup"` na auditoria.

## 0.6.5 — 2026-11-20 (revisão final da 4b: F6 e F7)

Decisão F7 aprovada pelo proprietário em 20/11/2026 ("aprovo a recomendação"); `.ai/reports/etapa4b-revisao-final.md`, seção 3.

### Acrescentado
- `settlementTitleChargesCents(direction, lines)`: o teto da decisão 29 somado nas linhas não estornadas do título e na nova (F6). O livre do desconto + retenções é 5 % do principal de cada linha, somado. O banco faz a mesma conta (migrações `20261120000000_m06_teto_acumulado` e `20261120010000_m06_desconto_a_pagar`).

### Mudado
- **Decisão 29, conta a pagar (F7):** o desconto até 5 % do principal continua livre; acima disso, entra inteiro no teto, somado com os juros e a multa, e só passa com a autorização de outra pessoa. A autorização a pagar passa a cobrir juros + multa + esse desconto.
- `settlementLineChargesCents` vira o caso de uma linha só de `settlementTitleChargesCents` (mesma assinatura).
- `finance.charges_not_authorized` a pagar aponta para `lines.N.interest` quando a linha tem juros ou multa; senão, para `lines.N.discount`.
- Sem mudança no OpenAPI.

## 0.6.4 — 2026-11-18 (revisão da T-0014-r3)

### Acrescentado
- **`SaleRequest`:**
  - `customerKind`;
  - `invoice`, a fatura atual da venda à empresa (vazia na venda a pessoa);
  - `refundPlan[].receivedById`, quem recebeu o pagamento, que não decide a devolução dele (decisão 22).

  A fila de aprovações deixa de ler as vendas.
- **`FinanceTitle` (detalhe):** `amountChangedBy` (`userId`, `name`), quem mudou o valor na conferência, que não aprova (decisão 12).
- O esquema `SaleInvoiceInstallment` passou para antes de `SaleRequest`. O conteúdo não mudou.

## 0.6.3 — 2026-11-16 (pendências baixas da revisão da 4b)

### Mudado
- **`Idempotency-Key` obrigatória nas transições (S6):**
  - títulos: `review`, `approve`, `cancel`, `not-received`, `write-off` e `charges-authorization`;
  - contratos: `activate`, `end` e `cancel`;
  - empresas: `deactivate` e `reactivate`.

  O reenvio devolve o resultado da primeira execução, pelo id. As fachadas do web mandam a chave.
- **Transferências e confirmação do depósito (S7):** a idempotência guarda só o id. A resposta tem nomes e notas, e agora é relida a cada reenvio.

### Acrescentado
- **`CashFlow.noDueIn` e `noDueOut` (N12):** os títulos em aberto sem vencimento (ex.: nota sem duplicatas), à parte da série.
- **Auditoria (S8):** todo evento com unidade grava o CNPJ dela (`audit_events.legal_entity_id`). É só no banco; a resposta da auditoria não muda.

### Não mudado (decisões)
- **N8:** a conta bancária com unidade padrão continua só para os títulos daquela unidade. O movimento da baixa vai para a unidade da conta, e o extrato por unidade ficaria errado. A rede usa a conta sem unidade padrão para os títulos de várias unidades.
- **"Vendido × recebido" das empresas:**
  - o resumo de vendas conta a venda à empresa no vendido;
  - o recebido por operador e por forma é o dinheiro do balcão;
  - a baixa da fatura aparece no fluxo de caixa do Financeiro.

## 0.6.2 — 2026-11-15 (decisões 29 a 32 do proprietário)

Aprovadas em 15/11/2026 ("aprovo recomendações"); seção 5 de `.ai/architecture/M05-M06-vendas-financeiro.md` e seção 3 de `.ai/reports/etapa4b-revisao.md`.

### Acrescentado
- **Decisão 29 (teto da baixa):**
  - `POST /finance/titles/:id/charges-authorization` (`FinanceTitleChargesAuthorizationRequest`: versão, valor máximo, motivo), com `finance.approve` de rede;
  - `FinanceTitle.chargesAuthorization` mostra a autorização;
  - `settlementLineChargesCents()` e `SETTLEMENT_FREE_DEDUCTION_PERCENT` (5 %) fazem a conta;
  - problema novo `finance.charges_not_authorized` (422), no caminho `lines.N.interest` (a pagar) ou `lines.N.discount` (a receber).
- **Decisão 31 (abatimento):**
  - `POST /finance/titles/:id/write-off` (`FinanceTitleWriteOffRequest`: versão, motivo), com `finance.approve` de rede, por outra pessoa;
  - `FinanceTitle.writtenOff` traz o valor, quem, quando e o motivo;
  - o abatido sai do `openAmount`, e o título fica "baixado".
- **Auditoria:** `finance.title_written_off` e `finance.title_charges_authorized`. A baixa registra os encargos e os descontos (`charges`).

### Mudado
- **Decisão 32:** a busca de empresas por texto vai para `POST /client-companies/search` (`ClientCompanySearchRequest`). O `q` sai de `ClientCompanyListQuery`. Na auditoria, o rótulo da empresa e do contrato leva o CNPJ mascarado, sem a razão social.
- **Decisão 30:** a confirmação do depósito com diferença por quem o registrou responde `finance.self_approval`.

## 0.6.1 — 2026-11-15 (Etapa 4b: pedidos da T-0014)

Lacunas que o Codex apontou na T-0014 (`.ai/handoffs/T-0014-codex.md`, seção 5), conferidas pelo Claude.

### Acrescentado
- **`FinanceTitle` (detalhe):**
  - `settlements`: as linhas de baixa do título, da mais antiga à mais nova. Cada linha traz o id (o estorno é por linha), o lote, a data, a conta, os valores e o estorno;
  - `lateCharges`: na fatura de empresa, a multa (%) e os juros de mora (% ao mês) do contrato, só sugeridos na baixa (N24). Nulo nos outros títulos.

  A lista (`FinanceTitleListItem`) não muda.
- **`suggestLateCharges()`:** calcula a multa e os juros sugeridos para a baixa de um título vencido. A multa é uma vez sobre o que falta baixar. Os juros são por dia de atraso, num mês de 30 dias. O arredondamento é meio para cima, uma vez só.

### Mudado
- **`GET /sale-services`:** aceita também `companies.manage`. Quem gere os contratos monta a tabela de preços com os serviços sem precisar ler as vendas. O resto da tabela de vendas continua exigindo `sales.read`.
- **`SaleListItem.companyName` e `payerName` da venda à empresa:** passam a trazer a razão social, como na lista mínima das empresas. O nome fantasia continua no detalhe (`Sale.company.tradeName`).

### Não mudado (decisões)
- **A regra do adquirente não é copiada no título:** o recebível de cartão guarda a taxa e o líquido (`feeAmount`, `netAmount`), calculados pela regra vigente na venda, e a data prevista no vencimento. A tela mostra esses valores.
- **As contas bancárias sem unidade padrão** continuam aparecendo só para quem lê o financeiro de rede (S11). Para a unidade navegar até o extrato de uma conta bancária, a rede define a unidade padrão da conta.

## 0.6.0 — 2026-11-14 (Etapa 4b: empresas clientes, contratos e venda à empresa)

Proposta em `.ai/architecture/M05-M06-vendas-financeiro.md` (2.4.9) e decisões de implementação em `.ai/architecture/C-14-execucao.md`.

### Acrescentado
- **Permissões** (módulo `companies`): `companies.read` (lista mínima e os contratos das unidades com a permissão) e `companies.manage` (sensível, só de rede: cadastro, contato e contratos). O papel Financeiro passa a selecionar o módulo (decisão 8); o Gerente e o Auditor leem.
- **Empresas clientes** (`companies.ts`): `ClientCompany` (detalhe), `ClientCompanyListItem` (lista mínima: CNPJ, razão social, nome fantasia, situação e versão), `ClientCompanyCreateRequest`, `ClientCompanyUpdateRequest` (o CNPJ não muda; `address` substitui o endereço inteiro) e `ClientCompanyListQuery` (`status`, `q`).
  - O contato (`contact`) só vem a quem tem `companies.manage`; para os outros, nulo com `contactHidden`. A leitura do detalhe com contato fica na auditoria (`client_company.contact_viewed`).
  - A busca fica em `GET /client-companies?q=` (CNPJ e razão social são dados da empresa, não pessoais), em vez do `POST …/search` da proposta.
- **Contratos de empresa:** `CompanyContract` (com `prices`, carimbos de criação, ativação, encerramento e cancelamento), `CompanyContractListItem`, `CompanyContractCreateRequest` (nasce rascunho), `CompanyContractUpdateRequest` (só no rascunho; `prices` substitui a lista), `CompanyContractReasonRequest` (encerrar e cancelar) e `CompanyContractListQuery` (`companyId`, `unitId`, `status`).
  - Situações `draft` → `active` → `ended`; `draft`/`active` → `cancelled` só sem venda. Modalidade `prepaid`.
  - Prazo de 0 a 180 dias, de 1 a 12 parcelas, multa até 20 % e juros de mora até 10 % ao mês (sugeridos na baixa).
  - `inForce`: ativo e com hoje (dia da unidade) dentro da vigência; `isContractInForce()` faz a mesma conta.
- **Rotas:** `GET/POST /client-companies`, `GET/PATCH /client-companies/:id`, `POST /client-companies/:id/deactivate|reactivate`, `GET/POST /company-contracts`, `GET/PATCH /company-contracts/:id`, `POST /company-contracts/:id/activate|end|cancel`.
- **Problemas:** `company.cnpj_duplicate`, `company.inactive`, `contract.inactive`, `contract.invalid_transition`, `contract.has_sales` (409); `contract.prices_required` e `contract.item_not_covered` (422).
- **Auditoria:** `client_company.created|updated|deactivated|reactivated|contact_viewed` e `company_contract.created|updated|activated|ended|cancelled`; entidades `client_company` e `company_contract`.

### Venda à empresa (parte 2)
- **`SaleCreateRequest`:** `customerKind` (`person`, o padrão, ou `company`) e `contractId` (obrigatório na venda à empresa). `payerPersonId` passa a ser nulo na venda à empresa.
  - O beneficiário da vacina é obrigatório na venda a pessoa e opcional na venda à empresa (decisão 9). A regra saiu do item (`SaleItemRequest`) para o pedido da venda (`saleDraftIssues`), com o mesmo caminho de erro (`items.N.beneficiaryPersonId`).
  - A troca (`SaleExchangeRequest`) continua exigindo o beneficiário da vacina nova.
- **`SaleUpdateRequest`:** sem `unitId`, `customerKind` e `contractId` (o tipo e o contrato ficam os da criação); `payerPersonId` nulo na venda à empresa.
- **`Sale`:** `company` (empresa e contrato; nulo na venda a pessoa), `billing` (`counter` ou `invoice`) e `invoice` (parcelas da fatura: título, parcela, vencimento, valor, baixado e situação).
- **`SaleListItem`:** `customerKind` e `companyName`. **`SaleListQuery`:** filtro `companyId`; `unpaidOver24h` só pega a venda de balcão.
- **Regras na API:**
  - a venda à empresa exige `companies.read` na unidade e o contrato da unidade, ativo e na vigência, com a empresa ativa (`contract.inactive`, `company.inactive`); preço do contrato (`contract.item_not_covered`);
  - a confirmação trava o contrato e emite a fatura: o total nas parcelas do contrato (os centavos que sobram na primeira), vencendo no dia + prazo e depois mês a mês;
  - sem pagamento no balcão (`sale.invalid_transition`); cancelamento total direto (sem nada baixado) ou pelo pedido com o plano de devolução vazio, que reduz a fatura a partir da última parcela.

### Títulos (parte 3)
- **`finance-titles.ts`:** `FinanceTitle` (detalhe, com os carimbos e a chave PIX mascarada da devolução), `FinanceTitleListItem`, `FinanceTitlePage`, `FinanceTitleList`, `FinanceTitleListQuery` (direção, situação, em aberto, vencidos, origem, unidade, vencimento, contraparte e venda por id), `FinanceTitleCreateRequest` (lançamento manual com parcelas), `FinanceTitleUpdateRequest`, `FinanceTitleCancelRequest` e `FinanceTitlePaymentKey`.
  - Rótulos de direção, origem, contraparte e marcas (`FINANCE_TITLE_FLAGS`, usadas pelas notas da parte 5).
  - `openAmount`, `overdue` (pelo dia da unidade) e `approvalRequired` (a pagar manual, de nota ou do sistema anterior, ainda sem aprovação; decisão 12).
- **Rotas:** `GET/POST /finance/titles`, `GET/PATCH /finance/titles/:id`, `POST /finance/titles/:id/review|approve|cancel|payment-key`.
- **Problema:** `finance.category_required` (422).
- **Auditoria:** `finance.title_created|updated|reviewed|approved|cancelled`; entidade `finance_title`. A leitura da chave usa `finance.payment_key_viewed`.
- **Regras na API e no banco:**
  - edição só dos títulos do Financeiro (manual, nota, sistema anterior), sem baixa; o valor só "a conferir";
  - aprovação só da conta a pagar, por outra pessoa que não lançou nem conferiu; cancelamento do manual e do sistema anterior, sem baixa, por outra pessoa e com motivo;
  - a chave PIX da devolução vem com o nome de quem deve recebê-la (S5), e a leitura fica na auditoria.

### Baixas, transferências e extrato (parte 4)
- **`finance-settlements.ts`:**
  - `SettlementBatchCreateRequest` (conta, data, linhas com principal, juros, multa, desconto e retenções; ajuste do adquirente com categoria e nota acima de R$ 1,00; referência), `SettlementBatch`, `Settlement` e `SettlementReversalRequest`; `settlementLineCents()`;
  - `FinanceTransferCreateRequest` (`transfer` ou `deposit`), `FinanceDepositConfirmRequest`, `FinanceTransfer`, `FinanceTransferPage` e `FinanceTransferListQuery`;
  - `FinanceStatement` (extrato com o saldo só para quem pode, S11), `FinanceMovement` e `FinanceMovementListQuery`.
- **`FINANCE_MOVEMENT_KINDS`:** `settlement` e `settlement_reversal`. **`FINANCE_TITLE_ORIGINS`:** `sale_credit` (crédito da empresa no cancelamento). **`FINANCE_TITLE_FLAGS`:** `approval_waived` (para a parte 5).
- **Rotas:** `POST /finance/settlement-batches`, `GET /finance/settlement-batches/:id`, `POST /finance/settlements/:id/reversal`, `GET/POST /finance/transfers`, `POST /finance/transfers/:id/confirm`, `GET /finance/accounts/:id/movements`.
- **Problemas:** `finance.settlement_exceeds_open` (422) e `finance.title_not_approved` (409).
- **Auditoria:** `finance.settlement_recorded|settlement_reversed|transfer_recorded|deposit_confirmed`; entidades `settlement_batch` e `finance_transfer`.
- **Regras:**
  - baixa agrupada só de uma mesma empresa, fornecedor ou adquirente; débito do adquirente negativo e ajuste só na baixa do adquirente;
  - conta a pagar manual, de nota ou do sistema anterior só depois da aprovação; estorno por outra pessoa (`finance.approve`); a devolução já paga não se estorna;
  - a baixa da fatura alimenta o "pago" da venda à empresa; no cancelamento, o que já foi pago e passa do novo total vira crédito a pagar à empresa (`sale_credit`), e o pedido de cancelamento da venda à empresa não tem plano de devolução;
  - a baixa inteira da devolução por PIX ou transferência a conclui (N8); a do PIX e da transferência do balcão confirma o pagamento.

### Contas a pagar das notas, fluxo de caixa e alertas (parte 5)
- **`StockReceiptCreateRequest.installments`** (duplicatas da nota: número, vencimento e valor; padrão vazio) e `NfeDraft.installments` (o leitor do XML lê `cobr/dup`). A resposta do recebimento não muda (S20).
- **`finance-reports.ts`:** `CashFlowQuery` e `CashFlow` (realizado, previsto, vencidos antes do período, trânsito e as vendas a pessoas só somadas; por dia, semana ou mês, até 400 dias) e `FinanceAlert` (`title_to_review`, `payable_to_approve`, `title_overdue`, `title_flagged`, `refund_to_pay`, `deposit_in_transit`, `counter_pix_unconfirmed`, `acquirer_debit_open`, `ledger_divergence`).
- **Rotas:** `GET /finance/cash-flow` e `GET /finance/alerts`.
- **Problema:** `finance.installments_mismatch` (422).
- **Regras:**
  - o recebimento cria as contas a pagar da nota "a conferir": uma por duplicata (a soma não passa do total; diferente dele, com a marca) ou uma com o total dos itens aceitos, sem vencimento; só bonificação, nenhuma;
  - marcas: recusa na porta, quarentena ou bloqueio, devolução ao fornecedor aprovada, estorno com título pago;
  - aprovação dispensada (decisão 12) quando todos os itens pagos têm pedido aprovado e o total não passa do preço do pedido mais 5 %: a conferência leva direto a "aprovado";
  - o estorno aprovado do recebimento cancela os títulos não pagos.

### Decisão 28: PIX ou transferência do balcão que nunca chegou
- **`FinanceTitleNotReceivedRequest`** e a rota `POST /finance/titles/:id/not-received` (`finance.approve`, rede; outra pessoa, que não recebeu o pagamento).
- **`FINANCE_TITLE_FLAGS`:** `not_received`. **`REFUND_STATUSES`:** `cancelled` (a devolução pendente sobre o pagamento não recebido).
- **Auditoria:** `finance.payment_not_received`.
- **Efeito:** o título é cancelado com a marca, o pagamento é anulado como correção e a devolução pendente é cancelada (com a chave apagada); a venda volta a ter saldo em aberto.

## 0.5.4 — 2026-11-14 (Etapa 4a, decisões 20 a 27 do proprietário)

Decisões no documento da etapa (seção 5) e em `.ai/reports/etapa4a-revisao.md`.

### Mudado
- **`CashSession.closingExpected`** passa a ser nulo enquanto a sessão está em uso (aberta ou em recontagem): o fechamento forçado é às cegas (decisão 20). `GET /cash/sessions/:id/report` de sessão em uso responde `cash.session_active`. O saldo do caixa em uso também sai de `/finance/accounts` para todos.
- **Suprimento** (decisão 21): `POST /cash/sessions/:id/supplies` só pede, com a situação `pending_receipt` e sem mover dinheiro. Outra pessoa (`sales.approve` ou `finance.write`) entrega pelo mesmo `POST /cash/transfers/:id/receive`, com `receivedAmount` igual ao pedido, ou recusa com `0.00` e nota.
- **`CashExpense.duplicateDocument`:** outro lançamento da unidade tem o mesmo número de comprovante (decisão 24).

### Acrescentado
- **Problemas:**
  - `cash.session_active` (409): fechamento forçado de caixa em uso. Vale para sessão de outro dia ou sem movimento há 2 h.
  - `cash.supply_pending` (409): o caixa não fecha com suprimento pendente.
- **Alerta** `cash_supply_to_confirm`.
- **Auditoria** `cash.supply_confirmed`.

### Regras na API (sem mudar a forma)
- **Decisão 22:** quem recebeu o pagamento não aprova a correção nem a devolução dele (`sale.self_approval`).
- **Decisão 23:** quem aprovou o cancelamento não troca a forma da devolução (`sale.self_approval`).
- **Decisão 24:** teto de despesas por sessão de 3× o limite por lançamento (`cash.expense_over_limit`).
- **Decisão 25:** tolerância acima de R$ 10,00 e limite da despesa acima de R$ 1.000,00 só com `admin.settings.manage` (`validation_failed` no campo).
- **Decisão 26:** o recibo nomeia a vacina e o beneficiário só quando ele é o pagador ou dependente dele; senão, "Vacina".
- **Decisão 27:** 24/12 e 31/12 sem expediente bancário na previsão do recebível.

## 0.5.3 — 2026-11-14 (Etapa 4a, revisão independente)

Achados em `.ai/reports/etapa4a-revisao.md`.

### Mudado
- **`CashTransferCreateRequest.note`** passa a ser obrigatória (sangria e suprimento "com nota", 2.4.7; N11).
- **`PixKeySchema`** aceita só os formatos do DICT do Banco Central e normaliza a chave: CPF e CNPJ sem máscara, telefone `+55DDDnúmero`, e-mail e chave aleatória em minúsculas (S17). Texto livre é recusado.
- **`SalesSummary`**:
  - agrupamentos novos `cancellations` (cancelamentos aprovados e vendas canceladas sem pagamento, por quem pediu) e `cash_differences` (sessões fechadas com diferença, por operador);
  - `rows[].refunded` traz o devolvido no período por operador e por forma (nulo nos outros agrupamentos);
  - `total` passa a ter sinal (a falta de caixa é negativa).
  - Ver N7 e N14.
- **`moneyToCents`** aplica o sinal ao número inteiro (`"-5.5"` → −550; antes dava −450).

### Acrescentado
- `SALES_SUMMARY_GROUP_LABELS`, `normalizePixKey` e `isPixKey`.

### Rotas (sem mudar a forma)
- **Impressão:** `POST /sales/:id/receipts/:paymentId/print` e `POST /sale-refunds/:id/receipt/print` exigem `sales.write` (seção 2.3; N5). O recibo de pagamento corrigido é recusado com `sale.invalid_transition` (N4). O comprovante da devolução lista os itens do pedido de cancelamento (N3).

## 0.5.2 — 2026-11-14 (Etapa 4a, C-15a)

### Acrescentado
- **`SaleItem.discount`** (`DiscountValue` ou nulo): o desconto do próprio item como foi informado no rascunho, para a reedição manter o tipo (percentual ou reais) e o valor. O desconto da venda continua em `Sale.saleDiscount`; `discountAmount` segue com o total (o do item mais o rateio).
- **`SaleCurrentPriceList.discountLimitPercent`** (`GET /sale-prices/current?unitId=`): a alçada de desconto de quem consulta, na unidade (a maior dos vínculos da unidade e de rede; sem linha, 0 %), para o aviso antes de confirmar. A confirmação confere de novo com a tabela vigente.
- **`CashSession.openingReview`** (`{ counted, note, reviewed }` ou nulo): a recontagem da abertura feita por quem conferiu; a contagem do operador continua em `openingCounted`.
- **`DiscountValue`**: esquema nomeado do desconto na resposta, também usado em `Sale.saleDiscount` (sem mudança de forma).

## 0.5.1 — 2026-11-14 (Etapa 4a, pacote da T-0012)

### Acrescentado
- **`CashOptions` e `CashOptionsQuery`** (`GET /cash/options?unitId=`, `sales.write` ou `sales.cash.operate`):
  - o que o balcão precisa sem ler o financeiro: caixas da unidade (sem saldo), maquininhas ativas, categorias de despesa ativas, limite da despesa do caixa e se há conta de recebimento do PIX;
  - a rota chega com a C-13.
- **Rotas previstas para a C-13, que as fachadas do web já descrevem:**
  - `POST /sale-requests/:id/withdraw` (o autor retira o pedido);
  - `POST /sales/:id/receipts/:paymentId/print` e `POST /sale-refunds/:id/receipt/print` (impressão conta a 2ª via, por isso POST).
- **OpenAPI com as rotas da C-13** (sem mudança nos esquemas): caixa, vendas, pagamentos, pedidos, devoluções, troca, direitos de dose, recibos, `GET /sales/summary` e `GET /sales/alerts`.

## 0.5.0 — 2026-11-14 (Etapa 4a: M05 vendas e caixa + base do M06; C-12)

Proposta aprovada em 14/11/2026 (`.ai/architecture/M05-M06-vendas-financeiro.md`); livro-razão financeiro no ADR-0011. As rotas chegam com a C-12 (configuração) e a C-13 (vendas e caixa); a venda à empresa, os títulos, as baixas e o fluxo de caixa chegam na 0.6.0 (4b).

### Acrescentado
- **Permissões:**
  - `sales.write`, `sales.cash.operate`, `sales.approve` (sensível) e `sales.prices.manage` (sensível, rede);
  - `finance.write` (sensível), `finance.approve` e `finance.settings.manage` (sensíveis, rede).
- **`APPROVAL_PERMISSION_CODES` e `isApprovalPermission` (decisão 17):**
  - os códigos são `stock.adjust`, `stock.quality.release`, `purchases.approve`, `sales.approve` e `finance.approve`;
  - só quem gerencia usuários da rede concede papel com algum deles, ou gerencia quem os tem;
  - a recusa reaproveita `access.cannot_grant_permission` e `access.cannot_manage_target`, com a regra `approval_network_only` nos detalhes (sem código novo).
- **`finance.ts`:**
  - contas: banco, caixa, cofre e trânsito, com o saldo nulo para quem não pode vê-lo;
  - saldo inicial com controle duplo;
  - configurações da unidade: conta de recebimento, tolerância do caixa e limite da despesa;
  - adquirentes e regras de taxa por inclusão;
  - categorias, com as do sistema;
  - tipos e sinais do razão (`FINANCE_MOVEMENT_SIGNS`);
  - origens e situações dos títulos;
  - `PercentSchema` e `SignedMoneyValueSchema`.
- **`sales.ts`:**
  - serviços vendáveis, preços vigentes e histórico, e alçadas de desconto (padrão da decisão 2);
  - venda a pessoa: rascunho sem preço vindo do cliente, desconto por item e na venda, intenção aplicar agora ou agendar;
  - pagamentos por forma: troco, E2E do PIX obrigatório e NSU;
  - pedidos de desconto, correção e cancelamento, com tudo o que se aprova;
  - devoluções com a chave PIX cifrada e mascarada;
  - direitos de dose, recibos, resumo e alertas.
- **`cash.ts`:**
  - sessão do operador sem o esperado (`CashSessionMine`) e sessão para quem confere;
  - relatório, abertura com revisão, sangria para o cofre com recebimento confirmado, suprimento e despesa;
  - fechamento cego, conferência, recontagem e fechamento forçado.
- **Contas puras em `money.ts`,** usadas pela API e pelo mock, para os centavos fecharem igual:
  - `allocateLargestRemainder`, `splitInstallments`, `percentOfCents` e `effectiveDiscountPercent`;
  - `cancelledDosesValue` e `refundDueCents`.
- **Códigos de erro:** `sale.*` (15), `cash.*` (10) e `finance.*` (9). A aprovação sobre versão velha usa o `resource.version_conflict`, que já existe.
- **Auditoria:** ações `sale_service.*`, `sale_price.created`, `sale_discount_limit.updated`, `sale.*`, `dose_entitlement.beneficiary_changed`, `cash.*` e `finance.*`, e as entidades novas.

## 0.4.5 — 2026-11-13 (M03/M04, decisões 16 a 20 do proprietário)

### Acrescentado
- **`POST /cold-equipments/:id/readings/:readingId/confirm`** (`stock.quality.release`): confirma a correção de uma leitura fora da faixa.
  - Quem registrou a correção não confirma (`stock.self_approval`). Confirmar duas vezes, ou algo que não é correção pendente, dá `stock.request_decided`.
  - `TemperatureReading` ganha `awaitingConfirmation` e `confirmed` (decisão 18). Enquanto houver correção pendente, o alerta `temperature_out_of_range` continua.
  - No banco, só a confirmação muda a leitura (gatilho `temperature_readings_confirmation_guard`, migrações `20261113210000` e `20261113211000`).
- **`stock.opening_closed`** (409): o saldo inicial só vale na implantação da unidade, enquanto ela não tiver movimento que não seja o próprio saldo inicial. A regra vale no pedido e na aprovação (decisão 17).
- **Auditoria `supplier.contact_viewed`:** a leitura do detalhe de um fornecedor com contato (pessoa natural) fica registrada, sem o contato no evento (decisão 19).
- **Auditoria `cold_chain.correction_confirmed`.**

### Alterado
- **`StockReceiptCreateRequest`:** bonificação ou doação também exige `withoutOrderReason`, com a mensagem "Explique a bonificação ou doação (quem doou e por quê)" (decisão 16).
- **Horário do alerta de temperatura atrasada:** continua em 12 h, provisório (decisão 20).

## 0.4.4 — 2026-11-13 (M03/M04, revisão final independente)

### Acrescentado
- **`StockRequest.supplier`** (`{ id, name, cnpj }` ou nulo, sem o contato): na devolução, o fornecedor que recebe as doses, com ou sem recebimento vinculado. Antes a fila de aprovações não tinha como mostrá-lo sem recebimento (pedido da T-0010).

### Alterado (revisão final independente da Etapa 3)
- `POST /stock/blocks/:id/release` exige `Idempotency-Key`: é liberação parcial sem versão, e uma repetição de rede liberava duas vezes;
- encerrar um recolhimento não libera doses que outro recolhimento ativo do mesmo lote segura. Elas também voltam ao bloqueio de qualidade quando a entrada chegou fora da faixa ou de fornecedor em quarentena;
- limite diário de perda e liberação de bloqueio serializados (corridas);
- correção de validade: lote recolhido não muda; quem aprova precisa de `stock.adjust` em todas as unidades com saldo do lote; a auditoria guarda o lote e as datas antes e depois;
- falta no inventário sai do disponível e depois dos bloqueios do lote;
- total da nota com recusas: a soma do que entrou não passa do total;
- a correção de uma leitura de temperatura pode vir depois das 24 h, mantendo o horário da leitura corrigida;
- a visão da rede mostra a unidade zerada que tem mínimo;
- alertas de recebimento sem pedido, com bonificação ou com preço acima só para quem tem `stock.adjust`;
- `stock.conversion_invalid` aponta `items.N.lots.0.doses`;
- licença do fornecedor no fuso da unidade do pedido;
- a leitura do XML recusa DOCTYPE e ENTITY;
- encerrar o segundo recolhimento ainda confere a qualidade da entrada: a transferência entre recolhimentos guarda o recebimento de origem.

## 0.4.3 — 2026-11-13 (M04, C-10)

### Acrescentado
- **Rotas publicadas (C-10):**
  - `/stock/*`:
    - resumo, saldo FEFO, visão da rede e razão;
    - recebimento pela NF-e;
    - pedidos com controle duplo (estorno, devolução, saldo inicial, correção de validade);
    - perdas, bloqueios e recolhimentos;
    - alertas;
    - inventário cego;
    - mínimos;
  - `/cold-equipments/*`: equipamentos, leituras e correção de leitura.
- **`GET /stock/receipts/options?unitId=&issuerCnpj=`** (`stock.receive` na unidade; `StockReceiptOptions`):
  - o Aplicador recebe, mas não tem `suppliers.read` nem `purchases.read` (2.3);
  - a rota devolve só o que o formulário precisa:
    - o fornecedor do CNPJ do emitente, com situação e licença e sem o contato;
    - os itens com saldo a receber dos pedidos `approved`, `sent` e `partially_received` desse fornecedor na unidade, com o preço da embalagem para o destaque de preço acima do pedido;
  - fornecedor não cadastrado: `supplier: null`; inativo: sem itens.

### Regras da API (sem mudança de esquema)
- **Estorno do recebimento:** o pedido volta para `partially_received`, `sent` ou `approved` (o gatilho `purchase_orders_guard` passa a aceitar essas voltas).
- **Inventário:**
  - o esperado é capturado na hora de cada contagem;
  - enquanto a contagem está aberta, o esperado e a diferença vêm nulos;
  - depois, só os vê quem tem `stock.adjust` **e não contou** (C-11, paridade com a T-0009). Assim, se o inventário for cancelado, a próxima contagem de quem contou continua cega;
  - **quem contou** inclui quem teve a contagem substituída por outra pessoa: o inventário guarda todos (`counter_ids`, migração `20261113190000_c11_inventario_quem_contou`), e nenhum deles aprova (`stock.self_approval`; o gatilho do banco também recusa).
- **Leitura de temperatura:**
  - só dentro de uma janela de 24 horas (`stock.reading_out_of_window`);
  - a correção grava uma nova leitura (`correctsId`), sem apagar a errada;
  - alerta de registro atrasado após 12 horas.
- **Lote em recolhimento ativo** (revisão independente da T-0009). Nenhuma dose volta ao disponível:
  - liberar qualquer bloqueio do lote responde **`stock.lot_recalled`** (409, código novo); as doses saem quando o recolhimento termina, e o descarte continua pela perda;
  - a perda rejeitada e a sobra de inventário passam a um bloqueio novo do recolhimento.
- **Conferência do razão:** os alertas mostram na hora o `ledger_divergence` (`stock_ledger_divergences()`). A rotina diária de conferência fica para a implantação (C-11).

## 0.4.2 — 2026-11-13 (M03/M04, revisão independente da T-0008)

### Alterado
- **`normalizeCatalogName`** (novo) passa a gerar a chave do nome da vacina (`vaccines.name_key`) e a busca por nome:
  - minúsculas, sem acento, **com os dígitos**;
  - antes era `normalizePersonName`, que descartava os números: "HPV4" e "HPV9", "Pneumocócica 13-valente" e "23-valente" viravam a mesma vacina, e buscar "13" achava todas;
  - o nome precisa ter ao menos 2 letras ou números na forma normalizada ("1." dava erro 500 pelo CHECK do banco).
- **`SupplierPageSchema`** passa a listar **`SupplierListItem`**, sem `contactName`, `contactEmail` e `contactPhone`:
  - o contato do fornecedor é dado de pessoa natural (LGPD, minimização);
  - a escolha do fornecedor no pedido não precisa dele; só o detalhe (`GET /suppliers/:id`) o traz.

## 0.4.1 — 2026-11-13 (M03, C-09)

### Acrescentado
- **Rotas publicadas (C-09):**
  - `/purchase-orders`:
    - lista com cursor (número decrescente), filtros e a fila `awaitingMyApproval=true`;
    - rascunho com `Idempotency-Key` obrigatório;
    - detalhe com `allowedActions`, `approvalBlockedBy` e `splitOrderWarning` calculados para o usuário atual;
    - alteração do rascunho;
    - `submit`, `approve`, `reject`, `send`, `cancel` e `close`;
  - `GET/PUT /settings/purchase-approval-limits` (`admin.settings.manage` de rede).
- **Regras da API** (sem mudança de esquema):
  - as permissões valem na unidade DO pedido;
  - fornecedor com licença vencida ou sem validade recusa pedido novo, a submissão e a aprovação;
  - a rejeição põe quem submeteu entre os autores (ele continua sem aprovar);
  - o aviso de pedido fracionado aparece para quem aprova dentro da alçada quando a soma dos pedidos do fornecedor na unidade em 30 dias passa dela.

## 0.4.0 — 2026-11-12 (M03/M04, C-08)

### Acrescentado
- **Permissões (13 códigos; o catálogo vai de 20 para 33):**
  - **estoque:**
    - `stock.receive`, `stock.loss`, `stock.block`, `stock.count`, `stock.settings.manage`, `stock.temperature.record`;
    - sensíveis: `stock.quality.release` e `stock.adjust`;
    - sensíveis e só de rede: `stock.recall.manage` e `stock.catalog.manage`;
  - **compras e fornecedores:** `purchases.write`, `purchases.approve` (sensível) e `suppliers.manage` (só de rede).
  - Todo código de escrita tem o `<módulo>.read` do mesmo prefixo (regra 0.3.3 e rollout do seed).
- **Módulos novos:**
  - `money.ts`: valores como texto decimal, contas em inteiros, custo de aquisição e por dose, variação de preço;
  - `nfe.ts`:
    - chave de acesso com CNPJ alfanumérico e dígito verificador;
    - conferência com emitente, série e número;
    - lote normalizado;
    - validade "mês/ano";
    - unidade comercial;
    - rascunho lido do XML;
  - `catalog.ts`: vacinas e apresentações, GTIN e registro ANVISA, fatores travados no primeiro uso;
  - `suppliers.ts`: fornecedores e situação da licença sanitária;
  - `purchases.ts`: pedido, tabela de transições, alçadas e o padrão da decisão 4;
  - `stock.ts`:
    - saldo, resumo por vacina, visão da rede e livro-razão com os sinais por tipo;
    - recebimento (vários lotes por item, sem pedido, bonificação, recusas);
    - pedidos com controle duplo (`/stock/requests`: estorno, devolução, perda acima do limite, saldo inicial, correção de validade);
    - perdas, bloqueios identificados e recolhimentos;
    - inventário cego, mínimos, cadeia de frio e alertas.
- **Comuns (`common.ts`):** `booleanQuery` (texto `'true'`/`'false'` na query, também na saída), `PersonStampSchema`, `ReasonStampSchema`, `VersionSchema`, `onlyDigitsText`, `hasOneDecimal`.
- **Erros (`PROBLEM_CODES`):** `catalog.*`, `supplier.*`, `purchase.*` e `stock.*` (seção 4.4 do documento do M03/M04, mais `stock.request_decided`, `stock.equipment_locked` e `stock.reading_out_of_window`).
- **Auditoria:** ações de vacina, apresentação, fornecedor, alçadas, pedido, estoque e cadeia de frio, com rótulos pt-BR e 11 tipos de entidade.
- **Rotas publicadas (C-08):** `/vaccines`, `/vaccine-products` e `/suppliers` (lista com cursor, detalhe, cadastro com `Idempotency-Key` obrigatório, alteração com `version`, desativar/reativar com `version`). As rotas de compras e estoque entram com a C-09 e a C-10, sobre os esquemas já publicados aqui.

## 0.3.4 — 2026-11-12 (M02, sessão para a revisão final)

### Acrescentado
- **`SessionUnit.legalEntityCnpj`:** o CNPJ de cada unidade. Com ele, a tela de consentimento prefere a versão do termo que nomeia o CNPJ da unidade ativa; a API recusa autorização em termo que não o nomeia.
- **`SessionContext.networkPermissions`:** as permissões que vêm de vínculo de rede. A tela mostra "Reativar" para óbito e para cadastro duplicado só a quem a API vai aceitar. É UX: a API confere de novo.

## 0.3.3 — 2026-11-12 (M02, revisão independente final)

### Alterado
- **`classifyPatientQuery`** (busca por nome):
  - palavras de 1 letra são ignoradas;
  - o termo precisa de ao menos uma palavra com 3 ou mais letras.
  - Antes, `"a a a"` contava 3 letras e virava três `LIKE '%a%'`, achando quase todo mundo. Junto com o filtro de data, isso servia para varrer a base dia a dia (achado S4).
- **Papéis (`CreateRoleRequest`, `UpdateRoleRequest`):** `patients.write` e `patients.identifiers.reveal` só junto com `patients.read` (erro em `permissions`). Um papel personalizado com "mostrar documentos" e sem "consultar" não lê cadastros, mas mostrava CPFs pelos ids vistos na auditoria (achado S9).

## 0.3.2 — 2026-11-12 (M02, regra de revogação parcial)

### Alterado (comportamento da API, sem mudança de esquema)
- **`POST /patients/:id/consents`** passa a ter três tipos de registro:
  - **revogação total** (`channels: []`): sempre aceita;
  - **revogação parcial:** só retira canais e repete quem autorizou e o termo do último registro da finalidade. Outro termo → `consent.term_invalid`;
  - **autorização:** todo o resto, com todas as regras.
- **Por quê:** a revisão independente da T-0006 mostrou que uma "revogação parcial" em nome de outra pessoa regravava os canais restantes como autorização dela. Por exemplo, a autorização da mãe, sem efeito depois dos 18 anos, virava autorização "do próprio titular", sem que ele tivesse autorizado.

## 0.3.1 — 2026-11-12 (M02, ajuste antes da C-06)

### Acrescentado
- **Rotas publicadas (C-06):** as 17 rotas do mapa da 0.3.0 entram no `openapi.json` (`/patients/**` e `/consent-terms/**`), com `Idempotency-Key` **obrigatório** em `POST /patients`, `POST /patients/:id/guardians` e `POST /patients/:id/consents`.
- **CSRF também no GET das rotas de paciente** (`x-sl-requested-with: fetch`; `Sec-Fetch-Site: cross-site` recusado): o cliente do web passa a enviar o cabeçalho em toda requisição.
- **`PatientUpdateRequest.guardians`** (opcional, 1 a 4 `GuardianInput`): vínculos novos gravados na mesma transação da alteração, com `acknowledgedDuplicateIds` para os responsáveis novos. É o caminho exigido pela regra 2.4.4 quando a nova data de nascimento torna a pessoa menor sem responsável legal ("a mesma alteração precisa trazer o responsável"); sem ele, a correção de uma data digitada errada ficava sem saída. `acknowledgedDuplicateIds` sozinho não conta como alteração.

## 0.3.0 — 2026-11-12 (M02 — Pacientes e clientes)

Contratos do M02, aprovados pelo proprietário em 12/11/2026 (`.ai/architecture/M02-pacientes-clientes.md`, seções 2.4 e 4). Os esquemas entram agora (C-05); as rotas, e com elas os `paths` do `openapi.json`, entram na C-06. Até lá, este mapa e os esquemas Zod são a referência para os mocks da T-0005 e da T-0006. Todas as rotas de paciente exigem sessão completa, `X-Unit-Id` e o cabeçalho anti-CSRF, **também no GET**.

### Acrescentado
- **Validadores brasileiros (`br.ts`):**
  - `CpfSchema` (com ou sem máscara → 11 dígitos), `isValidCpf`, `formatCpf`, `maskCpf` (`•••.•••.•••-25`, só os verificadores);
  - `CnsSchema` (regra oficial: definitivo 1/2 com `000`/`001`, provisório 7/8/9, soma ponderada divisível por 11), `isValidCns`, `formatCns`, `maskCns`;
  - `PhoneNumberSchema` (DDD + número, ou internacional com `+` → E.164), `normalizePhone`, `formatPhone`, `BR_AREA_CODES`;
  - `CepSchema` (8 dígitos), `formatCep`.
- **Pessoas (`patients.ts`):**
  - pedidos: `PatientCreateRequest` (responsáveis existentes ou novos, consentimentos iniciais e `acknowledgedDuplicateIds`), `PatientUpdateRequest` (parcial, com `version`), `PatientSearchRequest` (termo **ou** documento estrangeiro, no corpo), `PatientDuplicateCheckRequest`, `PatientInactivateRequest`, `PatientReactivateRequest`, `GuardianLinkRequest`, `GuardianLinkUpdateRequest`, `GuardianLinkEndRequest`;
  - respostas: `Patient`, `PatientListItem`, `PatientSearchResult` (`truncated`), `PatientRecentList`, `PatientDuplicateCheckResult`, `PatientDuplicateCandidate`, `PatientIdentifiers`, `GuardianLink`, `DependentLink`, `PatientRef`, `PatientPendingIssue`;
  - catálogos com rótulos pt-BR: `PATIENT_SEX`, `GUARDIAN_RELATIONSHIPS` (com quando cada parentesco pode ser legal), `FOREIGN_DOCUMENT_TYPES`, `INACTIVATION_REASONS`, `PATIENT_PENDING_ISSUES`, `DUPLICATE_REASONS`;
  - funções puras com a regra da API: `ageOn`, `isMinorOn`, `canRelationshipBeLegal`, `isLegalRelationshipValidFor`, `normalizePersonName`, `classifyPatientQuery`.
- **CPF obrigatório para todos (decisão 4):** na criação, `cpf`, ou `foreignDocument`, ou `cpfPending: true` ("ainda sem CPF", só para menor; gera a pendência `cpf_pending_minor`). Vale também para o responsável novo do mesmo corpo (`guardians.N.newGuardian.cpf`).
- **Consentimentos (`consents.ts`):** `ConsentRecordRequest` (conjunto completo de canais depois do registro; termo obrigatório quando há canal), `InitialConsentInput` (`givenByGuardianIndex`), `ConsentEvent` (com `origin`: registrado na tela ou unificação de duplicados), `ConsentStatus` (com `canContact` e `blockedBy`), `PatientConsents`; termos: `ConsentTerm` (com `controllers` e `controllersOutdated`, decisão 9), `ConsentTermList`, `ConsentTermDraftRequest`; catálogos `CONSENT_PURPOSES`, `CONSENT_CHANNELS`, `CONSENT_METHODS`, `CONTACT_BLOCK_REASONS`.
- **Permissões:** `patients.write` e `patients.identifiers.reveal` (não sensíveis, de unidade). Os papéis do sistema que as recebem estão na seção 2.3 do M02; nos tenants existentes, o seed as concede uma vez (seção 3.6).
- **Códigos de `Problem`:** `resource.version_conflict` (409, campo `version`), `patient.cpf_duplicate`, `patient.cns_duplicate`, `patient.foreign_document_duplicate` (409), `patient.possible_duplicate` (409), `patient.guardian_required` (422), `patient.guardian_invalid` (422), `patient.last_legal_guardian` (409), `patient.inactive` (409), `patient.invalid_duplicate_target` (422), `patient.usage_limit_reached` (429), `consent.guardian_required` (422), `consent.term_invalid` (422).
- **`Problem`:** campos opcionais `existingId` (nos códigos de identificador duplicado) e `duplicates` (em `patient.possible_duplicate`). O `ProblemSchema` passou de `common.ts` para `problem.ts` (mesma exportação no pacote).
- **Auditoria:** 16 ações `patient.*` e `consent_term.*` com rótulos; tipos de entidade `patient`, `patient_guardian` e `consent_term`. Eventos de paciente têm `entityLabel` nulo.
- **`SecuritySettings`:** `mfaRequiredForAll` (decisão 8) e os limites de uso por usuário (`patientSearchesPerHour`, `patientIdentifierMissesPerDay`, `patientViewsPerDay`, `identifierRevealsPerHour`, `identifierRevealsPerDay`), com a regra "por hora não passa do por dia". A tela de configurações do M01 continua funcionando; os campos novos entram na T-0006.

### Rotas (C-06)
| Rota | Permissão | Corpo → resposta |
|---|---|---|
| `POST /patients/search` | `patients.read` | `PatientSearchRequest` → `PatientSearchResult` |
| `GET /patients/recent` | `patients.read` | → `PatientRecentList` |
| `POST /patients/duplicate-check` | `patients.write` | `PatientDuplicateCheckRequest` → `PatientDuplicateCheckResult` |
| `POST /patients` | `patients.write` | `PatientCreateRequest` → `Patient` (201, `Idempotency-Key` obrigatório) |
| `GET /patients/:id` | `patients.read` | → `Patient` |
| `PATCH /patients/:id` | `patients.write` | `PatientUpdateRequest` → `Patient` |
| `POST /patients/:id/reveal-identifiers` | `patients.identifiers.reveal` | → `PatientIdentifiers` (`no-store`) |
| `POST /patients/:id/inactivate` | `patients.write` | `PatientInactivateRequest` → `Patient` |
| `POST /patients/:id/reactivate` | `patients.write` | `PatientReactivateRequest` → `Patient` |
| `POST /patients/:id/guardians` | `patients.write` | `GuardianLinkRequest` → `GuardianLink` (201, `Idempotency-Key`) |
| `PATCH /patients/:id/guardians/:linkId` | `patients.write` | `GuardianLinkUpdateRequest` → `GuardianLink` |
| `POST /patients/:id/guardians/:linkId/end` | `patients.write` | `GuardianLinkEndRequest` → `GuardianLink` |
| `GET /patients/:id/consents` | `patients.read` | → `PatientConsents` |
| `POST /patients/:id/consents` | `patients.write` | `ConsentRecordRequest` → `ConsentEvent` (201, `Idempotency-Key`) |
| `GET /consent-terms` | `patients.read` | → `ConsentTermList` |
| `POST /consent-terms` | `admin.settings.manage` (rede) | `ConsentTermDraftRequest` → `ConsentTerm` (201) |
| `POST /consent-terms/:id/publish` | `admin.settings.manage` (rede) | → `ConsentTerm` |

## 0.2.2 — 2026-11-11 (M01 — revisão final de segurança)

Correções dos achados de segurança da revisão independente final (S1–S9, F-IP). Acréscimos compatíveis nos esquemas, mais uma mudança de comportamento em `POST /auth/mfa/enroll` (passa a pedir a senha atual fora do primeiro acesso) que o web já trata.

### Acrescentado
- **`MfaEnrollRequest { currentPassword?: string }`** — corpo **opcional** de `POST /auth/mfa/enroll` (1–256 caracteres). Sem corpo vale `{}`. `MFA_ENROLL_PASSWORD_WINDOW_MINUTES = 10`.
- **`PendingAuthStepSchema`** (`mfa_required` | `password_change_required` | `mfa_enrollment_required`) e **`SessionSummary.pendingStep`** (nulo = sessão completa) em `GET /me/sessions`.
- Códigos de `Problem`: **`auth.password_confirmation_required`** (403, campo `currentPassword`: "Confirme sua senha atual para continuar.") e **`auth.mfa_locked`** (423: MFA bloqueado até o administrador redefini-lo).
- Ações de auditoria (com rótulos em `AUDIT_ACTION_LABELS`): **`auth.password_verified`** (senha certa com passo pendente; `changes.pendingStep`) e **`auth.mfa_locked`** (teto de falhas seguidas do MFA; `changes.failedAttempts`).

### Comportamento (API)
- **Bloqueio do login por e-mail × origem (S1).** A origem é o dispositivo confiável **válido** do titular ou, sem ele, o IP (IPv6 agrupado pelo prefixo /64). 10 senhas erradas → `auth.account_locked` (423) por 15 min **só daquela origem**; de todas as origens, só atraso progressivo (1, 2, 4, 8 s a partir de 5 falhas), nunca bloqueio da conta. Dispositivo confiável válido + senha certa entram com o IP bloqueado. As mesmas regras para e-mail sem conta (a resposta não revela se ele existe). `changes.scope` (`ip` | `device` | `mfa`) nos eventos `auth.login_failed` e `auth.account_locked`; `changes.ipLocked` em `auth.mfa_trusted_device_used` quando o dispositivo passou com o IP bloqueado.
- **Saiu o limite por e-mail de qualquer IP** (20/min, `auth-email`): era outra forma de manter o login de alguém recusado só com o e-mail. Ficam o limite por IP (por rota) e por sessão.
- **Senha atual numa sessão aberta conta na sessão**, não no login (`PUT /me/password` e `POST /auth/mfa/enroll`): na 10ª errada a sessão é encerrada — **`auth.session_expired`** com `detail` (antes `auth.account_locked` e bloqueio da conta). O bloqueio do login nunca recusa uma sessão autenticada. `PUT /me/password` deixa de documentar `auth.account_locked`.
- **Primeira recusa por janela (S7):** só a primeira tentativa recusada de cada janela de bloqueio gera `auth.login_failed` (`reason: account_locked`).
- **MFA com teto (S8):** falhas **seguidas** (não zeram com o tempo nem com novo login; zeram com o código certo ou o reset do MFA). A cada 10, `auth.account_locked` com janela que dobra (15, 30, 60, 120 min); na 50ª, **`auth.mfa_locked`** até `POST /users/:id/reset-mfa` (ou `admin:recover`). A nova senha provisória libera a janela temporária, não o teto. O dispositivo confiável válido continua dispensando o código.
- **Cadastro do MFA (S2):** `POST /auth/mfa/enroll` exige `currentPassword`, **exceto** na sessão pré-auth do primeiro acesso (passo `mfa_enrollment_required`) com a senha conferida há até 10 min. Sessão completa (MFA opcional), sessão rebaixada ao passo do cadastro e substituição de um cadastro pendente de **outra** sessão exigem a senha → `auth.password_confirmation_required`; senha errada → `auth.current_password_invalid` (422). Só a sessão que iniciou o cadastro confirma (`/confirm` de outra sessão → `auth.mfa_invalid`). **Confirmar o cadastro encerra as outras sessões e revoga os dispositivos confiáveis anteriores** do usuário (`changes.sessionsRevoked`/`devicesRevoked` em `auth.mfa_enrolled`).
- **Sessões aguardando passo (S5):** `GET /me/sessions` lista também as sessões pré-auth (senha conferida, passo pendente) com `pendingStep`; o titular as encerra por `DELETE /me/sessions/:id`.
- **`/lookups/users` (S3):** a busca por e-mail vale só entre os usuários que o operador gerencia; quem só tem `admin.audit.read` busca pelo nome.
- **`X-Request-Id` (S4):** sempre gerado pela API (o do cliente é ignorado); o web descarta o do navegador no repasse.
- **Configurações (S6):** reduzir a duração máxima ou a inatividade encurta **já** as sessões completas abertas (`expires_at = LEAST(expires_at, created_at + máximo)`, `idle_expires_at = LEAST(idle_expires_at, last_seen_at + inatividade)`); `changes.sessionsShortened` em `settings.security_updated`.
- **Endurecimento (S9):** corpo grande demais → 413 e `Content-Encoding`/charset não suportado → 415 (`validation_failed` com `detail`, sem 500); sem `NODE_ENV` a API só sobe com `APP_ORIGIN` HTTP de loopback, origem HTTPS exige `NODE_ENV=production` e produção exige HTTPS fora de loopback; cookies `__Host-`/`Secure` também quando `APP_ORIGIN` é HTTPS; limites por IP agrupam IPv6 por /64.
- **`ipHint` (F-IP):** IPv6 expandido antes de mascarar (`::1` → `0:0:x:x`; `2804::abcd` → `2804:0:x:x`).
- **`User.lockedUntil`** (painel) passa a ser o bloqueio por tentativas mais longo ainda vigente da conta: a janela do MFA ou um bloqueio do login por origem. A nova senha provisória libera os bloqueios do login de todas as origens.

### Web
- A tela de cadastro do MFA (primeiro acesso, sessão rebaixada e "Ativar MFA" em Meu perfil) pede a **senha atual** quando a API responde `auth.password_confirmation_required` e repete o cadastro com ela (`startMfaEnrollment({ currentPassword })`).
- Meu perfil marca as sessões com `pendingStep` ("Aguardando o código do MFA: a senha foi digitada corretamente…").
- O repasse `/api/*` descarta `X-Request-Id`.

## 0.2.1 — 2026-11-11 (M01 — pendências finais antes da homologação)

Só acréscimos compatíveis; nenhuma rota ou esquema existente mudou de forma.

### Acrescentado
- **`GET /lookups/assignable-roles/by-unit?unitIds=network,<uuid>,...`** (`admin.users.manage`, mesmo acesso e `X-Unit-Id` de `GET /lookups/assignable-roles`): papéis concedíveis de várias entradas numa chamada. A tela de usuários fazia uma chamada por unidade (+ rede), duas vezes por carregamento, e gastava o limite global de 300/min.
  - Query `AssignableRolesByUnitQuerySchema`: `unitIds` obrigatório, de 1 a `ASSIGNABLE_ROLES_BATCH_MAX` (50) entradas separadas por vírgula, sem repetição (`validation_failed` em `unitIds`, ou em `unitIds.N` para a entrada fora do formato); cada entrada é um UUID de unidade (qualquer caixa; sai em minúsculas) ou `ASSIGNABLE_ROLES_NETWORK` (`network`) para os papéis de rede.
  - Resposta `AssignableRolesByUnit { items: AssignableRolesForUnit[] }`, com `AssignableRolesForUnit { unitId: uuid | null; roles: RoleOption[] }`: um item por entrada, **na ordem pedida** (`unitId: null` = rede); papéis em ordem de nome.
  - **Mesma regra** da rota de uma unidade, entrada a entrada (a rota antiga passou a ser o lote de uma entrada só, e a suíte de isolamento compara as duas para cada nível de operador): unidade inexistente, de outra rede, inativa ou que o operador não gerencia → `roles: []`; rede → `[]` para quem não tem `admin.users.manage` de rede; papéis filtrados pela concessão 3.6.2. A rota `GET /lookups/assignable-roles` continua.
  - Web: `assignableRolesByUnit([null, ...unidades])` na fachada (`features/admin/data.ts`), com uma chamada por bloco de 50 entradas; a lista de usuários, o editor de criação e o detalhe fazem **uma** chamada de papéis por carregamento.
- **`PATCH /roles/:id` e `POST /roles` — `detail` nas recusas `access.cannot_grant_permission`** do editor de papéis (o título do catálogo fala de concessão de vínculo, "nesta unidade"): "Um papel só pode receber permissões que você tem em vínculo de rede." (inclusão) e "Este papel tem permissões que você não tem na rede. Só quem tem todas elas pode alterar as permissões dele." (retirada). `errors` em `permissions` sem mudança. Web: o editor de papéis mostra a mensagem de `errors[permissions]` (inclusive a do 409 `access.last_admin`) junto da matriz de permissões e o `detail` como mensagem geral; `problemFieldErrors` só usa o campo padrão do catálogo (`memberships` neste código) quando a resposta não aponta nenhum campo.

## 0.2.0 — 2026-11-06 (M01 — Núcleo administrativo)

Contratos do M01, aprovados pelo proprietário com os ajustes de 06/11/2026 (sem e-mail, senha provisória de 72 h, MFA com dispositivo confiável de 4 h) e corrigidos após a revisão adversária. Documento de referência: `.ai/architecture/M01-nucleo-administrativo.md` (seções 2.4, 3.6 e 4). Os controllers ainda não existem: o `openapi.json` gerado só ganha estes `paths` na C-02/C-03; até lá, o mapa abaixo é a referência para os mocks da T-0002 e da T-0003.

> **C-02 (06/11/2026):** `/auth/*` e `/me/*` implementados e publicados no `openapi.json` (sem mudança nos esquemas de `@sl/contracts`). Cada rota documenta os códigos de `Problem` que pode devolver; o corpo de erro sai como `application/problem+json` e o documento também o publica como `application/json` (para o `openapi-fetch` tipar o `error`). Cookies: `sl_session`/`sl_mfa_trust` em desenvolvimento, `__Host-sl_session`/`__Host-sl_mfa_trust` em produção.
>
> **C-02, revisão 1 (06/11/2026), sem mudança nos esquemas:** `PUT /me/password` passa a documentar `auth.account_locked` (423): a senha atual errada conta para o bloqueio da conta (mesma contagem do login) e, na 10ª falha, a sessão usada é encerrada. Sessão completa sem MFA cumprido de quem passou a ter papel com permissão sensível volta ao passo do MFA: qualquer rota de sessão completa responde 403 `auth.mfa_enrollment_required` ou `auth.mfa_required` (já documentados) e o cookie de sessão é renovado. `POST /users/:id/reset-mfa` (C-03) encerra também as sessões do usuário. `/auth/mfa/verify` e `/me/password` ganham limite por sessão (429 `auth.rate_limited`). Falhas de login (401/423) respondem com piso de tempo (~400 ms).

> **C-03 (06/11/2026), sem mudança nos esquemas:** rotas de administração implementadas e publicadas no `openapi.json` (`/legal-entities`, `/units`, `/users`, `/users/:id/memberships`, `/roles`, `/permissions`, `/lookups/*`, `/audit-events`, `/settings/security`), cada uma com os códigos de `Problem` que pode devolver. Comportamentos que o web precisa conhecer:
> - **`Idempotency-Key`** (cabeçalho opcional, 8–255 caracteres ASCII visíveis, vale 24 h por usuário) em `POST /legal-entities`, `/units`, `/roles`, `/users` e `/users/:id/reset-password`. Repetição com o mesmo corpo devolve a resposta original (CNPJ, unidade, papel); nas respostas com senha provisória (`/users`, `reset-password`) a repetição responde `conflict.idempotency` em vez de reenviar a senha. Mesma chave com outro corpo/rota, ou enquanto a primeira roda → `conflict.idempotency`. Falha da operação libera a chave. Chave malformada → `validation_failed` em `Idempotency-Key`.
> - **Paginação:** cursores opacos; ordem por nome (CNPJs pela razão social) e, na auditoria, por `(occurredAt, id)` decrescente, estável mesmo com eventos novos entre as páginas. Cursor malformado ou de outra lista → `validation_failed` em `cursor`. Buscas `q` tratam `%` e `_` como texto; em `/legal-entities` também acham o CNPJ digitado com máscara.
> - **`/users`:** `admin.users.manage` é conferida na unidade da requisição (`X-Unit-Id` ou ativa); o gerente vê e gerencia os usuários das unidades em que tem a permissão (as demais respondem `resource.not_found`). O filtro `unitId` inclui quem tem vínculo de rede. Erros de vínculo: `validation_failed` em `memberships.N.roleId|unitId` (papel/unidade inexistente ou escopo incoerente), `access.unit_not_allowed` em `memberships.N.unitId` (unidade inativa), `access.cannot_grant_permission` em `memberships.N.roleId`. Nova senha provisória também libera um bloqueio por tentativas. Toda recusa das regras 3.6 gera `auth.access_denied` com `changes.rule`.
> - **`/roles`:** além do contrato, só entram permissões que o operador tem em vínculo de rede (`access.cannot_grant_permission` em `permissions`) — impede que quem só gerencia papéis amplie o próprio papel. Papel do sistema: renomear ou mudar a descrição → `role.system_immutable` (repetir o nome atual é aceito). Mudança de permissões que deixaria a rede sem administrador ativo → `access.last_admin`.
> - **`/units/:id/deactivate`:** a última unidade ativa da rede não é desativada (`validation_failed` com `detail`): sem nenhuma, ninguém teria contexto de trabalho.
> - **`/audit-events`:** sem `to` vale o momento atual; sem `from`, os 366 dias anteriores a `to` (erros em `from` quando só ele é informado). `actor.name` vem do cadastro atual; `unitName`/`entityLabel` são os gravados no evento.
> - **`/lookups/users`:** aceita `admin.users.manage` **ou** `admin.audit.read`; com a auditoria, busca em toda a rede.

> **Suíte de isolamento (06/11/2026), sem mudança nos esquemas de `@sl/contracts`** — só o `openapi.json` e os tipos gerados:
> - **`X-Unit-Id`** (`UNIT_HEADER`, `x-unit-id`) passa a constar como cabeçalho **opcional** (UUID) em toda operação que aceita sessão completa (44 operações: `/me/*`, administração, lookups e `/auth/mfa/enroll` + `/confirm`). O comportamento não mudou: sem o cabeçalho vale a unidade ativa; unidade sem vínculo, inativa, de outra rede ou valor que não é UUID → 403 `access.unit_not_allowed` (auditado). Rotas públicas e as só de passo do login continuam ignorando o cabeçalho e não o anunciam. No cliente tipado, `params.header` é opcional: chamadas existentes não mudam.
> - Códigos que as rotas já devolviam e não estavam documentados: `/auth/mfa/verify` → `auth.password_change_required`, `auth.mfa_enrollment_required` (sessão pré-auth em outro passo); `/auth/password/change-required` → `auth.mfa_enrollment_required`; `/auth/mfa/enroll` e `/confirm` → `auth.password_change_required` e `access.unit_not_allowed`.
> - Comportamentos confirmados e mantidos: para o gerente de unidade, `GET /users/:id` e `GET /users/:id/memberships` mostram **todos** os vínculos do usuário visível, inclusive os de rede e os de unidades que ele não gerencia (a tela pode usá-los para explicar `access.cannot_manage_target`; M01 3.6.6); e-mail de outra rede em `POST /users`/`PATCH /users/:id` responde `identity.email_duplicate` (exceção do ADR-0008, revisão no M15).
> - A suíte confere, a cada execução, que toda operação de sessão completa documenta o `X-Unit-Id` (e nenhuma outra) e que todo `Problem` devolvido durante a varredura consta da operação, no mesmo status.

> **Revisão da M01-final, rodada 1 (07/11/2026) — uma mudança compatível no esquema:**
> - **`CursorSchema`** aceita até **2048** caracteres (antes 512); só afrouxa o limite. Nas listas por nome (`/users`, `/units`, `/legal-entities`) o cursor passa a guardar a posição `(nome, id)` do último item, **cifrada** (AES-256-GCM, chave derivada do `DATA_ENCRYPTION_KEY`) e presa à lista, à rede e ao usuário que o recebeu: renomear o último item (ou tirá-lo do alcance do gerente) entre as páginas não faz a lista saltar, repetir os demais nem responder 400. O nome não aparece no cursor. Cursor de outra lista, rede ou pessoa → `validation_failed` em `cursor`. O cursor da auditoria não mudou.
> - **UUIDs** de rota, corpo, query e `X-Unit-Id` são aceitos em qualquer caixa e normalizados para minúsculas pela API antes de qualquer regra (antes, `/users/<PRÓPRIO-ID-EM-MAIÚSCULAS>` contornava a regra da própria conta). Vínculos que só diferem na caixa contam como repetidos (`validation_failed` em `memberships`, "Vínculo repetido"). O filtro `entityId` da auditoria acha o UUID em qualquer caixa.
> - **`PUT /users/:id/memberships`:** um vínculo que já existe em unidade desativada pode ser mantido (o `GET → editar → PUT` da tela funciona); `access.unit_not_allowed` em `memberships.N.unitId` vale só para vínculo **novo** em unidade inativa.

> **Revisão da M01-final, rodada 2 (11/11/2026) — sem mudança nos esquemas** (só a descrição de `PATCH /roles/{id}` no `openapi.json`; os códigos de erro já estavam documentados):
> - **`PATCH /roles/:id` — contenção também ao retirar:** para mudar as permissões de um papel (incluir **ou** retirar), o operador precisa ter, em vínculo de rede, **todas as permissões atuais do papel** e as incluídas. Antes só as incluídas eram conferidas, e quem gerenciava papéis com menos permissões esvaziava o papel do administrador (e depois o desativava pela 3.6.4) ou tirava `admin.audit.read` de todos. Recusa: 403 `access.cannot_grant_permission` com `errors: [{ path: 'permissions', message: 'Você só pode alterar papéis cujas permissões você tem na rede' }]` (auditoria com `changes.rule = 'role_exceeds_operator'`). A mensagem da inclusão não mudou. O editor de papéis pode desabilitar a edição de permissões de papel que tenha permissão fora das do usuário (`SessionContext.permissions` de rede).
> - **`PATCH /roles/:id` — sem "catraca":** além da 2.4.3, a mudança não pode tirar de **todos os administradores ativos da rede** (usuários com `admin.users.manage` e `admin.roles.manage` de rede) uma permissão que algum deles tinha — só quem tem a permissão na rede a inclui num papel ou concede, então ela não voltaria pelo painel. Recusa: 409 `access.last_admin` com `detail` e `errors: [{ path: 'permissions', message: 'Nenhum administrador ativo da rede ficaria com: <descrições do catálogo>' }]` (auditoria com `changes.rule = 'last_admin_permission'` e `permissions`). Para tirar uma permissão do papel do administrador, outro administrador ativo precisa tê-la por outro papel.
> - **`admin:recover`** passa a devolver ao papel `network_admin` **todas as permissões padrão** dele que faltarem (antes, só `admin.users.manage` e `admin.roles.manage`). Só acrescenta.

> **Pendências finais do M01 (11/11/2026), sem mudança nos esquemas:**
> - **Rebaixamento de sessão sem rotação do token:** sessão completa sem MFA cumprido de quem passou a ter papel sensível volta ao passo pendente (`auth.mfa_enrollment_required` ou `auth.mfa_required`, 403) **sem `Set-Cookie`**: a API grava só o passo (e os prazos curtos da pré-autenticação, 15 min, nunca além dos atuais) e mantém o token. Antes o token era trocado na própria resposta 403 — que costuma sair de um `GET /me` feito pelo servidor do web, que não repassa `Set-Cookie` ao navegador; o usuário ficava com o token antigo e caía no login. O token continua sendo trocado sempre que o privilégio **sobe** (MFA cumprido, troca de senha, login). Substitui a nota da C-02 (revisão 1) "o cookie de sessão é renovado".
> - **`TRUST_PROXY`** (API) aceita número de saltos (`0`–`10`) e lista de sub-redes (`loopback`, `linklocal`, `uniquelocal`, IPs, CIDRs), além de `true`/`false`; padrão `false` (README, "IP do cliente"; ADR-0005).

### Mapa rota → método → permissão → request → response

Prefixo `/api/v1`. "Rede" = a permissão precisa vir de vínculo de rede (`networkOnly`). "Contenção" = regras 3.6.2–3.6.7 do M01. Query = esquema de query string (sem `.meta({ id })`).

| Rota | Método | Permissão / acesso | Request | Response |
|---|---|---|---|---|
| `/auth/login` | POST | pública | `LoginRequest` | `AuthStatusResponse` + cookie |
| `/auth/mfa/verify` | POST | sessão pré-auth (`mfa_required`) | `MfaVerifyRequest` | `AuthStatusResponse` (+ cookie de dispositivo confiável) |
| `/auth/password/change-required` | POST | sessão pré-auth (`password_change_required`) | `RequiredPasswordChangeRequest` | `AuthStatusResponse` |
| `/auth/mfa/enroll` | POST | sessão pré-auth (`mfa_enrollment_required`) ou sessão completa sem MFA | — | `MfaEnrollResponse` |
| `/auth/mfa/enroll/confirm` | POST | idem | `MfaEnrollConfirmRequest` | `MfaEnrollConfirmResponse` |
| `/auth/logout` | POST | qualquer sessão | — | 204 |
| `/me` | GET | sessão completa | — | `SessionContext` |
| `/me/active-unit` | PUT | sessão completa | `ChangeActiveUnitRequest` | `SessionContext` |
| `/me/password` | PUT | sessão completa | `ChangePasswordRequest` | 204 |
| `/me/sessions` | GET | sessão completa | — | `SessionList` |
| `/me/sessions/:id` | DELETE | sessão completa | — | 204 |
| `/me/sessions` | DELETE | sessão completa (encerra as outras e revoga os outros dispositivos confiáveis) | — | 204 |
| `/me/trusted-devices` | GET | sessão completa | — | `TrustedDeviceList` |
| `/me/trusted-devices/:id` | DELETE | sessão completa | — | 204 |
| `/me/trusted-devices` | DELETE | sessão completa (todos) | — | 204 |
| `/legal-entities` | GET | `admin.units.manage` (rede) | query `LegalEntityListQuery` | `LegalEntityPage` |
| `/legal-entities` | POST | `admin.units.manage` (rede) | `CreateLegalEntityRequest` | 201 `LegalEntity` |
| `/legal-entities/:id` | GET | `admin.units.manage` (rede) | — | `LegalEntity` |
| `/legal-entities/:id` | PATCH | `admin.units.manage` (rede) | `UpdateLegalEntityRequest` | `LegalEntity` |
| `/legal-entities/:id/deactivate` · `/reactivate` | POST | `admin.units.manage` (rede) | — | `LegalEntity` |
| `/units` | GET | `admin.units.manage` (rede) | query `UnitListQuery` | `UnitPage` |
| `/units` | POST | `admin.units.manage` (rede) | `CreateUnitRequest` | 201 `Unit` |
| `/units/:id` | GET | `admin.units.manage` (rede) | — | `Unit` |
| `/units/:id` | PATCH | `admin.units.manage` (rede) | `UpdateUnitRequest` | `Unit` |
| `/units/:id/deactivate` · `/reactivate` | POST | `admin.units.manage` (rede) | — | `Unit` |
| `/users` | GET | `admin.users.manage` | query `UserListQuery` | `UserPage` |
| `/users` | POST | `admin.users.manage` + contenção | `CreateUserRequest` | 201 `CreateUserResponse` |
| `/users/:id` | GET | `admin.users.manage` | — | `User` |
| `/users/:id` | PATCH | `admin.users.manage` + contenção | `UpdateUserRequest` | `User` |
| `/users/:id/reset-password` | POST | `admin.users.manage` + contenção | — (sem corpo) | `TemporaryPassword` |
| `/users/:id/reset-mfa` | POST | `admin.users.manage` + contenção | — | `User` |
| `/users/:id/deactivate` · `/reactivate` | POST | `admin.users.manage` + contenção | — | `User` |
| `/users/:id/memberships` | GET | `admin.users.manage` | — | `MembershipList` |
| `/users/:id/memberships` | PUT | `admin.users.manage` + contenção | `ReplaceMembershipsRequest` | `MembershipList` |
| `/roles` | GET | `admin.roles.manage` (rede) | — | `RoleList` |
| `/roles` | POST | `admin.roles.manage` (rede) | `CreateRoleRequest` | 201 `Role` |
| `/roles/:id` | GET | `admin.roles.manage` (rede) | — | `Role` |
| `/roles/:id` | PATCH | `admin.roles.manage` (rede) | `UpdateRoleRequest` | `Role` |
| `/roles/:id` | DELETE | `admin.roles.manage` (rede) | — | 204 |
| `/permissions` | GET | `admin.roles.manage` (rede) | — | `PermissionList` |
| `/lookups/assignable-roles` | GET | `admin.users.manage` | query `AssignableRolesQuery` | `RoleOptionList` |
| `/lookups/assignable-roles/by-unit` (0.2.1) | GET | `admin.users.manage` | query `AssignableRolesByUnitQuery` | `AssignableRolesByUnit` |
| `/lookups/users` | GET | `admin.users.manage` ou `admin.audit.read` | query `UserOptionsQuery` | `UserOptionList` |
| `/audit-events` | GET | `admin.audit.read` (rede) | query `AuditEventListQuery` | `AuditEventPage` |
| `/settings/security` | GET | `admin.settings.manage` (rede) | — | `SecuritySettings` |
| `/settings/security` | PATCH | `admin.settings.manage` (rede) | `UpdateSecuritySettingsRequest` | `SecuritySettings` |

Erros de todas as rotas: `Problem` (`application/problem+json`) com `code` de `PROBLEM_CODES`.

### Acrescentado
- **Erros:** `PROBLEM_CODES` (código, status HTTP, mensagem pt-BR e campo, quando houver), `ProblemCodeSchema`, `problemCodeInfo`. `Problem.code` passa a ser obrigatório e restrito ao catálogo (fallbacks `internal_error` e `resource.not_found`); `Problem.retryAfterSeconds`; `errors[].path` com pontos (`memberships.0.unitId`).
- **Mensagens em português:** importar `@sl/contracts` configura o Zod com o locale `pt-BR` e mensagens voltadas ao usuário (campo obrigatório, tamanho, opção de lista); mensagens próprias dos esquemas continuam valendo. `configureContractsLocale()` exportada.
- **Organização:** `LegalEntity`, `Unit` e páginas; `CreateLegalEntityRequest`, `UpdateLegalEntityRequest`, `CreateUnitRequest`, `UpdateUnitRequest`; queries de lista. Utilitários `isValidCnpj`, `normalizeCnpj`, `formatCnpj`, `CnpjSchema`/`CnpjValueSchema`, `CnesSchema`/`CnesValueSchema`, `UfSchema`, `BrTimezoneSchema`.
- **CNPJ alfanumérico** (IN RFB nº 2.229/2024): 12 posições `[0-9A-Z]` + 2 DVs numéricos (ASCII − 48, mesmos pesos); entrada com máscara e minúsculas; outros caracteres são recusados (não se extraem dígitos de texto arbitrário). CNPJ numérico continua válido.
- **Autenticação:** `AuthStatus` (`authenticated`, `mfa_required`, `mfa_enrollment_required`, `password_change_required`) e a ordem dos passos; `LoginRequest`, `MfaVerifyRequest` (com `rememberDevice`, padrão `true`), `MfaEnrollResponse`, `MfaEnrollConfirmRequest` (com `rememberDevice`), `MfaEnrollConfirmResponse`, `RequiredPasswordChangeRequest`, `PASSWORD_HELP_MESSAGE`, `TEMPORARY_PASSWORD_TTL_HOURS`, cabeçalhos CSRF e de unidade.
- **Meu perfil:** `ChangeActiveUnitRequest`, `ChangePasswordRequest`, `SessionSummary`/`SessionList`, `TrustedDevice`/`TrustedDeviceList`.
- **Usuários:** `User`, `Membership`, `MembershipInput`, `CreateUserRequest`/`CreateUserResponse`, `TemporaryPassword`, `UpdateUserRequest` (nome e/ou e-mail), `ReplaceMembershipsRequest`, `MembershipList`, `UserPage`, `UserListQuery`.
- **Papéis:** `Role`, `RoleList`, `Permission` (com `sensitive` e `networkOnly`), `PermissionList`, `CreateRoleRequest`, `UpdateRoleRequest`.
- **Permissões:** `PERMISSION_CATALOG` (código, módulo, `sensitive`, `networkOnly`, descrição), novos códigos `admin.roles.manage` e `admin.audit.read`; `NETWORK_ONLY_PERMISSION_CODES`, `SENSITIVE_PERMISSION_CODES`, `isNetworkOnlyPermission`.
- **Lookups:** `RoleOption`/`RoleOptionList` + `AssignableRolesQuery`; `UserOption`/`UserOptionList` + `UserOptionsQuery`.
- **Auditoria:** `AUDIT_ACTIONS` (inclui `auth.trusted_device_revoked` e `user.email_changed`), `AuditOutcome`, `AUDIT_ENTITY_TYPES`/`AuditEntityTypeSchema`, rótulos pt-BR (`AUDIT_ACTION_LABELS`, `AUDIT_OUTCOME_LABELS`, `AUDIT_ENTITY_TYPE_LABELS`), `AuditEvent` (com `unitName` e `entityLabel`), `AuditEventPage`, `AuditEventListQuery`, `AUDIT_MAX_RANGE_DAYS`.
- **Configurações:** `SecuritySettings` (`sessionIdleMinutes`, `sessionMaxHours`, `mfaReauthIdleHours`), `UpdateSecuritySettingsRequest`, `DEFAULT_SECURITY_SETTINGS` (30 min / 12 h / 4 h).
- **Utilitários de esquema:** `cleanText`, `cleanMultilineText`, `searchText`, `nullableFormField`, `blankToNull`, `EmailSchema`, `CursorSchema`, `limitSchema`, `pageOf`, `listOf`, `hasNoDuplicates`; tipos `*ListQuery` (entrada, `limit?: number`) e `*ListQueryParsed` (saída).

### Alterado
- **`SessionContext`** (só campos novos; o shell da T-0001 continua igual): `user.mfaEnrolled`, `user.mfaRequired`, `user.mustChangePassword`, `units[].code`, `units[].timezone` (`BrTimezone`) e `session.{ expiresAt, idleExpiresAt }`. Agora com `.meta({ id: 'SessionContext' })`; `SessionUnit` e `NotificationItem` também ganham id.
- **`NotificationItem.href`:** só rotas internas — recusa `//`, `/\`, qualquer `\`, espaços, controles e esquemas (`/\evil.com` e `/\/evil.com` levariam a outro site).
- **`PERMISSION_CODES`** derivado de `PERMISSION_CATALOG` (18 códigos).

### Regras dos esquemas
- **Validação de entrada:** texto livre rejeita controles C0/C1, invisíveis (U+200B–U+200F, U+2060–U+2064, U+FEFF, U+00AD), separadores U+2028/U+2029 e bidi (U+202A–U+202E, U+2066–U+2069), é normalizado em NFC e exige letra ou número; descrições aceitam várias linhas; em campos opcionais (`tradeName`, `cnes`, `description`), `''` vira `null`.
- **Coerência:** permissões repetidas são recusadas; papel de unidade não pode ter permissão `networkOnly`; `sessionIdleMinutes <= sessionMaxHours * 60` (no PATCH, a API revalida com os valores atuais); auditoria exige `from <= to` e período de até 366 dias; `q`, `cursor` e `entityId` recusam NUL e controles; `cursor` é base64url.
- **MFA:** o TOTP aceita espaços ("123 456"); o código de recuperação aceita minúsculas, sem hífen ou com espaço, e sai como `XXXXX-XXXXX`; sem código (ou com os dois) o erro sai no campo `code`.
- **OpenAPI:** transforms só em requests; todas as respostas convertem com `io: 'output'` (teste automatizado percorre todos os esquemas exportados); os `pattern` de entrada descrevem o que a API aceita (e-mail com `format`, códigos em minúsculas, CNPJ/CNES com máscara); queries sem `.meta({ id })`.
- **Runtime na API:** respostas serializadas pelo esquema de resposta (`StandardSchemaSerializerInterceptor` + `@SerializeOptions({ schema })`), que descarta campos desconhecidos e impede vazamento de colunas internas.

### Removido em relação à proposta inicial
- Convites e qualquer fluxo de e-mail: status `invited`, `/auth/password/forgot`, `/auth/password/reset`, `/auth/invitations/accept`, `/users/:id/resend-invite` e a tabela `auth_tokens`.

## 0.1.0 — 2026-11-06
- `GET /api/v1/health` → `HealthResponse` (`status`, `service`, `version`, `time`, `checks.database`).
- Tipos de sessão para o frontend (ainda sem endpoint; usados com mocks na T-0001): `SessionContext`, `SessionUnit`, `PermissionCode` (16 códigos iniciais), `NotificationItem`, `NotificationKind`.
