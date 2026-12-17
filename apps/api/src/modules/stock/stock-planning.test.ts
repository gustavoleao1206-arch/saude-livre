import { addDays } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { planOf, transferPlan, type PlanLot, type UnitVaccineRaw } from './stock-planning.js';

const today = '2026-12-16';
const lot = (lotId: string, free: number, days = 400, reserved = 0, scheduledReserved = 0): PlanLot => ({
  lotId,
  lotNumber: lotId,
  productId: 'p1',
  tradeName: 'Produto de teste',
  manufacturer: 'Fabricante de teste',
  expiresOn: addDays(today, days),
  daysToExpiry: days,
  free,
  usableRaw: free + reserved,
  scheduledReserved,
});
function plan(unitId: string, fields: Partial<UnitVaccineRaw>) {
  return planOf(
    {
      unitId,
      vaccineId: 'v1',
      vaccineName: 'Vacina de teste',
      historyDays: 0,
      d30: 0,
      d60: 0,
      d90: 0,
      d365: 0,
      lastYearSamePeriod: null,
      scheduled: 0,
      pending: 0,
      minimum: 0,
      ideal: null,
      maximum: null,
      incoming: 0,
      onOrder: 0,
      expired: 0,
      blocked: 0,
      lots: [],
      ...fields,
    },
    today,
    30,
  );
}
const entities = new Map([
  ['A', 'empresa'],
  ['B', 'empresa'],
  ['C', 'empresa'],
]);

describe('Previsão G · cobertura e necessidade residual', () => {
  it('não projeta cobertura nem data de ruptura sem histórico ou agenda em unidade nova', () => {
    const p = plan('B', {});
    expect(p).toMatchObject({ history: 'none', coverageDays: null, ruptureOn: null, lastYearSamePeriod: null });
  });
  it('separa saldo bloqueado e vencido da cobertura da unidade', () => {
    const p = plan('B', { blocked: 12, expired: 3, historyDays: 90, d90: 90, minimum: 2 });
    expect(p).toMatchObject({ available: 0, usable: 0, free: 0, shortage: 32, coverageDays: 0, ruptureOn: today });
  });
  it('uma dose de pacote agendada e reservada cobre uma obrigação mesmo com validade curta', () => {
    const p = plan('B', { scheduled: 1, pending: 0, lots: [lot('reservado', 0, 3, 1, 1)] });
    expect(p).toMatchObject({ committed: 1, demand: 1, usable: 1, scheduledReserved: 1, shortage: 0, surplus: 0 });
  });
  it('protege reservas de fora do período e abate uma só vez pedidos e trânsito', () => {
    const p = plan('B', { scheduled: 5, pending: 4, lots: [lot('misto', 3, 80, 4, 1)], incoming: 1, onOrder: 2 });
    expect(p).toMatchObject({ demand: 9, free: 3, reserved: 4, scheduledReserved: 1, usable: 4, shortage: 2 });
  });
  it.each([
    { physical: 22, transfer: 10, residual: 0 },
    { physical: 15, transfer: 5, residual: 5 },
  ])('preserva mínimo e demanda da origem com $physical doses', ({ physical, transfer, residual }) => {
    const source = plan('A', { lots: [lot('válido', physical)], minimum: 7, scheduled: 3 });
    const target = plan('B', { minimum: 10 });
    const { items } = transferPlan([source, target], entities, false);
    expect(items).toHaveLength(1);
    expect(items[0]!.doses).toBe(transfer);
    expect(target.shortage - items[0]!.doses).toBe(residual);
    expect(source.free - items[0]!.doses).toBeGreaterThanOrEqual(source.minimum + source.demand);
  });
  it('não substitui lote sem prazo de transporte por lote que precisa ficar na origem', () => {
    const source = plan('A', { lots: [lot('curto', 12, 1), lot('longo', 12)], minimum: 12 });
    const target = plan('B', { minimum: 20 });
    expect(transferPlan([source, target], entities, false).items).toEqual([]);
  });
  it('impede que um lote em risco reduza o físico da origem abaixo do mínimo', () => {
    const source = plan('A', { lots: [lot('curto', 10, 10)], minimum: 9 });
    const target = plan('B', { d90: 90, historyDays: 90 });
    const { items } = transferPlan([source, target], entities, false);
    expect(items[0]).toMatchObject({ doses: 1, lots: [{ lotId: 'curto', doses: 1, atRiskAtOrigin: 1 }] });
  });
  it('não duplica a mesma sobra entre dois destinos nem inclui reservas ou empresas não habilitadas', () => {
    const source = plan('A', { lots: [lot('válido', 15, 90, 5)], minimum: 5 });
    const targets = [plan('B', { minimum: 6 }), plan('C', { minimum: 6 }), plan('D', { minimum: 20 })];
    const scope = new Map(entities).set('D', 'outra empresa');
    const { items, skippedCrossEntity } = transferPlan([source, ...targets], scope, false);
    expect(skippedCrossEntity).toBe(1);
    expect(items.map((i) => [i.to.unitId, i.doses])).toEqual([
      ['B', 6],
      ['C', 4],
    ]);
  });
});
