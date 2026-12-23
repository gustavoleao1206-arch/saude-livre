import { describe, expect, it } from 'vitest';
import { isoWeekOf } from './notifications.service.js';

describe('semana ISO do aviso de compra (M14c)', () => {
  it('a semana e a segunda-feira, inclusive na virada do ano', () => {
    expect(isoWeekOf('2026-11-29')).toEqual({ id: '2026w48', monday: '2026-11-23' });
    expect(isoWeekOf('2026-11-30')).toEqual({ id: '2026w49', monday: '2026-11-30' });
    expect(isoWeekOf('2026-01-01')).toEqual({ id: '2026w01', monday: '2025-12-29' });
    expect(isoWeekOf('2021-01-03')).toEqual({ id: '2020w53', monday: '2020-12-28' });
  });
});
