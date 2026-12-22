import type { FinanceCounterparty, FinanceCounterpartyKind, FinanceMovementWithTitles } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

interface CounterpartyRow {
  readonly counterpartyKind: string;
  readonly counterpartyName: string;
  readonly companyId: string | null;
  readonly supplierId: string | null;
  readonly acquirerId: string | null;
  readonly personId?: string | null;
  readonly counterpartyLegalEntityId?: string | null;
}

/** A contraparte como nas telas: o nome gravado no título e o id do cadastro, se houver. */
export const counterpartyOf = (r: CounterpartyRow): FinanceCounterparty => ({
  kind: r.counterpartyKind as FinanceCounterpartyKind,
  id: r.companyId ?? r.supplierId ?? r.acquirerId ?? r.personId ?? r.counterpartyLegalEntityId ?? null,
  name: r.counterpartyName,
});

/**
 * As contas baixadas em cada lote, com a contraparte: o que identifica o movimento no fluxo de caixa e no extrato. A baixa que
 * junta contas de duas unidades fica sem unidade no razão, e só quem lê a rede recebe esse movimento.
 */
export async function settledTitles(
  tx: TenantTransactionClient,
  batchIds: readonly (string | null)[],
): Promise<Map<string, FinanceMovementWithTitles['titles']>> {
  const out = new Map<string, FinanceMovementWithTitles['titles']>();
  const batches = [...new Set(batchIds.filter((id): id is string => id !== null))];
  if (batches.length === 0) return out;
  const lines = await tx.financeSettlement.findMany({
    where: { batchId: { in: batches } },
    select: { batchId: true, titleId: true },
    orderBy: { id: 'asc' },
  });
  const titles = await tx.financeTitle.findMany({
    where: { id: { in: [...new Set(lines.map((l) => l.titleId))] } },
    select: {
      id: true,
      description: true,
      counterpartyKind: true,
      counterpartyName: true,
      companyId: true,
      supplierId: true,
      acquirerId: true,
      personId: true,
      counterpartyLegalEntityId: true,
    },
  });
  const title = new Map(titles.map((t) => [t.id, t]));
  for (const line of lines) {
    const t = title.get(line.titleId);
    if (!t) continue;
    const list = out.get(line.batchId) ?? [];
    list.push({ id: t.id, description: t.description, counterparty: counterpartyOf(t) });
    out.set(line.batchId, list);
  }
  return out;
}
