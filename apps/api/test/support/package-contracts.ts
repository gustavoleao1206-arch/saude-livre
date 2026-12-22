import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { ApplicationFixture } from './applications.js';
import type { TenantFixture } from './fixtures.js';

/** (ADR-0065) Um pacote orçado com a contratação, os dados da unidade no termo e um termo enviado; e um item livre. */
export interface PackageContractFixture {
  readonly packageSaleItemId: string;
  /** Item de pacote sem contratação nem termo (para o controle da matriz de RLS). */
  readonly sparePackageItemId: string;
  readonly packageTermDocumentId: string;
}

export async function addPackageContractRows(
  client: PrismaClient,
  f: TenantFixture & ApplicationFixture,
): Promise<PackageContractFixture> {
  return runInTenantTransaction(client, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
    const { tenantId } = f;
    // A venda só grava termo publicado; o rascunho da matriz de RLS continua como está.
    const term = await tx.packageTerm.create({
      data: { tenantId, version: 2, body: 'Termo publicado do pacote (teste).', createdBy: f.userId },
    });
    await tx.packageTerm.update({
      where: { id: term.id },
      data: { status: 'published', publishedAt: new Date(), publishedBy: f.userId },
    });
    const sale = await tx.sale.create({
      data: {
        tenantId,
        unitId: f.unitId,
        legalEntityId: f.legalEntityId,
        payerPersonId: f.patientId,
        status: 'draft',
        grossTotal: '200.00',
        total: '200.00',
        authorIds: [f.userId],
        createdBy: f.userId,
      },
    });
    const item = (position: number) =>
      tx.saleItem.create({
        data: {
          tenantId,
          saleId: sale.id,
          position,
          itemKind: 'package',
          packageId: f.packageId,
          packageVersionId: f.packageVersionId,
          packageTermId: term.id,
          beneficiaryPersonId: f.patientId,
          quantity: 1,
          listPrice: '100.00',
          total: '100.00',
        },
      });
    const contracted = await item(1);
    const spare = await item(2);
    await tx.packageContract.create({
      data: { tenantId, saleItemId: contracted.id, contractorPersonId: f.patientId, decidedBy: f.userId },
    });
    await tx.packageTermSetting.create({
      data: {
        tenantId,
        unitId: f.unitId,
        representativeUserId: f.userId,
        representativeRole: 'Administração',
        contactEmail: 'unidade@exemplo.test',
        updatedBy: f.userId,
      },
    });
    const document = await tx.packageTermDocument.create({
      data: {
        tenantId,
        saleItemId: contracted.id,
        unitId: f.unitId,
        provider: 'simulated',
        contentSealed: new Uint8Array([1]),
        contentSha256: 'a'.repeat(64),
        review: {},
        sentBy: f.userId,
      },
    });
    await tx.packageTermSigner.create({
      data: {
        tenantId,
        documentId: document.id,
        role: 'contractor',
        personId: f.patientId,
        channel: 'email',
        destinationHint: 'm•••@exemplo.test',
      },
    });
    return { packageSaleItemId: contracted.id, sparePackageItemId: spare.id, packageTermDocumentId: document.id };
  });
}
