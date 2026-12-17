import { z } from 'zod';
import { IsoDateTimeSchema, UuidSchema } from './common.js';
import { MoneyValueSchema } from './money.js';
import { PercentValueSchema } from './finance.js';

/** Uma leitura por unidade. Não contém identidades, cláusulas ou dados de pacientes. */
export const PackageOfferBookSchema = z
  .object({
    unitId: UuidSchema,
    intercompany: z.boolean().optional(),
    asOf: IsoDateTimeSchema,
    termId: UuidSchema.nullable(),
    discountLimitPercent: PercentValueSchema,
    vaccines: z.array(
      z.object({
        id: UuidSchema,
        name: z.string(),
        price: MoneyValueSchema.nullable(),
        available: z.number().int().min(0),
        cost: z
          .string()
          .regex(/^\d+\.\d{4}$/)
          .nullable(),
        costAt: IsoDateTimeSchema.nullable(),
      }),
    ),
    packages: z.array(
      z.object({
        id: UuidSchema,
        price: MoneyValueSchema.nullable(),
        validFrom: IsoDateTimeSchema.nullable(),
        source: z.enum(['network', 'unit']).nullable(),
      }),
    ),
  })
  .meta({ id: 'PackageOfferBook' });
export type PackageOfferBook = z.infer<typeof PackageOfferBookSchema>;
