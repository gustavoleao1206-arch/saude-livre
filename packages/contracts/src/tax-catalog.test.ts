import { describe, expect, it } from 'vitest';
import {
  formatCest,
  formatNcm,
  SupplierUpdateRequestSchema,
  VaccineProductCreateRequestSchema,
  VaccineProductUpdateRequestSchema,
} from './index.js';

describe('catálogo fiscal (0.69.0)', () => {
  const version = 1;

  it('aceita os códigos com pontos e guarda só os dígitos; vazio limpa', () => {
    expect(
      VaccineProductUpdateRequestSchema.parse({ version, ncm: '3002.41.20', cest: '13.004.00', taxClassCode: ' ' }),
    ).toEqual({ version, ncm: '30024120', cest: '1300400', taxClassCode: null });
  });

  it.each([
    ['ncm', '3002.41', 'O NCM tem 8 dígitos'],
    ['cest', '123', 'O CEST tem 7 dígitos'],
    ['taxClassCode', '20000', 'O código de classificação tributária tem 6 dígitos'],
    ['ncm', 'vacina', 'NCM inválido'],
  ])('recusa %s = %s', (field, value, message) => {
    const result = VaccineProductUpdateRequestSchema.safeParse({ version, [field]: value });
    expect(result.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([[field, message]]);
  });

  it('sem os campos, o cadastro nasce sem classificação', () => {
    const product = VaccineProductCreateRequestSchema.parse({
      vaccineId: '01890000-0000-7000-8000-000000000001',
      manufacturer: 'Fabricante fictício',
      tradeName: 'Vacina fictícia',
      anvisaRegistration: '1234567890123',
      dosesPerVial: 1,
      vialsPerPack: 1,
    });
    expect(product).toMatchObject({ ncm: null, cest: null, taxClassCode: null });
  });

  it('fornecedor: UF e regime só da lista; em branco limpa', () => {
    expect(
      SupplierUpdateRequestSchema.parse({ version, uf: 'AL', stateRegistration: 'ISENTO', taxRegime: '' }),
    ).toEqual({
      version,
      uf: 'AL',
      stateRegistration: 'ISENTO',
      taxRegime: null,
    });
    expect(SupplierUpdateRequestSchema.safeParse({ version, uf: 'XX' }).success).toBe(false);
    expect(SupplierUpdateRequestSchema.safeParse({ version, taxRegime: '5' }).success).toBe(false);
  });

  it('mostra os códigos com pontos', () => {
    expect([formatNcm('30024120'), formatCest('1300400')]).toEqual(['3002.41.20', '13.004.00']);
  });
});
