import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';
import { fakePng } from './images.js';

/** Linhas do M15d (ADR-0029) acrescentadas à rede de teste, para a matriz de RLS. */
export interface BrandFixture {
  /** Endereço da rede (cadastrado pela plataforma). */
  hostname: string;
}

/** Como no uso real: a marca pela API (sl_app); o endereço pelo comando da plataforma (sl_owner). */
export async function addBrandRows(app: PrismaClient, owner: PrismaClient, f: TenantFixture): Promise<BrandFixture> {
  const tenantId = f.tenantId;
  const hostname = `rede-${randomBytes(4).toString('hex')}.exemplo.test`;
  await runInTenantTransaction(app, { tenantId, userId: f.userId }, (tx) =>
    tx.tenantBrand.create({ data: { tenantId, displayName: 'Marca de Teste', updatedBy: f.userId } }),
  );
  await runInTenantTransaction(owner, { tenantId }, (tx) => tx.tenantDomain.create({ data: { tenantId, hostname } }));
  return { hostname };
}

/**
 * (Suíte de isolamento) A marca pelo caminho real: o endereço pelo comando da plataforma; o nome de exibição e o
 * logotipo pelo administrador, na API.
 */
export async function semearMarca(
  owner: PrismaClient,
  admin: {
    patch(path: string, body?: object): Promise<{ status: number; body: unknown }>;
    put(
      path: string,
      body?: object,
      options?: { headers?: Record<string, string> },
    ): Promise<{ status: number; body: unknown }>;
  },
  tenantId: string,
  rotulo: string,
): Promise<{ dominio: string; nome: string; logoSha256: string }> {
  const dominio = `rede-${rotulo}-${randomBytes(3).toString('hex')}.exemplo.test`;
  await runInTenantTransaction(owner, { tenantId }, (tx) =>
    tx.tenantDomain.create({ data: { tenantId, hostname: dominio } }),
  );
  const nome = `Marca Fictícia ${rotulo.toUpperCase()}`;
  const named = await admin.patch('/settings/brand', { displayName: nome });
  if (named.status !== 200) throw new Error(`nome da marca: ${named.status} ${JSON.stringify(named.body)}`);
  const logo = await admin.put('/settings/brand/logo', fakePng(64 + (rotulo.charCodeAt(0) % 16), 32), {
    headers: { 'Content-Type': 'image/png' },
  });
  if (logo.status !== 200) throw new Error(`logotipo: ${logo.status} ${JSON.stringify(logo.body)}`);
  return { dominio, nome, logoSha256: (logo.body as { logo: { sha256: string } }).logo.sha256 };
}
