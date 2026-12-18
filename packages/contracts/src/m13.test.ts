import { describe, expect, it } from 'vitest';
import {
  FISCAL_SUGGESTED_OPERATION_INDICATOR,
  canonicalDpsSeries,
  FiscalDocumentCancelRequestSchema,
  FiscalNationalSettingsUpdateSchema,
  FiscalSettingsSchema,
  FiscalSettingsUpdateRequestSchema,
  saleAcceptsFiscalDocument,
} from './fiscal.js';
import {
  FISCAL_EXPORT_CONTENTS,
  FISCAL_EXPORT_EARLIEST_MONTH,
  FISCAL_EXPORTS_PER_HOUR,
  FiscalAccountingExportQuerySchema,
  FiscalExportOptionsSchema,
  fiscalExportFileName,
  fiscalMonthRange,
  previousFiscalMonth,
} from './fiscal-export.js';
import { NETWORK_ONLY_PERMISSION_CODES, PERMISSION_CATALOG, SENSITIVE_PERMISSION_CODES } from './permissions.js';

/** M13 (0.24.0, ADR-0020): o emissor nacional na configuração fiscal do CNPJ. */
describe('contratos M13: emissor nacional por CNPJ', () => {
  const pronto = {
    environment: 'homologation',
    nbsCode: '123019900',
    dpsSeries: '1',
    dpsNextNumber: 1,
    approximateTaxes: { federal: '13.45', state: '0.00', municipal: '5.00' },
    ibsCbs: { cst: '000', classCode: '000001', operationIndicator: FISCAL_SUGGESTED_OPERATION_INDICATOR },
  };
  const caminhos = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
    r.success ? [] : r.error!.issues.map((i) => i.path.join('.')).sort();

  it('a série validada tem uma só chave de numeração, com ou sem zeros à esquerda', () => {
    for (const series of ['1', '01', '00001', '00100', '10001', '49999']) {
      const input = FiscalNationalSettingsUpdateSchema.parse({ ...pronto, dpsSeries: series });
      expect(canonicalDpsSeries(input.dpsSeries!)).toBe(String(Number(series)));
    }
    expect(FiscalNationalSettingsUpdateSchema.safeParse({ ...pronto, dpsSeries: '00000' }).success).toBe(false);
  });

  it('padrões: desligado, regime especial 0, número 1, sem alíquota na DPS', () => {
    expect(FiscalNationalSettingsUpdateSchema.parse({})).toEqual({
      environment: 'disabled',
      nbsCode: null,
      specialTaxRegime: '0',
      dpsSeries: null,
      dpsNextNumber: 1,
      sendIssRate: false,
      approximateTaxes: null,
      ibsCbs: { cst: null, classCode: null, operationIndicator: null },
    });
  });

  it('fora do desligado, exige NBS, série, tributos aproximados, CST e classificação', () => {
    expect(caminhos(FiscalNationalSettingsUpdateSchema.safeParse(pronto))).toEqual([]);
    expect(caminhos(FiscalNationalSettingsUpdateSchema.safeParse({ environment: 'homologation' }))).toEqual([
      'approximateTaxes',
      'dpsSeries',
      'ibsCbs.classCode',
      'ibsCbs.cst',
      'nbsCode',
    ]);
  });

  it('formatos da DPS: NBS 9 dígitos, série de 1 a 49999 (E0010, 0.60.0), número até 15 dígitos, cClassTrib começa pelo CST', () => {
    const erro = (patch: object) => caminhos(FiscalNationalSettingsUpdateSchema.safeParse({ ...pronto, ...patch }));
    expect(erro({ nbsCode: '1234' })).toEqual(['nbsCode']);
    expect(erro({ dpsSeries: '90000' })).toEqual(['dpsSeries']);
    expect(erro({ dpsSeries: '50000' })).toEqual(['dpsSeries']);
    expect(erro({ dpsSeries: '0' })).toEqual(['dpsSeries']);
    expect(erro({ dpsSeries: '49999' })).toEqual([]);
    expect(erro({ dpsSeries: '10001' })).toEqual([]);
    expect(erro({ dpsNextNumber: 0 })).toEqual(['dpsNextNumber']);
    expect(erro({ dpsNextNumber: 1_000_000_000_000_000 })).toEqual(['dpsNextNumber']);
    expect(erro({ ibsCbs: { cst: '000', classCode: '200001' } })).toEqual(['ibsCbs.classCode']);
    expect(erro({ ibsCbs: { cst: '000', classCode: '000001', operationIndicator: '12' } })).toEqual([
      'ibsCbs.operationIndicator',
    ]);
    expect(erro({ specialTaxRegime: '7' })).toEqual(['specialTaxRegime']);
  });

  it('na configuração: `national` é opcional; ligado, pede município, serviço e descrição, e recusa o Simples', () => {
    const base = { version: 0, enabled: false, issRate: '2.00' };
    expect(FiscalSettingsUpdateRequestSchema.parse(base).national).toBeUndefined();
    const r = FiscalSettingsUpdateRequestSchema.safeParse({ ...base, taxRegime: 'simples_nacional', national: pronto });
    expect(caminhos(r)).toEqual(['municipalityCode', 'national.environment', 'serviceCode', 'serviceDescription']);
  });

  it('a resposta sem `national` (cliente e mock anteriores à 0.24.0) continua válida', () => {
    const antiga = {
      legalEntityId: '0190f8a5-0000-7000-8000-000000000001',
      cnpj: '11222333000181',
      corporateName: 'Empresa Sintética',
      configured: false,
      enabled: false,
      enabledAt: null,
      municipalRegistration: null,
      municipalityCode: null,
      taxRegime: 'lucro_real',
      serviceCode: null,
      serviceDescription: null,
      issRate: '0.00',
      cbsRate: '0.90',
      ibsRate: '0.10',
      certificateConfigured: false,
      version: 0,
      updated: null,
    };
    expect(FiscalSettingsSchema.safeParse(antiga).success).toBe(true);
  });

  it('cancelamento: o código da justificativa é 9 (Outros) quando ausente e só aceita 1, 2 ou 9', () => {
    expect(FiscalDocumentCancelRequestSchema.parse({ reason: 'Motivo suficiente para cancelar' }).reasonCode).toBe('9');
    expect(
      FiscalDocumentCancelRequestSchema.safeParse({ reason: 'Motivo suficiente para cancelar', reasonCode: '3' })
        .success,
    ).toBe(false);
  });
});

/** M13 (0.32.0, ADR-0032, F6): a exportação contábil mensal por CNPJ. */
describe('contratos M13: exportação contábil', () => {
  const id = '019abcde-0000-7000-8000-000000000001';

  it('a consulta exige o CNPJ e o mês AAAA-MM, de 2020-01 em diante', () => {
    expect(FiscalAccountingExportQuerySchema.parse({ legalEntityId: id, month: ' 2026-11 ' })).toEqual({
      legalEntityId: id,
      month: '2026-11',
    });
    for (const month of ['2026-13', '2026-1', '11/2026', '2019-12', '']) {
      expect(FiscalAccountingExportQuerySchema.safeParse({ legalEntityId: id, month }).success, month).toBe(false);
    }
    expect(FiscalAccountingExportQuerySchema.safeParse({ legalEntityId: 'x', month: '2026-11' }).success).toBe(false);
  });

  it('o mês anterior, o intervalo do mês e o nome do arquivo sem dado pessoal', () => {
    expect(previousFiscalMonth('2026-01')).toBe('2025-12');
    expect(previousFiscalMonth('2026-11')).toBe('2026-10');
    expect(fiscalMonthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(fiscalMonthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(fiscalMonthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(fiscalExportFileName('11222333000181', '2026-11')).toBe('exportacao-contabil_11222333000181_2026-11.zip');
  });

  it('fiscal.export: sensível (MFA), só de rede e do módulo fiscal', () => {
    const entry = PERMISSION_CATALOG.find((p) => p.code === 'fiscal.export');
    expect(entry).toMatchObject({ module: 'fiscal', sensitive: true, networkOnly: true });
    expect(SENSITIVE_PERMISSION_CODES).toContain('fiscal.export');
    expect(NETWORK_ONLY_PERMISSION_CODES).toContain('fiscal.export');
  });

  it('as opções da tela: CNPJ normalizado e os meses no formato da consulta', () => {
    const ok = FiscalExportOptionsSchema.safeParse({
      legalEntities: [
        {
          id,
          cnpj: '11222333000181',
          corporateName: 'Rede Demo Vacinas Nordeste Ltda',
          tradeName: null,
          status: 'active',
          latestMonth: '2026-12',
          suggestedMonth: '2026-11',
        },
      ],
      earliestMonth: FISCAL_EXPORT_EARLIEST_MONTH,
      exportsPerHour: FISCAL_EXPORTS_PER_HOUR,
    });
    expect(ok.success).toBe(true);
    expect(FISCAL_EXPORT_CONTENTS.map((c) => c.file)).toContain('livro-razao.csv');
  });
});

describe('saleAcceptsFiscalDocument', () => {
  const venda = { status: 'confirmed', paymentStatus: 'paid', total: '150.00' };
  it('aceita a venda quitada, também depois de uma devolução parcial', () => {
    expect(saleAcceptsFiscalDocument(venda)).toBe(true);
    expect(saleAcceptsFiscalDocument({ ...venda, paymentStatus: 'partially_refunded' })).toBe(true);
  });
  it.each([
    { paymentStatus: 'unpaid' },
    { paymentStatus: 'partial' },
    { paymentStatus: 'refunded' },
    { total: '0.00' },
    { status: 'cancelled', paymentStatus: 'partially_refunded' },
    { status: 'draft' },
  ])('recusa %j', (extra) => {
    expect(saleAcceptsFiscalDocument({ ...venda, ...extra })).toBe(false);
  });
});
