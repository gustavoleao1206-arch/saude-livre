import { describe, expect, it } from 'vitest';
import {
  type NfeDraft,
  receiptDraftHeader,
  receiptDraftSource,
  StockReceiptDraftCreateRequestSchema,
  StockReceiptDraftDiscardQuerySchema,
  StockReceiptMatchRequestSchema,
} from './index.js';

const unitId = '00000000-0000-4000-8000-000000000001';
const costs = {
  product: '10,00',
  discount: '0,00',
  freight: '0,00',
  insurance: '0,00',
  other: '0,00',
  ipi: '0,00',
  icmsSt: '0,00',
};
const line = {
  itemNumber: 1,
  gtin: null,
  description: 'Vacina sintética',
  anvisaCode: null,
  commercialUnitText: 'UN',
  quantity: '2.0000',
  unitPrice: '5.00',
  productValue: '10.00',
  discount: '0.00',
  freight: '0.00',
  insurance: '0.00',
  other: '0.00',
  ipi: '0.00',
  icmsSt: '0.00',
  lots: [],
};
const note: NfeDraft = {
  accessKey: '',
  number: 0,
  series: 0,
  issuedOn: '',
  issuerCnpj: '',
  issuerName: 'Fornecedor fictício',
  recipientCnpj: '',
  total: '10.00',
  items: [line],
  installments: [],
  warnings: [],
};
/** O formulário pela metade, como fica depois da importação. */
const form = {
  supplierId: null,
  matchedWith: null,
  invoice: {
    accessKey: '',
    number: null,
    series: null,
    issuedOn: '',
    issuerCnpj: '',
    recipientCnpj: '',
    total: '10,00',
  },
  arrivalTemperatureC: null,
  storageEquipmentId: null,
  withoutOrderReason: '',
  branchReason: '',
  items: [
    {
      sourceNumber: 1,
      invoiceItemNumber: 1,
      supplierCode: null,
      gtin: null,
      ncm: null,
      cfop: null,
      productId: null,
      orderItemId: null,
      commercialUnit: '' as const,
      quantity: 2,
      isBonus: false,
      costs,
      confirmShortExpiry: false,
      lots: [
        {
          lotNumber: '',
          expiresOn: '',
          manufacturedOn: null,
          doses: null,
          held: false,
          holdReason: null,
          checkedSignature: null,
        },
      ],
    },
  ],
  consumables: [],
  refusals: [],
  installments: [],
};
const request = { unitId, source: receiptDraftSource(note), fromXml: true, form, pendingCount: 1 };

describe('conferência da nota em andamento', () => {
  it('aceita o preenchimento pela metade e não presume a unidade', () => {
    const parsed = StockReceiptDraftCreateRequestSchema.parse(request);
    expect(parsed.form.items[0]).toMatchObject({ commercialUnit: '', productId: null });
    expect(parsed.form.items[0]!.lots[0]!.doses).toBeNull();
  });

  it('recusa campo desconhecido no lugar de um conhecido, texto longo demais e item repetido', () => {
    const at = (value: unknown) => StockReceiptDraftCreateRequestSchema.safeParse(value).success;
    expect(at({ ...request, form: { ...form, withoutOrderReason: 'x'.repeat(501) } })).toBe(false);
    expect(at({ ...request, form: { ...form, items: [{ ...form.items[0], commercialUnit: 'UN' }] } })).toBe(false);
    expect(at({ ...request, form: { ...form, items: Array.from({ length: 101 }, () => form.items[0]) } })).toBe(false);
    expect(at({ ...request, source: { ...request.source, items: [line, line] } })).toBe(false);
    expect(at({ ...request, pendingCount: -1 })).toBe(false);
  });

  it('tira o caractere invisível em vez de impedir de salvar, e mantém a quebra de linha', () => {
    const typed = 'linha 1\nlinha\u0000 2\u202e';
    const saved = StockReceiptDraftCreateRequestSchema.parse({
      ...request,
      source: { ...note, issuerName: 'Forne\u200bcedor' },
      form: { ...form, withoutOrderReason: typed },
    });
    expect(saved.form.withoutOrderReason).toBe('linha 1\nlinha 2');
    expect(saved.source?.issuerName).toBe('Fornecedor');
  });
  it('descarta só com a versão vista', () => {
    expect(StockReceiptDraftDiscardQuerySchema.parse({ version: '3' as unknown as number })).toEqual({ version: 3 });
    expect(StockReceiptDraftDiscardQuerySchema.safeParse({}).success).toBe(false);
  });
  it('corta a descrição longa do XML em vez de impedir de salvar', () => {
    const long = { ...note, issuerName: 'a'.repeat(300), items: [{ ...line, description: 'b'.repeat(900) }] };
    const source = receiptDraftSource(long);
    expect(source.issuerName).toHaveLength(200);
    expect(StockReceiptDraftCreateRequestSchema.safeParse({ ...request, source }).success).toBe(true);
  });
});

describe('resumo da conferência na lista', () => {
  const header = (invoice: Partial<typeof form.invoice>) =>
    receiptDraftHeader(
      StockReceiptDraftCreateRequestSchema.parse({
        ...request,
        form: { ...form, invoice: { ...form.invoice, ...invoice } },
      }).form,
    );
  it('traz só o que já está certo', () => {
    expect(header({})).toMatchObject({ invoiceKey: null, invoiceNumber: null, issuerCnpj: null, issuedOn: null });
    expect(
      header({ number: 77 as never, issuerCnpj: '11.222.333/0001-81', issuedOn: '2026-12-01', total: '1.234,5' }),
    ).toMatchObject({ invoiceNumber: 77, issuerCnpj: '11222333000181', issuedOn: '2026-12-01', total: '1234.50' });
    expect(header({ accessKey: '123', total: '12.34' })).toMatchObject({ invoiceKey: null, total: null, itemCount: 1 });
  });
});

describe('identificação dos itens sem o fornecedor cadastrado', () => {
  const items = [{ gtin: '7891234567895' }];
  it('aceita o fornecedor nulo para os itens, e não para comparar com o pedido', () => {
    expect(StockReceiptMatchRequestSchema.safeParse({ unitId, supplierId: null, items }).success).toBe(true);
    const orderChecks = [{ orderItemId: unitId, productId: unitId, unitCostPerDose: '10.0000' }];
    expect(StockReceiptMatchRequestSchema.safeParse({ unitId, supplierId: null, items, orderChecks }).success).toBe(
      false,
    );
    expect(StockReceiptMatchRequestSchema.safeParse({ unitId, supplierId: unitId, items, orderChecks }).success).toBe(
      true,
    );
  });
});
