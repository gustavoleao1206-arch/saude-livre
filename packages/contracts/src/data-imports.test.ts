import { describe, expect, it } from 'vitest';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_TYPE_LABELS } from './audit.js';
import {
  DATA_IMPORT_MAX_BYTES,
  DATA_IMPORT_MAX_ROWS,
  DATA_IMPORT_REASON_LABELS,
  DATA_IMPORT_STATUS_LABELS,
  DATA_IMPORT_STATUSES,
  DATA_IMPORT_XLSX_TYPE,
  DataImportSchema,
  dataImportFileType,
  dataImportReasonLabel,
  PATIENT_IMPORT_EXCLUSIONS,
  PATIENT_IMPORT_FIELD_WARNINGS,
  PATIENT_IMPORT_REVIEW_REASONS,
  SUPPLIER_IMPORT_ALREADY_REGISTERED,
  SUPPLIER_IMPORT_FIELD_WARNINGS,
  SUPPLIER_IMPORT_INVALID_REASONS,
} from './data-imports.js';
import { PERMISSION_CATALOG } from './permissions.js';
import { problemCodeInfo } from './problems.js';

const zeros = (keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, 0]));

const base = {
  id: '019a0000-0000-7000-8000-000000000001',
  kind: 'suppliers',
  status: 'ready',
  format: 'xlsx',
  fileName: 'fornecedores.xlsx',
  rows: 2,
  unit: null,
  progress: { processed: 2, total: 2 },
  createdAt: '2026-12-01T12:00:00.000Z',
  createdBy: { userId: '019a0000-0000-7000-8000-000000000002', name: 'Admin Fictício' },
  expiresAt: '2026-12-01T12:30:00.000Z',
  confirmed: null,
  finishedAt: null,
  preview: {
    kind: 'suppliers',
    total: 2,
    created: 1,
    alreadyRegistered: 0,
    invalid: 1,
    invalidReasons: { ...zeros(SUPPLIER_IMPORT_INVALID_REASONS), cnpj_invalido: 1 },
    warnings: zeros(SUPPLIER_IMPORT_FIELD_WARNINGS),
    errors: {},
  },
  result: null,
  issues: [{ line: 3, reasons: ['cnpj_invalido'] }],
  issuesTotal: 1,
  failureType: null,
  can: { confirm: true, cancel: true },
};

describe('importação de planilhas (0.34.0, ADR-0033)', () => {
  it('a permissão é só de rede e sensível (MFA)', () => {
    expect(PERMISSION_CATALOG.find((p) => p.code === 'admin.data.import')).toMatchObject({
      module: 'admin',
      sensitive: true,
      networkOnly: true,
    });
  });

  it('situações, auditoria e problemas com rótulo e status', () => {
    for (const status of DATA_IMPORT_STATUSES) expect(DATA_IMPORT_STATUS_LABELS[status]).toBeTruthy();
    for (const action of ['started', 'completed', 'failed', 'canceled'] as const) {
      expect(AUDIT_ACTION_LABELS[`data_import.${action}`]).toBeTruthy();
    }
    expect(AUDIT_ENTITY_TYPE_LABELS.data_import).toBe('Importação de planilha');
    expect(problemCodeInfo('data_import.file_invalid').status).toBe(422);
    expect(problemCodeInfo('data_import.header_invalid').status).toBe(422);
    expect(problemCodeInfo('data_import.too_many_rows').status).toBe(422);
    expect(problemCodeInfo('data_import.already_open').status).toBe(409);
    expect(problemCodeInfo('data_import.not_ready').status).toBe(409);
    expect(problemCodeInfo('data_import.real_data_not_ready').status).toBe(409);
    expect(problemCodeInfo('data_import.not_owner').status).toBe(403);
    expect(DATA_IMPORT_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(DATA_IMPORT_MAX_ROWS).toBe(10_000);
  });

  it('todo código de motivo tem rótulo; "erro:" usa o catálogo de problemas', () => {
    for (const code of [
      ...PATIENT_IMPORT_EXCLUSIONS,
      ...PATIENT_IMPORT_REVIEW_REASONS,
      ...PATIENT_IMPORT_FIELD_WARNINGS,
      ...SUPPLIER_IMPORT_INVALID_REASONS,
      ...SUPPLIER_IMPORT_FIELD_WARNINGS,
      SUPPLIER_IMPORT_ALREADY_REGISTERED,
    ]) {
      expect(DATA_IMPORT_REASON_LABELS[code], code).toBeTruthy();
    }
    expect(dataImportReasonLabel('erro:supplier.cnpj_duplicate')).toMatch(/^Recusado: /);
    expect(dataImportReasonLabel('erro:codigo.que.nao.existe')).toBe('Recusado pelo cadastro');
  });

  it('o tipo do arquivo pela extensão (o navegador pode dar outro a um CSV)', () => {
    expect(dataImportFileType('Fornecedores.CSV')).toBe('text/csv');
    expect(dataImportFileType('pacientes.xlsx')).toBe(DATA_IMPORT_XLSX_TYPE);
    expect(dataImportFileType('antigo.xls')).toBeNull();
    expect(dataImportFileType('planilha.ods')).toBeNull();
  });

  it('a importação valida com as contagens do tipo certo e só linha e motivos nos problemas', () => {
    expect(DataImportSchema.safeParse(base).success).toBe(true);
    expect(DataImportSchema.safeParse({ ...base, preview: { ...base.preview, kind: 'patients' } }).success).toBe(false);
    expect(DataImportSchema.safeParse({ ...base, issues: [{ line: 3, reasons: [] }] }).success).toBe(false);
    expect(DataImportSchema.safeParse({ ...base, issues: [{ line: 0, reasons: ['x'] }] }).success).toBe(false);
  });
});
