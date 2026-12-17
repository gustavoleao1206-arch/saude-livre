import { describe, expect, it } from 'vitest';
import { PROBLEM_CODES } from './problems.js';
import {
  STOCK_ALERT_RULE_CATALOG,
  STOCK_DAILY_SUMMARY_ITEM_LABELS,
  STOCK_ROUTINE_CATALOG,
} from './stock-management.js';
import { STOCK_FLAG_LABELS } from './stock-center.js';
import { StockPendingItemListQuerySchema, STOCK_PENDING_MOVEMENT_KIND_LABELS } from './stock-pending.js';
import {
  STOCK_REQUEST_KIND_LABELS,
  StockInventoryCountsRequestSchema,
  StockOpeningRequestSchema,
  StockPendingCompletionRequestSchema,
} from './stock.js';

const UNIT = '01900000-0000-7000-8000-000000000001';
const VACCINE = '01900000-0000-7000-8000-000000000002';
const PRODUCT = '01900000-0000-7000-8000-000000000003';
const ITEM = '01900000-0000-7000-8000-000000000004';

/** (0.57.0, ADR-0045) Cadastro pendente do saldo inicial. */
describe('cadastro pendente do saldo inicial (0.57.0)', () => {
  it('o saldo inicial aceita só linhas pendentes, sem lote nem validade, e exige ao menos uma linha', () => {
    const parsed = StockOpeningRequestSchema.parse({
      unitId: UNIT,
      reason: 'Implantação do estoque',
      pendingLines: [{ vaccineId: VACCINE, sourceDescription: '  Pneumo 20 ', doses: 9, unitCostPerDose: '399.00' }],
    });
    expect(parsed.lines).toEqual([]);
    expect(parsed.pendingLines).toEqual([
      {
        vaccineId: VACCINE,
        sourceDescription: 'Pneumo 20',
        legacyCode: null,
        lotNumber: null,
        expiresOn: null,
        doses: 9,
        unitCostPerDose: '399.00',
      },
    ]);
    const empty = StockOpeningRequestSchema.safeParse({ unitId: UNIT, reason: 'Implantação do estoque' });
    expect(empty.success).toBe(false);
    expect(empty.error?.issues.map((i) => i.path.join('.'))).toEqual(['lines']);
    // Campos vazios do formulário viram nulos (nunca um lote ou uma data inventados).
    const blank = StockOpeningRequestSchema.parse({
      unitId: UNIT,
      reason: 'Implantação do estoque',
      pendingLines: [
        { vaccineId: VACCINE, sourceDescription: 'Penta', legacyCode: '', lotNumber: '', expiresOn: '', doses: 3 },
      ],
    });
    expect(blank.pendingLines[0]).toMatchObject({ legacyCode: null, lotNumber: null, expiresOn: null });
  });

  it('completar pede ao menos um lote, sem repetir apresentação e lote', () => {
    const line = { productId: PRODUCT, lotNumber: 'A20CB761A', expiresOn: '2027-09-30', doses: 3 };
    expect(StockPendingCompletionRequestSchema.safeParse({ reason: 'Conferido', lines: [line] }).success).toBe(true);
    expect(StockPendingCompletionRequestSchema.safeParse({ reason: 'Conferido', lines: [] }).success).toBe(false);
    expect(StockPendingCompletionRequestSchema.safeParse({ reason: 'Conferido', lines: [line, line] }).success).toBe(
      false,
    );
  });

  it('preserva a versão da prévia e exige referência e valor exato para um custo documentado', () => {
    const base = { reason: 'Conferido', expectedDosesRemaining: 80, expectedMovementCount: 1 };
    const line = { productId: PRODUCT, lotNumber: 'LOTE-A', expiresOn: '2099-09-30', doses: 50 };
    const valid = { unitCostPerDose: '499.9234', reference: 'Planilha de origem 123' };
    const parse = (documentedCost: unknown) =>
      StockPendingCompletionRequestSchema.safeParse({ ...base, lines: [{ ...line, documentedCost }] });
    expect(parse(valid).data).toMatchObject({ ...base, lines: [{ ...line, documentedCost: valid }] });
    for (const invalid of [
      { unitCostPerDose: '1' },
      { ...valid, reference: '  ' },
      { ...valid, unitCostPerDose: '1.00001' },
    ])
      expect(parse(invalid).success).toBe(false);
    expect(
      StockPendingCompletionRequestSchema.safeParse({ ...base, expectedDosesRemaining: 0, lines: [line] }).success,
    ).toBe(false);
    expect(StockPendingItemListQuerySchema.parse({ withoutCost: 'true' }).withoutCost).toBe('true');
    expect(StockPendingItemListQuerySchema.safeParse({ withoutCost: '1' }).success).toBe(false);
  });

  it('o inventário conta o cadastro pendente (zero é aceito)', () => {
    const parsed = StockInventoryCountsRequestSchema.parse({
      version: 1,
      counts: [{ pendingItemId: ITEM, countedDoses: 0 }],
    });
    expect(parsed.counts).toEqual([{ pendingItemId: ITEM, countedDoses: 0 }]);
  });

  it('catálogos: alerta crítico travado, rótulos, rotina, resumo e erros', () => {
    expect(STOCK_ALERT_RULE_CATALOG.registration_pending).toMatchObject({ defaultPriority: 'critical', locked: true });
    expect(STOCK_FLAG_LABELS.registration_pending).toBe('Cadastro pendente');
    expect(STOCK_REQUEST_KIND_LABELS.pending_completion).toBeTruthy();
    expect(STOCK_PENDING_MOVEMENT_KIND_LABELS.completion).toBeTruthy();
    expect(STOCK_DAILY_SUMMARY_ITEM_LABELS.registrationPending).toBeTruthy();
    expect(STOCK_ROUTINE_CATALOG.daily_integrity.counts).toEqual(
      expect.arrayContaining(['pendingRegistrationDoses', 'pendingLedgerDivergences']),
    );
    for (const code of ['stock.pending_item_closed', 'stock.pending_doses_exceeded', 'stock.pending_completion_open']) {
      expect(PROBLEM_CODES.find((p) => p.code === code)?.status).toBe(409);
    }
    expect(StockPendingItemListQuerySchema.parse({}).status).toBe('open');
  });
});
