import { describe, expect, it } from 'vitest';
import { evaluateLimits, hourWindowOf } from './usage.service.js';

const HOUR = 3_600_000;
const at = (iso: string) => new Date(iso);
const windowRow = (iso: string, count: number) => ({ window_start: at(iso), count });

describe('limites de uso por janela (M02 2.4.9)', () => {
  const now = at('2026-11-12T15:20:00Z');

  it('janela de 1 hora em UTC', () => {
    expect(hourWindowOf(now).toISOString()).toBe('2026-11-12T15:00:00.000Z');
  });

  it('por hora: conta só a janela atual e libera na virada da hora', () => {
    const windows = [windowRow('2026-11-12T14:00:00Z', 300), windowRow('2026-11-12T15:00:00Z', 299)];
    expect(evaluateLimits(windows, [{ windowHours: 1, max: 300 }], now, 1)).toEqual({ allowed: true });
    const full = [windowRow('2026-11-12T15:00:00Z', 300)];
    expect(evaluateLimits(full, [{ windowHours: 1, max: 300 }], now, 1)).toEqual({
      allowed: false,
      retryAfterSeconds: 40 * 60,
      limit: { windowHours: 1, max: 300 },
    });
  });

  it('por dia: soma as 24 janelas mais recentes e libera quando as mais antigas saem', () => {
    const windows = [
      windowRow('2026-11-11T15:00:00Z', 50), // fora: 24 h antes da janela atual
      windowRow('2026-11-11T16:00:00Z', 60), // sai às 16:00 de hoje
      windowRow('2026-11-12T10:00:00Z', 40),
    ];
    const limits = [{ windowHours: 24, max: 100 }] as const;
    // 60 + 40 = 100 já usados: a próxima ação só cabe quando a janela de ontem 16:00 sair.
    const check = evaluateLimits(windows, limits, now, 1);
    expect(check).toEqual({ allowed: false, retryAfterSeconds: 40 * 60, limit: limits[0] });
    expect(evaluateLimits(windows, limits, now, 0)).toEqual({ allowed: true });
  });

  it('vários limites: vale o primeiro que estourar', () => {
    const windows = [windowRow('2026-11-12T15:00:00Z', 30)];
    const check = evaluateLimits(
      windows,
      [
        { windowHours: 1, max: 30 },
        { windowHours: 24, max: 100 },
      ],
      now,
      1,
    );
    expect(check.allowed).toBe(false);
    expect(!check.allowed && check.limit.windowHours).toBe(1);
  });

  it('nunca pede menos de 1 segundo de espera', () => {
    const almost = new Date(hourWindowOf(now).getTime() + HOUR - 100);
    const check = evaluateLimits([windowRow('2026-11-12T15:00:00Z', 5)], [{ windowHours: 1, max: 5 }], almost, 1);
    expect(!check.allowed && check.retryAfterSeconds).toBe(1);
  });
});
