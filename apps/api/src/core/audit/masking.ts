import type { AuditAction } from '@sl/contracts';

/** Valor que substitui dados sensíveis na auditoria. */
export const MASK = '[oculto]';

/**
 * Campos permitidos em `audit_events.changes`, POR AÇÃO (M01 3.4: lista de campos permitidos).
 * Caminhos com ponto descem em objetos (`before.name`) e listas são percorridas item a item
 * (`roles.roleId`). Todo campo fora da lista é gravado como `[oculto]`; ação sem lista tem
 * TODOS os campos ocultos — ao criar uma ação nova, declare aqui só os campos que podem ficar no
 * livro-razão (append-only: não dá para apagar depois). `audit_events` não guarda dado pessoal
 * além do rótulo de exibição do alvo (e do e-mail mascarado na mudança de e-mail).
 */
/** (ADR-0057) A retenção na fonte, por tributo. */
const WITHHOLDING_FIELDS = ['irrf', 'csll', 'pis', 'cofins', 'iss', 'inss'];
/** (ADR-0058) O bem do imobilizado; a observação e os motivos são texto livre e ficam de fora. */
const FIXED_ASSET_FIELDS = [
  'name',
  'kind',
  'use',
  'cost',
  'acquiredOn',
  'inServiceOn',
  'lifeMonths',
  'firstUsedOn',
  'manufacturer',
  'model',
  'serialNumber',
  'equipmentId',
];
/** (ADR-0022) O endereço da unidade. */
const UNIT_ADDRESS_FIELDS = ['street', 'number', 'complement', 'district', 'postalCode'];
const VACCINE_FIELDS = ['name', 'abbreviation', 'route', 'cardGroup', 'alsoCovers', 'sipniCode', 'immunizerType'];
/** (ADR-0060) O link da bula e a identificação da revisão clínica. */
const LEAFLET_FIELDS = ['url', 'edition', 'documentDate'];
const SHEET_FIELDS = ['vaccineId', 'productId', 'revision'];
const PRODUCT_FIELDS = [
  'manufacturer',
  'tradeName',
  'anvisaRegistration',
  'gtin',
  'sipniCode',
  'rndsManufacturerCode',
  'ncm',
  'cest',
  'taxClassCode',
  'dosesPerVial',
  'vialsPerPack',
  'openVialHours',
  'storageMinC',
  'storageMaxC',
];
const CONSUMABLE_FIELDS = ['name', 'category', 'unit', 'gtin', 'ncm', 'cest', 'taxClassCode'];
const CONSUMABLE_MOVEMENT_FIELDS = ['lines.consumableId', 'lines.quantity', 'lines.kind', 'reason'];
const SUPPLIER_FIELDS = ['cnpj', 'corporateName', 'tradeName', 'uf', 'stateRegistration', 'taxRegime'];
/** (ADR-0045 etapa 4) Cadastro do equipamento de conservação, sem o responsável técnico nem o plano (texto livre). */
const COLD_EQUIPMENT_REGISTER_FIELDS = [
  'manufacturer',
  'model',
  'serialNumber',
  'capacityLiters',
  'location',
  'installedOn',
  'backupPower',
];
/** Empresa cliente (4b): dados da empresa; o contato só como lista dos campos alterados. */
const COMPANY_FIELDS = ['corporateName', 'tradeName', 'stateRegistration', 'municipalRegistration', 'billingEmail'];
/** Termos do contrato (as notas livres ficam de fora). */
const CONTRACT_FIELDS = [
  'unitId',
  'startsOn',
  'endsOn',
  'paymentTermDays',
  'installments',
  'lateFinePercent',
  'lateInterestPercent',
  'modality',
  'prices.itemKind',
  'prices.itemId',
  'prices.price',
  // ADR-0067: o que não é texto livre nem nome de quem assina.
  'unitIds',
  'externalNumber',
  'kind',
  'signedOn',
  'indefinite',
  'payer',
  'receivingUnitId',
  'paymentMethod',
  'paymentTermEvent',
  'adjustmentIndex',
  'adjustmentMonths',
  'nextAdjustmentOn',
  'renewal',
  'renewalNoticeDays',
  'renewalNeedsPriceTable',
  'terminationNoticeDays',
  'responsibleUserId',
  'priceItems',
];

/** ADR-0071: as parcelas antes e depois de uma mudança que distribui o mesmo saldo. */
const TITLE_OPERATION_FIELDS = [
  'operationId',
  'titleIds',
  ...['amount', 'open', 'parcels', 'dueDates'].flatMap((f) => [`before.${f}`, `after.${f}`]),
];

export const AUDIT_CHANGE_FIELDS: Readonly<Partial<Record<AuditAction, readonly string[]>>> = {
  'auth.login_succeeded': ['via'],
  // `scope` (revisão final do M01): origem do bloqueio — `ip`, `device` (dispositivo confiável) ou `mfa`.
  'auth.login_failed': ['reason', 'failedAttempts', 'scope'],
  'auth.password_verified': ['pendingStep'],
  'auth.account_locked': ['lockedMinutes', 'scope', 'failedAttempts'],
  'auth.mfa_locked': ['failedAttempts'],
  'auth.logout': [],
  'auth.mfa_enrolled': ['reason', 'sessionsRevoked', 'devicesRevoked'],
  'auth.mfa_verified': ['method'],
  'auth.mfa_failed': ['method', 'stage'],
  'auth.recovery_code_used': ['remaining'],
  'auth.mfa_trusted_device_used': ['ipLocked'],
  'auth.trusted_device_revoked': ['scope', 'devicesRevoked'],
  'auth.password_changed': ['reason', 'sessionsRevoked', 'devicesRevoked'],
  // (ADR-0035) Sem o token, a senha nem o e-mail: só quantos links abertos o pedido substituiu e o que caiu.
  'auth.password_reset_requested': ['previousInvalidated'],
  'auth.password_reset_completed': ['sessionsRevoked', 'devicesRevoked'],
  'auth.session_revoked': ['scope', 'sessionsRevoked'],
  'auth.access_denied': [
    'reason',
    'route',
    'permission',
    'scope',
    'requestedUnitId',
    'rule',
    'roleId',
    'unitId',
    'permissions',
  ],
  'me.active_unit_changed': ['from', 'to'],
  // ---------------------------------------------------------------- administração (C-03)
  // Criação: campos do cadastro. Alteração: `before`/`after` só com os campos que mudaram.
  'legal_entity.created': ['origin', 'cnpj', 'corporateName', 'tradeName'],
  'legal_entity.updated': ['before.corporateName', 'before.tradeName', 'after.corporateName', 'after.tradeName'],
  'legal_entity.deactivated': [],
  'legal_entity.reactivated': [],
  'unit.created': [
    'origin',
    'legalEntityId',
    'name',
    'unitCode',
    'city',
    'uf',
    'timezone',
    'cnes',
    'rndsOffline',
    // ADR-0022: o endereço da unidade (dado da empresa).
    ...UNIT_ADDRESS_FIELDS,
  ],
  'unit.updated': [
    ...['name', 'unitCode', 'city', 'uf', 'timezone', 'cnes', 'rndsOffline', ...UNIT_ADDRESS_FIELDS].flatMap((f) => [
      `before.${f}`,
      `after.${f}`,
    ]),
  ],
  'unit.deactivated': [],
  'unit.reactivated': [],
  // Nunca a senha provisória: o SENSITIVE_KEY oculta qualquer chave com "password" mesmo se listada.
  'user.created': [
    'origin',
    'roles',
    'name',
    'memberships.roleId',
    'memberships.roleName',
    'memberships.unitId',
    'memberships.unitName',
  ],
  'user.updated': ['before.name', 'after.name'],
  // M08 (ADR-0013): o conselho e a UF; o número é dado público do conselho, mas não precisa estar aqui.
  'user.professional_registry_updated': ['council', 'uf', 'cnsChanged', 'removed'],
  // Sem o nome da pessoa, o texto dos motivos ou as respostas da triagem.
  'application.created': ['dose', 'route', 'site', 'alerts', 'screeningVersion', 'backdated'],
  // M09 (C-26): o estorno diz se o produto foi descartado (perda no lote), sem o motivo do estorno.
  // ADR-0068: e quantas previsões de retorno voltaram para revisão.
  'application.reversed': [
    'productDiscarded',
    'lossReason',
    'lossMovementId',
    'recallId',
    'doseOutcome',
    'reopenedForecasts',
  ],
  'application.history_viewed': ['results', 'externalDoses'],
  'external_dose.recorded': ['dose', 'place', 'source'],
  'external_dose.voided': [],
  // (ADR-0068) Só códigos e datas; motivos, relatos e observações são texto livre e ficam de fora.
  'application.rectified': [
    'rectifiesId',
    'changed',
    'sameLot',
    'movementId',
    // ADR-0072: o que valia para o registro oficial na hora da correção (um código). O que saiu está em `rnds_events`.
    'officialEffect',
    'closedForecasts',
    'reopenedForecasts',
  ],
  'application.document_printed': ['kind'],
  'vaccination_center.dose_viewed': ['blocks'],
  'vaccination_center.attendance_viewed': ['stage', 'doses'],
  'vaccination_center.history_viewed': ['results', 'byPerson', 'byLot'],
  'vaccination_center.record_viewed': [],
  'vaccination_center.person_viewed': [],
  'dose_forecast.created': ['basis', 'dueOn', 'confirmed', 'ruleVersion', 'replacesId'],
  'dose_forecast.cancelled': [],
  'vaccination_schedule.decided': ['version', 'decision'],
  'adverse_event.created': ['severity', 'notification'],
  'adverse_event.entry_added': ['kind', 'seq', 'severity', 'status', 'notification'],
  'adverse_event.viewed': [],
  // M13 (ADR-0015): configuração do CNPJ e a vida da nota (sem o tomador nem o motivo do cancelamento).
  // M14c (ADR-0025): só as rotinas, os ligados e os prazos.
  'notifications.settings_updated': ['items'],
  'fiscal.settings_updated': [
    'enabled',
    'productionChannelConfirmed',
    'taxRegime',
    'municipalityCode',
    'serviceCode',
    'issRate',
    'cbsRate',
    'ibsRate',
    // ADR-0020 (0.24.0): o emissor nacional do CNPJ.
    'nationalEnvironment',
    'nbsCode',
    'dpsSeries',
    'dpsNextNumber',
    'ibsCbsClassCode',
    // ADR-0049 (0.60.0): os dados do estabelecimento.
    'cnae',
    'municipalTaxCode',
    'issWithheld',
    'operationNature',
    'incidenceMunicipalityCode',
    'issuerChannel',
    'applicationWaitMinutes',
  ],
  // ADR-0049: o que mudou na descrição (sem o texto dos modelos) e as regras do IBS/CBS (sem o motivo da revogação).
  'fiscal.description_updated': ['fields', 'groupItems', 'templatesChanged'],
  'fiscal.tax_rate_created': [
    'validFrom',
    'validTo',
    'municipalityCode',
    'cbsRate',
    'ibsStateRate',
    'ibsMunicipalRate',
    'excludeIss',
    'excludePisCofins',
    'addsToNoteTotal',
  ],
  'fiscal.tax_rate_revoked': ['validFrom', 'validTo', 'municipalityCode'],
  'fiscal.tax_classification_created': [
    'cst',
    'classCode',
    'cbsReduction',
    'ibsStateReduction',
    'ibsMunicipalReduction',
    'validFrom',
    'validTo',
  ],
  'fiscal.tax_classification_revoked': ['cst', 'classCode', 'validFrom'],
  // ADR-0050: só as contagens e o último NSU; nunca as partes das notas nem a resposta do ADN.
  'fiscal.distribution_updated': ['enabled', 'environment'],
  'fiscal.distribution_requested': ['environment'],
  'fiscal.distribution_fetched': ['environment', 'issued', 'received', 'other', 'events', 'unreadable', 'lastNsu'],
  'fiscal.distribution_xml_downloaded': ['role', 'number'],
  // ADR-0054: nunca os valores nem os itens da nota.
  'fiscal.nfe_stored': ['kind', 'number', 'series', 'items'],
  'fiscal.nfe_xml_downloaded': ['kind', 'number', 'series'],
  // ADR-0054 §14: a nota, a regra e os valores; nunca a descrição do item nem a observação.
  'fiscal.credit_confirmed': ['number', 'itemNumber', 'rule', 'cbs', 'ibs', 'month'],
  'fiscal.credits_confirmed': ['count', 'cbs', 'ibs', 'creditIds', 'month'],
  'fiscal.credit_refused': ['number', 'itemNumber', 'rule'],
  'fiscal.credit_reversed': ['number', 'itemNumber', 'rule', 'cbs', 'ibs', 'reversalReason', 'month'],
  'fiscal.credit_loss_reviewed': ['outcome', 'quantity', 'cbs', 'ibs', 'creditIds'],
  // ADR-0057: a empresa (raiz do CNPJ), o mês e os valores; o motivo e a observação ficam na própria linha.
  'fiscal.assessment_closed': ['company', 'month', 'cbs', 'ibs', 'titleIds', 'warnings'],
  'fiscal.assessment_reopened': ['company', 'month', 'cancelledTitleIds'],
  'fiscal.assessment_adjusted': ['company', 'month', 'tax', 'amount'],
  'fiscal.assessment_adjustment_revoked': ['company', 'month', 'tax', 'amount'],
  'fiscal.assessment_official_informed': ['company', 'month', 'cbs', 'ibs'],
  'fiscal.withholdings_exported': ['month', 'side', 'format', 'rows', 'bytes', 'sha256'],
  'company_contract.withholding_updated': [
    'sphere',
    'onSite',
    ...WITHHOLDING_FIELDS.map((tax) => `rates.${tax}`),
  ].flatMap((f) => [`before.${f}`, `after.${f}`]),
  // ADR-0049 etapa 2: nunca o token do IBPT, só se ele mudou.
  'fiscal.ibpt_settings_updated': ['enabled', 'accessChanged'],
  'fiscal.ibpt_checked': ['mode', 'result'],
  'fiscal.ibpt_rate_saved': [
    'rateId',
    'source',
    'serviceCode',
    'uf',
    'federal',
    'state',
    'municipal',
    'validFrom',
    'validTo',
    'tableVersion',
    'reason',
  ],
  'fiscal.ibpt_rate_restored': ['rateId', 'reason', 'tableVersion'],
  // ADR-0049 §4.11: o Id da DPS de teste traz só o município, o CNPJ, a série e o número.
  'fiscal.national_test_sent': ['result', 'dpsId', 'errorCodes'],
  'fiscal.document_queued': ['amount'],
  'fiscal.document_authorized': ['number', 'environment'],
  'fiscal.document_rejected': ['code'],
  'fiscal.document_retried': ['channelReviewed', 'consultOnly'],
  'fiscal.document_cancelled': [],
  // ADR-0020 §5: de onde veio o arquivo (guardado ou consultado na hora), nunca o conteúdo.
  'fiscal.document_xml_downloaded': ['source'],
  'fiscal.document_danfse_downloaded': [],
  // ADR-0020: só metadados do certificado; nunca o arquivo nem a senha.
  'fiscal.certificate_uploaded': ['cnpj', 'serialNumber', 'fingerprint', 'notAfter', 'replacedCertificateId'],
  'fiscal.certificate_removed': ['cnpj', 'fingerprint'],
  // ADR-0032 §7: a exportação contábil com as contagens e o SHA-256 do ZIP; nunca o conteúdo.
  // ADR-0056: o motivo da dispensa, da reabertura e as notas são texto livre e ficam na própria linha, não aqui.
  'accounting.settings_updated': ['before.startMonth', 'after.startMonth'],
  'accounting.account_created': ['code', 'name', 'section', 'deductible'],
  'accounting.account_updated': ['code', 'name', 'deductible', 'status'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'accounting.cost_center_created': ['name'],
  'accounting.cost_center_updated': ['name', 'status'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'accounting.mappings_updated': ['count', 'items.target', 'items.id', 'items.account', 'items.costCenterId'],
  'accounting.month_closed': ['month', 'entries', 'warnings.key', 'warnings.count'],
  'accounting.month_reopened': ['month'],
  'accounting.document_waived': ['titleId'],
  'accounting.document_waiver_revoked': ['titleId'],
  'accounting.loss_reviewed': ['disposalId', 'decision', 'reportNumber', 'reportOn'],
  'accounting.asset_created': ['source', 'titleId', 'unitId', ...FIXED_ASSET_FIELDS],
  'accounting.asset_updated': FIXED_ASSET_FIELDS.flatMap((f) => [`before.${f}`, `after.${f}`]),
  'accounting.asset_moved': ['fromUnitId', 'unitId', 'movedOn'],
  'accounting.asset_disposed': ['kind', 'disposedOn'],
  'accounting.asset_disposal_undone': ['kind', 'disposedOn'],
  'accounting.asset_cancelled': ['cost', 'titleId'],
  'accounting.assets_exported': ['month', 'format', 'consolidated', 'rows', 'bytes', 'sha256'],
  'accounting.journal_exported': ['month', 'format', 'consolidated', 'provisional', 'rows', 'bytes', 'sha256'],
  'fiscal.accounting_exported': [
    'month',
    'partialMonth',
    'rows.notes',
    'rows.receipts',
    'rows.payables',
    'rows.ledger',
    'rows.balances',
    'xmlFiles.authorized',
    'xmlFiles.cancelled',
    'withoutXml',
    'pending',
    'bytes',
    'sha256',
  ],
  // M11 modo A (ADR-0017): sem nomes, sem as linhas do cartão (dado de saúde) e sem texto livre.
  // M09 Pacotes (0.14.0): catálogo da rede, sem dado pessoal.
  'package.created': [
    'name',
    'ageFromMonths',
    'ageToMonths',
    'usageMonths',
    'unitIds',
    'duplicatedFromId',
    ...['vaccineId', 'vaccineName', 'doses', 'intervalDays'].map((f) => `items.${f}`),
  ],
  'package.updated': ['name', 'description', 'ageFromMonths', 'ageToMonths'].flatMap((f) => [
    `before.${f}`,
    `after.${f}`,
  ]),
  'package.deactivated': [],
  'package.reactivated': [],
  'package.version_created': [
    'number',
    'usageMonths',
    'unitIds',
    ...['vaccineId', 'vaccineName', 'doses', 'intervalDays'].map((f) => `items.${f}`),
  ],
  'package_term.drafted': ['version'],
  'package_term.published': ['version'],
  // 0.87.0 (ADR-0065): só ids, papéis e contagens. O motivo do cancelamento é texto livre e fica oculto aqui (ele está
  // guardado no próprio documento).
  'package_contract.parties_set': [
    'saleId',
    ...['contractorPersonId', 'legalRepresentativePersonId', 'debtAssumedByPersonId'].flatMap((f) => [
      `before.${f}`,
      `after.${f}`,
    ]),
  ],
  'package_contract.listed': ['packages'],
  'package_term.printed': ['saleId', 'kind', 'status', 'personIds'],
  'package_term.sent': ['saleId', 'saleItemId', 'provider', 'signers'],
  'package_term.signed': ['saleItemId', 'role', 'status'],
  'package_term.send_cancelled': ['saleId', 'saleItemId'],
  'package_term.settings_changed': ['representativeUserId', 'hasPhone', 'hasEmail'],
  // M09 (C-26): leituras da ficha e do lote, só contagens.
  'package.journey_viewed': ['packages', 'detail'],
  'package.statement_viewed': ['packages', 'doses'],
  'application.lot_patients_viewed': ['results'],
  // M09 (C-27b): o envio à RNDS, sem dado da pessoa (o tipo, o ambiente, o código do erro e as tentativas).
  'application.official_record_confirmed': ['kind', 'environment', 'attempts'],
  'application.official_record_failed': ['kind', 'errorCode', 'attempts'],
  'application.official_record_retried': ['kind', 'attempts', 'batch'],
  'application.official_context_completed': ['kind', 'attempts'],
  // ADR-0066: a decisão e a causa, sem o motivo digitado (fica cifrado no histórico do envio).
  'application.official_record_viewed': ['state'],
  'application.official_record_decided': ['decision', 'cause', 'from'],
  'official_records.settings_changed': ['environment', 'sending', 'sendingBefore', 'sendsFrom', 'credentialChanged'],
  'official_records.connection_tested': ['environment', 'code'],
  'application.official_records_listed': ['status', 'kind', 'late', 'from', 'to', 'count'],
  'crm.contact_list_viewed': ['list', 'results'],
  'crm.contact_registered': ['list', 'channel', 'outcome', 'consentRevoked'],
  'crm.contact_voided': ['contactId', 'list', 'outcome', 'reason', 'byAuthor'],
  // M07a (0.13.0, ADR-0018 e ADR-0019): sem nome, sem as vacinas e sem contato; só datas, contagens e códigos.
  'appointment.schedule_updated': ['slotMinutes', 'capacityPerSlot', 'minNoticeMinutes', 'maxAdvanceDays', 'periods'],
  'appointment.schedule_exception_created': ['date', 'kind', 'affectedAppointments'],
  'appointment.schedule_exception_removed': ['date', 'kind'],
  'appointment.created': [
    'date',
    'time',
    'items',
    'toSell',
    'overbookReason',
    'reserved',
    'beforeDueDate',
    'seriesOf',
    // M07c (ADR-0044): o tipo, o modo do encaixe e se foi autorizado (encaixe extraordinário).
    'kind',
    'mode',
    'authorized',
  ],
  'appointment.schedule_reset': ['source'],
  'appointment.service_started': ['waitMinutes'],
  'appointment.service_transferred': ['fromUserId', 'toUserId', 'reason'],
  'appointment.completed': ['releasedDoses', 'serviceMinutes'],
  'appointment.left': ['releasedDoses', 'waitMinutes'],
  'appointment.rescheduled': ['fromId', 'date', 'time', 'overbookReason'],
  'appointment.cancelled': ['reason', 'releasedDoses'],
  'appointment.checked_in': ['withoutReservation'],
  'appointment.no_show': ['releasedDoses', 'byJob'],
  'appointment.confirmed': ['via'],
  'appointment.contact_registered': ['channel', 'outcome'],
  'appointment.reply_received': ['reply', 'template'],
  'appointment.reservations_released': ['released', 'reReserved', 'withoutStock'],
  'appointment.service_messages_opted_out': ['origin', 'channel'],
  'appointment.next_doses_viewed': ['results'],
  'appointment.attendance_viewed': [],
  'appointment.series_plan_viewed': [],
  'calendar_feed.created': ['unitId', 'expiresAt'],
  'calendar_feed.renewed': ['unitId', 'expiresAt', 'previousFeedId'],
  'calendar_feed.revoked': ['unitId', 'reason'],
  // ADR-0022: a consulta do cartão CNPJ (dado de pessoa jurídica): a fonte, a situação e os nomes dos campos que mudaram.
  'legal_entity.receita_refreshed': ['source', 'receitaStatus', 'changed'],
  // M12 (ADR-0021): os filtros e o tamanho da exportação, nunca o conteúdo (os relatórios só têm agregados).
  'report.exported': [
    'format',
    'unitIds',
    'from',
    'to',
    'groupBy',
    'compare',
    'vaccineId',
    'packageId',
    'lossReason',
    'rows',
    'truncated',
  ],
  // M15 (ADR-0027): a exportação completa da rede, só os números (nunca a senha, que não passa pela API).
  'tenant_export.requested': ['expiresAt'],
  'tenant_export.generated': ['fileSize', 'tables', 'rows', 'sha256', 'expiresAt'],
  'tenant_export.downloaded': ['download', 'maxDownloads'],
  'tenant_export.delivered': ['downloads'],
  'tenant_export.canceled': ['previousStatus'],
  // ADR-0033: a importação de planilhas, só o tipo, o formato e os totais (nunca o nome do arquivo nem um valor das
  // linhas). Os registros de cada pessoa ou fornecedor vêm dos serviços (`patient.created` com a origem,
  // `supplier.created`).
  'data_import.started': ['kind', 'format', 'rows'],
  // ADR-0037: só a tela, a fonte, o tipo, o tamanho, os avisos, os tokens e o custo; no recebimento (etapa 2), se a
  // chave foi lida e quantos itens e lotes. Nunca o conteúdo lido.
  'document.read': [
    'screen',
    'fileType',
    'bytes',
    'source',
    'kind',
    // ADR-0064: só contagens e o caminho da leitura.
    'method',
    'pages',
    'pagesRead',
    'parcels',
    'warnings',
    'filled',
    'keyRead',
    'items',
    'lots',
    'model',
    'inputTokens',
    'outputTokens',
    'costMicroUsd',
  ],
  'data_import.completed': [
    'kind',
    'rows',
    'created',
    'minors',
    'pending',
    'linked',
    'alreadyImported',
    'conflicts',
    'excluded',
    'review',
    'warnings',
    'errors',
    'alreadyRegistered',
    'invalid',
  ],
  'data_import.failed': ['kind', 'rows', 'processed', 'errorType'],
  'data_import.canceled': ['kind', 'previousStatus', 'rows'],
  // M15d (ADR-0029): a marca da rede (o nome de exibição não é dado pessoal; o logotipo, só os números e o resumo).
  'settings.brand_updated': ['before.displayName', 'after.displayName'],
  'settings.brand_logo_updated': ['contentType', 'size', 'width', 'height', 'sha256'],
  'settings.brand_logo_removed': ['sha256'],
  // E-mails são mascarados (`a***@dominio`) pelo próprio mascaramento.
  'user.email_changed': ['before.email', 'after.email', 'sessionsRevoked', 'devicesRevoked'],
  'user.password_reset_by_admin': ['expiresAt', 'sessionsRevoked', 'devicesRevoked'],
  'user.deactivated': ['sessionsRevoked', 'devicesRevoked'],
  'user.reactivated': [],
  'user.mfa_reset': ['hadMfa', 'sessionsRevoked', 'devicesRevoked'],
  'user.memberships_replaced': [
    ...['roleId', 'roleName', 'unitId', 'unitName'].flatMap((f) => [`added.${f}`, `removed.${f}`]),
  ],
  'role.created': ['name', 'description', 'scope', 'permissions'],
  'role.updated': [
    'before.name',
    'before.description',
    'after.name',
    'after.description',
    'permissionsAdded',
    'permissionsRemoved',
    // M02 3.6: concessão dos códigos novos pelo seed (`permission_rollout`), sem autor humano.
    'source',
  ],
  'role.deleted': ['name', 'scope', 'permissions'],
  'settings.security_updated': [
    ...[
      'sessionIdleMinutes',
      'sessionMaxHours',
      'mfaReauthIdleHours',
      // M02 (decisões 7 e 8)
      'mfaRequiredForAll',
      'patientSearchesPerHour',
      'patientIdentifierMissesPerDay',
      'patientViewsPerDay',
      'identifierRevealsPerHour',
      'identifierRevealsPerDay',
      // ADR-0037
      'documentAiReadsPerMonth',
    ].flatMap((f) => [`before.${f}`, `after.${f}`]),
    'sessionsShortened',
  ],
  // ---------------------------------------------------------------- pacientes (M02 2.4.11)
  // NUNCA nome, identificador, telefone, data de nascimento nem o termo da busca: o evento guarda
  // o id do paciente (`entity_id`) e só metadados. Textos livres (observação, motivo) não entram.
  // (ADR-0012) `result` e `source` da consulta de CPF: nunca o CPF, o nascimento ou o nome.
  // (ADR-0073) Na lista com a busca junto: a página, o total, "houve filtro" e quantos vieram pelo responsável.
  'patient.searched': [
    'kind',
    'results',
    'truncated',
    'includeInactive',
    'dateFilter',
    'result',
    'source',
    'page',
    'total',
    'throughGuardian',
    'unitFilter',
    'initialFilter',
  ],
  // ADR-0036: a página e os filtros usados (sim ou não), nunca a unidade, a letra ou os nomes.
  'patient.listed': ['page', 'pageSize', 'results', 'total', 'status', 'unitFilter', 'initialFilter'],
  'patient.created': [
    'isPatient',
    'isMinor',
    'identifiers',
    'guardians',
    'consents',
    'acknowledgedDuplicates',
    'origin',
  ],
  // Só a lista dos campos alterados, sem os valores.
  'patient.updated': ['fields', 'source'],
  'patient.viewed': [],
  'patient.identifiers_revealed': ['fields'],
  'patient.duplicate_acknowledged': ['candidates', 'reasons'],
  'patient.inactivated': ['reason'],
  'patient.marked_duplicate': [
    'duplicateOfId',
    'moved.identifiers',
    'moved.guardians',
    'moved.dependents',
    'moved.consents',
  ],
  'patient.reactivated': ['previousReason'],
  // `source` (ADR-0040): `mother_name` quando a ligação veio do nome da mãe no cadastro do menor.
  'patient.guardian_linked': [
    'patientId',
    'guardianId',
    'relationship',
    'isLegal',
    'isFinancial',
    'newGuardian',
    'source',
  ],
  'patient.mother_links_applied': ['expectedLinkable', 'linked', 'skipped', 'remaining'],
  'patient.sex_backfill_applied': ['expectedFillable', 'filled', 'skipped', 'remaining'],
  'patient.guardian_updated': [
    'patientId',
    'guardianId',
    ...['relationship', 'isLegal', 'isFinancial'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  ],
  'patient.guardian_ended': ['patientId', 'guardianId', 'relationship', 'isLegal'],
  'patient.consent_recorded': ['purpose', 'channels', 'givenBy', 'method', 'origin', 'termVersion'],
  'patient.usage_limit_reached': ['bucket', 'limit', 'windowHours'],
  'consent_term.drafted': ['purpose', 'version'],
  'consent_term.published': ['purpose', 'version', 'controllers.cnpj', 'controllers.corporateName'],
  // ---------------------------------------------------------------- M03/M04 (C-08): catálogo e fornecedores
  'vaccine.created': VACCINE_FIELDS,
  'vaccine.updated': VACCINE_FIELDS.flatMap((f) => [`before.${f}`, `after.${f}`]),
  'vaccine.deactivated': [],
  'vaccine.reactivated': [],
  'vaccine_product.created': ['vaccineId', ...PRODUCT_FIELDS],
  'vaccine_product.updated': PRODUCT_FIELDS.flatMap((f) => [`before.${f}`, `after.${f}`]),
  'vaccine_product.deactivated': [],
  'vaccine_product.reactivated': [],
  // (ADR-0060) O texto da ficha clínica fica nas revisões, fora da auditoria; o motivo da devolução também.
  'vaccine.aliases_updated': ['before.aliases', 'after.aliases'],
  'vaccine_product.image_updated': ['rights', 'sha256'],
  'vaccine_product.image_removed': ['sha256'],
  'vaccine_product.leaflet_updated': LEAFLET_FIELDS.flatMap((f) => [`before.${f}`, `after.${f}`]),
  'vaccine_product.leaflet_removed': LEAFLET_FIELDS,
  'vaccine_sheet.drafted': SHEET_FIELDS,
  'vaccine_sheet.updated': [...SHEET_FIELDS, 'fieldsChanged'],
  'vaccine_sheet.submitted': SHEET_FIELDS,
  'vaccine_sheet.returned': SHEET_FIELDS,
  'vaccine_sheet.published': [...SHEET_FIELDS, 'sourceTitle', 'sourceDate', 'council', 'replacedRevision'],
  'vaccine_sheet.discarded': SHEET_FIELDS,
  // (ADR-0054 §11) Insumos.
  'consumable.created': CONSUMABLE_FIELDS,
  'consumable.updated': CONSUMABLE_FIELDS.flatMap((f) => [`before.${f}`, `after.${f}`]),
  'consumable.deactivated': [],
  'consumable.reactivated': [],
  'stock.consumable_used': CONSUMABLE_MOVEMENT_FIELDS,
  'stock.consumable_lost': CONSUMABLE_MOVEMENT_FIELDS,
  'stock.consumable_opened': CONSUMABLE_MOVEMENT_FIELDS,
  'stock.consumable_counted': [...CONSUMABLE_MOVEMENT_FIELDS, 'countedLines'],
  'stock.consumable_reversed': CONSUMABLE_MOVEMENT_FIELDS,
  // O contato do fornecedor (pessoa natural) nunca entra: só a lista dos campos alterados.
  'supplier.created': [...SUPPLIER_FIELDS, 'contactFieldsChanged'],
  'supplier.updated': [...SUPPLIER_FIELDS, 'contactFieldsChanged'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'supplier.deactivated': [],
  'supplier.reactivated': [],
  // ---------------------------------------------------------------- M03/M04: compras, estoque e cadeia de frio
  // Listas mínimas declaradas na C-08; a C-09 e a C-10 ampliam ao gravar os eventos. Observações livres
  // (notes) nunca entram; motivos (reason) entram cortados pelo clip.
  'purchase_approval_limits.updated': ['limits.roleId', 'limits.maxTotal'],
  // (ADR-0045 etapa 3) `quoteId`: o pedido saiu de uma cotação.
  'purchase_order.created': ['number', 'unitId', 'supplierId', 'total', 'itemCount', 'quoteId'],
  'purchase_order.updated': ['supplierId', 'total', 'expectedOn', 'itemCount'].flatMap((f) => [
    `before.${f}`,
    `after.${f}`,
  ]),
  'purchase_order.submitted': ['number', 'total'],
  'purchase_order.approved': ['number', 'total', 'approvalLimit'],
  'purchase_order.rejected': ['number', 'total', 'reason'],
  'purchase_order.sent': ['number'],
  'purchase_order.cancelled': ['number', 'reason'],
  'purchase_order.closed': ['number', 'reason', 'pendingDoses'],
  'stock.received': [
    'invoiceNumber',
    'supplierId',
    'doses',
    'itemCount',
    'consumableCount',
    'withoutOrder',
    // ADR-0054: a compra entrou na Filial (o motivo fica no recebimento).
    'branchPurchase',
    'quarantine',
    'arrivalOutOfRange',
    'priceAboveOrder',
  ],
  // ADR-0061: a conferência guardada só registra o número da nota e quantos itens tem; fornecedor e valores ficam fora.
  'stock.receipt_draft_started': ['invoiceNumber', 'itemCount'],
  'stock.receipt_draft_discarded': ['invoiceNumber', 'itemCount'],
  // ADR-0038: a perda que fecha o frasco multidose aberto diz qual.
  'stock.request_created': ['kind', 'doses', 'lossReason', 'receiptId', 'reason', 'openVialId'],
  // (0.57.0) `pendingDoses` e `pendingItemId`: as doses do cadastro pendente. (ADR-0045, adendo de 15/12)
  // `selfApproval: 'implantacao'`: quem pediu decidiu o próprio saldo inicial, sem outra pessoa que aprove na unidade.
  'stock.request_approved': [
    'kind',
    'doses',
    'reason',
    'lotId',
    'expiresOnBefore',
    'expiresOnAfter',
    'pendingDoses',
    'pendingItemId',
    'selfApproval',
  ],
  // (ADR-0045 etapa 2) `expiredHold`: o lote estava vencido e as doses passaram ao bloqueio "vencido".
  'stock.request_rejected': ['kind', 'doses', 'reason', 'expiredHold', 'pendingDoses', 'pendingItemId', 'selfApproval'],
  'stock.loss_posted': ['lotId', 'doses', 'reason', 'blockId', 'openVialId'],
  'stock.block_created': ['lotId', 'doses', 'origin', 'reason'],
  'stock.block_released': ['lotId', 'doses', 'origin', 'reason'],
  // M10a (ADR-0024): sem dado pessoal; o motivo é texto do operador.
  'stock.transfer_requested': ['number', 'fromUnitId', 'toUnitId', 'items', 'note'],
  'stock.transfer_rejected': ['number', 'reason'],
  'stock.transfer_approved': ['number', 'fromUnitId', 'toUnitId'],
  'stock.transfer_dispatched': [
    'number',
    'fromUnitId',
    'toUnitId',
    'crossEntity',
    'lines',
    'consumables',
    'temperature',
    'nfeKey',
  ],
  'stock.transfer_cancelled': ['number', 'status', 'reason'],
  'stock.transfer_received': ['number', 'temperature', 'outOfRange', 'lines', 'consumables', 'discrepancy', 'partial'],
  'stock.transfer_resolved': ['number', 'lines', 'consumables', 'reason'],
  'stock.transfer_note_adjusted': ['number', 'kind', 'doses', 'consumables', 'resolution', 'nfeKey'],
  // M10c (ADR-0030): a chave da rede e a taxa; o fechamento e o estorno, com os CNPJs, os valores e os títulos.
  'intercompany.settings_changed': ['crossEntityEnabled', 'feePerDose'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'intercompany.closed': ['number', 'competence', 'dueOn', 'entries', 'pairs', 'titleIds'],
  'intercompany.closing_reversed': ['number', 'competence', 'reason', 'titleIds'],
  'intercompany.settled': ['number', 'creditorLegalEntityId', 'debtorLegalEntityId', 'amount', 'settledOn', 'batchIds'],
  'stock.block_discarded': ['lotId', 'doses', 'origin', 'reason', 'openVialId'],
  'stock.recall_created': ['vaccineId', 'manufacturer', 'lotNumber', 'reason', 'affectedBalances'],
  'stock.recall_ended': ['lotNumber', 'reason'],
  // ADR-0038: o escopo (inventário completo ou conferência do dia) e os frascos vencidos que a aprovação fechou.
  'stock.inventory_opened': ['scope'],
  'stock.inventory_counted': ['countedLots'],
  'stock.inventory_submitted': ['countedLots', 'scope'],
  'stock.inventory_closed': ['countedLots', 'scope'],
  // (ADR-0045, adendo de 20/12) `selfApproval: 'implantacao'`: quem contou zerou o próprio saldo inicial.
  'stock.inventory_approved': ['adjustments', 'closedVials', 'selfApproval'],
  'stock.inventory_cancelled': ['reason'],
  'stock.minimums_updated': ['minimums.vaccineId', 'minimums.minDoses'],
  'stock.ledger_divergence': ['count'],
  // (ADR-0053) O motivo é texto livre: fica só no lançamento de custo.
  'stock.cost_informed': ['lotId', 'productId', 'doses', 'unitCost', 'averageBefore', 'averageAfter'],
  'stock.cost_divergence': ['legalEntityId', 'count', 'consumables'],
  // (ADR-0045 etapa 2) O código do produto no fornecedor é do fornecedor (não é dado pessoal).
  'stock.supplier_code_learned': ['supplierId', 'code', 'receiptId', 'productId', 'commercialUnit'],
  'stock.supplier_code_changed': [
    'supplierId',
    'code',
    'receiptId',
    'productId',
    'commercialUnit',
    'productIdBefore',
    'commercialUnitBefore',
  ],
  'stock.supplier_code_removed': ['supplierId', 'code', 'productId', 'commercialUnit'],
  // (ADR-0045 etapa 3) Cotação e parâmetros de rentabilidade: dados comerciais do fornecedor e do CNPJ, sem dado pessoal.
  'purchase_quote.created': ['number', 'unitId', 'items.productId', 'items.packs', 'supplierIds', 'respondBy'],
  'purchase_quote.response_registered': [
    'number',
    'supplierId',
    'status',
    'prices.itemId',
    'prices.packPrice',
    'freight',
    'leadTimeDays',
    'paymentTerms',
    'validUntil',
    'before.status',
    'before.prices.itemId',
    'before.prices.packPrice',
    'before.freight',
  ],
  'purchase_quote.ordered': [
    'number',
    'selections.itemId',
    'selections.supplierId',
    'orders.id',
    'orders.number',
    'orders.supplierId',
    'orders.total',
  ],
  'purchase_quote.cancelled': ['number', 'reason'],
  'stock.margin_settings_changed': [
    'legalEntityId',
    ...['taxPct', 'commissionPct', 'otherVariablePct', 'targetMarginPct', 'minimumMarginPct'].flatMap((f) => [
      `before.${f}`,
      `after.${f}`,
    ]),
  ],
  // (ADR-0045 etapa 4) O cadastro do equipamento; o responsável técnico e o plano de contingência ficam ocultos (nome
  // de pessoa e texto livre).
  'cold_equipment.created': ['name', 'kind', 'minC', 'maxC', ...COLD_EQUIPMENT_REGISTER_FIELDS],
  'cold_equipment.updated': ['name', 'kind', 'minC', 'maxC', ...COLD_EQUIPMENT_REGISTER_FIELDS].flatMap((f) => [
    `before.${f}`,
    `after.${f}`,
  ]),
  'cold_equipment.event_recorded': ['equipmentId', 'kind', 'startedAt', 'endedAt', 'nextDueOn', 'reference'],
  // (ADR-0045 etapa 5) Sem dado de pessoa: o tipo do alerta, a prioridade e o limite; a rotina, o período e a tentativa.
  'stock.alert_rule_changed': [
    'kind',
    ...['enabled', 'priority', 'threshold'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  ],
  'stock.routine_reprocessed': ['routine', 'periodKey', 'attempt'],
  // (ADR-0045 etapa 4) Gestão sanitária: contagens, ids, decisões e o destino; a justificativa e as notas (texto
  // livre) ficam ocultas, e as pessoas da rastreabilidade e do recolhimento entram só como contagem.
  'stock.expired_quarantined': ['units', 'lots', 'doses', 'appointmentItems'],
  'stock.block_evaluated': [
    'blockId',
    'lotId',
    'origin',
    'decision',
    'doses',
    'lossReason',
    'evidence',
    'movementId',
    'lossRequestId',
  ],
  'stock.lot_location_set': ['unitId', 'lotId', 'equipmentId', 'before.equipmentId'],
  'stock.disposal_registered': [
    'unitId',
    'destination',
    'companyName',
    'companyDocument',
    'manifestNumber',
    'disposedOn',
    'movementIds',
    'doses',
  ],
  'stock.disposal_cancelled': ['movementIds', 'doses'],
  'stock.attachment_added': ['ownerType', 'ownerId', 'document', 'contentType', 'sizeBytes', 'sha256'],
  'stock.lot_traced': ['lotNumber', 'units', 'people', 'peopleRestricted'],
  'stock.recall_report_viewed': ['lotNumber', 'units', 'people', 'peopleRestricted'],
  'cold_equipment.deactivated': [],
  'cold_equipment.reactivated': [],
  'cold_chain.reading_out_of_range': [
    'equipmentId',
    'currentC',
    'minC',
    'maxC',
    'rangeMinC',
    'rangeMaxC',
    'measuredAt',
  ],
  'cold_chain.reading_corrected': ['equipmentId', 'currentC', 'minC', 'maxC', 'measuredAt', 'correctsId', 'reason'],
  'cold_chain.correction_confirmed': ['equipmentId', 'correctsId'],
  'supplier.contact_viewed': [],
  // ---------------------------------------------------------------- Etapa 4a (M05/M06)
  // LGPD (2.4.16): nada de nome de cliente, CPF, chave PIX nem notas livres; pessoas só por id.
  'sale_service.created': ['name'],
  'sale_service.updated': ['name'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'sale_service.deactivated': [],
  'sale_service.reactivated': [],
  'sale_price.created': ['itemKind', 'itemId', 'unitId', 'price', 'validFrom'],
  'sale_price.cancelled': ['itemKind', 'itemId', 'unitId', 'price', 'validFrom'],
  'sale_discount_limit.updated': ['limits.roleId', 'limits.maxPercent'],
  'sale.created': ['unitId', 'itemCount', 'total'],
  'sale.updated': ['itemCount', 'total', 'offerUntil', 'renewed'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'sale.discarded': [],
  'sale.confirmed': ['number', 'total', 'discountPercent', 'entitlements'],
  'sale.cancelled': ['number', 'reason', 'requestId'],
  'sale.exchanged': ['number', 'cancelledItems', 'addedItems', 'total', 'reason'],
  'sale.request_created': ['kind', 'number', 'discountPercent', 'courtesy', 'paymentId', 'refundTotal', 'reason'],
  'sale.request_approved': ['kind', 'number', 'discountPercent', 'refundTotal'],
  'sale.request_rejected': ['kind', 'number', 'reason'],
  'sale.request_withdrawn': ['kind', 'number'],
  'sale.payment_received': ['number', 'paymentId', 'method', 'amount', 'installments', 'receiptNumber', 'saleUnitId'],
  // M10b: a venda de outra unidade, sem a pessoa (só o número e a unidade da venda).
  'sale.viewed_from_other_unit': ['number', 'saleUnitId'],
  'sale.payment_corrected': ['number', 'paymentId', 'method', 'amount', 'requestId'],
  'sale.receipt_printed': ['number', 'kind', 'receiptNumber', 'copy'],
  'sale.refund_executed': ['number', 'refundId', 'method', 'amount'],
  'sale.refund_rerouted': ['number', 'refundId', 'fromMethod', 'toMethod', 'reason'],
  'dose_entitlement.beneficiary_changed': ['saleId', 'fromPersonId', 'toPersonId', 'reason'],
  'cash.session_opened': ['registerId', 'businessDate', 'counted', 'expected', 'difference'],
  'cash.opening_reviewed': ['counted', 'expected', 'difference', 'note'],
  'cash.withdrawal': ['transferId', 'amount'],
  'cash.withdrawal_received': ['transferId', 'amount', 'receivedAmount', 'difference'],
  'cash.supply': ['transferId', 'amount'],
  'cash.supply_confirmed': ['transferId', 'amount', 'receivedAmount'],
  'cash.expense': ['expenseId', 'amount', 'categoryId'],
  'cash.income': ['incomeId', 'amount', 'categoryId'],
  'cash.reversal_requested': ['requestId', 'target', 'targetId', 'amount', 'reason'],
  'cash.reversal_approved': ['requestId', 'target', 'targetId', 'amount', 'note'],
  'cash.reversal_rejected': ['requestId', 'target', 'targetId', 'amount', 'note'],
  'cash.reversal_withdrawn': ['requestId', 'target', 'targetId'],
  'cash.supply_cancelled': ['transferId', 'amount'],
  'cash.session_submitted': ['counted', 'closeKind', 'difference'],
  'cash.session_confirmed': ['counted', 'expected', 'difference', 'note'],
  'cash.session_recount': ['note'],
  'cash.session_forced_close': ['counted', 'expected', 'difference', 'note'],
  'finance.account_created': ['kind', 'name', 'legalEntityId', 'unitId'],
  'finance.account_updated': ['name', 'bankCode', 'branch', 'accountNumber'].flatMap((f) => [
    `before.${f}`,
    `after.${f}`,
  ]),
  'finance.account_deactivated': [],
  'finance.account_reactivated': [],
  'finance.opening_requested': ['accountId', 'amount'],
  'finance.opening_approved': ['accountId', 'amount'],
  'finance.opening_rejected': ['accountId', 'amount', 'reason'],
  'finance.unit_settings_updated': [
    'receivingAccountId',
    'cashTolerance',
    'cashExpenseLimit',
    'cashIncomeLimit',
  ].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'finance.acquirer_created': ['name', 'settlementAccountId'],
  'finance.acquirer_updated': ['name', 'settlementAccountId'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'finance.acquirer_deactivated': [],
  'finance.acquirer_reactivated': [],
  'finance.fee_rule_created': [
    'acquirerId',
    'mode',
    'installmentsFrom',
    'installmentsTo',
    'feePercent',
    'firstSettlementDays',
    'intervalDays',
    'validFrom',
  ],
  'finance.category_created': ['direction', 'name', 'parentId'],
  'finance.category_updated': ['name'].flatMap((f) => [`before.${f}`, `after.${f}`]),
  'finance.category_deactivated': [],
  'finance.category_reactivated': [],
  'finance.payment_key_viewed': ['refundId'],
  'finance.ledger_divergence': ['count', 'checks'],
  // ---------------------------------------------------------------- Etapa 4b: empresas e contratos
  'client_company.created': ['cnpj', ...COMPANY_FIELDS, 'contactFieldsChanged'],
  'client_company.updated': [...COMPANY_FIELDS.flatMap((f) => [`before.${f}`, `after.${f}`]), 'contactFieldsChanged'],
  'client_company.deactivated': [],
  'client_company.reactivated': [],
  'client_company.contact_viewed': [],
  'company_contract.created': [...CONTRACT_FIELDS, 'companyId'],
  'company_contract.updated': CONTRACT_FIELDS.flatMap((f) => [`before.${f}`, `after.${f}`]),
  'company_contract.activated': [],
  'company_contract.ended': ['reason'],
  'company_contract.cancelled': ['reason'],
  // ADR-0067: do PDF, só o tipo, o tamanho e o resultado; nunca o nome do arquivo, o texto nem os trechos.
  'company_contract.responsible_changed': ['before', 'after'],
  'company_contract.document_viewed': ['documentId', 'kind'],
  'contract_amendment.created': ['sequence', 'effectiveOn', 'fields', 'added', 'changed', 'removed', 'kept'],
  'contract_amendment.approved': ['sequence', 'effectiveOn'],
  'contract_amendment.rejected': ['sequence', 'reason'],
  'contract_import.file_added': ['documentId', 'kind', 'sizeBytes'],
  'contract_import.file_replaced': ['documentId', 'replaces', 'kind', 'sizeBytes'],
  'contract_import.read': ['documentId', 'status', 'problem', 'pages', 'pagesFromImage'],
  'contract_import.updated': ['fields', 'prices'],
  'contract_import.confirmed': ['contractId', 'company', 'documents', 'prices'],
  'contract_import.discarded': [],
  // Títulos (parte 3): valores, ids e motivo; a descrição e a contraparte em texto ficam de fora.
  'finance.title_created': [
    'direction',
    'origin',
    'unitId',
    'amount',
    'installments',
    'categoryId',
    'counterpartyKind',
    'titleIds',
    // ADR-0037: só se veio o código de pagamento.
    'paymentCode',
    // 0.16.1: receita recebida ou despesa já paga
    'mode',
    // 0.72.0 (ADR-0054 §13): a nota que gerou a conta
    'distributionDocumentId',
    'nfeDocumentId',
    // 0.75.0 (ADR-0056): o mês informado
    'competence',
    // 0.85.0 (ADR-0064): a emissão do documento
    'issuedOn',
    ...WITHHOLDING_FIELDS.map((tax) => `withholdings.${tax}`),
  ],
  'finance.title_updated': [
    ...[
      ...['documentNumber', 'categoryId', 'dueOn', 'expectedAccountId', 'amount', 'competence'],
      ...WITHHOLDING_FIELDS.map((tax) => `withholdings.${tax}`),
    ].flatMap((f) => [`before.${f}`, `after.${f}`]),
    // ADR-0037: `set` ou `removed`, nunca o código.
    'paymentCode',
  ],
  // ADR-0064: o documento ligado à conta (só se veio o código, nunca o código) e o arquivo guardado (sem o nome dele).
  'finance.title_document_linked': [
    ...['dueOn', 'documentNumber', 'amount'].flatMap((f) => [`before.${f}`, `after.${f}`]),
    'paymentCode',
    'installments',
    'titleIds',
  ],
  // ADR-0071: a conferência e as mudanças nas parcelas. Valores, datas e contagens; nunca o código, o CNPJ ou o arquivo.
  'finance.boleto_draft_started': ['targetId'],
  'finance.boleto_draft_discarded': ['boletos'],
  'finance.boletos_linked': [...TITLE_OPERATION_FIELDS, 'identification', 'boletos', 'divergences'],
  'finance.title_scheduled': TITLE_OPERATION_FIELDS,
  'finance.boleto_replaced': [...TITLE_OPERATION_FIELDS, 'reason'],
  'finance.boleto_removed': [...TITLE_OPERATION_FIELDS, 'reason'],
  'finance.title_operation_undone': [...TITLE_OPERATION_FIELDS, 'undoes', 'reason'],
  'finance.title_attachment_added': ['attachmentId', 'contentType', 'sizeBytes', 'sha256'],
  'finance.title_reviewed': ['amount'],
  'finance.title_approved': ['amount'],
  'finance.title_cancelled': ['amount', 'reason'],
  'finance.title_written_off': ['amount', 'reason'],
  'finance.title_post_reviewed': ['amount'],
  'finance.recurring_created': ['unitId', 'amount', 'categoryId', 'counterpartyKind', 'firstDueOn', 'lastDueOn'],
  'finance.recurring_updated': ['amount', 'categoryId', 'firstDueOn', 'lastDueOn', 'expectedAccountId'].flatMap((f) => [
    `before.${f}`,
    `after.${f}`,
  ]),
  'finance.recurring_submitted': ['amount'],
  'finance.recurring_approved': ['amount'],
  'finance.recurring_rejected': ['reason'],
  'finance.recurring_ended': ['reason'],
  'finance.recurring_cancelled': ['reason'],
  'finance.recurring_generated': ['recurringId', 'titleIds', 'dueOn'],
  // ADR-0064: pausa e retomada; o encontro de contas só com ids e valores.
  'finance.recurring_paused': ['reason'],
  'finance.recurring_resumed': ['pausedAt'],
  'finance.credit_offset_recorded': ['creditTitleId', 'invoiceTitleId', 'amount', 'creditLeft', 'invoiceLeft'],
  'finance.title_charges_authorized': ['amount', 'reason'],
  // Baixas e transferências (parte 4): contas, valores e ids.
  'finance.settlement_recorded': ['direction', 'accountId', 'amount', 'adjustment', 'titleIds', 'charges'],
  'finance.settlement_reversed': ['settlementId', 'titleId', 'amount', 'reason'],
  'finance.transfer_reversed': ['kind', 'previousStatus', 'amount', 'reason'],
  'finance.transfer_recorded': ['kind', 'fromAccountId', 'toAccountId', 'amount', 'movedOn', 'feeTitleId', 'fee'],
  'finance.deposit_confirmed': ['amount', 'receivedAmount', 'receivedOn'],
  // ADR-0059: nem o histórico do banco nem a observação, que são texto livre.
  'finance.bank_statement_imported': ['importId', 'periodStart', 'periodEnd', 'lines', 'added'],
  'finance.bank_reconciled': ['accountId', 'kind', 'ignoreReason', 'amount', 'lineIds', 'movementIds'],
  'finance.bank_reconciliation_undone': ['accountId', 'kind', 'reason'],
  'finance.payment_not_received': ['saleId', 'paymentId', 'amount', 'reason', 'refundsCancelled'],
};

/**
 * Segunda barreira: chaves cujo valor NUNCA vai para `changes`, mesmo que alguém as declare na
 * lista (senha, token, segredo TOTP, código de MFA ou de recuperação, hash, cookie, documentos,
 * contato e endereço). A comparação ignora maiúsculas. `code` sozinho é tratado como código de
 * verificação; códigos de cadastro têm nome próprio (ex.: `unitCode`).
 */
const SENSITIVE_KEY = new RegExp(
  [
    'pass(word)?',
    'senha',
    'token',
    'secret',
    'segredo',
    'hash',
    'recovery',
    'otp',
    'cookie',
    'pepper',
    'ciphertext',
    '^code$',
    '^codigo$',
    'mfa_?code',
    'verification',
    '^pin$',
    'pin_?code',
    'api_?key',
    'private_?key',
    'authorization',
    'cpf',
    '^cns$',
    '^rg$',
    'documento',
    'telefone',
    'phone',
    'celular',
    'whats',
    'birth',
    'nascimento',
    'endereco',
    'address',
    '^cep$',
  ].join('|'),
  'i',
);

const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
/** E-mail dentro de texto livre ("Fulano <fulano@exemplo.test>"). */
const EMAIL_IN_TEXT_RE = /[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+/g;
const MAX_STRING = 200;
const MAX_DEPTH = 4;
const MAX_ITEMS = 50;
/**
 * Listas guardam até 100 itens: a lista de permissões de um papel passa de 50 códigos (M10a, 54 no catálogo), e o
 * evento precisa trazer todas. Os objetos continuam com até 50 chaves.
 */
const MAX_LIST_ITEMS = 100;

/** E-mail mascarado para exibição (`a***@exemplo.test`). */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return MASK;
  return `${email[0]}***@${email.slice(at + 1)}`;
}

function maskString(value: string): string {
  if (EMAIL_RE.test(value)) return maskEmail(value);
  const masked = value.replace(EMAIL_IN_TEXT_RE, (match) => maskEmail(match));
  return masked.length > MAX_STRING ? `${masked.slice(0, MAX_STRING)}…` : masked;
}

/** Valor de um campo permitido: tudo dentro dele passa, salvo chaves sensíveis e e-mails. */
function maskValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return maskString(value);
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return MASK;
  if (Array.isArray(value)) return value.slice(0, MAX_LIST_ITEMS).map((item) => maskValue(item, depth + 1));
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_ITEMS)) {
      output[key] = SENSITIVE_KEY.test(key) ? MASK : maskValue(item, depth + 1);
    }
    return output;
  }
  return MASK;
}

function maskObject(
  input: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  depth: number,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input).slice(0, MAX_ITEMS)) {
    output[key] = maskField(value, allowed, prefix === '' ? key : `${prefix}.${key}`, key, depth);
  }
  return output;
}

function maskField(value: unknown, allowed: ReadonlySet<string>, path: string, key: string, depth: number): unknown {
  if (SENSITIVE_KEY.test(key)) return MASK;
  if (allowed.has(path)) return maskValue(value, depth);
  // Só desce se algum campo permitido estiver dentro deste caminho.
  const descends = [...allowed].some((field) => field.startsWith(`${path}.`));
  if (!descends || depth >= MAX_DEPTH || value === null || typeof value !== 'object') return MASK;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_LIST_ITEMS)
      .map((item) =>
        item !== null && typeof item === 'object' && !Array.isArray(item)
          ? maskObject(item as Record<string, unknown>, allowed, path, depth + 1)
          : MASK,
      );
  }
  return maskObject(value as Record<string, unknown>, allowed, path, depth + 1);
}

/** `changes` mascarado com uma lista explícita de campos permitidos (testes e scripts). */
export function maskWithFields(
  fields: readonly string[],
  changes: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!changes) return null;
  return maskObject(changes, new Set(fields), '', 0);
}

/**
 * `changes` da auditoria já mascarado pela lista da ação (`AUDIT_CHANGE_FIELDS`): campos fora da
 * lista e chaves sensíveis viram `[oculto]`, e-mails são parcialmente ocultados (inclusive dentro
 * de texto), textos longos são cortados e a profundidade é limitada.
 */
export function maskChanges(
  action: AuditAction,
  changes: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  return maskWithFields(AUDIT_CHANGE_FIELDS[action] ?? [], changes);
}

/** Texto curto para colunas de exibição (rótulo do alvo, nome da unidade). */
export function clip(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  return value.length > max ? value.slice(0, max) : value;
}
