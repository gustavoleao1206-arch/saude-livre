import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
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
   * (M15a) A rede continua ativa, dentro da transação da rotina? A rede suspensa no meio da rodada não recebe trabalho
   * novo: nenhuma nota, registro na RNDS ou mensagem sai, e nenhuma rotina grava nela. O resultado de uma chamada
   * externa já feita continua sendo gravado. `FOR SHARE`: a suspensão (o UPDATE da linha da rede) espera esta
   * transação terminar, ou esta já enxerga a rede suspensa. O `sl_app` vê só a própria rede (RLS).
   */
  async stillActive(tx: TenantTransactionClient, tenantId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ ok: number }[]>`
      SELECT 1 AS ok FROM tenants WHERE id = ${tenantId}::uuid AND status = 'active' FOR SHARE`;
    return rows.length > 0;
  }
}
