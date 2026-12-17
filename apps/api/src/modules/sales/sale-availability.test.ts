import { describe, expect, it } from 'vitest';
import { SaleItemRequestSchema } from '@sl/contracts';
import { saleDay, saleLotSplit } from './sale-availability.js';
import { salesDeskEnabled } from './sales-desk-settings.js';

const unit = '11111111-1234-4000-8111-111111111111';
const other = '22222222-1234-4000-8111-222222222222';
const lot = {
  productId: 'produto',
  vaccineId: 'vacina',
  onHand: 11,
  reserved: 2,
  blocked: 4,
  sanitary: 3,
  expired: false,
  expiredVialDoses: 1,
  recalled: false,
  ownReserved: 1,
};

describe('Disponibilidade na venda', () => {
  it('fica desligada sem configuração e exige a unidade completa ou a ativação global', () => {
    expect(salesDeskEnabled('', unit)).toBe(false);
    expect(salesDeskEnabled(other, unit)).toBe(false);
    expect(salesDeskEnabled('*, ' + other, unit)).toBe(false);
    expect(salesDeskEnabled(other + ',  ' + unit + '  ', unit)).toBe(true);
    expect(salesDeskEnabled(' * ', unit)).toBe(true);
  });

  it('usa a virada do dia da unidade, inclusive quando em UTC já é outro ano', () => {
    const now = new Date('2027-01-01T02:59:59.999Z');
    expect(saleDay(unit, 'America/Maceio', now)).toMatchObject({
      today: '2026-12-31',
      from: new Date('2026-12-31T03:00:00.000Z'),
      next: new Date('2027-01-01T03:00:00.000Z'),
    });
  });

  it('separa a quarentena e a reserva própria sem novo desconto', () => {
    expect(saleLotSplit(lot)).toEqual({
      available: 4,
      expired: 1,
      reserved: 2,
      ownReserved: 1,
      blocked: 1,
      quarantine: 3,
      recalled: 0,
    });
    expect(saleLotSplit({ ...lot, expiredVialDoses: 9 })).toMatchObject({ available: 0, ownReserved: 0 });
  });

  it('um lote vencido ou recolhido não atende nem o paciente que tinha reserva', () => {
    expect(saleLotSplit({ ...lot, expired: true, recalled: true })).toMatchObject({
      expired: 11,
      available: 0,
      ownReserved: 0,
      recalled: 0,
    });
    expect(saleLotSplit({ ...lot, recalled: true })).toMatchObject({
      recalled: 10,
      expired: 1,
      available: 0,
      ownReserved: 0,
      blocked: 0,
      quarantine: 0,
    });
  });

  it('conserva o físico em todas as combinações de vencimento, bloqueio e reserva', () => {
    let cases = 0;
    for (const expired of [false, true]) {
      for (const recalled of [false, true]) {
        for (let reserved = 0; reserved <= lot.onHand; reserved += 1) {
          for (let blocked = 0; blocked <= lot.onHand - reserved; blocked += 1) {
            for (const expiredVialDoses of [0, 3, 11]) {
              const split = saleLotSplit({ ...lot, reserved, blocked, expired, recalled, expiredVialDoses });
              expect(
                split.available + split.reserved + split.blocked + split.quarantine + split.expired + split.recalled,
              ).toBe(lot.onHand);
              expect(Math.min(...Object.values(split))).toBeGreaterThanOrEqual(0);
              expect(split.ownReserved).toBeLessThanOrEqual(split.reserved);
              cases += 1;
            }
          }
        }
      }
    }
    expect(cases).toBe(936);
  });

  it('cada dose da agenda corresponde a um único item de vacina para a pessoa identificada', () => {
    const item = {
      itemId: unit,
      itemKind: 'vaccine',
      intent: 'scheduled',
      quantity: 1,
      sourceAppointmentItemId: unit,
      beneficiaryPersonId: other,
    };
    expect(SaleItemRequestSchema.safeParse(item).success).toBe(true);
    for (const change of [{ quantity: 2 }, { beneficiaryPersonId: null }, { itemKind: 'package', intent: null }]) {
      expect(SaleItemRequestSchema.safeParse({ ...item, ...change }).success).toBe(false);
    }
  });
});
