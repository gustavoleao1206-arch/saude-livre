import { describe, expect, it } from 'vitest';
import {
  APPLICATION_TIME_TOLERANCE_MINUTES,
  ApplicationReversalRequestSchema,
  isBackdated,
  patientCode,
  ReactionCreateRequestSchema,
  ReactionEntryRequestSchema,
  RECTIFICATION_OFFICIAL_EFFECT_MESSAGES,
  RECTIFICATION_OFFICIAL_EFFECTS,
  RectificationOptionsSchema,
  ScheduleRulesDecisionRequestSchema,
  VACCINATION_BLOCK_CODES,
  VACCINATION_BLOCKS,
  VaccinationForecastCreateRequestSchema,
  VaccinationQueueRequestSchema,
} from './index.js';

const id = '01a2c0de-1111-7abc-8def-0123456789ab';

describe('Central de Vacinação (ADR-0068)', () => {
  it('a fila abre em "Hoje", com todas as doses em aberto', () => {
    expect(VaccinationQueueRequestSchema.parse({ unitId: null })).toMatchObject({
      status: 'open',
      period: 'today',
      focus: null,
      search: '',
      limit: 25,
    });
  });

  it('período escolhido pede as duas datas, na ordem', () => {
    const range = (from: string | null, to: string | null) =>
      VaccinationQueueRequestSchema.safeParse({ unitId: id, period: 'range', from, to }).success;
    expect(range('2026-12-01', '2026-12-31')).toBe(true);
    expect(range('2026-12-01', null)).toBe(false);
    expect(range('2026-12-31', '2026-12-01')).toBe(false);
  });

  it('o código da pessoa é o fim do identificador, sem dado pessoal', () => {
    expect(patientCode(id)).toBe('456789AB');
  });

  it('a hora anterior começa depois da tolerância', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    expect(isBackdated(ago(APPLICATION_TIME_TOLERANCE_MINUTES), now)).toBe(false);
    expect(isBackdated(ago(APPLICATION_TIME_TOLERANCE_MINUTES + 1), now)).toBe(true);
  });

  it('todo bloqueio diz o que é e como resolver', () => {
    for (const code of VACCINATION_BLOCK_CODES) {
      expect(VACCINATION_BLOCKS[code].title.length).toBeGreaterThan(10);
      expect(VACCINATION_BLOCKS[code].how.length).toBeGreaterThan(10);
    }
  });

  it('o estorno antigo continua valendo, e o descarte pede o motivo', () => {
    const ok = (v: object) =>
      ApplicationReversalRequestSchema.safeParse({ reason: 'Pessoa errada no registro', ...v }).success;
    expect(ok({})).toBe(true);
    expect(ok({ lossReason: 'expired' })).toBe(true);
    expect(ok({ doseOutcome: 'returned' })).toBe(true);
    expect(ok({ doseOutcome: 'quarantine' })).toBe(true);
    expect(ok({ doseOutcome: 'discarded' })).toBe(false);
    expect(ok({ doseOutcome: 'returned', lossReason: 'expired' })).toBe(false);
  });

  it('a previsão só é validada com data', () => {
    const base = { unitId: id, personId: id, vaccineId: id, basis: 'manual' as const };
    expect(VaccinationForecastCreateRequestSchema.safeParse({ ...base, confirm: true }).success).toBe(false);
    expect(VaccinationForecastCreateRequestSchema.safeParse({ ...base, confirm: false }).success).toBe(true);
    expect(
      VaccinationForecastCreateRequestSchema.safeParse({ ...base, confirm: true, dueOn: '2027-01-10' }).success,
    ).toBe(true);
  });

  it('a reação notificada pede o dia, e a encerrada não tem próximo contato', () => {
    const state = {
      onsetAt: '2026-12-24T12:00:00Z',
      severity: 'not_serious' as const,
      notification: 'pending' as const,
      description: 'Dor no local da aplicação',
    };
    expect(ReactionCreateRequestSchema.safeParse({ applicationId: id, ...state }).success).toBe(true);
    expect(
      ReactionCreateRequestSchema.safeParse({ applicationId: id, ...state, notification: 'notified' }).success,
    ).toBe(false);
    const entry = { lastSeq: 1, ...state, followUpOn: '2026-12-26' };
    expect(ReactionEntryRequestSchema.safeParse({ kind: 'follow_up', ...entry }).success).toBe(true);
    expect(ReactionEntryRequestSchema.safeParse({ kind: 'closing', ...entry }).success).toBe(false);
  });

  it('a correção diz antes o que acontece no DATASUS, e só a que muda a RNDS fala em retificação (0.95.0)', () => {
    expect(Object.keys(RECTIFICATION_OFFICIAL_EFFECT_MESSAGES)).toEqual([...RECTIFICATION_OFFICIAL_EFFECTS]);
    expect(RECTIFICATION_OFFICIAL_EFFECT_MESSAGES.replace).toMatch(/retificação oficial/);
    // O que espera uma pessoa diz isso, em vez de prometer que a RNDS será atualizada.
    for (const effect of ['checking', 'already_replaced', 'other_system', 'before_start'] as const)
      expect(RECTIFICATION_OFFICIAL_EFFECT_MESSAGES[effect]).toMatch(/uma pessoa/);
    const options = {
      current: { lotId: id, lotNumber: 'LF1', expiresOn: '2027-06-30' },
      lots: [],
      earliest: '2026-12-01T12:00:00.000Z',
    };
    expect(RectificationOptionsSchema.parse({ ...options, officialEffect: null }).officialEffect).toBeNull();
    expect(RectificationOptionsSchema.safeParse({ ...options, officialEffect: 'exclude' }).success).toBe(false);
  });

  it('retirar a aprovação das regras pede o motivo', () => {
    const ask = (v: object) => ScheduleRulesDecisionRequestSchema.safeParse({ version: 'Regras v1', ...v }).success;
    expect(ask({ decision: 'approved' })).toBe(true);
    expect(ask({ decision: 'revoked' })).toBe(false);
    expect(ask({ decision: 'revoked', note: 'Nova edição do calendário' })).toBe(true);
  });
});
