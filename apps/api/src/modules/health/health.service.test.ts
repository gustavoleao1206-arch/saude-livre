import { HealthResponseSchema } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../../core/prisma/prisma.service.js';
import { HealthService } from './health.service.js';

const fakePrisma = (impl: () => Promise<unknown>) => ({ $queryRaw: impl }) as unknown as PrismaService;

describe('HealthService', () => {
  it('retorna ok quando o banco responde', async () => {
    const result = await new HealthService(fakePrisma(() => Promise.resolve([{ '?column?': 1 }]))).check();
    expect(HealthResponseSchema.parse(result).status).toBe('ok');
    expect(result.checks.database).toBe('up');
  });

  it('retorna degraded quando o banco falha', async () => {
    const result = await new HealthService(fakePrisma(() => Promise.reject(new Error('ECONNREFUSED')))).check();
    expect(result.status).toBe('degraded');
    expect(result.checks.database).toBe('down');
  });
});
