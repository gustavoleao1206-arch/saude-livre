import { describe, expect, it } from 'vitest';
import { normalizeDecimal, normalizeLooseDate, normalizeMoneyOrZero } from './document-values.js';

/** (ADR-0037, etapa 2) A limpeza dos valores que a IA lê da DANFE: o que não confere volta nulo. */
describe('valores lidos de documentos', () => {
  it('decimal com ponto ou à brasileira, até as casas pedidas', () => {
    expect(normalizeDecimal('10.0000', 4)).toBe('10');
    expect(normalizeDecimal('2,5000', 4)).toBe('2.5');
    expect(normalizeDecimal('1.234,5678', 4)).toBe('1234.5678');
    expect(normalizeDecimal('1,234.56', 2)).toBe('1234.56');
    expect(normalizeDecimal('1.234.567', 0)).toBe('1234567');
    // Sem vírgula, um ponto só é a casa decimal.
    expect(normalizeDecimal('1.000', 4)).toBe('1');
    expect(normalizeDecimal('R$ 0,00', 2)).toBe('0');
    expect(normalizeDecimal('1,23456', 4)).toBeNull();
    expect(normalizeDecimal('dois', 4)).toBeNull();
    expect(normalizeDecimal('-1', 4)).toBeNull();
    expect(normalizeDecimal('1234567890123', 0)).toBeNull();
    expect(normalizeDecimal(null, 2)).toBeNull();
  });

  it('valor que pode ser zero: ausente é zero, inválido é nulo', () => {
    expect(normalizeMoneyOrZero(null)).toBe('0.00');
    expect(normalizeMoneyOrZero(' ')).toBe('0.00');
    expect(normalizeMoneyOrZero('12,5')).toBe('12.50');
    expect(normalizeMoneyOrZero('0,00')).toBe('0.00');
    expect(normalizeMoneyOrZero('1,005')).toBeNull();
  });

  it('data como vem impressa; o mês sozinho vira o último dia (validade) ou o primeiro (fabricação)', () => {
    expect(normalizeLooseDate('2027-06-15')).toBe('2027-06-15');
    expect(normalizeLooseDate('15/06/2027')).toBe('2027-06-15');
    expect(normalizeLooseDate('15.06.27')).toBe('2027-06-15');
    expect(normalizeLooseDate('02/2028')).toBe('2028-02-29');
    expect(normalizeLooseDate('02/27')).toBe('2027-02-28');
    expect(normalizeLooseDate('2027-06')).toBe('2027-06-30');
    expect(normalizeLooseDate('06/2027', 'first')).toBe('2027-06-01');
    expect(normalizeLooseDate('31/02/2027')).toBeNull();
    expect(normalizeLooseDate('13/2027')).toBeNull();
    expect(normalizeLooseDate('01/01/1999')).toBeNull();
    expect(normalizeLooseDate('amanhã')).toBeNull();
  });
});
