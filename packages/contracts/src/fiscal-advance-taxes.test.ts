import { describe, expect, it } from 'vitest';
import { advanceTaxDebit, type AdvanceTaxDay, advanceTaxMovements, isFiscalTestYear } from './fiscal-advance-taxes.js';

/** CBS de 8% e IBS de 2%, meio para cima; a partir de julho, CBS de 4%. Antes de janeiro de 2027, sem regra. */
const taxOf = (cents: bigint, on: string) =>
  on < '2027-01-01'
    ? null
    : {
        cbsCents: (cents * (on >= '2027-07-01' ? 4n : 8n) * 2n + 100n) / 200n,
        ibsCents: (cents * 2n * 2n + 100n) / 200n,
      };
const day = (on: string, netReceivedCents: bigint, ...revenue: (bigint | [string, bigint])[]): AdvanceTaxDay => ({
  on,
  netReceivedCents,
  revenue: revenue.map((r) => (Array.isArray(r) ? { taxOn: r[0], cents: r[1] } : { taxOn: on, cents: r })),
});
const run = (...days: AdvanceTaxDay[]) => advanceTaxMovements(days, taxOf);

describe('CBS e IBS do pagamento antecipado (ADR-0055 §3)', () => {
  it('pagou antes: antecipa; aplicou: o imposto da dose, com a antecipação abatida', () => {
    const { movements, position } = run(day('2027-01-10', 30_000n), day('2027-02-05', 0n, 10_000n));
    expect(movements[0]).toMatchObject({ advancedCents: 30_000n, advanced: { cbsCents: 2400n, ibsCents: 600n } });
    expect(movements[1]).toMatchObject({
      suppliedCents: 10_000n,
      supplied: { cbsCents: 800n, ibsCents: 200n },
      offsetCents: 10_000n,
      offset: { cbsCents: 800n, ibsCents: 200n },
      overpaid: { cbsCents: 0n, ibsCents: 0n },
    });
    expect(movements.map(advanceTaxDebit)).toEqual([
      { cbsCents: 2400n, ibsCents: 600n },
      { cbsCents: 0n, ibsCents: 0n },
    ]);
    expect(position).toEqual({ advanceCents: 20_000n, cbsCents: 1600n, ibsCents: 400n });
  });

  it('pagou e aplicou no mesmo dia: nada a antecipar, mesmo com outro adiantamento em aberto', () => {
    const { movements, position } = run(day('2027-01-10', 10_000n), day('2027-01-20', 5_000n, 5_000n));
    expect(movements[1]).toMatchObject({ advancedCents: 0n, offsetCents: 0n, supplied: { cbsCents: 400n } });
    expect(position.advanceCents).toBe(10_000n);
  });

  it('aplicou antes de pagar: o imposto nasce na dose, e o pagamento depois não antecipa', () => {
    const { movements, position } = run(day('2027-01-10', 0n, 10_000n), day('2027-02-10', 10_000n));
    expect(movements.map(advanceTaxDebit)).toEqual([
      { cbsCents: 800n, ibsCents: 200n },
      { cbsCents: 0n, ibsCents: 0n },
    ]);
    expect(position).toEqual({ advanceCents: 0n, cbsCents: 0n, ibsCents: 0n });
  });

  it('a alíquota caiu entre o pagamento e a dose: a diferença aparece como antecipado a maior, fora do débito', () => {
    const { movements } = run(day('2027-06-30', 10_000n), day('2027-07-01', 0n, 10_000n));
    expect(movements[1]).toMatchObject({
      supplied: { cbsCents: 400n, ibsCents: 200n },
      offset: { cbsCents: 400n, ibsCents: 200n },
      overpaid: { cbsCents: 400n, ibsCents: 0n },
    });
    expect(advanceTaxDebit(movements[1]!)).toEqual({ cbsCents: 0n, ibsCents: 0n });
  });

  it('a alíquota subiu: a diferença entra no débito do dia da dose', () => {
    const rising = (cents: bigint, on: string) => ({
      cbsCents: cents / (on < '2027-07-01' ? 100n : 10n),
      ibsCents: 0n,
    });
    const { movements } = advanceTaxMovements([day('2027-06-30', 10_000n), day('2027-07-01', 0n, 10_000n)], rising);
    expect(advanceTaxDebit(movements[1]!)).toEqual({ cbsCents: 900n, ibsCents: 0n });
  });

  it('devolvido antes da dose: cancela a antecipação na proporção', () => {
    const { movements, position } = run(day('2027-01-10', 30_000n), day('2027-02-05', -10_000n));
    expect(movements[1]).toMatchObject({ cancelledCents: 10_000n, cancelled: { cbsCents: 800n, ibsCents: 200n } });
    expect(advanceTaxDebit(movements[1]!)).toEqual({ cbsCents: -800n, ibsCents: -200n });
    expect(position).toEqual({ advanceCents: 20_000n, cbsCents: 1600n, ibsCents: 400n });
  });

  it('dose estornada: desfaz o imposto pela alíquota do dia dela, e o valor volta a ser antecipação', () => {
    const { movements, position } = run(
      day('2027-01-10', 10_000n),
      day('2027-02-05', 0n, 10_000n),
      day('2027-07-10', 0n, ['2027-02-05', -10_000n]),
    );
    expect(movements[2]).toMatchObject({
      supplied: { cbsCents: -800n, ibsCents: -200n },
      advanced: { cbsCents: 400n, ibsCents: 200n },
    });
    expect(position).toEqual({ advanceCents: 10_000n, cbsCents: 400n, ibsCents: 200n });
  });

  it('sem regra no dia: fora da conta e à vista, sem alíquota inventada', () => {
    const { movements, position } = run(day('2026-12-30', 10_000n), day('2027-01-10', 0n, 10_000n));
    expect(movements[0]).toMatchObject({ withoutRuleCents: 10_000n, advanced: { cbsCents: 0n, ibsCents: 0n } });
    // A dose paga o imposto inteiro no dia dela.
    expect(advanceTaxDebit(movements[1]!)).toEqual({ cbsCents: 800n, ibsCents: 200n });
    expect(position).toEqual({ advanceCents: 0n, cbsCents: 0n, ibsCents: 0n });
  });

  it('muitas doses pequenas: a soma do abatido é exatamente o antecipado, e o centavo do arredondamento não vira "a maior"', () => {
    const doses = Array.from({ length: 7 }, (_, i) => day(`2027-02-0${i + 1}`, 0n, i === 6 ? 4765n : 4761n));
    const { movements, position } = run(day('2027-01-10', 33_331n), ...doses);
    const sum = (pick: (m: (typeof movements)[number]) => bigint) => movements.reduce((s, m) => s + pick(m), 0n);
    expect(sum((m) => m.offset.cbsCents)).toBe(movements[0]!.advanced.cbsCents);
    expect(sum((m) => m.offset.ibsCents)).toBe(movements[0]!.advanced.ibsCents);
    expect(sum((m) => m.overpaid.cbsCents + m.overpaid.ibsCents)).toBe(0n);
    expect(position).toEqual({ advanceCents: 0n, cbsCents: 0n, ibsCents: 0n });
  });

  it('2026 é o ano de teste', () => {
    expect([isFiscalTestYear('2026-12'), isFiscalTestYear('2027-01')]).toEqual([true, false]);
  });
});
