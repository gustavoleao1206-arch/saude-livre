import { describe, expect, it } from 'vitest';
import {
  StockTransferDispatchCreateSchema,
  StockTransferReceiveSchema,
  StockTransferResolveSchema,
} from './stock-transfers.js';

const id = (n: number) => `01a28c83-74f9-7d9d-9479-${String(n).padStart(12, '0')}`;
const messages = (result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((i) => [i.path.join('.'), i.message]);

describe('transferência com vacina, com insumo ou com os dois (0.71.0)', () => {
  const send = (over: object) =>
    StockTransferDispatchCreateSchema.safeParse({ fromUnitId: id(1), toUnitId: id(2), ...over });
  const vaccine = { lines: [{ lotId: id(3), doses: 5 }], temperature: 5 };
  const syringe = { consumableId: id(4), quantity: 100 };

  it('o pedido antigo, só com lotes, continua valendo', () => {
    expect(send(vaccine).data).toMatchObject({ consumables: [], temperature: 5 });
  });

  it('só insumos dispensa a temperatura; com vacina ela é obrigatória', () => {
    expect(send({ consumables: [syringe] }).data).toMatchObject({
      lines: [],
      temperature: null,
      consumables: [{ ...syringe, noteItemNumber: null }],
    });
    expect(messages(send({ lines: vaccine.lines, consumables: [syringe] }))).toEqual([
      ['temperature', 'Informe a temperatura da caixa'],
    ]);
  });

  it('recusa o envio vazio, o insumo repetido, o item da nota repetido e a quantidade quebrada', () => {
    expect(messages(send({}))).toEqual([['lines', 'Informe ao menos um lote ou um insumo']]);
    expect(messages(send({ consumables: [syringe, syringe] }))).toEqual([
      ['consumables', 'O mesmo insumo aparece duas vezes'],
    ]);
    const noted = (consumableId: string) => ({ consumableId, quantity: 1, noteItemNumber: 2 });
    expect(messages(send({ consumables: [noted(id(4)), noted(id(5))] }))).toEqual([
      ['consumables', 'O mesmo item da nota aparece em dois insumos'],
    ]);
    for (const quantity of [0, 1.5, -1]) expect(send({ consumables: [{ ...syringe, quantity }] }).success).toBe(false);
  });

  it('contar e resolver aceitam só insumos, e nunca nada', () => {
    const base = { version: 1 };
    expect(StockTransferReceiveSchema.parse({ ...base, consumables: [{ lineId: id(6), quantity: 0 }] })).toMatchObject({
      counts: [],
      temperature: null,
    });
    expect(messages(StockTransferReceiveSchema.safeParse(base))).toEqual([['counts', 'Informe a contagem']]);
    const resolve = { ...base, note: 'Caixa aberta' };
    expect(
      StockTransferResolveSchema.parse({ ...resolve, consumables: [{ lineId: id(6), resolution: 'found' }] }).lines,
    ).toEqual([]);
    expect(messages(StockTransferResolveSchema.safeParse(resolve))).toEqual([
      ['lines', 'Informe o que aconteceu em cada item'],
    ]);
  });
});
