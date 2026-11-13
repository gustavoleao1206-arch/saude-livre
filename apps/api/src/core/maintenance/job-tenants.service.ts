import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Tenants ATIVOS para os jobs que percorrem a rede inteira (C-11, conferência diária do razão).
 * Usa a função `job_tenant_ids()` (SECURITY DEFINER, dona sl_owner), que devolve só os ids: o papel
 * da aplicação não vê outros tenants. O job roda o trabalho de cada um numa transação do próprio
 * tenant (`TenantDb.runAs`), com o RLS de sempre.
 */
@Injectable()
export class JobTenantsService {
  constructor(private readonly prisma: PrismaService) {}

  async activeTenantIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`SELECT t::text AS id FROM job_tenant_ids() AS t`;
    return rows.map((r) => r.id);
  }
}
