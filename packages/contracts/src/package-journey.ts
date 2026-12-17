import { z } from 'zod';
import { IsoDateTimeSchema, UuidSchema } from './common.js';
import { SalePaymentStatusSchema } from './sales.js';
import { PatientPackageSchema } from './packages.js';

/** A busca pode conter nome de paciente ou responsável. Só pelo corpo, nunca no endereço. */
export const PACKAGE_JOURNEY_PAGE_SIZE = 20;
export const PACKAGE_JOURNEY_NEAR_DAYS = 30;
export const PackageJourneyRequestSchema = z
  .strictObject({
    unitId: UuidSchema,
    text: z.string().trim().max(90).optional(),
    filter: z.enum(['all', 'today', 'unscheduled', 'due', 'expired', 'completed']).optional(),
    offset: z.int().min(0).max(10_000_000).optional(),
    /** Leitura de uma única ficha do mesmo escopo, inclusive quando o beneficiário tem mais de 200 contratos. */
    saleItemId: UuidSchema.optional(),
  })
  .meta({ id: 'PackageJourneyRequest' });
export type PackageJourneyRequest = z.infer<typeof PackageJourneyRequestSchema>;

const count = z.int().nonnegative();
export const PackageJourneyRowSchema = z
  .object({
    saleItemId: UuidSchema,
    saleNumber: z.int().positive(),
    person: z.string(),
    packageName: z.string(),
    payment: SalePaymentStatusSchema,
    usableUntil: z.iso.date().nullable(),
    contracted: count,
    applied: count,
    scheduled: count,
    unscheduled: count,
    cancelled: count,
    expired: count,
    review: count,
    incomplete: z.boolean(),
    nextAt: IsoDateTimeSchema.nullable(),
    today: z.boolean(),
    due: z.boolean(),
  })
  .meta({ id: 'PackageJourneyRow' });
export type PackageJourneyRow = z.infer<typeof PackageJourneyRowSchema>;
export const PackageJourneyPageSchema = z
  .object({
    asOf: IsoDateTimeSchema,
    today: count,
    unscheduled: count,
    due: count,
    expired: count,
    total: count,
    rows: z.array(PackageJourneyRowSchema).max(PACKAGE_JOURNEY_PAGE_SIZE),
    /** A lista não entrega identificadores de paciente nem eventos clínicos. */
    detail: z
      .object({
        personId: UuidSchema,
        statement: PatientPackageSchema,
        reserved: z.array(UuidSchema),
        termVersion: z.int().positive().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'PackageJourneyPage' });
export type PackageJourneyPage = z.infer<typeof PackageJourneyPageSchema>;
