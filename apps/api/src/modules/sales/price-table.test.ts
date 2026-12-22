import { describe, expect, it } from 'vitest';
import { nextPriceChanges, pickCurrentPrices } from './sales-config.service.js';

/** (ADR-0062) A troca agendada sai da mesma escolha do preço vigente, feita no instante em que o agendado começa. */
const UNIT = '0193a4c2-3333-7000-8000-000000000001';
const VACCINE = '0193a4c2-3333-7000-8000-000000000010';
const OTHER = '0193a4c2-3333-7000-8000-000000000011';
const NOW = new Date('2026-12-21T12:00:00.000Z');
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
let seq = 0;
/** A escolha só lê o valor com duas casas: o teste não precisa do cliente do banco (ADR-0004). */
const decimal = (value: string) => ({ toFixed: (digits: number) => Number(value).toFixed(digits) });
const row = (price: string, days: number, unitId: string | null = null, vaccineId = VACCINE) => ({
  id: String(++seq).padStart(4, '0'),
  itemKind: 'vaccine',
  vaccineId,
  serviceId: null,
  packageId: null,
  unitId,
  price: decimal(price),
  validFrom: at(days),
});
/** Em `PRICE_ORDER`: vigência mais nova primeiro e, no empate, a linha mais nova. */
const ordered = (rows: ReturnType<typeof row>[]) =>
  [...rows].sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime() || b.id.localeCompare(a.id));
const key = `vaccine:${VACCINE}`;
/** Como a API chama: o vigente de hoje pela regra da venda e só as linhas que começam depois de agora. */
const next = (rows: ReturnType<typeof row>[]) =>
  nextPriceChanges(
    pickCurrentPrices(rows.filter((r) => r.validFrom <= NOW)),
    rows.filter((r) => r.validFrom > NOW),
    UNIT,
  );

describe('nextPriceChanges', () => {
  it('sem agendamento, nada muda', () => {
    expect(next(ordered([row('100.00', -10)])).size).toBe(0);
  });

  it('um preço futuro da unidade é a próxima troca; o vigente continua o mesmo', () => {
    const rows = ordered([row('100.00', -10), row('120.00', 5, UNIT)]);
    expect(pickCurrentPrices(rows.filter((r) => r.validFrom <= NOW)).get(key)?.price).toBe('100.00');
    expect(next(rows).get(key)).toMatchObject({ price: '120.00', source: 'unit', validFrom: at(5) });
  });

  it('um preço da rede agendado não troca nada numa unidade com preço próprio', () => {
    const rows = ordered([row('100.00', -10), row('110.00', -5, UNIT), row('130.00', 3)]);
    expect(next(rows).has(key)).toBe(false);
  });

  it('vale a troca mais próxima, não a última', () => {
    const rows = ordered([row('100.00', -10), row('155.00', 20), row('120.00', 5)]);
    expect(next(rows).get(key)).toMatchObject({ price: '120.00', validFrom: at(5) });
  });

  it('item só com preço agendado aparece com a troca, sem preço vigente', () => {
    const rows = ordered([row('80.00', 2, null, OTHER)]);
    expect(pickCurrentPrices(rows.filter((r) => r.validFrom <= NOW)).has(`vaccine:${OTHER}`)).toBe(false);
    expect(next(rows).get(`vaccine:${OTHER}`)).toMatchObject({ price: '80.00', source: 'network' });
  });

  it('um agendado igual ao de hoje não esconde a troca de verdade que vem depois', () => {
    const rows = ordered([row('100.00', -10), row('100.00', 10), row('120.00', 40)]);
    expect(next(rows).get(key)).toMatchObject({ price: '120.00', source: 'network', validFrom: at(40) });
  });

  it('o preço da rede volta a valer quando a unidade não tem preço próprio, e a origem conta como troca', () => {
    const rows = ordered([row('100.00', -10), row('100.00', 7, UNIT)]);
    expect(next(rows).get(key)).toMatchObject({ price: '100.00', source: 'unit', validFrom: at(7) });
  });

  it('o preço que começa exatamente agora já é o vigente, não um agendado', () => {
    const rows = ordered([row('100.00', -10), row('105.00', 0)]);
    expect(pickCurrentPrices(rows.filter((r) => r.validFrom <= NOW)).get(key)?.price).toBe('105.00');
    expect(next(rows).has(key)).toBe(false);
  });
});
