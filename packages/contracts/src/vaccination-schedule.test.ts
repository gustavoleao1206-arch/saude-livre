import { describe, expect, it } from 'vitest';
import type { ApplicationDose } from './applications.js';
import { VACCINE_CARD_GROUPS, type VaccineCardGroup } from './catalog.js';
import { ExternalDoseCreateRequestSchema } from './external-doses.js';
import { addToDate, type ScheduleDose, VACCINATION_SCHEDULE_RULES, vaccinationStatus } from './vaccination-schedule.js';

const dose = (groups: VaccineCardGroup[], d: ApplicationDose, on: string): ScheduleDose => ({ groups, dose: d, on });
const next = (birthDate: string, today: string, doses: ScheduleDose[] = []) =>
  Object.fromEntries(
    vaccinationStatus({ birthDate, today, doses }).items.map((i) => [i.group, `${i.dose} ${i.status} ${i.dueFrom}`]),
  );

describe('situação vacinal pelo calendário SBIm (0.10.0)', () => {
  it('soma meses e anos no calendário, com o último dia do mês', () => {
    expect(addToDate('2026-01-31', { m: 1 })).toBe('2026-02-28');
    expect(addToDate('2024-02-29', { y: 1 })).toBe('2025-02-28');
    expect(addToDate('2026-03-15', { m: 3, d: 15 })).toBe('2026-06-30');
    expect(addToDate('2026-11-22', {})).toBe('2026-11-22');
  });

  it('as faixas de idade de uma mesma linha não se sobrepõem', () => {
    for (const group of VACCINE_CARD_GROUPS) {
      const rules = VACCINATION_SCHEDULE_RULES.filter((r) => r.group === group);
      for (const day of [
        '2026-01-01',
        '2026-06-01',
        '2027-01-01',
        '2030-01-01',
        '2040-01-01',
        '2080-01-01',
        '2100-01-01',
      ]) {
        const active = rules.filter(
          (r) => day >= addToDate('2026-01-01', r.from) && (!r.to || day < addToDate('2026-01-01', r.to)),
        );
        expect(active.length, `${group} em ${day}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('recém-nascido: hepatite B agora e as doses dos 2 meses como próximas', () => {
    const s = next('2026-11-10', '2026-11-22');
    expect(s.hepatitis_b).toBe('D1 due 2026-11-10');
    expect(s.hexa_penta).toBe('D1 upcoming 2027-01-10');
    expect(s.rotavirus).toBe('D1 upcoming 2027-01-10');
    expect(s.pneumococcal).toBe('D1 upcoming 2027-01-10');
    expect(s.meningo_b).toBe('D1 upcoming 2027-02-10');
    expect(s.influenza).toBeUndefined();
    // Anticorpo contra o VSR no primeiro ano (decisão de 22/11).
    expect(s.rsv).toBe('DU due 2026-11-10');
  });

  it('lactente em dia segue a série; atrasado recebe o intervalo mínimo desde a última dose', () => {
    const birth = '2026-01-10';
    const emDia = next(birth, '2026-03-20', [dose(['hexa_penta', 'hepatitis_b'], 'D1', '2026-03-10')]);
    expect(emDia.hexa_penta).toBe('D2 upcoming 2026-05-10');
    // A hexavalente cobre a hepatite B, e o bebê já passou de 1 mês: nada de hepatite B.
    expect(emDia.hepatitis_b).toBeUndefined();
    const atrasado = next(birth, '2026-08-01', [dose(['hexa_penta'], 'D1', '2026-07-20')]);
    expect(atrasado.hexa_penta).toBe('D2 upcoming 2026-08-20');
  });

  it('rotavírus fecha a janela: sem a 1ª dose até 3 meses e 15 dias, não sugere', () => {
    // Nascido em 10/01: a 1ª dose até 25/04.
    expect(next('2026-01-10', '2026-04-25').rotavirus).toBe('D1 due 2026-03-10');
    expect(next('2026-01-10', '2026-04-26').rotavirus).toBeUndefined();
    expect(next('2026-01-10', '2026-04-26', [dose(['rotavirus'], 'D1', '2026-03-10')]).rotavirus).toBe(
      'D2 upcoming 2026-05-10',
    );
  });

  it('gripe: duas doses na primeira vez antes dos 9 anos; depois, uma por ano', () => {
    const birth = '2024-01-01';
    expect(next(birth, '2026-04-01').influenza).toBe('D1 due 2024-07-01');
    expect(next(birth, '2026-04-10', [dose(['influenza'], 'D1', '2026-04-01')]).influenza).toBe(
      'D2 upcoming 2026-05-01',
    );
    expect(
      next(birth, '2026-06-01', [dose(['influenza'], 'D1', '2026-04-01'), dose(['influenza'], 'D2', '2026-05-01')])
        .influenza,
    ).toBe('DA upcoming 2027-05-01');
    expect(next('1980-05-05', '2026-11-22', [dose(['influenza'], 'DA', '2025-04-20')]).influenza).toBe(
      'DA due 2026-04-20',
    );
  });

  it('a tetraviral conta para a varicela; a 2ª da varicela tem 3 meses antes dos 13 anos e 1 mês depois', () => {
    const birth = '2025-01-01';
    const s = next(birth, '2026-02-01', [dose(['mmr', 'varicella'], 'D1', '2026-01-02')]);
    expect(s.mmr).toBe('D2 upcoming 2026-04-01');
    expect(s.varicella).toBe('D2 upcoming 2026-04-02');
    expect(next('2000-01-01', '2026-11-22', [dose(['varicella'], 'D1', '2026-11-01')]).varicella).toBe(
      'D2 upcoming 2026-12-01',
    );
  });

  it('HPV: duas doses antes dos 20 anos e três a partir dos 20', () => {
    expect(next('2012-03-01', '2026-11-22', [dose(['hpv'], 'D1', '2026-01-10')]).hpv).toBe('D2 due 2026-07-10');
    expect(
      next('2012-03-01', '2026-11-22', [dose(['hpv'], 'D1', '2026-01-10'), dose(['hpv'], 'D2', '2026-07-10')]).hpv,
    ).toBeUndefined();
    const adulto = [dose(['hpv'], 'D1', '2026-01-10'), dose(['hpv'], 'D2', '2026-02-10')];
    expect(next('2000-03-01', '2026-11-22', adulto).hpv).toBe('D3 due 2026-07-10');
    expect(next('1975-03-01', '2026-11-22').hpv).toBeUndefined();
  });

  it('febre amarela: a 2ª aos 4 anos, ou dez anos depois para quem tomou a 1ª a partir dos 5', () => {
    expect(next('2023-01-01', '2026-11-22', [dose(['yellow_fever'], 'D1', '2023-10-01')]).yellow_fever).toBe(
      'D2 upcoming 2027-01-01',
    );
    expect(next('1990-01-01', '2026-11-22', [dose(['yellow_fever'], 'D1', '2020-05-01')]).yellow_fever).toBe(
      'D2 upcoming 2030-05-01',
    );
  });

  it('adolescente: reforço da meningo ACWY aos 11 anos, ou a 1ª dose para quem nunca tomou', () => {
    const vacinado = [dose(['meningo_acwy'], 'D1', '2014-04-01')];
    expect(next('2014-01-01', '2026-11-22', vacinado).meningo_acwy).toBe('REF due 2025-01-01');
    expect(next('2014-01-01', '2026-11-22').meningo_acwy).toBe('D1 due 2025-01-01');
  });

  it('adulto de 55 anos: VPC20, herpes-zóster, dTpa de 10 em 10 anos e gripe', () => {
    const s = next('1971-06-01', '2026-11-22', [dose(['dtpa_adult'], 'REF', '2020-03-01')]);
    expect(s.pneumococcal).toBe('DU due 2021-06-01');
    expect(s.zoster).toBe('D1 due 2021-06-01');
    expect(s.dtpa_adult).toBe('REF upcoming 2030-03-01');
    expect(s.influenza).toBe('DA due 1971-12-01');
    expect(s.rsv).toBeUndefined();
    expect(s.dengue).toBe('D1 due 1975-06-01');
  });

  it('idoso de 72 anos: VSR em dose única; sem dengue (até 60 anos); pneumocócica tomada aos 65 vale', () => {
    const s = next('1954-01-01', '2026-11-22', [dose(['pneumococcal'], 'DU', '2019-05-01')]);
    expect(s.rsv).toBe('DU due 2024-01-01');
    expect(s.dengue).toBeUndefined();
    expect(s.pneumococcal).toBeUndefined();
    expect(s.hepatitis_a).toBeUndefined();
  });

  it('sem data de nascimento não calcula; primeiro o que já pode tomar, depois pela data', () => {
    expect(vaccinationStatus({ birthDate: null, today: '2026-11-22', doses: [] })).toMatchObject({
      unavailable: 'no_birth_date',
      items: [],
    });
    const items = vaccinationStatus({ birthDate: '2026-11-10', today: '2026-11-22', doses: [] }).items;
    expect(items[0]!.status).toBe('due');
    const datas = items.filter((i) => i.status === 'upcoming').map((i) => i.dueFrom);
    expect(datas).toEqual([...datas].sort());
  });

  it('dose de outro local: vacina do catálogo ou nome informado', () => {
    const base = { dose: 'D1', appliedOn: '2020-01-01', place: 'public_network', source: 'vaccination_card' };
    expect(ExternalDoseCreateRequestSchema.safeParse(base).success).toBe(false);
    expect(ExternalDoseCreateRequestSchema.parse({ ...base, vaccineName: 'BCG', cardGroup: 'bcg' })).toMatchObject({
      vaccineId: null,
      cardGroup: 'bcg',
      lotNumber: null,
    });
    expect(
      ExternalDoseCreateRequestSchema.safeParse({ ...base, vaccineId: '01a20132-b826-74fc-8acf-829c6565083a' }).success,
    ).toBe(true);
  });
});
