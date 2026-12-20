import {
  CONTRACT_WITHHOLDING_TAXES,
  type ContractSphere,
  type ContractWithholding,
  type ContractWithholdingRates,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

type Row = Prisma.CompanyContractWithholdingGetPayload<object>;
export type StoredContractWithholding = Omit<ContractWithholding, 'recorded'> & Pick<Row, 'recordedAt' | 'recordedBy'>;

const viewOf = (row: Row): StoredContractWithholding => ({
  sphere: row.sphere as ContractSphere,
  onSite: row.onSite,
  rates: Object.fromEntries(
    CONTRACT_WITHHOLDING_TAXES.map((tax) => [tax, row[tax].toFixed(2)]),
  ) as ContractWithholdingRates,
  reason: row.reason,
  recordedAt: row.recordedAt,
  recordedBy: row.recordedBy,
});

/** A retenção que vale agora em cada contrato: a última gravada (ADR-0057 §4). */
export async function contractWithholdings(
  tx: TenantTransactionClient,
  contractIds: readonly string[],
): Promise<Map<string, StoredContractWithholding>> {
  if (contractIds.length === 0) return new Map();
  const rows = await tx.companyContractWithholding.findMany({
    where: { contractId: { in: [...contractIds] } },
    distinct: ['contractId'],
    orderBy: [{ contractId: 'asc' }, { id: 'desc' }],
  });
  return new Map(rows.map((r) => [r.contractId, viewOf(r)]));
}
