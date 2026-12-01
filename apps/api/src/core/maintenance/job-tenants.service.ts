import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { tenantStillActive } from '../tenancy/tenant-active.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';

/**
 * Tenants ATIVOS para os jobs que percorrem a rede inteira (C-11, conferência diária do razão).
 * Usa a função `job_tenant_ids()` (SECURITY DEFINER, dona sl_owner), que devolve só os ids: o papel
 * da aplicação não vê outros tenants. O job roda o trabalho de cada um numa transação do próprio
 * tenant (`TenantDb.runAs`), com o RLS de sempre.
 */
@Injectable()
export class JobTenantsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * As redes ativas AGORA, no começo da rodada. A lista envelhece durante a rodada (uma rodada com chamadas externas
   * dura minutos): antes de começar o trabalho de uma rede, a rotina confere com `stillActive`.
   */
  async activeTenantIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`SELECT t::text AS id FROM job_tenant_ids() AS t`;
    return rows.map((r) => r.id);
  }

  /**
   * A rede continua ativa? Leitura simples, sem transação nem trava (uma ida ao banco), para quem confere muitas vezes
   * fora das transações de gravação, como a importação de planilhas a cada linha.
   */
  async isActive(tenantId: string): Promise<boolean> {
    const [row] = await this.prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM job_tenant_ids() AS t WHERE t = ${tenantId}::uuid) AS ok`;
    return row?.ok === true;
  }

  /** A rede continua ativa, dentro da transação da rotina (`tenantStillActive`, com `FOR SHARE`)? */
  stillActive(tx: TenantTransactionClient, tenantId: string): Promise<boolean> {
    return tenantStillActive(tx, tenantId);
  }
}
