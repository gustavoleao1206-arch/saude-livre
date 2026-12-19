import { DATA_IMPORT_CSV_TYPE, DATA_IMPORT_XLSX_TYPE } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { buildXlsx } from '../../../test/support/xlsx.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { dataImportPolicy } from './data-import-policy.js';
import { errorType } from './data-imports.service.js';
import { assertPatientHeader, formatOf, readSheet, sanitizeFileName } from './spreadsheet.js';
import { mapSupplierRow, supplierCnpj, supplierColumns, supplierPhone } from './supplier-rows.js';

// CNPJs fictícios com o dígito verificador certo.
const CNPJ_A = '11222333000181';
const CNPJ_ZERO = '04252011000110';

const problemOf = (fn: () => unknown): { code: string; detail?: string } | null => {
  try {
    fn();
  } catch (error) {
    if (error instanceof ProblemException) return { code: error.code, detail: error.detail };
    throw error;
  }
  return null;
};

describe('planilha de fornecedores (ADR-0033)', () => {
  it('formato da rede: o primeiro "Nome" é o contato e o segundo, o nome fantasia', () => {
    const columns = supplierColumns(['Nome', 'telefone', 'E-mail', 'Nome', 'Razão Social', 'CNPJ']);
    expect(columns).toEqual({
      contactName: 0,
      contactPhone: 1,
      contactEmail: 2,
      tradeName: 3,
      corporateName: 4,
      cnpj: 5,
    });
  });

  it('cabeçalhos explícitos, em qualquer ordem e com acento ou maiúsculas', () => {
    expect(supplierColumns(['CNPJ', 'RAZAO SOCIAL', 'Nome fantasia', 'Contato', 'Email', 'Telefone:'])).toEqual({
      cnpj: 0,
      corporateName: 1,
      tradeName: 2,
      contactName: 3,
      contactEmail: 4,
      contactPhone: 5,
    });
    // Com "Contato" explícito, o "Nome" vira o nome fantasia.
    expect(supplierColumns(['Contato', 'Nome', 'Razão social', 'CNPJ'])).toMatchObject({
      contactName: 0,
      tradeName: 1,
    });
  });

  it('sem CNPJ ou razão social, ou com coluna repetida: cabeçalho inválido, sem citar o texto do arquivo', () => {
    const missing = problemOf(() => supplierColumns(['Nome', 'telefone', 'Fulano de Tal']));
    expect(missing).toMatchObject({ code: 'data_import.header_invalid' });
    expect(missing?.detail).toMatch(/CNPJ e Razão social/);
    expect(missing?.detail).not.toContain('Fulano');
    const repeated = problemOf(() => supplierColumns(['CNPJ', 'cnpj', 'Razão social']));
    expect(repeated?.detail).toMatch(/"CNPJ" aparece mais de uma vez/);
  });

  it('a linha: CNPJ com os zeros que o Excel tira, telefone normalizado e campos inválidos descartados', () => {
    const columns = supplierColumns(['Nome', 'telefone', 'E-mail', 'Nome', 'Razão Social', 'CNPJ']);
    const ok = mapSupplierRow(
      2,
      [
        'Ana Contato',
        '(82) 3322-1100 / 98877-6655',
        'ANA@Exemplo.test',
        'Vacinas Fictícias',
        'Fictícia Ltda',
        '4252011000110',
      ],
      columns,
    );
    expect(ok).toEqual({
      line: 2,
      cnpj: CNPJ_ZERO,
      invalid: null,
      warnings: [],
      input: {
        cnpj: CNPJ_ZERO,
        corporateName: 'Fictícia Ltda',
        tradeName: 'Vacinas Fictícias',
        contactName: 'Ana Contato',
        contactEmail: 'ana@exemplo.test',
        contactPhone: '+558233221100',
        // A planilha não traz os dados fiscais: eles vêm do XML da nota ou da tela (ADR-0054).
        uf: null,
        stateRegistration: null,
        taxRegime: null,
      },
    });
    const ruins = mapSupplierRow(3, ['A', '123', 'sem-arroba', '', 'Outra Ltda', '11.222.333/0001-81'], columns);
    expect(ruins.invalid).toBeNull();
    expect(ruins.warnings).toEqual(['contato', 'email', 'telefone']);
    expect(ruins.input).toMatchObject({ cnpj: CNPJ_A, contactName: null, contactEmail: null, contactPhone: null });
  });

  it('a linha fora: sem CNPJ, CNPJ inválido e sem razão social', () => {
    const columns = supplierColumns(['CNPJ', 'Razão social']);
    expect(mapSupplierRow(2, ['', 'Fictícia Ltda'], columns).invalid).toBe('cnpj_ausente');
    expect(mapSupplierRow(3, ['11.222.333/0001-82', 'Fictícia Ltda'], columns).invalid).toBe('cnpj_invalido');
    expect(mapSupplierRow(4, ['1,12223E+13', 'Fictícia Ltda'], columns).invalid).toBe('cnpj_invalido');
    expect(mapSupplierRow(5, [CNPJ_A, ''], columns)).toMatchObject({ invalid: 'razao_social_ausente', input: null });
  });

  it('CNPJ e telefone', () => {
    expect(supplierCnpj('11.222.333/0001-81')).toBe(CNPJ_A);
    expect(supplierCnpj('4252011000110')).toBe(CNPJ_ZERO);
    expect(supplierCnpj('12.ABC.345/01DE-35')).toBe('12ABC34501DE35');
    expect(supplierCnpj('não tem')).toBeNull();
    expect(supplierPhone('0xx82 3322-1100')).toBe('8233221100');
    expect(supplierPhone('5582988776655')).toBe('+5582988776655');
    expect(supplierPhone('(82) 98877-6655 ou (82) 3322-1100')).toBe('82988776655');
    expect(supplierPhone('+1 415 555 0100')).toBe('+1 415 555 0100');
  });
});

describe('leitura da planilha enviada (ADR-0033)', () => {
  it('CSV e XLSX dão o mesmo cabeçalho e as mesmas linhas, com o número da linha', () => {
    const csv = readSheet(
      Buffer.from(`\uFEFFNome;telefone;CNPJ\r\nAna;82988776655;${CNPJ_A}\r\n\r\n`, 'utf8'),
      `${DATA_IMPORT_CSV_TYPE}; charset=utf-8`,
    );
    expect(csv).toEqual({
      format: 'csv',
      header: ['Nome', 'telefone', 'CNPJ'],
      rows: [{ line: 2, cells: ['Ana', '82988776655', CNPJ_A] }],
    });
    const xlsx = readSheet(
      buildXlsx([
        ['Nome', 'telefone', 'CNPJ'],
        [' Ana ', 82988776655, 11222333000181],
      ]),
      DATA_IMPORT_XLSX_TYPE,
    );
    expect(xlsx).toEqual({ ...csv, format: 'xlsx' });
  });

  it('o tipo pelo Content-Type e os bytes conferidos (XLSX enviado como CSV, .xls antigo, corpo vazio)', () => {
    expect(formatOf('text/csv')).toBe('csv');
    expect(formatOf('application/json')).toBeNull();
    const xlsx = buildXlsx([['CNPJ']]);
    expect(problemOf(() => readSheet(xlsx, DATA_IMPORT_CSV_TYPE))?.detail).toMatch(/extensão \.xlsx/);
    expect(problemOf(() => readSheet(Buffer.from('a;b\n1;2'), DATA_IMPORT_XLSX_TYPE))?.code).toBe(
      'data_import.file_invalid',
    );
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    expect(problemOf(() => readSheet(ole, DATA_IMPORT_XLSX_TYPE))?.detail).toMatch(/\.xls\) ou tem senha/);
    expect(problemOf(() => readSheet({}, DATA_IMPORT_CSV_TYPE))?.code).toBe('data_import.file_invalid');
    expect(problemOf(() => readSheet(Buffer.from('a;b'), 'application/json'))?.code).toBe('data_import.file_invalid');
    expect(problemOf(() => readSheet(Buffer.from('a;"b\n1;2'), DATA_IMPORT_CSV_TYPE))).toEqual({
      code: 'data_import.file_invalid',
      detail: 'CSV: Aspas sem fechamento a partir da linha 1.',
    });
  });

  it('linhas demais (CSV) e o cabeçalho do relatório de pacientes', () => {
    const many = `CLICODIGO;CLINOME\n${'1;Fulano\n'.repeat(10_001)}`;
    expect(problemOf(() => readSheet(Buffer.from(many), DATA_IMPORT_CSV_TYPE))?.code).toBe('data_import.too_many_rows');
    expect(problemOf(() => assertPatientHeader(['CLICODIGO', 'Clí Nome']))?.detail).toMatch(/CLINOME/);
    expect(problemOf(() => assertPatientHeader(['clicodigo', 'CLINOME', 'Óbito provável']))).toBeNull();
  });

  it('o nome do arquivo sem o caminho e sem caracteres de controle, até 120 caracteres', () => {
    expect(sanitizeFileName(encodeURIComponent('C:\\Users\\luis\\Fornecedores março.xlsx'))).toBe(
      'Fornecedores março.xlsx',
    );
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName(`${'a'.repeat(200)}.csv`)).toHaveLength(120);
    expect(sanitizeFileName('%E0%A4%A')).toBe('%E0%A4%A');
    expect(sanitizeFileName(encodeURIComponent('nome\u0007.csv'))).toBe('nome.csv');
    expect(sanitizeFileName(undefined)).toBeNull();
    expect(sanitizeFileName('   ')).toBeNull();
  });
});

describe('regra dos pacientes reais e o tipo do erro (ADR-0033)', () => {
  it('pacientes só com DATA_ENVIRONMENT=real em produção, ou nos testes com a origem local', () => {
    const local = 'http://localhost:3100';
    const https = 'https://crm.exemplo.test';
    expect(dataImportPolicy({ NODE_ENV: 'production', DATA_ENVIRONMENT: 'real', APP_ORIGIN: https })).toEqual({
      patientsAllowed: true,
    });
    for (const env of [
      { NODE_ENV: 'production', DATA_ENVIRONMENT: 'demonstration', APP_ORIGIN: https },
      { NODE_ENV: 'development', DATA_ENVIRONMENT: 'demonstration', APP_ORIGIN: local },
      { NODE_ENV: 'development', DATA_ENVIRONMENT: 'real', APP_ORIGIN: local },
      { NODE_ENV: 'test', DATA_ENVIRONMENT: 'demonstration', APP_ORIGIN: 'http://crm.exemplo.test' },
    ] as const) {
      expect(dataImportPolicy(env).patientsAllowed, JSON.stringify(env)).toBe(false);
    }
    expect(dataImportPolicy({ NODE_ENV: 'test', DATA_ENVIRONMENT: 'demonstration', APP_ORIGIN: local })).toEqual({
      patientsAllowed: true,
    });
  });

  it('o tipo do erro, nunca a mensagem', () => {
    const prisma = Object.assign(new Error('Failing row contains (Maria, 52998224725)'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
    });
    expect(errorType(prisma)).toBe('PrismaClientKnownRequestError P2002');
    expect(errorType(new TypeError('valor 52998224725'))).toBe('TypeError');
    expect(errorType(new ProblemException('supplier.cnpj_duplicate'))).toBe('problema supplier.cnpj_duplicate');
    expect(errorType('texto')).toBe('Erro');
  });
});
