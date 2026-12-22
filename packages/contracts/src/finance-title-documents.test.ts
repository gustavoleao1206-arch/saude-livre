import { describe, expect, it } from 'vitest';
import {
  FINANCE_DOCUMENT_MATCH_REASON_LABELS,
  FINANCE_DOCUMENT_MATCH_REASONS,
  FinanceDocumentMatchRequestSchema,
  FinanceTitleFileNameSchema,
  FinanceTitleLinkDocumentRequestSchema,
} from './finance-title-documents.js';

const id = (n: number) => `018f0000-0000-7000-8000-00000000000${String(n)}`;
/** Conta de consumo sintética, com os dígitos certos. */
const CODE = '846700000017435900240209024050002435842210108119';

describe('0.85.0 (ADR-0064): o documento da conta a pagar', () => {
  it('a busca aceita um documento lido pela metade, e o CNPJ com máscara', () => {
    const parsed = FinanceDocumentMatchRequestSchema.parse({ unitId: id(1), cnpj: '11.444.777/0001-61' });
    expect(parsed).toEqual({
      unitId: id(1),
      supplierId: null,
      cnpj: '11444777000161',
      documentNumber: null,
      amount: null,
      documentTotal: null,
      parcels: [],
      sha256: null,
    });
    expect(FinanceDocumentMatchRequestSchema.safeParse({ unitId: id(1), amount: '0.00' }).success).toBe(false);
    expect(FinanceDocumentMatchRequestSchema.safeParse({ unitId: id(1), sha256: 'x' }).success).toBe(false);
  });

  it('o vínculo pede conta, versão e valor; não repete conta nem código', () => {
    const title = (n: number, paymentCode: string | null = null) => ({
      titleId: id(n),
      version: 1,
      parcels: [{ dueOn: '2027-01-15', amount: '600.00', paymentCode }],
    });
    const ok = (titles: object[]) => FinanceTitleLinkDocumentRequestSchema.safeParse({ titles }).success;
    expect(ok([title(1), title(2)])).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok([title(1), title(1)])).toBe(false);
    expect(ok([title(1, CODE)])).toBe(true);
    expect(ok([title(1, CODE), title(2, CODE)])).toBe(false);
    expect(ok([{ ...title(1), parcels: [] }])).toBe(false);
  });

  it('o nome do arquivo não leva pasta, e todo motivo tem o texto da tela', () => {
    expect(FinanceTitleFileNameSchema.parse('Boleto de janeiro.pdf')).toBe('Boleto de janeiro.pdf');
    expect(FinanceTitleFileNameSchema.safeParse('../boleto.pdf').success).toBe(false);
    expect(FinanceTitleFileNameSchema.safeParse('').success).toBe(false);
    expect(Object.keys(FINANCE_DOCUMENT_MATCH_REASON_LABELS)).toEqual([...FINANCE_DOCUMENT_MATCH_REASONS]);
  });
});
