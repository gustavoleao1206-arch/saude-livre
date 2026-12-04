import { describe, expect, it } from 'vitest';
import type { ApplicationDose } from './applications.js';
import { VACCINE_CARD_GROUPS, type VaccineCardGroup } from './catalog.js';
import {
  placeOnVaccinationCard,
  VACCINATION_CARD_PAGES,
  VACCINATION_CARD_SLOTS,
  vaccinationCardSlot,
  vaccinationCardSlotDose,
} from './vaccination-card.js';

let seq = 0;
const app = (cardGroup: VaccineCardGroup | null, dose: ApplicationDose, at: string, reversed: unknown = null) => ({
  id: `a${++seq}`,
  vaccine: { cardGroup },
  dose,
  applied: { at },
  reversed,
});

describe('cartão de vacinas (0.9.0)', () => {
  it('as páginas têm cada espaço uma vez, em linhas de 7, e toda linha do catálogo aparece', () => {
    const keys = VACCINATION_CARD_PAGES.flat(2);
    expect(new Set(keys).size).toBe(keys.length);
    expect(VACCINATION_CARD_PAGES.flat().every((row) => row.length === 7)).toBe(true);
    const all = VACCINE_CARD_GROUPS.flatMap((g) => VACCINATION_CARD_SLOTS[g].map((s) => s.key));
    expect([...keys].sort()).toEqual([...all].sort());
    for (const key of keys) expect(vaccinationCardSlot(key).key).toBe(key);
    expect(() => vaccinationCardSlot('nada:1')).toThrow();
  });

  it('põe cada dose no seu espaço, pela data, sem as estornadas', () => {
    const segunda = app('hexa_penta', 'D2', '2026-03-10T12:00:00Z');
    const primeira = app('hexa_penta', 'D1', '2026-01-10T12:00:00Z');
    const estornada = app('hexa_penta', 'D3', '2026-05-10T12:00:00Z', { at: '2026-05-10T13:00:00Z' });
    const pneumoUnica = app('pneumococcal', 'DU', '2026-02-01T12:00:00Z');
    const { slots, others } = placeOnVaccinationCard([segunda, primeira, estornada, pneumoUnica], '2025-11-01');
    expect(slots['hexa_penta:1']).toBe(primeira);
    expect(slots['hexa_penta:2']).toBe(segunda);
    expect(slots['hexa_penta:3']).toBeUndefined();
    expect(slots['pneumococcal:1']).toBe(pneumoUnica);
    expect(others).toEqual([]);
  });

  it('Hepatite B "Ao nascer" só antes de 30 dias de vida', () => {
    const bebe = placeOnVaccinationCard([app('hepatitis_b', 'D1', '2026-01-05T15:00:00Z')], '2026-01-02');
    expect(Object.keys(bebe.slots)).toEqual(['hepatitis_b:birth']);
    const adulto = placeOnVaccinationCard([app('hepatitis_b', 'D1', '2026-01-05T15:00:00Z')], '1990-01-02');
    expect(Object.keys(adulto.slots)).toEqual(['hepatitis_b:1']);
    const semNascimento = placeOnVaccinationCard([app('hepatitis_b', 'D1', '2026-01-05T15:00:00Z')], null);
    expect(Object.keys(semNascimento.slots)).toEqual(['hepatitis_b:1']);
  });

  it('linhas sem dose enchem na ordem; sobra, dose sem espaço e vacina sem linha vão para "outras"', () => {
    const gripes = Array.from({ length: 7 }, (_, i) => app('influenza', 'DA', `202${i}-04-01T12:00:00Z`));
    const reforco2 = app('hexa_penta', 'REF2', '2026-06-01T12:00:00Z');
    const menC = app(null, 'D1', '2026-06-02T12:00:00Z');
    const { slots, others } = placeOnVaccinationCard([...gripes, reforco2, menC], '1980-01-01');
    expect(Array.from({ length: 6 }, (_, i) => slots[`influenza:${i + 1}`])).toEqual(gripes.slice(0, 6));
    expect(others).toEqual([gripes[6], reforco2, menC]);
  });

  it('clicar e adicionar (0.39.1): a dose sugerida de cada espaço cabe nele, e no cartão vazio vai para o 1º da linha', () => {
    for (const key of VACCINATION_CARD_PAGES.flat(2)) {
      const slot = vaccinationCardSlot(key);
      const dose = vaccinationCardSlotDose(slot);
      expect(slot.doses === null || slot.doses.includes(dose), key).toBe(true);
    }
    expect(vaccinationCardSlotDose(vaccinationCardSlot('hepatitis_b:birth'))).toBe('D1');
    expect(vaccinationCardSlotDose(vaccinationCardSlot('hexa_penta:ref'))).toBe('REF');
    expect(vaccinationCardSlotDose(vaccinationCardSlot('yellow_fever:2'))).toBe('D2');
    expect(vaccinationCardSlotDose(vaccinationCardSlot('bcg:1'))).toBe('DU');
    expect(vaccinationCardSlotDose(vaccinationCardSlot('dtpa_ipv:1'))).toBe('REF');
    expect(vaccinationCardSlotDose(vaccinationCardSlot('influenza:4'))).toBe('DA');
    expect(vaccinationCardSlotDose(vaccinationCardSlot('covid:3'))).toBe('D3');
    // No cartão vazio, a dose sugerida do 1º espaço de cada linha cai nele (a 2ª dose sem a 1ª também vai para o seu).
    for (const group of VACCINE_CARD_GROUPS) {
      const [first] = VACCINATION_CARD_SLOTS[group];
      const placed = placeOnVaccinationCard(
        [app(group, vaccinationCardSlotDose(first!), '2026-01-10T12:00:00Z')],
        null,
      );
      const expected = first!.atBirth ? VACCINATION_CARD_SLOTS[group][1]!.key : first!.key;
      expect(Object.keys(placed.slots), group).toEqual([expected]);
    }
  });
});
