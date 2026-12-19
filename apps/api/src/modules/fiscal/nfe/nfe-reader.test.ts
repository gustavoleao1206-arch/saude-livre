import { describe, expect, it } from 'vitest';
import { FULL_TAXES, nfeKey, nfeXml } from '../../../../test/support/nfe.js';
import { NfeReadError, readNfe } from './nfe-reader.js';

const ISSUER = '11444777000161';
const RECIPIENT = '11222333000181';
const base = { issuer: ISSUER, recipient: RECIPIENT, number: 1234 } as const;
const read = (xml: string) => readNfe(Buffer.from(xml, 'utf8'));
const reasonOf = (xml: string): string => {
  try {
    read(xml);
  } catch (error) {
    if (error instanceof NfeReadError) return error.reason;
    throw error;
  }
  return 'ok';
};

describe('Leitura da NF-e de entrada (ADR-0054)', () => {
  it('lê as duplicatas com valor; a nota sem cobrança não tem nenhuma', () => {
    expect(read(nfeXml(base)).installments).toEqual([]);
    const installments = [
      { number: '001', dueOn: '2027-01-10', amount: '60.00' },
      { number: '002', amount: '40.00' },
    ];
    expect(read(nfeXml({ ...base, installments })).installments).toEqual([
      { number: '001', dueOn: '2027-01-10', amount: '60.00' },
      { number: '002', dueOn: null, amount: '40.00' },
    ]);
  });

  it('lê o cabeçalho, os impostos de cada item e os lotes', () => {
    const note = read(
      nfeXml({
        ...base,
        total: '324.10',
        items: [
          {
            code: 'VAC-9',
            gtin: '7891000315507',
            description: 'VACINA & SERINGA',
            quantity: '2.0000',
            unitPrice: '100.0000000000',
            value: '200.00',
            taxes: FULL_TAXES,
            lots: [
              { lot: 'ab-1', quantity: '1.000', expires: '2027-06-30' },
              { lot: 'AB2', quantity: '1' },
            ],
          },
          { number: 7, value: '109.60' },
        ],
      }),
    );
    expect(note).toMatchObject({
      accessKey: nfeKey(ISSUER, 1234),
      number: 1234,
      series: 1,
      issuedOn: '2026-12-01',
      issuer: { cnpj: ISSUER, state: 'AL', taxRegime: '3', stateRegistration: '240000000' },
      recipientCnpj: RECIPIENT,
      production: true,
      total: '324.10',
      totals: { products: '324.10', icmsSt: null, ibs: null },
    });
    expect(note.authorizedAt?.toISOString()).toBe('2026-12-01T13:05:00.000Z');
    expect(note.items.map((i) => i.itemNumber)).toEqual([1, 7]);
    expect(note.items[0]).toMatchObject({
      supplierCode: 'VAC-9',
      gtin: '7891000315507',
      description: 'VACINA & SERINGA',
      ncm: '30024120',
      quantity: '2.0000',
      icms: { code: '10', base: '100.00', rate: '19.0000', amount: '19.00' },
      icmsSt: '9.50',
      ipi: { code: '50', base: '100.00', rate: '5.0000', amount: '5.00' },
      pis: { code: '01', base: '100.00', rate: '1.6500', amount: '1.65' },
      cofins: { code: '01', base: '100.00', rate: '7.6000', amount: '7.60' },
      ibsCbs: { cst: '000', classCode: '000001', base: '100.00', ibsAmount: '0.10', cbsAmount: '0.90' },
    });
    expect(note.items[0]?.lots).toEqual([
      { lotNumber: 'AB-1', quantity: '1.0000', manufacturedOn: '2026-01-10', expiresOn: '2027-06-30' },
      { lotNumber: 'AB2', quantity: '1.0000', manufacturedOn: '2026-01-10', expiresOn: '2099-01-31' },
    ]);
  });

  it('o que a nota não traz fica nulo, nunca zero', () => {
    const [item] = read(nfeXml(base)).items;
    expect(item).toMatchObject({
      gtin: null,
      cest: null,
      icms: { code: '40', base: null, rate: null, amount: null },
      icmsSt: null,
      ipi: null,
      pis: { code: '06', base: null, rate: null, amount: null },
      ibsCbs: null,
      lots: [],
    });
  });

  it('lê o arquivo antigo gravado fora do UTF-8', () => {
    const xml = nfeXml({ ...base, operation: 'Venda à vista' }).replace('UTF-8', 'ISO-8859-1');
    expect(readNfe(Buffer.from(xml, 'latin1')).operation).toBe('Venda à vista');
  });

  it('a nota de homologação é marcada', () => {
    expect(read(nfeXml({ ...base, environment: '2' })).production).toBe(false);
  });

  it.each([
    ['sem protocolo', nfeXml({ ...base, status: null }), 'not_authorized'],
    ['denegada', nfeXml({ ...base, status: '302' }), 'not_authorized'],
    ['autorizada fora do prazo', nfeXml({ ...base, status: '150' }), 'ok'],
    ['texto qualquer', 'isto não é XML', 'invalid'],
    ['outro XML', '<CompNfse><Nfse/></CompNfse>', 'invalid'],
    ['NFC-e', nfeXml({ ...base, model: '65' }), 'invalid'],
    ['entidade externa', `<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]>${nfeXml(base)}`, 'invalid'],
    ['chave de outro emitente', nfeXml({ ...base, accessKey: nfeKey(RECIPIENT, 1234) }), 'invalid'],
    ['chave de outro número', nfeXml({ ...base, accessKey: nfeKey(ISSUER, 1) }), 'invalid'],
    ['número zero', nfeXml({ ...base, number: 0 }), 'invalid'],
    ['item repetido', nfeXml({ ...base, items: [{ number: 1 }, { number: 1 }] }), 'invalid'],
    ['quantidade zero', nfeXml({ ...base, items: [{ quantity: '0.0000' }] }), 'invalid'],
    ['valor negativo', nfeXml({ ...base, items: [{ value: '-1.00' }], total: '1.00' }), 'invalid'],
    ['destinatário repetido', nfeXml(base).replace('<dest>', '<dest><CNPJ>1</CNPJ></dest><dest>'), 'invalid'],
    ['total repetido', nfeXml(base).replace('<vNF>', '<vNF>1.00</vNF><vNF>'), 'invalid'],
    ['sem destinatário com CNPJ', nfeXml({ ...base, recipient: '' }), 'invalid'],
  ])('%s → %s', (_name, xml, expected) => {
    expect(reasonOf(xml)).toBe(expected);
  });

  it('a autorização de outra nota é recusada', () => {
    const other = nfeKey(ISSUER, 999);
    const xml = nfeXml(base).replace(/<chNFe>\d{44}/, `<chNFe>${other}`);
    expect(reasonOf(xml)).toBe('invalid');
  });
});
