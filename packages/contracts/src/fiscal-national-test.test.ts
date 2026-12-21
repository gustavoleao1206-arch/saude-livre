import { describe, expect, it } from 'vitest';
import {
  FiscalNationalTestSchema,
  fiscalMunicipalityBlock,
  fiscalMunicipalityBlocked,
} from './fiscal-national-test.js';

const base = {
  legalEntityId: '01234567-89ab-7def-8123-456789abcdef',
  environment: 'homologation',
  outcome: 'accepted',
  sentAt: '2026-12-21T13:00:00.000Z',
  dpsId: `DPS2704302211222333000181${'1'.padStart(5, '0')}${'7'.padStart(15, '0')}`,
  series: '1',
  number: '7',
  accessKey: null,
  nfseNumber: null,
  errors: [],
  municipalityBlocked: false,
  approximateSource: 'tabela informada pelo administrador',
  dpsXml: '<DPS/>',
};

describe('nota de teste na Produção Restrita', () => {
  it('só existe em homologação', () => {
    expect(FiscalNationalTestSchema.parse(base)).toMatchObject({ number: '7' });
    expect(FiscalNationalTestSchema.safeParse({ ...base, environment: 'production' }).success).toBe(false);
  });

  it('o município é o motivo só quando as regras dele (E0037 a E0039) são os únicos erros', () => {
    expect(fiscalMunicipalityBlocked([])).toBe(false);
    expect(fiscalMunicipalityBlocked([{ code: 'E0039' }])).toBe(true);
    expect(fiscalMunicipalityBlocked([{ code: 'E0037' }])).toBe(true);
    expect(fiscalMunicipalityBlocked([{ code: 'E0038' }, { code: 'E0039' }])).toBe(true);
    expect(fiscalMunicipalityBlocked([{ code: 'E0039' }, { code: 'E0310' }])).toBe(false);
    expect(fiscalMunicipalityBlocked([{ code: 'E0036' }])).toBe(false);
  });

  it('a regra do município que vale é a primeira do Anexo I', () => {
    expect(fiscalMunicipalityBlock([{ code: 'E0039' }, { code: 'E0037' }])).toBe('E0037');
    expect(fiscalMunicipalityBlock([{ code: 'E0310' }, { code: 'E0038' }])).toBe('E0038');
    expect(fiscalMunicipalityBlock([{ code: 'E0310' }])).toBeNull();
  });
});
