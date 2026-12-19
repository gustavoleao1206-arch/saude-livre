import { z } from 'zod';
import { cleanMultilineText, IsoDateTimeSchema, listOf, UuidSchema } from './common.js';
import { MoneyValueSchema, UnitPriceSchema, UnitPriceValueSchema } from './money.js';
import { StockLotRefSchema } from './stock.js';

/*
 * (0.67.0, ADR-0053) O custo médio do estoque: média ponderada móvel por apresentação e CNPJ. Cada entrada recalcula a
 * média; cada saída grava o custo do momento na própria movimentação, e ele não muda mais. A dose sem custo conhecido
 * fica fora da média até alguém informar o custo dela.
 */

const Doses = z.number().int().nonnegative();

export const StockCostUnitSchema = z.object({
  unitId: UuidSchema,
  unitName: z.string(),
  /** Doses com custo (valem a média do CNPJ). */
  costedDoses: Doses,
  /** Doses sem custo conhecido. */
  uncostedDoses: Doses,
});
export type StockCostUnit = z.infer<typeof StockCostUnitSchema>;

/** A posição de custo de uma apresentação num CNPJ, com as unidades que a pessoa consulta. */
export const StockCostPositionSchema = z
  .object({
    legalEntity: z.object({ id: UuidSchema, name: z.string(), cnpj: z.string() }),
    product: z.object({
      id: UuidSchema,
      tradeName: z.string(),
      manufacturer: z.string(),
      vaccineId: UuidSchema,
      vaccineName: z.string(),
    }),
    /** A média do CNPJ por dose; nula quando nenhuma dose do CNPJ tem custo. */
    averageCost: UnitPriceValueSchema.nullable(),
    /** Doses com custo nas unidades da consulta, e o valor delas pela média. */
    costedDoses: Doses,
    value: MoneyValueSchema,
    uncostedDoses: Doses,
    units: z.array(StockCostUnitSchema),
    /** O último lançamento de custo desta apresentação no CNPJ. */
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'StockCostPosition' });
export type StockCostPosition = z.infer<typeof StockCostPositionSchema>;

/** Um lote com doses sem custo numa unidade: o que falta informar. */
export const StockUncostedLotSchema = z
  .object({
    unitId: UuidSchema,
    unitName: z.string(),
    lot: StockLotRefSchema,
    doses: z.number().int().min(1),
    /** A pessoa pode informar o custo nesta unidade (`stock.adjust`). */
    canInform: z.boolean(),
  })
  .meta({ id: 'StockUncostedLot' });
export type StockUncostedLot = z.infer<typeof StockUncostedLotSchema>;

/** `GET /stock/costs` (`stock.costs.read`): nas unidades em que a pessoa vê custos, ou só na pedida. */
export const StockCostListQuerySchema = z.object({ unitId: UuidSchema.optional() });
export type StockCostListQuery = z.output<typeof StockCostListQuerySchema>;

export const StockCostListSchema = listOf(StockCostPositionSchema)
  .extend({
    /** Os lotes com doses sem custo, por unidade. */
    uncostedLots: z.array(StockUncostedLotSchema),
    totals: z.object({ costedDoses: Doses, value: MoneyValueSchema, uncostedDoses: Doses }),
  })
  .meta({ id: 'StockCostList' });
export type StockCostList = z.infer<typeof StockCostListSchema>;

/**
 * `POST /stock/costs/inform` (`stock.adjust` e `stock.costs.read` na unidade, com `Idempotency-Key`): o custo por dose das
 * doses sem custo de um lote. `doses` é o número que a pessoa viu: se mudou, 409 `stock.cost_changed`. As doses passam a
 * compor a média; as saídas já feitas sem custo continuam sem custo gravado.
 */
export const StockCostInformRequestSchema = z
  .object({
    unitId: UuidSchema,
    lotId: UuidSchema,
    doses: z.number({ error: 'Informe as doses' }).int().min(1),
    unitCost: UnitPriceSchema,
    reason: cleanMultilineText(3, 500),
  })
  .meta({ id: 'StockCostInformRequest' });
export type StockCostInformRequest = z.input<typeof StockCostInformRequestSchema>;
export type StockCostInformInput = z.output<typeof StockCostInformRequestSchema>;
