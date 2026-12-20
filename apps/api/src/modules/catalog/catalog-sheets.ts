import type { CatalogClinicalSheet, CatalogClinicalStatus, ProfessionalCouncil } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { dateOrNull, stampOf, userNames } from '../stock/stock-views.js';

/** As fichas clínicas do filtro, da revisão mais nova para a mais antiga, com os nomes de quem fez cada passo. */
export async function readSheets(
  tx: TenantTransactionClient,
  where: Prisma.VaccineClinicalSheetWhereInput,
): Promise<CatalogClinicalSheet[]> {
  const rows = await tx.vaccineClinicalSheet.findMany({ where, orderBy: [{ revision: 'desc' }, { id: 'desc' }] });
  const names = await userNames(
    tx,
    rows.flatMap((r) => [r.createdBy, r.updatedBy, r.submittedBy, r.returnedBy, r.publishedBy]),
  );
  const products = new Map(
    (
      await tx.vaccineProduct.findMany({
        where: { id: { in: rows.flatMap((r) => r.productId ?? []) } },
        select: { id: true, tradeName: true },
      })
    ).map((p) => [p.id, p.tradeName]),
  );
  return rows.map((r) => {
    const published = stampOf(names, r.publishedAt, r.publishedBy);
    const returned = stampOf(names, r.returnedAt, r.returnedBy);
    return {
      id: r.id,
      vaccineId: r.vaccineId,
      productId: r.productId,
      productName: r.productId ? (products.get(r.productId) ?? null) : null,
      revision: r.revision,
      status: r.status as CatalogClinicalStatus,
      content: {
        indications: r.indications,
        ageRange: r.ageRange,
        doses: r.doses,
        intervals: r.intervals,
        administration: r.administration,
        precautions: r.precautions,
      },
      source: { title: r.sourceTitle, edition: r.sourceEdition, date: dateOrNull(r.sourceDate), url: r.sourceUrl },
      version: r.version,
      created: stampOf(names, r.createdAt, r.createdBy)!,
      updated: stampOf(names, r.updatedAt, r.updatedBy)!,
      submitted: stampOf(names, r.submittedAt, r.submittedBy),
      published: published && {
        ...published,
        registry: {
          council: r.publishedCouncil as ProfessionalCouncil,
          number: r.publishedNumber!,
          uf: r.publishedUf!,
        },
      },
      returned: returned && { ...returned, reason: r.returnReason! },
    };
  });
}
