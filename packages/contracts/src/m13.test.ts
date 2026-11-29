import { describe, expect, it } from 'vitest';
import {
  FISCAL_SUGGESTED_OPERATION_INDICATOR,
  FiscalDocumentCancelRequestSchema,
  FiscalNationalSettingsUpdateSchema,
  FiscalSettingsSchema,
  FiscalSettingsUpdateRequestSchema,
} from './fiscal.js';

/** M13 (0.23.0, ADR-0020): o emissor nacional na configuração fiscal do CNPJ. */
describe('contratos M13: emissor nacional por CNPJ', () => {
  const pronto = {
    environment: 'homologation',
    nbsCode: '123012100',
    dpsSeries: '1',
    dpsNextNumber: 1,
    approximateTaxes: { federal: '13.45', state: '0.00', municipal: '5.00' },
    ibsCbs: { cst: '000', classCode: '000001', operationIndicator: FISCAL_SUGGESTED_OPERATION_INDICATOR },
  };
  const caminhos = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
    r.success ? [] : r.error!.issues.map((i) => i.path.join('.')).sort();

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

  it('formatos da DPS: NBS 9 dígitos, série até 89999 e não zero, número até 15 dígitos, cClassTrib começa pelo CST', () => {
    const erro = (patch: object) => caminhos(FiscalNationalSettingsUpdateSchema.safeParse({ ...pronto, ...patch }));
    expect(erro({ nbsCode: '1234' })).toEqual(['nbsCode']);
    expect(erro({ dpsSeries: '90000' })).toEqual(['dpsSeries']);
    expect(erro({ dpsSeries: '0' })).toEqual(['dpsSeries']);
    expect(erro({ dpsSeries: '89999' })).toEqual([]);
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

  it('a resposta sem `national` (cliente e mock anteriores à 0.23.0) continua válida', () => {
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
