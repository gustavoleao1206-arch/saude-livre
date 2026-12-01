import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { exportTenant } from '../../src/scripts/platform/tenant-export/run-export.js';
import type { TenantFixture } from './fixtures.js';

/** Linhas do M15 (ADR-0027) acrescentadas à rede de teste, para a matriz de RLS. */
export interface TenantExportFixture {
  /** Exportação já vencida (a rede pode pedir outra), com um pedaço do arquivo. */
  exportId: string;
}

/**
 * Como no uso real: o pedido entra pela API (sl_app); o pedaço do arquivo, pelo comando da plataforma (sl_owner, o
 * único que grava o arquivo). O pedido fica vencido, para o controle da matriz poder pedir outro na mesma rede.
 */
export async function addTenantExportRows(
  app: PrismaClient,
  owner: PrismaClient,
  f: TenantFixture,
): Promise<TenantExportFixture> {
  const tenantId = f.tenantId;
  const exportId = await runInTenantTransaction(app, { tenantId, userId: f.userId }, async (tx) => {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO tenant_exports (tenant_id, requested_by, expires_at)
      VALUES (${tenantId}::uuid, ${f.userId}::uuid, now() + interval '30 days') RETURNING id`;
    return row!.id;
  });
  await runInTenantTransaction(owner, { tenantId }, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO tenant_export_chunks (tenant_id, export_id, seq, data)
      VALUES (${tenantId}::uuid, ${exportId}::uuid, 0, ${new Uint8Array([1, 2, 3])})`;
    await tx.$executeRaw`UPDATE tenant_exports SET status = 'expired', expired_at = now() WHERE id = ${exportId}::uuid`;
  });
  return { exportId };
}

/**
 * (Suíte de isolamento) Uma exportação pronta na rede, pelo caminho real: o administrador pede pela API e a plataforma
 * gera pelo comando. Devolve o id, para o outro lado tentar baixar, cancelar e confirmar.
 */
export async function semearExportacao(
  owner: PrismaClient,
  admin: { post(path: string, body?: object): Promise<{ status: number; body: unknown }> },
  tenantId: string,
  dataEncryptionKey: string,
): Promise<string> {
  const res = await admin.post('/tenant-exports', { confirm: true });
  if (res.status !== 201) throw new Error(`pedido da exportação: ${res.status} ${JSON.stringify(res.body)}`);
  const exportId = (res.body as { id: string }).id;
  const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${tenantId}::uuid`;
  await exportTenant(
    owner,
    { slug: row!.slug, requestId: exportId, operator: 'Operador Fictício da Plataforma' },
    { DATA_ENCRYPTION_KEY: dataEncryptionKey },
  );
  return exportId;
}
