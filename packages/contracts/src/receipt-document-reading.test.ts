import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_READING_WARNING_LABELS,
  DOCUMENT_READING_WARNINGS,
  StockReceiptDocumentDraftSchema,
} from './document-reading.js';
import { type NfeDraft, NfeDraftSchema } from './nfe.js';

/** ADR-0037 etapa 2 (0.41.0): o rascunho do recebimento lido da foto ou do PDF da DANFE. */
describe('leitura da DANFE no recebimento (0.41.0)', () => {
  const nfe: NfeDraft = {
    accessKey: '27261111444777000161550010000009011123456780',
    number: 901,
    series: 1,
    issuedOn: '2026-11-30',
    issuerCnpj: '11444777000161',
    issuerName: 'Distribuidora Fictícia',
    recipientCnpj: '45723174000110',
    total: '120.00',
    items: [
      {
        itemNumber: 1,
        gtin: null,
        description: 'Vacina fictícia',
        anvisaCode: null,
        commercialUnitText: 'CX',
        quantity: '1',
        unitPrice: '120',
        productValue: '120.00',
        discount: '0.00',
        freight: '0.00',
        insurance: '0.00',
        other: '0.00',
        ipi: '0.00',
        icmsSt: '0.00',
        lots: [{ lotNumber: 'ABC123', quantity: '1', manufacturedOn: null, expiresOn: '2027-12-31' }],
      },
    ],
    installments: [],
    warnings: [],
  };

  it('o rascunho da nota é o mesmo da leitura do XML, agora com esquema', () => {
    expect(NfeDraftSchema.parse(nfe)).toEqual(nfe);
    expect(NfeDraftSchema.safeParse({ ...nfe, number: -1 }).success).toBe(false);
  });

  it('o rascunho do recebimento traz a leitura, a nota e a sugestão do produto por item', () => {
    const draft = {
      reading: { source: 'ai', kind: 'nfe', warnings: ['nfe_lots_incomplete'] },
      nfe,
      productSuggestions: [{ itemNumber: 1, productId: null }],
    };
    expect(StockReceiptDocumentDraftSchema.parse(draft)).toEqual(draft);
    expect(
      StockReceiptDocumentDraftSchema.safeParse({ ...draft, productSuggestions: [{ itemNumber: 1, productId: 'x' }] })
        .success,
    ).toBe(false);
  });

  it('os avisos novos têm rótulo e nenhum cita o que foi lido', () => {
    for (const w of [
      'not_an_invoice',
      'nfe_key_missing',
      'nfe_fields_from_key',
      'nfe_items_missing',
      'nfe_lots_incomplete',
    ] as const) {
      expect(DOCUMENT_READING_WARNINGS).toContain(w);
      expect(DOCUMENT_READING_WARNING_LABELS[w]).toMatch(/\.$/);
    }
    expect(Object.keys(DOCUMENT_READING_WARNING_LABELS).sort()).toEqual([...DOCUMENT_READING_WARNINGS].sort());
  });
});
