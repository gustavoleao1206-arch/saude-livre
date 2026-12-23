import { describe, expect, it } from 'vitest';
import { acceptedCostParts, acquisitionCostCents, moneyToCents } from './money.js';
import {
  matchReceiptItem,
  readReceiptGtin,
  type ReceiptMatchCandidate,
  type ReceiptMatchItem,
  type ReceiptMatchLink,
  suggestReceiptProducts,
  volumesInText,
} from './receipt-match.js';

// Marcas, códigos e laboratórios fictícios.
const GTIN_A = '7890000000017';
const GTIN_B = '7890000000024';
const product = (id: string, over: Partial<ReceiptMatchCandidate> = {}): ReceiptMatchCandidate => ({
  id,
  tradeName: 'Marcalfa',
  manufacturer: 'Labox Farmacêutica Ltda.',
  vaccineName: 'Hepatite B (recombinante)',
  vaccineAliases: ['HB'],
  gtin: null,
  anvisaRegistration: `10000000000${id}`.slice(-13).padStart(13, '1'),
  dosesPerVial: 1,
  volumeMl: null,
  active: true,
  ...over,
});
const item = (over: Partial<ReceiptMatchItem> = {}): ReceiptMatchItem => ({
  gtin: null,
  anvisaCode: null,
  description: '',
  unitText: 'CX',
  taxableGtin: null,
  ...over,
});
const link = (over: Partial<ReceiptMatchLink> = {}): ReceiptMatchLink => ({
  productId: 'a',
  commercialUnit: 'pack',
  description: null,
  gtin: null,
  unitText: null,
  ...over,
});
const ids = (list: readonly { productId: string }[]) => list.map((s) => s.productId);

describe('GTIN da nota', () => {
  it('preserva os zeros à esquerda e separa ausente de inválido', () => {
    expect(readReceiptGtin(GTIN_A)).toEqual({ status: 'valid', gtin: `0${GTIN_A}` });
    expect(readReceiptGtin(`0${GTIN_A}`)).toEqual({ status: 'valid', gtin: `0${GTIN_A}` });
    for (const empty of ['', null, 'SEM GTIN', 'sem gtin', '0000000000000'])
      expect(readReceiptGtin(empty)).toEqual({ status: 'missing', gtin: null });
    for (const wrong of ['7890000000018', '123', 'ABC'])
      expect(readReceiptGtin(wrong)).toEqual({ status: 'invalid', gtin: null });
  });
});

describe('volume no texto', () => {
  it('lê o mesmo volume escrito de formas diferentes', () => {
    for (const text of ['SERP 0,5ML', 'serp 0.5 ml', 'SERP ,5ML', '15MCG/0,5 ML'])
      expect(volumesInText(text)).toEqual([0.5]);
    expect(volumesInText('10MG/ML 20 CX')).toEqual([]);
    expect(volumesInText('FR 5ML C/10 DOSES 0,5ML')).toEqual([0.5, 5]);
  });
});

describe('identificação', () => {
  it('usa o GTIN único de uma apresentação ativa e diz a origem', () => {
    const out = matchReceiptItem(item({ gtin: GTIN_A }), [product('a', { gtin: `0${GTIN_A}` }), product('b')], null);
    expect(out).toMatchObject({ productId: 'a', matchedBy: 'gtin', gtinStatus: 'valid', review: [], known: true });
  });

  it('GTIN repetido em duas apresentações não escolhe', () => {
    const out = matchReceiptItem(
      item({ gtin: GTIN_A }),
      [product('a', { gtin: GTIN_A }), product('b', { gtin: GTIN_A })],
      null,
    );
    expect(out.productId).toBeNull();
    expect(ids(out.suggestions)).toEqual(['a', 'b']);
  });

  it('cita a apresentação desativada com o mesmo GTIN e não a escolhe', () => {
    const out = matchReceiptItem(item({ gtin: GTIN_A }), [product('a', { gtin: GTIN_A, active: false })], null);
    expect(out).toMatchObject({ productId: null, inactive: [{ productId: 'a', matchedBy: 'gtin' }], known: false });
    expect(out.suggestions).toEqual([]);
  });

  it('código do fornecedor e GTIN que discordam param como conflito', () => {
    const out = matchReceiptItem(
      item({ gtin: GTIN_B }),
      [product('a', { gtin: GTIN_A }), product('b', { gtin: GTIN_B })],
      link(),
    );
    expect(out).toMatchObject({ productId: null, conflict: true });
    expect(out.suggestions.map((s) => s.reasons)).toEqual([
      ['código do fornecedor, já usado antes'],
      ['mesmo GTIN da nota'],
    ]);
  });

  it('o GTIN da unidade tributável só sugere', () => {
    const out = matchReceiptItem(item({ taxableGtin: GTIN_A }), [product('a', { gtin: GTIN_A })], null);
    expect(out.productId).toBeNull();
    expect(out.suggestions[0]).toMatchObject({ productId: 'a', reasons: ['mesmo GTIN da unidade tributável'] });
  });
});

describe('o vínculo pede nova confirmação quando a nota muda', () => {
  const codes = (i: Partial<ReceiptMatchItem>, l: Partial<ReceiptMatchLink>, p: Partial<ReceiptMatchCandidate> = {}) =>
    matchReceiptItem(item(i), [product('a', p)], link(l)).review.map((r) => r.code);

  it('sem mudança, aplica direto', () => {
    const same = 'MARCALFA SERP 0,5ML CX 10';
    expect(codes({ description: same }, { description: same, unitText: 'CX' })).toEqual([]);
    expect(codes({ description: 'MARCALFA CX10 SERP 0.5 ML' }, { description: same, unitText: 'cx' })).toEqual([]);
  });
  it('um vínculo antigo, sem a descrição guardada, continua valendo', () => {
    expect(codes({ description: 'MARCALFA 0,5ML' }, {})).toEqual([]);
  });
  it('nota mudança de GTIN, volume, unidade e embalagem', () => {
    expect(codes({ gtin: GTIN_B }, {}, { gtin: GTIN_A })).toEqual(['gtin_differs']);
    expect(codes({ gtin: GTIN_B }, { gtin: GTIN_A })).toEqual(['gtin_differs']);
    expect(codes({ description: 'MARCALFA 1ML' }, { description: 'MARCALFA 0,5ML' })).toEqual(['volume_changed']);
    expect(codes({ description: 'MARCALFA 1ML' }, {}, { volumeMl: 0.5 })).toEqual(['volume_differs']);
    expect(codes({ unitText: 'FR' }, {})).toEqual(['unit_changed']);
    expect(codes({ unitText: 'UN' }, { unitText: 'CX' })).toEqual(['unit_changed']);
    expect(codes({ description: 'MARCALFA CX 1SERP' }, { description: 'MARCALFA CX 10 SERP' })).toEqual([
      'pack_changed',
    ]);
  });
  it('separa a pediátrica da adulta, também quando o GTIN confere', () => {
    const out = matchReceiptItem(
      item({ gtin: GTIN_A, description: 'MARCALFA ADULTO 1ML' }),
      [product('a', { gtin: GTIN_A, tradeName: 'Marcalfa Pediátrica' })],
      null,
    );
    expect(out.review.map((r) => r.code)).toEqual(['audience_differs']);
  });
});

describe('sugestão pelo texto', () => {
  const hep = product('a', { volumeMl: 0.5 });
  const pneumo13 = product('p13', { tradeName: 'Marcabeta 13', vaccineName: 'Pneumocócica 13-valente (conjugada)' });
  const pneumo20 = product('p20', { tradeName: 'Marcabeta 20', vaccineName: 'Pneumocócica 20-valente (conjugada)' });

  it('acha a marca na descrição abreviada da nota e explica', () => {
    const [first] = suggestReceiptProducts('MARCALFA SERP 0,5ML + SIST APLIC LABOX (G)', [hep, pneumo13]);
    expect(first).toEqual({
      productId: 'a',
      reasons: ['nome comercial na descrição', 'fabricante na descrição', 'mesmo volume (0,5 mL)'],
      cautions: [],
    });
  });
  it('tolera nome abreviado, acento e caixa', () => {
    expect(ids(suggestReceiptProducts('VAC HEPAT B RECOMB', [hep, pneumo13]))).toEqual(['a']);
  });
  it('põe antes a que tem o número do nome e avisa sobre a outra', () => {
    const list = suggestReceiptProducts('MARCABETA 20 LSS CX 1SERP 0.5ML', [pneumo13, pneumo20]);
    expect(list[0]).toMatchObject({ productId: 'p20', cautions: [] });
    expect(list.find((s) => s.productId === 'p13')?.cautions).toEqual(['A nota não traz "13" do nome comercial.']);
  });
  it('não sugere só pelo fabricante, nem outra marca da mesma vacina antes da marca certa', () => {
    expect(suggestReceiptProducts('SORO LABOX 500', [hep])).toEqual([]);
    const other = product('o', { tradeName: 'Outramarca' });
    expect(ids(suggestReceiptProducts('MARCALFA HEPATITE B', [other, hep]))[0]).toBe('a');
  });
  it('não escolhe pelo texto', () => {
    const out = matchReceiptItem(item({ description: 'MARCALFA 0,5ML' }), [hep], null);
    expect(out).toMatchObject({ productId: null, matchedBy: null, gtinStatus: 'missing', known: false });
    expect(ids(out.suggestions)).toEqual(['a']);
  });
});

describe('custo do que foi aceito', () => {
  const parts = (over: Partial<Parameters<typeof acceptedCostParts>[0]> = {}) => ({
    product: '100.00',
    discount: '0.00',
    freight: '0.00',
    insurance: '0.00',
    other: '0.00',
    ipi: '0.00',
    icmsSt: '0.00',
    ...over,
  });
  it('separa na proporção das doses', () => {
    expect(acceptedCostParts(parts({ product: '1020.00' }), 18, 20).product).toBe('918.00');
    expect(acceptedCostParts(parts(), 20, 20)).toEqual(parts());
    expect(acquisitionCostCents(acceptedCostParts(parts(), 0, 20))).toBe(0n);
  });
  it('as parcelas fecham no centavo com o custo aceito', () => {
    const line = parts({
      product: '100.01',
      discount: '3.33',
      freight: '7.77',
      other: '0.01',
      ipi: '0.05',
      icmsSt: '1.01',
    });
    for (let total = 1; total <= 41; total += 1)
      for (let accepted = 0; accepted <= total; accepted += 1) {
        const out = acceptedCostParts(line, accepted, total);
        const cents = acquisitionCostCents(line);
        const expected = (cents * BigInt(accepted) * 2n + BigInt(total)) / (BigInt(total) * 2n);
        expect(acquisitionCostCents(out)).toBe(expected);
        for (const value of Object.values(out)) expect(moneyToCents(value as string)).toBeGreaterThanOrEqual(0n);
      }
  });
});
