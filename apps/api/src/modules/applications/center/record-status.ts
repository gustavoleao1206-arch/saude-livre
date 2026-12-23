import type { OfficialRecordEnvironment, OfficialRecordStatus } from '@sl/contracts';
import { type Sql, sql } from '../../../core/db/sql.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';

/** A situação de um registro: vale, foi substituído por uma correção ou foi estornado. */
export const RECORD_STATUS: Sql = sql`(CASE WHEN a.reversed_at IS NULL THEN 'valid'
  WHEN EXISTS (SELECT 1 FROM vaccine_applications n WHERE n.tenant_id = a.tenant_id AND n.rectifies_id = a.id) THEN 'corrected'
  ELSE 'reversed' END)`;

/**
 * O estado do envio ao DataSUS, só para mostrar (ADR-0068). É o único ponto da Central que lê a fila oficial: quem envia,
 * tenta de novo e explica o erro é a tela de Envios.
 */
export async function officialStatusOf(
  tx: TenantTransactionClient,
  applicationIds: readonly string[],
): Promise<Map<string, { status: OfficialRecordStatus; environment: OfficialRecordEnvironment | null }>> {
  if (applicationIds.length === 0) return new Map();
  const rows = await tx.rndsOutbox.findMany({
    where: { applicationId: { in: [...applicationIds] }, kind: 'register' },
    select: { applicationId: true, status: true, environment: true },
  });
  return new Map(
    rows.map((r) => [
      r.applicationId,
      { status: r.status as OfficialRecordStatus, environment: r.environment as OfficialRecordEnvironment | null },
    ]),
  );
}
