import { describe, expect, it } from 'vitest';
import {
  ColdEquipmentCreateRequestSchema,
  ColdEquipmentEventCreateRequestSchema,
  isEvaluatedBlockOrigin,
  STOCK_ALERT_KIND_LABELS,
  STOCK_EVALUATED_BLOCK_ORIGINS,
  STOCK_LOSS_REASON_LABELS,
  STOCK_LOSS_REASONS,
  STOCK_LOSS_REASONS_WITHOUT_DISPOSAL,
  StockAttachmentUploadQuerySchema,
  StockBlockCreateRequestSchema,
  StockBlockEvaluationRequestSchema,
  StockDisposalCreateRequestSchema,
  StockLossSummaryQuerySchema,
} from './index.js';

const UUID = '0193b9e0-0000-7000-8000-000000000001';
const UUID2 = '0193b9e0-0000-7000-8000-000000000002';
const pathsOf = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.success ? [] : r.error!.issues.map((i) => i.path.join('.'));

describe('quarentena e avaliação técnica (ADR-0045, etapa 4)', () => {
  it('a quarentena exige o motivo, e o motivo é só dela', () => {
    const base = { unitId: UUID, lotId: UUID2, doses: 2, reason: 'Caixa amassada' };
    expect(pathsOf(StockBlockCreateRequestSchema.safeParse({ ...base, origin: 'quarantine' }))).toEqual([
      'quarantineReason',
    ]);
    expect(
      StockBlockCreateRequestSchema.safeParse({ ...base, origin: 'quarantine', quarantineReason: 'damage' }).success,
    ).toBe(true);
    expect(pathsOf(StockBlockCreateRequestSchema.safeParse({ ...base, quarantineReason: 'damage' }))).toEqual([
      'quarantineReason',
    ]);
    // A leitura só com o equipamento dela.
    expect(
      pathsOf(
        StockBlockCreateRequestSchema.safeParse({
          ...base,
          origin: 'temperature_excursion',
          readingId: UUID,
        }),
      ),
    ).toEqual(['equipmentId']);
  });

  it('só as origens de qualidade pedem a avaliação técnica', () => {
    expect([...STOCK_EVALUATED_BLOCK_ORIGINS].sort()).toEqual(
      ['arrival_temperature', 'quarantine', 'temperature_excursion'].sort(),
    );
    expect(isEvaluatedBlockOrigin('quarantine')).toBe(true);
    expect(isEvaluatedBlockOrigin('manual')).toBe(false);
    expect(isEvaluatedBlockOrigin('expired')).toBe(false);
    expect(isEvaluatedBlockOrigin('recall')).toBe(false);
  });

  it('a avaliação pede justificativa e documento; o motivo da perda é só do descarte', () => {
    const ok = {
      decision: 'release',
      doses: 1,
      justification: 'Estabilidade confirmada pelo fabricante',
      evidence: 'Parecer 12',
    };
    expect(StockBlockEvaluationRequestSchema.safeParse(ok).success).toBe(true);
    expect(pathsOf(StockBlockEvaluationRequestSchema.safeParse({ ...ok, justification: 'curta' }))).toEqual([
      'justification',
    ]);
    expect(pathsOf(StockBlockEvaluationRequestSchema.safeParse({ ...ok, evidence: '' }))).toEqual(['evidence']);
    expect(pathsOf(StockBlockEvaluationRequestSchema.safeParse({ ...ok, lossReason: 'damage' }))).toEqual([
      'lossReason',
    ]);
    expect(pathsOf(StockBlockEvaluationRequestSchema.safeParse({ ...ok, decision: 'discard' }))).toEqual([
      'lossReason',
    ]);
    expect(
      StockBlockEvaluationRequestSchema.safeParse({ ...ok, decision: 'discard', lossReason: 'damage' }).success,
    ).toBe(true);
  });
});

describe('perdas, descartes e arquivos (ADR-0045, etapa 4)', () => {
  it('cada motivo de perda tem rótulo; o extravio não aguarda descarte', () => {
    for (const reason of STOCK_LOSS_REASONS) expect(STOCK_LOSS_REASON_LABELS[reason]).toEqual(expect.any(String));
    expect(STOCK_LOSS_REASONS_WITHOUT_DISPOSAL).toContain('missing');
    expect(STOCK_LOSS_REASONS_WITHOUT_DISPOSAL).not.toContain('broken');
  });

  it('o descarte: a coleta pede a empresa, o "outro" pede a descrição e cada perda entra uma vez', () => {
    const base = { unitId: UUID, disposedOn: '2026-12-09', movementIds: [UUID2] };
    expect(StockDisposalCreateRequestSchema.safeParse({ ...base, destination: 'health_authority' }).success).toBe(true);
    expect(
      pathsOf(StockDisposalCreateRequestSchema.safeParse({ ...base, destination: 'healthcare_waste_collection' })),
    ).toEqual(['companyName']);
    expect(pathsOf(StockDisposalCreateRequestSchema.safeParse({ ...base, destination: 'other' }))).toEqual(['note']);
    expect(
      pathsOf(
        StockDisposalCreateRequestSchema.safeParse({
          ...base,
          destination: 'health_authority',
          movementIds: [UUID2, UUID2],
        }),
      ),
    ).toEqual(['movementIds']);
    expect(
      pathsOf(
        StockDisposalCreateRequestSchema.safeParse({ ...base, destination: 'health_authority', movementIds: [] }),
      ),
    ).toEqual(['movementIds']);
  });

  it('o nome do arquivo vai sem caminho', () => {
    const q = { ownerType: 'disposal', ownerId: UUID };
    expect(StockAttachmentUploadQuerySchema.safeParse({ ...q, fileName: 'manifesto.pdf' }).success).toBe(true);
    expect(StockAttachmentUploadQuerySchema.safeParse({ ...q, fileName: '../../etc/passwd' }).success).toBe(false);
    expect(StockAttachmentUploadQuerySchema.safeParse({ ...q, fileName: 'c:\\dados\\a.pdf' }).success).toBe(false);
  });

  it('a central de perdas pede o período em ordem', () => {
    expect(StockLossSummaryQuerySchema.safeParse({ from: '2026-01-01', to: '2026-12-31' }).success).toBe(true);
    expect(pathsOf(StockLossSummaryQuerySchema.safeParse({ from: '2026-12-31', to: '2026-01-01' }))).toEqual(['to']);
  });
});

describe('rede de frio (ADR-0045, etapa 4)', () => {
  it('a ocorrência: o fim depois do início e a próxima data só na manutenção e na calibração', () => {
    const base = { kind: 'power_failure', startedAt: '2026-12-09T10:00:00.000Z', description: 'Queda de energia' };
    expect(ColdEquipmentEventCreateRequestSchema.safeParse(base).success).toBe(true);
    expect(
      pathsOf(ColdEquipmentEventCreateRequestSchema.safeParse({ ...base, endedAt: '2026-12-09T09:00:00.000Z' })),
    ).toEqual(['endedAt']);
    expect(pathsOf(ColdEquipmentEventCreateRequestSchema.safeParse({ ...base, nextDueOn: '2027-06-01' }))).toEqual([
      'nextDueOn',
    ]);
    expect(
      ColdEquipmentEventCreateRequestSchema.safeParse({ ...base, kind: 'calibration', nextDueOn: '2027-06-01' })
        .success,
    ).toBe(true);
  });

  it('o cadastro completo do equipamento é opcional e a capacidade vem em litros', () => {
    const base = { unitId: UUID, name: 'Câmara 1', kind: 'refrigerator' };
    expect(ColdEquipmentCreateRequestSchema.safeParse(base).success).toBe(true);
    expect(ColdEquipmentCreateRequestSchema.safeParse({ ...base, capacityLiters: '280.5' }).success).toBe(true);
    expect(pathsOf(ColdEquipmentCreateRequestSchema.safeParse({ ...base, capacityLiters: '280 litros' }))).toEqual([
      'capacityLiters',
    ]);
    // Do formulário: vazio vira nulo.
    expect(ColdEquipmentCreateRequestSchema.parse({ ...base, manufacturer: '' }).manufacturer).toBeNull();
  });

  it('os alertas novos têm rótulo', () => {
    expect(STOCK_ALERT_KIND_LABELS.quarantine_awaiting_evaluation).toEqual(expect.any(String));
    expect(STOCK_ALERT_KIND_LABELS.equipment_service_due).toEqual(expect.any(String));
  });
});
