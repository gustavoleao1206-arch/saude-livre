import { describe, expect, it } from 'vitest';
import { gs1Date, gtin14, parseGs1 } from './gs1.js';

const GS = String.fromCharCode(29);
const TODAY = new Date('2026-12-08T12:00:00Z');
/** GTIN-13 válido (dígito verificador 5) e o mesmo em 14 dígitos. */
const EAN13 = '7891234567895';
const GTIN14 = '07891234567895';

describe('gtin14', () => {
  it('normaliza o EAN-13 e confere o dígito verificador', () => {
    expect(gtin14(EAN13)).toBe(GTIN14);
    expect(gtin14(GTIN14)).toBe(GTIN14);
    expect(gtin14('7891234567890')).toBeNull();
    expect(gtin14('')).toBeNull();
    expect(gtin14(null)).toBeNull();
  });
});

describe('gs1Date', () => {
  it('lê AAMMDD e o dia 00 vira o último dia do mês', () => {
    expect(gs1Date('271231', TODAY)).toBe('2027-12-31');
    expect(gs1Date('280200', TODAY)).toBe('2028-02-29');
    expect(gs1Date('270200', TODAY)).toBe('2027-02-28');
    expect(gs1Date('271300', TODAY)).toBeNull();
    expect(gs1Date('270231', TODAY)).toBeNull();
    expect(gs1Date('27123', TODAY)).toBeNull();
  });

  it('escolhe o século pela regra da GS1', () => {
    expect(gs1Date('990101', TODAY)).toBe('1999-01-01');
    expect(gs1Date('760101', TODAY)).toBe('2076-01-01');
    expect(gs1Date('770101', TODAY)).toBe('1977-01-01');
    expect(gs1Date('400101', new Date('2090-01-01T00:00:00Z'))).toBe('2140-01-01');
  });
});

describe('parseGs1', () => {
  it('lê o DataMatrix com o separador GS e o prefixo de simbologia', () => {
    const r = parseGs1(`]d201${GTIN14}17271231${'10'}ABC123${GS}21SER9`, TODAY);
    expect(r).toEqual({
      gtin: GTIN14,
      lot: 'ABC123',
      expiresOn: '2027-12-31',
      producedOn: null,
      serial: 'SER9',
      anvisaCode: null,
      format: 'gs1',
      problems: [],
    });
  });

  it('lê o lote no fim, sem separador, e a fabricação', () => {
    const r = parseGs1(`01${GTIN14}112601151727063010L-77/a`, TODAY);
    expect(r.gtin).toBe(GTIN14);
    expect(r.producedOn).toBe('2026-01-15');
    expect(r.expiresOn).toBe('2027-06-30');
    expect(r.lot).toBe('L-77/a');
    expect(r.problems).toEqual([]);
  });

  it('aceita os textos que os leitores usam no lugar do GS', () => {
    for (const sep of ['<GS>', '{GS}', '[GS]', '^]']) {
      const r = parseGs1(`01${GTIN14}10ABC123${sep}17271231`, TODAY);
      expect(r.lot).toBe('ABC123');
      expect(r.expiresOn).toBe('2027-12-31');
    }
  });

  it('sem o separador, separa a validade que ficou no fim do lote e pede conferência', () => {
    const r = parseGs1(`01${GTIN14}10ABC12317271231`, TODAY);
    expect(r.lot).toBe('ABC123');
    expect(r.expiresOn).toBe('2027-12-31');
    expect(r.problems).toEqual(['O leitor não enviou o separador entre os campos; confira o lote e a validade.']);
  });

  it('lê a forma com parênteses (digitada ou impressa)', () => {
    const r = parseGs1(`(01) ${GTIN14} (17) 271200 (10) ABC123 (713) 1234567890123`, TODAY);
    expect(r.gtin).toBe(GTIN14);
    expect(r.expiresOn).toBe('2027-12-31');
    expect(r.lot).toBe('ABC123');
    expect(r.anvisaCode).toBe('1234567890123');
    expect(r.format).toBe('gs1');
  });

  it('lê o AI 713 (registro ANVISA) na forma do leitor', () => {
    const r = parseGs1(`]d201${GTIN14}7131234567890123${GS}10X1`, TODAY);
    expect(r.anvisaCode).toBe('1234567890123');
    expect(r.lot).toBe('X1');
  });

  it('lê o GS1 Digital Link do QR', () => {
    const r = parseGs1(`https://id.gs1.org/01/${GTIN14}/10/AB%2F12?17=271231&x=1`, TODAY);
    expect(r).toMatchObject({ format: 'digital_link', gtin: GTIN14, lot: 'AB/12', expiresOn: '2027-12-31' });
  });

  it('um endereço qualquer não é Digital Link', () => {
    expect(parseGs1('https://exemplo.com.br/2026/01/02', TODAY).format).toBe('unknown');
  });

  it('lê o EAN-13 e o GTIN-14 simples', () => {
    expect(parseGs1(EAN13, TODAY)).toMatchObject({ format: 'gtin', gtin: GTIN14, lot: null });
    expect(parseGs1(`${GTIN14}\r\n`, TODAY)).toMatchObject({ format: 'gtin', gtin: GTIN14 });
  });

  it('avisa o GTIN com o dígito errado e a validade impossível', () => {
    const r = parseGs1(`]d20107891234567890${'17'}271340${'10'}A`, TODAY);
    expect(r.gtin).toBeNull();
    expect(r.expiresOn).toBeNull();
    expect(r.lot).toBe('A');
    expect(r.problems).toContain('O GTIN do código não confere (dígito verificador).');
    expect(r.problems).toContain('A validade do código não é uma data válida.');
  });

  it('texto que não é GS1 volta como desconhecido (etiqueta interna ou lote digitado)', () => {
    expect(parseGs1('ABC123', TODAY).format).toBe('unknown');
    expect(parseGs1('   ', TODAY).format).toBe('unknown');
    expect(parseGs1('10ABC', TODAY).format).toBe('unknown');
  });

  it('campo fixo cortado vira aviso, sem quebrar', () => {
    const r = parseGs1(`01${GTIN14}1727`, TODAY);
    expect(r.gtin).toBe(GTIN14);
    expect(r.expiresOn).toBeNull();
    expect(r.problems).toContain('O campo (17) do código está incompleto.');
  });
});
