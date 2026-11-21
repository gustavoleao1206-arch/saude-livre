import { normalizeCatalogName, type VaccineCreateRequest, VaccineCreateRequestSchema } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

export const IMPORT_ORIGIN = 'catalog:import-vaccines';

export type VaccineImportResult = {
  readonly created: readonly string[];
  /** Já existiam na rede (mesmo nome normalizado): não são alterados. */
  readonly skipped: readonly string[];
};

/**
 * Cadastra as vacinas que faltam na rede, com as regras do cadastro (`VaccineCreateRequestSchema` e o nome
 * normalizado único), numa transação da rede. Cada vacina nova entra na auditoria como `vaccine.created`,
 * sem ator, com `changes.origin`. Rodar de novo não duplica nada.
 */
export async function importVaccines(
  tx: TenantTransactionClient,
  tenantId: string,
  list: readonly VaccineCreateRequest[],
  options: { dryRun?: boolean } = {},
): Promise<VaccineImportResult> {
  const parsed = list.map((item) => VaccineCreateRequestSchema.parse(item));
  const keys = parsed.map((v) => normalizeCatalogName(v.name));
  if (new Set(keys).size !== keys.length) throw new Error('A lista tem vacinas com o mesmo nome normalizado');
  const existing = new Set(
    (await tx.vaccine.findMany({ where: { tenantId, nameKey: { in: keys } }, select: { nameKey: true } })).map(
      (v) => v.nameKey,
    ),
  );
  const created: string[] = [];
  const skipped: string[] = [];
  for (const [i, vaccine] of parsed.entries()) {
    if (existing.has(keys[i]!)) {
      skipped.push(vaccine.name);
      continue;
    }
    created.push(vaccine.name);
    if (options.dryRun) continue;
    const data = { name: vaccine.name, abbreviation: vaccine.abbreviation, route: vaccine.route };
    const row = await tx.vaccine.create({
      data: { tenantId, ...data, nameKey: keys[i]! },
      select: { id: true, name: true },
    });
    await tx.auditEvent.create({
      data: {
        tenantId,
        action: 'vaccine.created',
        outcome: 'success',
        entityType: 'vaccine',
        entityId: row.id,
        entityLabel: row.name,
        changes: { ...data, origin: IMPORT_ORIGIN },
      },
    });
  }
  return { created, skipped };
}
