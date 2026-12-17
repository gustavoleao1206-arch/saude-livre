import { z } from 'zod';
import { UuidSchema, IsoDateTimeSchema } from './common.js';
import { IsoDateSchema } from './patients.js';
import { MoneyValueSchema } from './money.js';
import { SaleStatusSchema, SalePaymentStatusSchema, SaleBillingSchema } from './sales.js';
import { AppointmentStatusSchema } from './appointments.js';

const quick = z.enum(['all', 'today', 'open', 'late', 'room', 'issues']);
export const SalesDeskRequestSchema = z
  .strictObject({
    unitId: UuidSchema,
    text: z.string().trim().max(90).optional(),
    quick: quick.optional(),
    from: IsoDateSchema.optional(),
    to: IsoDateSchema.optional(),
    status: SaleStatusSchema.optional(),
    payment: SalePaymentStatusSchema.optional(),
    operatorId: UuidSchema.optional(),
    personId: UuidSchema.optional(),
    companyId: UuidSchema.optional(),
    saleId: UuidSchema.optional(),
    offset: z.int().min(0).max(10000000).optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    path: ['to'],
    message: 'O fim deve ser igual ou posterior ao início',
  })
  .meta({ id: 'SalesDeskRequest' });
export type SalesDeskRequest = z.infer<typeof SalesDeskRequestSchema>;

const timestamp = IsoDateTimeSchema.nullable();
const integration = z.object({
  id: UuidSchema.nullable(),
  state: z.string(),
  attempts: z.int(),
  updated: timestamp,
  lastAttempt: timestamp.optional(),
  next: timestamp,
  deadline: timestamp,
  attention: z.boolean(),
  kind: z.string().nullable(),
});
const count = z.int().nonnegative();
export const SalesDeskRowSchema = z
  .object({
    id: UuidSchema,
    at: IsoDateTimeSchema,
    name: z.string(),
    items: z.string(),
    number: z.int().nullable(),
    appointment: AppointmentStatusSchema.nullable(),
    status: SaleStatusSchema.nullable(),
    payment: SalePaymentStatusSchema.nullable(),
    billing: SaleBillingSchema.nullable(),
    total: MoneyValueSchema.nullable(),
    balance: MoneyValueSchema.nullable(),
    doses: count,
    applied: count,
    waiting: count,
    planned: count,
    fiscal: integration.nullable(),
    rnds: integration.nullable(),
  })
  .meta({ id: 'SalesDeskRow' });
export type SalesDeskRow = z.infer<typeof SalesDeskRowSchema>;
export const SalesDeskPageSchema = z
  .object({
    today: count,
    open: count,
    room: count,
    issues: count,
    total: count,
    asOf: IsoDateTimeSchema,
    rows: z.array(SalesDeskRowSchema).max(25),
    events: z
      .array(
        z.object({ at: IsoDateTimeSchema, who: z.string(), label: z.string(), appointmentId: UuidSchema.nullable() }),
      )
      .optional(),
  })
  .meta({ id: 'SalesDeskPage' });
export type SalesDeskPage = z.infer<typeof SalesDeskPageSchema>;
