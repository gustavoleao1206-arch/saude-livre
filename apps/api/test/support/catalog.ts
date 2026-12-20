import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TestBrowser } from './auth-app.js';
import type { TenantFixture } from './fixtures.js';
import { chave } from './patients.js';
import { postStock } from './stock.js';

export interface CatalogFixture {
  /** Ficha clínica da vacina, em rascunho. */
  sheetId: string;
}

/** (ADR-0060) Um nome alternativo, a foto, a bula e a ficha clínica (rascunho) do catálogo da rede de teste. */
export async function addCatalogRows(
  client: PrismaClient,
  f: Pick<TenantFixture, 'tenantId' | 'userId' | 'vaccineId' | 'productId'>,
): Promise<CatalogFixture> {
  const { tenantId, productId, vaccineId, userId } = f;
  return runInTenantTransaction(client, { tenantId, userId }, async (tx) => {
    await tx.vaccineAlias.create({
      data: {
        tenantId,
        vaccineId,
        alias: 'Nome popular',
        aliasKey: 'nome popular',
        kind: 'popular',
        createdBy: userId,
      },
    });
    await tx.vaccineProductImage.create({
      data: {
        tenantId,
        productId,
        contentType: 'image/png',
        data: new Uint8Array([1]),
        sizeBytes: 1,
        sha256: 'a'.repeat(64),
        width: 64,
        height: 64,
        rights: 'own',
        updatedBy: userId,
      },
    });
    await tx.vaccineProductLeaflet.create({
      data: { tenantId, productId, url: 'https://bula.exemplo.test/1', verifiedBy: userId },
    });
    const sheet = await tx.vaccineClinicalSheet.create({
      data: { tenantId, vaccineId, revision: 1, createdBy: userId, updatedBy: userId },
      select: { id: true },
    });
    return { sheetId: sheet.id };
  });
}

// ------------------------------------------------------------------ cenário dos testes da API

async function created<T>(promise: Promise<{ status: number; body: unknown }>, what: string): Promise<T> {
  const res = await promise;
  if (res.status !== 201) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

export const criarVacina = async (nav: TestBrowser, name: string, over: Record<string, unknown> = {}) =>
  (await created<{ id: string }>(nav.post('/vaccines', { name, route: 'intramuscular', ...over }, chave()), name)).id;

let registro = 1_000_000_000_000;
export const criarApresentacao = async (
  nav: TestBrowser,
  vaccineId: string,
  tradeName: string,
  over: Record<string, unknown> = {},
) =>
  (
    await created<{ id: string }>(
      nav.post(
        '/vaccine-products',
        {
          vaccineId,
          tradeName,
          manufacturer: 'Fabricante Fictício',
          anvisaRegistration: String((registro += 1)),
          dosesPerVial: 1,
          vialsPerPack: 1,
          ...over,
        },
        chave(),
      ),
      tradeName,
    )
  ).id;

/** Saldo inicial sintético de um lote novo, gravado pelo dono. Devolve o lote. */
export const abrirSaldo = (
  owner: PrismaClient,
  net: { tenantId: string; admin: { id: string } },
  a: {
    unitId: string;
    productId: string;
    lotNumber: string;
    expiresOn: string;
    doses: number;
    reserved?: number;
    unitCost?: string;
  },
): Promise<string> =>
  runInTenantTransaction(owner, { tenantId: net.tenantId, userId: net.admin.id }, async (tx) => {
    const by = net.admin.id;
    const pedido = await tx.stockRequest.create({
      data: { tenantId: net.tenantId, kind: 'opening', unitId: a.unitId, reason: 'Saldo sintético', requestedBy: by },
      select: { id: true },
    });
    const lot = await tx.stockLot.create({
      data: {
        tenantId: net.tenantId,
        productId: a.productId,
        lotNumber: a.lotNumber,
        expiresOn: new Date(a.expiresOn),
        createdBy: by,
      },
      select: { id: true },
    });
    const base = { unitId: a.unitId, lotId: lot.id, recordedBy: by };
    await postStock(tx, {
      ...base,
      kind: 'opening',
      onHand: a.doses,
      requestId: pedido.id,
      unitCost: a.unitCost ?? null,
    });
    if (a.reserved) await postStock(tx, { ...base, kind: 'reserve', reserved: a.reserved });
    return lot.id;
  });

/** Doses do saldo inicial ainda sem apresentação (0.57.0). */
export const abrirPendente = (
  owner: PrismaClient,
  net: { tenantId: string; admin: { id: string } },
  a: { unitId: string; vaccineId: string; doses: number },
): Promise<void> =>
  runInTenantTransaction(owner, { tenantId: net.tenantId, userId: net.admin.id }, async (tx) => {
    const by = net.admin.id;
    const pedido = await tx.stockRequest.create({
      data: { tenantId: net.tenantId, kind: 'opening', unitId: a.unitId, reason: 'Saldo sintético', requestedBy: by },
      select: { id: true },
    });
    const item = await tx.stockPendingItem.create({
      data: {
        tenantId: net.tenantId,
        unitId: a.unitId,
        vaccineId: a.vaccineId,
        sourceDescription: 'Vacina de teste (sistema antigo)',
        dosesInitial: a.doses,
        openingRequestId: pedido.id,
        createdBy: by,
      },
      select: { id: true },
    });
    await tx.stockPendingMovement.create({
      data: {
        tenantId: net.tenantId,
        pendingItemId: item.id,
        unitId: a.unitId,
        kind: 'opening',
        dosesDelta: a.doses,
        requestId: pedido.id,
        recordedBy: by,
      },
    });
  });
