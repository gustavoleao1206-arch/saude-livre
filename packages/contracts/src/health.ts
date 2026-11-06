import { z } from 'zod';

export const HealthResponseSchema = z
  .object({
    status: z.enum(['ok', 'degraded']),
    service: z.literal('sl-api'),
    version: z.string(),
    time: z.iso.datetime(),
    checks: z.object({
      database: z.enum(['up', 'down']),
    }),
  })
  .meta({ id: 'HealthResponse', description: 'Estado de saúde da API' });
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
