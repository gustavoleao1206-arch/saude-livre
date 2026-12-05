import { describe, expect, it } from 'vitest';
import type { ApplicationDose } from './applications.js';
import { VACCINE_CARD_GROUPS, type VaccineCardGroup } from './catalog.js';
import { vaccinationCardSlot } from './vaccination-card.js';
import {
  ADULT_CARD_OTHER_GROUPS,
  ADULT_VACCINATION_CARD_ROWS,
  ADULT_VACCINATION_CARD_SIDES,
  adultCardColumnAccepts,
  adultCardSlot,
  adultCardSlotDose,
  adultCardSlots,
  adultCardSlotTarget,
  defaultVaccinationCardModel,
  placeOnAdultVaccinationCard,
  vaccinationCardSlotTarget,
  vaccinationCardTargetAccepts,
} from './vaccination-card-adult.js';

let seq = 0;
const app = (cardGroup: VaccineCardGroup | null, dose: ApplicationDose, at: string, reversed: unknown = null) => ({
  id: `a${++seq}`,
  vaccine: { cardGroup },
  dose,
  applied: { at },
  reversed,
});

describe('carteira de vacinas do adulto (0.45.0)', () => {
  it('tem as colunas e os espaços do impresso, na ordem, cabendo nas 4 linhas', () => {
    const titles = ADULT_VACCINATION_CARD_SIDES.map((side) => side.map((c) => `${c.title}:${c.slots}`));
    expect(titles).toEqual([
      ['dTpa/dT:2', 'Pneumo:3', 'Meningo B:2', 'Meningo ACWY:2', 'Outras:1', 'Outras:1'],
      [
        'Hepatite A:2',
        'Hepatite B:3',
        'Tríplice Viral:2',
        'Varicela:2',
        'Febre Amarela:1',
        'Herpes Zóster:3',
        'Dengue:3',
        'Influenza (Gripe):4',
        'HPV:3',
      ],
    ]);
    const columns = ADULT_VACCINATION_CARD_SIDES.flat();
    expect(new Set(columns.map((c) => c.key)).size).toBe(columns.length);
    expect(columns.every((c) => c.slots >= 1 && c.slots <= ADULT_VACCINATION_CARD_ROWS)).toBe(true);
    for (const column of columns)
      for (const slot of adultCardSlots(column)) expect(adultCardSlot(slot.key)).toEqual(slot);
    expect(() => adultCardSlot('adult:nada:1')).toThrow();
  });

  it('toda linha do catálogo tem uma coluna: a sua ou as duas "Outras"', () => {
    const columns = ADULT_VACCINATION_CARD_SIDES.flat();
    for (const group of VACCINE_CARD_GROUPS) {
      const accepting = columns.filter((c) => adultCardColumnAccepts(c, group));
      if (ADULT_CARD_OTHER_GROUPS.includes(group)) expect(accepting.map((c) => c.title)).toEqual(['Outras', 'Outras']);
      else expect(accepting).toHaveLength(1);
    }
    expect([...ADULT_CARD_OTHER_GROUPS].sort()).toEqual(
      ['bcg', 'campaign', 'covid', 'dtpa_ipv', 'hexa_penta', 'rotavirus', 'rsv'].sort(),
    );
    expect(columns.filter((c) => adultCardColumnAccepts(c, null)).map((c) => c.key)).toEqual(['others_1', 'others_2']);
  });

  it('põe as doses pela data, sem as estornadas; as duas pneumo dividem a coluna', () => {
    const vpc = app('pneumococcal', 'DU', '2025-01-10T12:00:00Z');
    const vpp1 = app('pneumo23', 'D1', '2025-03-10T12:00:00Z');
    const vpp2 = app('pneumo23', 'REF', '2030-03-10T12:00:00Z');
    const estornada = app('pneumo23', 'D2', '2026-01-01T12:00:00Z', { at: '2026-01-01T13:00:00Z' });
    const gripes = [2021, 2022, 2023, 2024, 2025].map((y) => app('influenza', 'DA', `${y}-04-15T12:00:00Z`));
    const { slots, others } = placeOnAdultVaccinationCard([vpp2, estornada, vpc, vpp1, ...gripes]);
    expect(slots['adult:pneumo:1']).toBe(vpc);
    expect(slots['adult:pneumo:2']).toBe(vpp1);
    expect(slots['adult:pneumo:3']).toBe(vpp2);
    expect([1, 2, 3, 4].map((n) => slots[`adult:influenza:${n}`])).toEqual(gripes.slice(0, 4));
    expect(others).toEqual([gripes[4]]);
  });

  it('as "Outras" recebem as linhas sem coluna e as vacinas sem linha, a primeira e depois a segunda', () => {
    const covid = app('covid', 'D1', '2024-01-10T12:00:00Z');
    const semLinha = app(null, 'DU', '2024-06-10T12:00:00Z');
    const vsr = app('rsv', 'DU', '2025-06-10T12:00:00Z');
    const { slots, others } = placeOnAdultVaccinationCard([vsr, semLinha, covid]);
    expect(slots['adult:others_1:1']).toBe(covid);
    expect(slots['adult:others_2:1']).toBe(semLinha);
    expect(others).toEqual([vsr]);
  });

  it('o espaço aceita qualquer dose e a coluna cheia vai para "Outras vacinas", não para as "Outras"', () => {
    const febre1 = app('yellow_fever', 'D1', '2010-01-10T12:00:00Z');
    const febre2 = app('yellow_fever', 'REF', '2020-01-10T12:00:00Z');
    const { slots, others } = placeOnAdultVaccinationCard([febre2, febre1]);
    expect(slots['adult:yellow_fever:1']).toBe(febre1);
    expect(slots['adult:others_1:1']).toBeUndefined();
    expect(others).toEqual([febre2]);
  });

  it('a dose sugerida pelo espaço vazio', () => {
    expect(adultCardSlotDose(adultCardSlot('adult:influenza:3'))).toBe('DA');
    expect(adultCardSlotDose(adultCardSlot('adult:dtpa:2'))).toBe('REF');
    expect(adultCardSlotDose(adultCardSlot('adult:yellow_fever:1'))).toBe('DU');
    expect(adultCardSlotDose(adultCardSlot('adult:others_2:1'))).toBe('DU');
    expect(adultCardSlotDose(adultCardSlot('adult:hepatitis_b:1'))).toBe('D1');
    expect(adultCardSlotDose(adultCardSlot('adult:zoster:2'))).toBe('D2');
    expect(adultCardSlotDose(adultCardSlot('adult:hpv:3'))).toBe('D3');
  });

  it('o alvo do "Adicionar" nos dois modelos', () => {
    const pneumo = adultCardSlotTarget(adultCardSlot('adult:pneumo:2'));
    expect(pneumo).toEqual({
      title: 'Pneumo',
      groups: ['pneumococcal', 'pneumo23'],
      ungrouped: false,
      vaccineName: 'Pneumo',
      cardGroup: 'pneumococcal',
      dose: 'D2',
      atBirth: false,
    });
    expect(vaccinationCardTargetAccepts(pneumo, 'pneumo23')).toBe(true);
    expect(vaccinationCardTargetAccepts(pneumo, 'influenza')).toBe(false);
    expect(vaccinationCardTargetAccepts(pneumo, null)).toBe(false);

    const outras = adultCardSlotTarget(adultCardSlot('adult:others_1:1'));
    expect(outras).toMatchObject({ title: 'Outras', vaccineName: '', cardGroup: null, dose: 'DU', ungrouped: true });
    expect(vaccinationCardTargetAccepts(outras, null)).toBe(true);
    expect(vaccinationCardTargetAccepts(outras, 'covid')).toBe(true);
    expect(vaccinationCardTargetAccepts(outras, 'hpv')).toBe(false);

    expect(vaccinationCardSlotTarget(vaccinationCardSlot('hepatitis_b:birth'))).toEqual({
      title: 'Hepatite B · Ao nascer',
      groups: ['hepatitis_b'],
      ungrouped: false,
      vaccineName: 'Hepatite B',
      cardGroup: 'hepatitis_b',
      dose: 'D1',
      atBirth: true,
    });
    expect(vaccinationCardSlotTarget(vaccinationCardSlot('influenza:2'))).toMatchObject({
      title: 'Influenza (gripe)',
      dose: 'DA',
      atBirth: false,
    });
  });

  it('o modelo que a tela abre: adulto a partir de 18 anos', () => {
    expect(defaultVaccinationCardModel('2008-12-05', '2026-12-05')).toBe('adult');
    expect(defaultVaccinationCardModel('2008-12-06', '2026-12-05')).toBe('child');
    expect(defaultVaccinationCardModel('1960-01-01', '2026-12-05')).toBe('adult');
    expect(defaultVaccinationCardModel(null, '2026-12-05')).toBe('child');
  });
});
