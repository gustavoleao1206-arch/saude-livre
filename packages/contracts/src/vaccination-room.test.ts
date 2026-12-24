import { describe, expect, it } from 'vitest';
import {
  ApplicationCreateRequestSchema,
  ATTENDANCE_TRANSFER_REASON_LABELS,
  ATTENDANCE_TRANSFER_REASONS,
  attendanceCode,
  AttendanceTransferRequestSchema,
  patientCode,
  problemCodeInfo,
  VACCINATION_ORIGIN_LABELS,
  VACCINATION_ORIGINS,
  VACCINATION_OVERVIEW_FILTERS,
  VACCINATION_OVERVIEW_METRICS,
  VACCINATION_ROOM_STAGE_LABELS,
  VACCINATION_ROOM_STAGES,
  VaccinationHistoryRequestSchema,
  VaccinationOverviewRequestSchema,
  VaccinationQueueRequestSchema,
  VaccinationRoomRequestSchema,
} from './index.js';

const id = '01a2c0de-1111-7abc-8def-0123456789ab';

describe('Sala de vacinação por atendimento (ADR-0074)', () => {
  it('a sala abre na fila de espera, sem busca nem filtro', () => {
    expect(VaccinationRoomRequestSchema.parse({ unitId: id })).toEqual({
      unitId: id,
      stage: 'waiting',
      search: '',
      vaccineId: null,
      lot: '',
      origin: null,
      payment: null,
      professionalId: null,
      from: null,
      to: null,
      cursor: null,
      limit: 25,
    });
  });

  it('os atendimentos iniciados pedem o período, na ordem', () => {
    const ok = (from?: string, to?: string) =>
      VaccinationRoomRequestSchema.safeParse({ unitId: null, stage: 'started', from, to }).success;
    expect(ok('2026-12-01', '2026-12-31')).toBe(true);
    expect(ok()).toBe(false);
    expect(ok('2026-12-31', '2026-12-01')).toBe(false);
  });

  it('o código do atendimento não se confunde com o da pessoa', () => {
    expect(attendanceCode(id)).toBe('6789AB');
    expect(patientCode(id)).toHaveLength(8);
  });

  it('assumir o atendimento pede a versão e um motivo da lista, sem texto livre', () => {
    for (const reason of ATTENDANCE_TRANSFER_REASONS) {
      expect(AttendanceTransferRequestSchema.safeParse({ version: 2, reason }).success).toBe(true);
      expect(ATTENDANCE_TRANSFER_REASON_LABELS[reason].length).toBeGreaterThan(5);
    }
    expect(AttendanceTransferRequestSchema.safeParse({ version: 2, reason: 'porque sim' }).success).toBe(false);
    expect(AttendanceTransferRequestSchema.safeParse({ reason: 'absence' }).success).toBe(false);
  });

  it('cada métrica da Visão geral diz quais filtros a mudam; os números de agora não mudam com o período', () => {
    for (const [key, m] of Object.entries(VACCINATION_OVERVIEW_METRICS)) {
      expect(m.help.length, key).toBeGreaterThan(10);
      for (const f of m.filters) expect(VACCINATION_OVERVIEW_FILTERS).toContain(f);
      expect(m.filters, key).toContain('unit');
    }
    const byPeriod = Object.entries(VACCINATION_OVERVIEW_METRICS)
      .filter(([, m]) => (m.filters as readonly string[]).includes('period'))
      .map(([key]) => key);
    expect(byPeriod).toEqual(['applied', 'wait', 'revenue']);
  });

  it('o período da Visão geral vai até um ano', () => {
    const ok = (from: string, to: string) =>
      VaccinationOverviewRequestSchema.safeParse({ unitId: null, from, to }).success;
    expect(ok('2026-12-23', '2026-12-23')).toBe(true);
    expect(ok('2026-01-01', '2026-12-31')).toBe(true);
    expect(ok('2025-01-01', '2026-12-31')).toBe(false);
    expect(ok('2026-12-24', '2026-12-23')).toBe(false);
  });

  it('todas as etapas e origens têm nome', () => {
    expect(Object.keys(VACCINATION_ROOM_STAGE_LABELS)).toEqual([...VACCINATION_ROOM_STAGES]);
    expect(Object.keys(VACCINATION_ORIGIN_LABELS)).toEqual([...VACCINATION_ORIGINS]);
  });

  it('os acréscimos não mudam os pedidos de quem já usa a Central', () => {
    for (const origin of ['single', 'package', 'private', 'company'])
      expect(VaccinationQueueRequestSchema.safeParse({ unitId: id, origin }).success).toBe(true);
    expect(VaccinationHistoryRequestSchema.parse({ unitId: id })).toMatchObject({
      status: 'valid',
      professionalId: null,
      origin: null,
      payment: null,
    });
    const body = {
      unitId: id,
      entitlementId: id,
      lotId: id,
      dose: 'D1',
      route: 'intramuscular',
      site: 'left_deltoid',
      screeningVersion: 1,
      screening: [{ questionId: id, answer: 'no' }],
    };
    expect(ApplicationCreateRequestSchema.parse(body).appointmentId).toBeNull();
    expect(ApplicationCreateRequestSchema.parse({ ...body, appointmentId: id }).appointmentId).toBe(id);
  });

  it('os problemas novos dizem o que fazer', () => {
    expect(problemCodeInfo('attendance.taken')?.status).toBe(409);
    expect(problemCodeInfo('attendance.not_in_service')?.status).toBe(409);
    expect(problemCodeInfo('attendance.mismatch')).toMatchObject({ status: 422, field: 'appointmentId' });
  });
});
