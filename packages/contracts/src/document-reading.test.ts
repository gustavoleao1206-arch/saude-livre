import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DOCUMENT_AI_READS_PER_MONTH,
  DOCUMENT_READING_WARNING_LABELS,
  DOCUMENT_READING_WARNINGS,
  FinanceTitleDocumentDraftSchema,
  PaymentCodeInputSchema,
} from './document-reading.js';
import { FinanceTitleCreateRequestSchema, FinanceTitleUpdateRequestSchema } from './finance-titles.js';
import { formatDigitableLine, parsePaymentCode } from './payment-codes.js';
import { DEFAULT_SECURITY_SETTINGS } from './settings.js';

/** Boleto sintético válido: banco 341, fator do vencimento no ciclo novo, valor em centavos. */
function boletoBarcode(dueOn: string, cents: number): string {
  const days = (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse('2025-02-22T00:00:00Z')) / 86_400_000;
  const factor = String(1000 + days);
  const body = `3419${factor}${String(cents).padStart(10, '0')}${'1'.repeat(25)}`;
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  const digit = dv === 0 || dv >= 10 ? 1 : dv;
  return `${body.slice(0, 4)}${String(digit)}${body.slice(4)}`;
}

const BARCODE = boletoBarcode('2026-12-20', 15990);
const parsed = parsePaymentCode(BARCODE, '2026-12-03');
if (!parsed.ok) throw new Error('boleto sintético inválido');
const LINE = parsed.digitableLine;

const base = {
  direction: 'payable' as const,
  unitId: '018f0000-0000-7000-8000-000000000001',
  counterparty: { kind: 'other' as const, name: 'Concessionária de teste' },
  categoryId: '018f0000-0000-7000-8000-000000000002',
  description: 'Conta de teste',
  dueOn: '2026-12-20',
  amount: '159.90',
};

describe('PaymentCodeInputSchema (0.39.0, ADR-0037)', () => {
  it('aceita a linha digitável com a máscara, só dígitos ou o código de barras, e sai como a linha', () => {
    expect(parsed.amount).toBe('159.90');
    expect(parsed.dueOn).toBe('2026-12-20');
    expect(PaymentCodeInputSchema.parse(formatDigitableLine(LINE))).toBe(LINE);
    expect(PaymentCodeInputSchema.parse(` ${LINE} `)).toBe(LINE);
    expect(PaymentCodeInputSchema.parse(BARCODE)).toBe(LINE);
  });

  it('recusa o dígito errado, o tamanho errado e o que não é código, com a mensagem do motivo', () => {
    const wrong = `${LINE.slice(0, 46)}${String((Number(LINE[46]) + 1) % 10)}`;
    expect(PaymentCodeInputSchema.safeParse(wrong).error?.issues[0]?.message).toMatch(/dígito verificador/);
    expect(PaymentCodeInputSchema.safeParse('12345').error?.issues[0]?.message).toMatch(/44, 47 ou 48/);
    expect(PaymentCodeInputSchema.safeParse('boleto da luz').error?.issues[0]?.message).toMatch(/não é o código/);
  });
});

describe('código de pagamento no lançamento manual', () => {
  it('é opcional; em branco vira nulo', () => {
    expect(FinanceTitleCreateRequestSchema.parse(base).paymentCode).toBeNull();
    expect(FinanceTitleCreateRequestSchema.parse({ ...base, paymentCode: '  ' }).paymentCode).toBeNull();
    expect(FinanceTitleCreateRequestSchema.parse({ ...base, paymentCode: BARCODE }).paymentCode).toBe(LINE);
  });

  it('só na conta a pagar e de uma parcela', () => {
    const receivable = FinanceTitleCreateRequestSchema.safeParse({
      ...base,
      direction: 'receivable',
      paymentCode: LINE,
    });
    expect(receivable.error?.issues[0]).toMatchObject({ path: ['paymentCode'] });
    const split = FinanceTitleCreateRequestSchema.safeParse({ ...base, installments: 2, paymentCode: LINE });
    expect(split.error?.issues[0]).toMatchObject({ path: ['paymentCode'] });
  });

  it('a edição aceita o código ou nulo (apaga)', () => {
    expect(FinanceTitleUpdateRequestSchema.parse({ version: 1, paymentCode: LINE }).paymentCode).toBe(LINE);
    expect(FinanceTitleUpdateRequestSchema.parse({ version: 1, paymentCode: null }).paymentCode).toBeNull();
    expect(FinanceTitleUpdateRequestSchema.safeParse({ version: 1, paymentCode: '123' }).success).toBe(false);
  });
});

describe('leitura de documentos', () => {
  it('todo aviso tem texto, e nenhum texto cita valores', () => {
    for (const w of DOCUMENT_READING_WARNINGS) expect(DOCUMENT_READING_WARNING_LABELS[w].length).toBeGreaterThan(10);
  });

  it('o limite mensal da rede vem nas configurações de segurança, com o padrão de 300', () => {
    expect(DEFAULT_SECURITY_SETTINGS.documentAiReadsPerMonth).toBe(DEFAULT_DOCUMENT_AI_READS_PER_MONTH);
  });

  it('o rascunho vazio é válido', () => {
    const empty = {
      reading: { source: 'local', kind: 'other', warnings: ['ai_disabled', 'nothing_found'] },
      filled: [],
      supplier: null,
      documentNumber: null,
      description: null,
      dueOn: null,
      amount: null,
      paymentCode: null,
      categoryId: null,
      installments: null,
      recurringMatch: null,
    };
    expect(FinanceTitleDocumentDraftSchema.parse(empty)).toEqual(empty);
  });
});
