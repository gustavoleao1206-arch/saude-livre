import { describe, expect, it } from 'vitest';
import {
  FiscalIbptManualRateSchema,
  FiscalIbptUpdateSchema,
  ufOfIbptFileName,
  ufOfMunicipality,
} from './fiscal-ibpt.js';

describe('IBPT (0.63.0, ADR-0049 etapa 2)', () => {
  it('o estado vem do código do município', () => {
    expect(ufOfMunicipality('2704302')).toBe('AL');
    expect(ufOfMunicipality('3550308')).toBe('SP');
    expect(ufOfMunicipality('9904302')).toBeNull();
    expect(ufOfMunicipality('27043')).toBeNull();
    expect(ufOfMunicipality(null)).toBeNull();
  });

  it('o estado no nome do arquivo do IBPT; outro nome não diz nada', () => {
    expect(ufOfIbptFileName('TabelaIBPTaxAL26.2.D.csv')).toBe('AL');
    expect(ufOfIbptFileName('tabelaibptaxsp26.2.d (1).csv')).toBe('SP');
    expect(ufOfIbptFileName('TabelaIBPTaxXX26.2.D.csv')).toBeNull();
    expect(ufOfIbptFileName('planilha.csv')).toBeNull();
  });

  it('token: ausente mantém, nulo apaga, com espaço ou curto é recusado', () => {
    expect(FiscalIbptUpdateSchema.parse({ version: 0, enabled: false })).toEqual({ version: 0, enabled: false });
    expect(FiscalIbptUpdateSchema.parse({ version: 1, enabled: false, token: null }).token).toBeNull();
    expect(FiscalIbptUpdateSchema.parse({ version: 1, enabled: true, token: ' token-ficticio ' }).token).toBe(
      'token-ficticio',
    );
    for (const token of ['curto', 'com espaço dentro', 'acentuação-no-token']) {
      expect(FiscalIbptUpdateSchema.safeParse({ version: 1, enabled: true, token }).success).toBe(false);
    }
  });

  it('manual: exige motivo, período em ordem e federal acima de zero; estadual zero vale para serviço', () => {
    const ok = {
      federal: '13.45',
      state: '0.00',
      municipal: '2.90',
      validFrom: '2026-12-01',
      validTo: '2026-12-31',
      tableVersion: '26.2.D',
      reason: 'Tabela do site do IBPT, API fora do ar',
    };
    expect(FiscalIbptManualRateSchema.safeParse(ok).success).toBe(true);
    const errosDe = (v: object) =>
      FiscalIbptManualRateSchema.safeParse({ ...ok, ...v }).error?.issues.map((i) => i.path.join('.')) ?? [];
    expect(errosDe({ federal: '0.00' })).toEqual(['federal']);
    expect(errosDe({ validTo: '2026-11-30' })).toEqual(['validTo']);
    expect(errosDe({ reason: '' })).toEqual(['reason']);
    expect(errosDe({ municipal: '101' })).toEqual(['municipal']);
  });
});
