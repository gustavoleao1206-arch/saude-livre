import { describe, expect, it } from 'vitest';
import {
  APPOINTMENT_MAX_ITEMS,
  APPOINTMENT_SERIES_MAX_APPOINTMENTS,
  AppointmentSeriesCreateRequestSchema,
  AppointmentSeriesPlanSchema,
  type ScheduleDose,
  seriesEntries,
  seriesNextDose,
} from './index.js';

const id = (n: number) => `0190c2a0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const hpv = (on: string): ScheduleDose => ({ groups: ['hpv'], dose: 'D1', on });

describe('A2 (0.47.0): o esquema inteiro', () => {
  it('a dose seguinte do HPV pela idade: 2 doses antes dos 20 anos, 3 a partir dos 20', () => {
    // 12 anos: 0 e 6 meses, e o esquema termina.
    const teen = '2014-03-10';
    expect(seriesNextDose({ birthDate: teen, group: 'hpv', doses: [hpv('2026-12-07')] })).toEqual({
      dose: 'D2',
      dueFrom: '2027-06-07',
      after: '2026-12-07',
    });
    expect(seriesNextDose({ birthDate: teen, group: 'hpv', doses: [hpv('2026-12-07'), hpv('2027-06-07')] })).toBeNull();
    // 30 anos: 0, 1 e 6 meses (a 3ª 5 meses depois da 2ª).
    const adult = '1996-05-20';
    const d2 = seriesNextDose({ birthDate: adult, group: 'hpv', doses: [hpv('2026-12-07')] });
    expect(d2).toEqual({ dose: 'D2', dueFrom: '2027-01-07', after: '2026-12-07' });
    const d3 = seriesNextDose({ birthDate: adult, group: 'hpv', doses: [hpv('2026-12-07'), hpv('2027-01-08')] });
    expect(d3).toEqual({ dose: 'D3', dueFrom: '2027-06-08', after: '2027-01-08' });
    expect(
      seriesNextDose({
        birthDate: adult,
        group: 'hpv',
        doses: [hpv('2026-12-07'), hpv('2027-01-08'), hpv('2027-06-08')],
      }),
    ).toBeNull();
  });

  it('não repete a dose anual nem a de 10 em 10 anos, e sem dose da linha não há esquema', () => {
    const adult = '1980-01-01';
    const flu: ScheduleDose = { groups: ['influenza'], dose: 'DA', on: '2026-12-07' };
    expect(seriesNextDose({ birthDate: adult, group: 'influenza', doses: [flu] })).toBeNull();
    expect(seriesNextDose({ birthDate: adult, group: 'hpv', doses: [] })).toBeNull();
    // A criança de 2 anos na 1ª vez da gripe: a 2ª dose um mês depois, e depois para (a anual não entra).
    const child = '2024-10-01';
    const first: ScheduleDose = { groups: ['influenza'], dose: 'D1', on: '2026-12-07' };
    expect(seriesNextDose({ birthDate: child, group: 'influenza', doses: [first] })).toEqual({
      dose: 'D2',
      dueFrom: '2027-01-07',
      after: '2026-12-07',
    });
    const second: ScheduleDose = { groups: ['influenza'], dose: 'D2', on: '2027-01-07' };
    expect(seriesNextDose({ birthDate: child, group: 'influenza', doses: [first, second] })).toBeNull();
  });

  it('a dose seguinte conta a partir da última da linha, tomada ou agendada, em qualquer ordem', () => {
    const adult = '1996-05-20';
    // A 2ª já agendada (depois da 1ª): a proposta segue para a 3ª.
    const next = seriesNextDose({ birthDate: adult, group: 'hpv', doses: [hpv('2027-01-10'), hpv('2026-12-07')] });
    expect(next).toEqual({ dose: 'D3', dueFrom: '2027-06-10', after: '2027-01-10' });
  });

  it('junta no mesmo agendamento as doses do mesmo horário, em ordem, e deixa de fora as sem horário', () => {
    const at = (iso: string | null, vaccine: number, entitlement: number | null = null) => ({
      startsAt: iso,
      vaccine: { id: id(vaccine) },
      entitlementId: entitlement === null ? null : id(entitlement),
    });
    expect(
      seriesEntries([
        at('2027-06-07T12:00:00.000Z', 1, 10),
        at('2027-01-07T12:00:00.000Z', 1),
        at('2027-01-07T09:00:00-03:00', 2),
        at(null, 3),
      ]),
    ).toEqual([
      { startsAt: '2027-01-07T12:00:00.000Z', items: [{ vaccineId: id(1) }, { vaccineId: id(2) }] },
      { startsAt: '2027-06-07T12:00:00.000Z', items: [{ entitlementId: id(10) }] },
    ]);
    // O encaixe escolhido numa dose vai no agendamento do horário.
    expect(
      seriesEntries([
        at('2027-01-07T12:00:00.000Z', 1),
        { ...at('2027-01-07T12:00:00.000Z', 2), overbookReason: 'family_group' as const },
      ]),
    ).toEqual([
      {
        startsAt: '2027-01-07T12:00:00.000Z',
        items: [{ vaccineId: id(1) }, { vaccineId: id(2) }],
        overbookReason: 'family_group',
      },
    ]);
    // No máximo 10 doses por agendamento.
    const many = Array.from({ length: APPOINTMENT_MAX_ITEMS + 2 }, (_, i) => at('2027-01-07T12:00:00.000Z', i));
    expect(seriesEntries(many)[0]!.items).toHaveLength(APPOINTMENT_MAX_ITEMS);
  });

  it('o pedido: até 8 agendamentos, sem horário nem dose repetidos', () => {
    const entry = (startsAt: string, item: object) => ({ startsAt, items: [item] });
    const ok = AppointmentSeriesCreateRequestSchema.safeParse({
      appointments: [
        entry('2027-01-07T12:00:00Z', { vaccineId: id(1) }),
        entry('2027-06-07T12:00:00Z', { entitlementId: id(2) }),
      ],
    });
    expect(ok.success).toBe(true);
    const sameTime = AppointmentSeriesCreateRequestSchema.safeParse({
      appointments: [
        entry('2027-01-07T12:00:00Z', { vaccineId: id(1) }),
        entry('2027-01-07T09:00:00-03:00', { vaccineId: id(2) }),
      ],
    });
    expect(sameTime.error?.issues[0]?.message).toBe('Horário repetido: junte as doses');
    const sameDose = AppointmentSeriesCreateRequestSchema.safeParse({
      appointments: [
        entry('2027-01-07T12:00:00Z', { entitlementId: id(2) }),
        entry('2027-06-07T12:00:00Z', { entitlementId: id(2) }),
      ],
    });
    expect(sameDose.error?.issues[0]?.message).toBe('Dose repetida');
    const tooMany = AppointmentSeriesCreateRequestSchema.safeParse({
      appointments: Array.from({ length: APPOINTMENT_SERIES_MAX_APPOINTMENTS + 1 }, (_, i) =>
        entry(`2027-01-${String(i + 1).padStart(2, '0')}T12:00:00Z`, { vaccineId: id(1) }),
      ),
    });
    expect(tooMany.success).toBe(false);
    expect(AppointmentSeriesCreateRequestSchema.safeParse({ appointments: [] }).success).toBe(false);
  });

  it('a proposta: a dose sem horário (fora do prazo da agenda) vem sem o dia e a hora', () => {
    const plan = AppointmentSeriesPlanSchema.parse({
      appointmentId: id(1),
      unitId: id(2),
      timezone: 'America/Maceio',
      evaluatedOn: '2026-12-07',
      horizon: '2027-03-07',
      unavailable: null,
      items: [
        {
          sourceItemId: id(3),
          vaccine: { id: id(4), name: 'HPV9' },
          group: 'hpv',
          dose: 'D3',
          basis: 'schedule',
          dueFrom: '2027-06-08',
          state: 'beyond_horizon',
          startsAt: null,
          date: null,
          time: null,
          available: null,
          entitlementId: null,
          package: null,
        },
      ],
    });
    expect(seriesEntries(plan.items)).toEqual([]);
  });
});
