import { describe, expect, it } from 'vitest';
import {
  CONTRACT_DOCUMENT_PROBLEM_LABELS,
  CONTRACT_DOCUMENT_PROBLEMS,
  ContractImportUpdateRequestSchema,
  ContractImportUploadQuerySchema,
  IMPORT_FIELD_GROUPS,
  IMPORT_FIELD_KEYS,
  importFieldInfo,
  importFieldText,
  importSummaryLabel,
} from './index.js';

const uuid = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;

describe('campos da importação', () => {
  it('todo campo tem grupo, nome e tipo; as escolhas trazem as opções', () => {
    for (const key of IMPORT_FIELD_KEYS) {
      const info = importFieldInfo(key);
      expect(IMPORT_FIELD_GROUPS).toContain(info.group);
      expect(info.label.length).toBeGreaterThan(1);
      expect(!!info.options, key).toBe(info.type === 'choice');
    }
  });
  it('o valor vira texto de tela sem mudar de significado', () => {
    const names = { [uuid(1)]: 'Serraria', [uuid(2)]: 'Ponta Verde' };
    expect(importFieldText('startsOn', '2027-01-01')).toBe('01/01/2027');
    expect(importFieldText('lateFinePercent', '2.00')).toBe('2,00%');
    expect(importFieldText('paymentMethod', 'boleto')).toBe('Boleto');
    expect(importFieldText('indefinite', 'false')).toBe('Não');
    expect(importFieldText('paymentTermDays', '28')).toBe('28 dias');
    expect(importFieldText('unitIds', `${uuid(1)},${uuid(2)}`, names)).toBe('Serraria, Ponta Verde');
    expect(importFieldText('unitId', uuid(9), names)).toBeNull();
    expect(importFieldText('object', null)).toBeNull();
    // Um valor fora das opções aparece como está, sem virar outro.
    expect(importFieldText('paymentMethod', 'escambo')).toBe('escambo');
  });
  it('o resumo conta só o que existe', () => {
    expect(importSummaryLabel({ filled: 18, toReview: 3, missingAnnexes: 1 })).toBe(
      '18 campos preenchidos · 3 para revisar · 1 anexo pendente',
    );
    expect(importSummaryLabel({ filled: 1, toReview: 0, missingAnnexes: 0 })).toBe('1 campo preenchido');
    expect(importSummaryLabel({ filled: 0, toReview: 0, missingAnnexes: 2 })).toBe(
      '0 campos preenchidos · 2 anexos pendentes',
    );
  });
});

describe('pedidos da importação', () => {
  it('cada problema do arquivo diz o que fazer', () => {
    for (const problem of CONTRACT_DOCUMENT_PROBLEMS)
      expect(CONTRACT_DOCUMENT_PROBLEM_LABELS[problem]).toMatch(/envie|preencha|tente|confira|clique/i);
  });
  it('a correção exige a versão, aceita nulo como "não consta" e recusa campo desconhecido', () => {
    const parse = (value: unknown) => ContractImportUpdateRequestSchema.safeParse(value);
    expect(parse({ version: 1, fields: { tradeName: null, endsOn: '2027-12-31' } }).success).toBe(true);
    expect(parse({ fields: { tradeName: null } }).success).toBe(false);
    expect(parse({ version: 1, fields: { salario: '1' } }).success).toBe(false);
  });
  it('o envio aceita só ids válidos no endereço', () => {
    expect(ContractImportUploadQuerySchema.safeParse({}).success).toBe(true);
    expect(ContractImportUploadQuerySchema.safeParse({ contractId: uuid(1), kind: 'amendment' }).success).toBe(true);
    expect(ContractImportUploadQuerySchema.safeParse({ companyId: 'Empresa Tal' }).success).toBe(false);
    expect(ContractImportUploadQuerySchema.safeParse({ kind: 'planilha' }).success).toBe(false);
  });
});
