import { FiscalDocumentCipher } from '../../../core/crypto/fiscal-document.js';
import { PackageTermCipher } from '../../../core/crypto/package-term.js';
import { PaymentKeyCipher } from '../../../core/crypto/payment-key.js';
import { PiiCipher } from '../../../core/crypto/pii.js';
import { nfeText } from '../../../modules/fiscal/nfe/nfe-reader.js';

/**
 * O que a exportação da rede leva de cada tabela (ADR-0027). A lista de tabelas vem do próprio banco (toda tabela com
 * `tenant_id`, mais a linha da rede em `tenants`): uma tabela nova entra sozinha. Esta classificação só tira o que é
 * segredo ou controle técnico e abre o que está cifrado. A exportação recusa (sem gerar nada) se encontrar uma coluna
 * binária ou com nome de segredo que não esteja classificada aqui: um segredo novo nunca sai por descuido.
 */

/** Tabelas que não saem, com o motivo (vai para o LEIA-ME). */
export const EXCLUDED_TABLES: Readonly<Record<string, string>> = {
  sessions: 'sessões de login (tokens de acesso)',
  trusted_devices: 'dispositivos confiáveis do MFA (tokens)',
  calendar_feeds: 'links de assinatura da agenda (tokens de acesso)',
  password_reset_tokens: 'links da redefinição de senha por e-mail (tokens de acesso)',
  mfa_totp: 'segredos dos aplicativos autenticadores',
  mfa_recovery_codes: 'códigos de recuperação do MFA',
  idempotency_keys: 'controle técnico de pedidos repetidos',
  usage_counters: 'contadores técnicos dos limites de uso',
  usage_subjects: 'contadores técnicos dos limites de uso',
  notification_seen: 'marcas de "visto" da central de avisos',
  patient_recent_views: 'atalho de "vistos recentemente" (as consultas ficam na auditoria)',
  tenant_exports: 'os próprios pedidos de exportação',
  platform_events: 'auditoria da plataforma (registro da operadora; a rede tem a própria auditoria em audit_events)',
  tenant_export_chunks: 'os arquivos das exportações',
};

/** Colunas que não saem, com o motivo. */
export const EXCLUDED_COLUMNS: Readonly<Record<string, string>> = {
  'users.password_hash': 'resumo da senha (argon2id)',
  'patients.cpf_index': 'índice cego do CPF (o CPF sai aberto)',
  'patients.cns_index': 'índice cego do CNS (o CNS sai aberto)',
  'patients.foreign_doc_index': 'índice cego do documento estrangeiro (o documento sai aberto)',
  'fiscal_certificates.pfx_sealed': 'certificado A1 (a rede guarda o arquivo original)',
  'fiscal_certificates.password_sealed': 'senha do certificado A1',
  'fiscal_ibpt_settings.token_sealed': 'token da API do IBPT',
  'outbound_message_events.recipient_phone_hash': 'resumo técnico do número que recebeu a mensagem',
  'rnds_outbox.content_hash': 'resumo técnico do registro enviado (o conteúdo sai aberto em rnds_versions)',
  'tenant_brands.logo': 'arquivo do logotipo (a rede tem o original; o tipo, as dimensões e o SHA-256 saem)',
  // ADR-0045 etapa 4: o conteúdo do arquivo do descarte, da avaliação técnica e da ocorrência do equipamento.
  'stock_attachments.data': 'arquivo enviado (a rede tem o original; o nome, o tipo, o tamanho e o SHA-256 saem)',
  // ADR-0064: o arquivo original da conta a pagar.
  'finance_title_attachments.data':
    'arquivo enviado (a rede tem o original; o nome, o tipo, o tamanho e o SHA-256 saem)',
  // ADR-0071: a conferência de boletos em andamento (o que valeu está em finance_boletos e no arquivo da conta).
  'finance_boleto_draft_files.data':
    'arquivo enviado (a rede tem o original; o nome, o tipo, o tamanho e o SHA-256 saem)',
  // ADR-0067: o contrato assinado e o que a leitura achou nele (trabalho interno; o que valeu está no contrato).
  'company_contract_documents.data':
    'arquivo enviado (a rede tem o original; o nome, o tipo, o tamanho e o SHA-256 saem)',
  'company_contract_documents.reading': 'rascunho da leitura do PDF (os dados confirmados saem no contrato)',
  // ADR-0060: a foto da apresentação.
  'vaccine_product_images.data': 'foto da apresentação (a rede tem a original; o tipo, as dimensões e o SHA-256 saem)',
};

/**
 * Nomes que parecem de segredo mas não são: chaves normalizadas de busca, chaves de acesso de notas fiscais (públicas
 * na Receita), datas e marcas da troca de senha, a contagem de tokens da leitura por IA e o período das rotinas do
 * estoque (`2026-12-15`, `2026-W51`).
 */
export const ALLOWED_SECRET_LOOKING: ReadonlySet<string> = new Set([
  'accounting_accounts.system_key',
  // ADR-0059: o SHA-256 do extrato enviado, para não guardar o mesmo arquivo duas vezes.
  'bank_statement_imports.file_hash',
  'card_acquirers.name_key',
  // ADR-0067: o índice de reajuste do contrato (IPCA, por exemplo).
  'company_contract_terms.adjustment_index',
  'consumables.name_key',
  // ADR-0037: a contagem de tokens da leitura por IA (o consumo e o custo), não credencial.
  'document_ai_reads.input_tokens',
  'document_ai_reads.output_tokens',
  'dose_entitlements.dose_index',
  'finance_accounts.name_key',
  'finance_categories.name_key',
  'finance_categories.system_key',
  'fiscal_distribution_documents.access_key',
  'fiscal_documents.access_key',
  // ADR-0049 etapa 2: a chave pública da versão da tabela do IBPT e a data em que o token foi guardado (o token não sai).
  'fiscal_ibpt_rates.table_key',
  'fiscal_ibpt_settings.token_updated_at',
  'nfe_documents.access_key',
  'patients.mother_key',
  'patients.name_key',
  'roles.system_key',
  'sale_refunds.payment_key_hint',
  'sale_services.name_key',
  'stock_receipt_drafts.invoice_key',
  'stock_receipts.invoice_key',
  'stock_requests.return_invoice_key',
  'stock_routine_runs.period_key',
  'stock_scheduled_reports.period_key',
  'stock_transfer_fiscal_issues.resolution_key',
  'stock_transfers.nfe_key',
  'users.must_change_password',
  'users.password_changed_at',
  'users.temporary_password_expires_at',
  'vaccine_aliases.alias_key',
  'vaccine_packages.name_key',
  'vaccines.name_key',
]);

/** Nome de coluna com cara de segredo: precisa de classificação explícita. */
export const SECRET_LOOKING = /(hash|secret|token|password|pepper|sealed|cipher|_index$|otp|key)/;

export interface Openers {
  readonly pii: PiiCipher;
  readonly paymentKey: PaymentKeyCipher;
  readonly fiscalDocument: FiscalDocumentCipher;
  readonly packageTerm: PackageTermCipher;
}

export const openersFrom = (env: { DATA_ENCRYPTION_KEY: string }): Openers => ({
  pii: new PiiCipher(env),
  paymentKey: new PaymentKeyCipher(env),
  fiscalDocument: new FiscalDocumentCipher(env),
  packageTerm: new PackageTermCipher(env),
});

type Row = Record<string, unknown>;
/** As colunas dos dados associados vêm do banco já como texto (`::text`). */
const text = (row: Row, column: string): string => {
  const value = row[column];
  return typeof value === 'string' ? value : '';
};

/** Coluna cifrada que sai aberta: o nome na exportação, as colunas de que precisa e como abrir. */
export interface DecryptedColumn {
  readonly as: string;
  /** Colunas da mesma linha usadas nos dados associados (lidas como texto). */
  readonly needs: readonly string[];
  readonly open: (openers: Openers, tenantId: string, row: Row, sealed: Uint8Array) => string;
}

const patientId = (row: Row) => text(row, 'patient_person_id');

/** O texto cifrado do envio à RNDS leva o id da aplicação: o de outra aplicação não sai como se fosse desta. */
const openForApplication: DecryptedColumn['open'] = (o, tenantId, row, sealed) => {
  const value = o.pii.openNote({ tenantId, patientId: patientId(row) }, 'application_note', sealed);
  const record = JSON.parse(value) as { applicationId?: unknown };
  if (record.applicationId !== text(row, 'application_id')) throw new Error('Texto de outra aplicação');
  return value;
};

export const DECRYPTED_COLUMNS: Readonly<Record<string, DecryptedColumn>> = {
  'patients.cpf_ciphertext': {
    as: 'cpf',
    needs: ['id'],
    open: (o, tenantId, row, sealed) => o.pii.open({ tenantId, patientId: text(row, 'id') }, 'cpf', sealed),
  },
  'patients.cns_ciphertext': {
    as: 'cns',
    needs: ['id'],
    open: (o, tenantId, row, sealed) => o.pii.open({ tenantId, patientId: text(row, 'id') }, 'cns', sealed),
  },
  'patients.foreign_doc_ciphertext': {
    as: 'foreign_document',
    needs: ['id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.open({ tenantId, patientId: text(row, 'id') }, 'foreign_document', sealed),
  },
  'professional_registries.cns_ciphertext': {
    as: 'cns',
    needs: ['user_id'],
    open: (o, tenantId, row, sealed) => o.pii.openProfessionalCns({ tenantId, userId: text(row, 'user_id') }, sealed),
  },
  'vaccine_applications.vaccinator_cns_ciphertext': {
    as: 'vaccinator_cns',
    needs: ['applied_by'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openProfessionalCns({ tenantId, userId: text(row, 'applied_by') }, sealed),
  },
  // Contexto clínico da RIA. O vínculo ao paciente vem da aplicação na mesma rede, sem novo cadastro na fila.
  'rnds_outbox.context_sealed': {
    as: 'ria_context',
    needs: ['application_id', 'patient_person_id'],
    open: openForApplication,
  },
  // ADR-0066: o que saiu e ainda não teve resposta, o motivo de cada decisão e o documento aceito, com o mesmo vínculo.
  'rnds_outbox.sent_sealed': {
    as: 'sent',
    needs: ['application_id', 'patient_person_id'],
    open: openForApplication,
  },
  'rnds_events.detail_sealed': {
    as: 'detail',
    needs: ['application_id', 'patient_person_id'],
    open: openForApplication,
  },
  'rnds_versions.document_sealed': {
    as: 'document',
    needs: ['application_id', 'patient_person_id'],
    open: openForApplication,
  },
  'vaccine_applications.risk_confirmation': {
    as: 'risk_confirmation',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'application_note', sealed),
  },
  'vaccine_applications.lot_reason': {
    as: 'lot_reason',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'application_note', sealed),
  },
  'vaccine_applications.reversal_reason': {
    as: 'reversal_reason',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'application_note', sealed),
  },
  // ADR-0068: os textos da Central de Vacinação, na mesma chave da pessoa.
  'vaccine_applications.backdate_reason': {
    as: 'backdate_reason',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'application_note', sealed),
  },
  'vaccine_applications.notes': {
    as: 'notes',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'application_note', sealed),
  },
  'vaccine_applications.guidance': {
    as: 'guidance',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'application_note', sealed),
  },
  'dose_forecasts.note': {
    as: 'note',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'dose_forecast_note', sealed),
  },
  'dose_forecasts.end_note': {
    as: 'end_note',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'dose_forecast_note', sealed),
  },
  'adverse_event_entries.description': {
    as: 'description',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'adverse_event_note', sealed),
  },
  'adverse_event_entries.conduct': {
    as: 'conduct',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'adverse_event_note', sealed),
  },
  'external_doses.void_reason': {
    as: 'void_reason',
    needs: ['patient_person_id'],
    open: (o, tenantId, row, sealed) =>
      o.pii.openNote({ tenantId, patientId: patientId(row) }, 'external_dose_note', sealed),
  },
  'sale_requests.payment_key_ciphertext': {
    as: 'payment_key',
    needs: ['id'],
    open: (o, tenantId, row, sealed) =>
      o.paymentKey.open({ tenantId, kind: 'sale_request', id: text(row, 'id') }, sealed),
  },
  'sale_refunds.payment_key_ciphertext': {
    as: 'payment_key',
    needs: ['id'],
    open: (o, tenantId, row, sealed) =>
      o.paymentKey.open({ tenantId, kind: 'sale_refund', id: text(row, 'id') }, sealed),
  },
  // ADR-0049: o texto completo do retrato da nota com o CPF do paciente (a cópia legível sai mascarada).
  'fiscal_document_snapshots.sealed_text': {
    as: 'full_text',
    needs: ['legal_entity_id', 'document_id'],
    open: (o, tenantId, row, sealed) =>
      o.fiscalDocument.openSnapshotText(
        { tenantId, legalEntityId: text(row, 'legal_entity_id'), documentId: text(row, 'document_id') },
        sealed,
      ),
  },
  // ADR-0050: o XML da nota ou do evento buscado no Ambiente Nacional.
  'fiscal_distribution_documents.xml_sealed': {
    as: 'document_xml',
    needs: ['legal_entity_id', 'id'],
    open: (o, tenantId, row, sealed) =>
      o.fiscalDocument.openDistribution(
        { tenantId, legalEntityId: text(row, 'legal_entity_id'), documentId: text(row, 'id') },
        sealed,
      ),
  },
  // ADR-0054: o XML da NF-e de entrada, como o emitente a enviou.
  'nfe_documents.xml_sealed': {
    as: 'nfe_xml',
    needs: ['legal_entity_id', 'id'],
    open: (o, tenantId, row, sealed) =>
      nfeText(
        o.fiscalDocument.openInbound(
          { tenantId, legalEntityId: text(row, 'legal_entity_id'), documentId: text(row, 'id') },
          sealed,
        ),
      ),
  },
  // ADR-0065: o termo do pacote como foi enviado, e o comprovante de cada assinatura.
  'package_term_documents.content_sealed': {
    as: 'content',
    needs: ['id'],
    open: (o, tenantId, row, sealed) => o.packageTerm.open({ tenantId, documentId: text(row, 'id') }, sealed),
  },
  'package_term_signers.receipt_sealed': {
    as: 'receipt',
    needs: ['document_id', 'role'],
    open: (o, tenantId, row, sealed) =>
      o.packageTerm.openReceipt({ tenantId, documentId: text(row, 'document_id') }, text(row, 'role'), sealed),
  },
  'fiscal_documents.nfse_xml_sealed': {
    as: 'nfse_xml',
    needs: ['legal_entity_id', 'id'],
    open: (o, tenantId, row, sealed) =>
      o.fiscalDocument.open(
        { tenantId, legalEntityId: text(row, 'legal_entity_id'), documentId: text(row, 'id') },
        sealed,
      ),
  },
};

export interface ColumnInfo {
  readonly name: string;
  readonly type: string;
}

export interface ColumnPlan {
  readonly source: string;
  /** Nome no CSV (o da coluna, ou o do valor aberto). */
  readonly as: string;
  readonly type: string;
  readonly decrypt: DecryptedColumn | null;
}

export class ExportClassificationError extends Error {
  override readonly name = 'ExportClassificationError';
}

/**
 * As colunas que saem de uma tabela, na ordem do banco. Recusa a coluna binária ou com nome de segredo sem
 * classificação (o erro lista todas de uma vez).
 */
export function planColumns(table: string, columns: readonly ColumnInfo[]): ColumnPlan[] {
  const unclassified: string[] = [];
  const plan: ColumnPlan[] = [];
  for (const column of columns) {
    const key = `${table}.${column.name}`;
    if (key in EXCLUDED_COLUMNS) continue;
    const decrypt = DECRYPTED_COLUMNS[key] ?? null;
    if (decrypt) {
      plan.push({ source: column.name, as: decrypt.as, type: 'text', decrypt });
      continue;
    }
    if (column.type === 'bytea' || (SECRET_LOOKING.test(column.name) && !ALLOWED_SECRET_LOOKING.has(key))) {
      unclassified.push(key);
      continue;
    }
    plan.push({ source: column.name, as: column.name, type: column.type, decrypt: null });
  }
  if (unclassified.length > 0) {
    throw new ExportClassificationError(
      `Colunas sem classificação na exportação: ${unclassified.join(', ')}. Classifique em export-catalog.ts ` +
        '(sai, sai aberta ou fica de fora) antes de exportar. Nada foi gerado.',
    );
  }
  return plan;
}
