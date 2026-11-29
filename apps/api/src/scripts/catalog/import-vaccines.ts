import { normalizeCatalogName, type VaccineCreateRequest, VaccineCreateRequestSchema } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

export const IMPORT_ORIGIN = 'catalog:import-vaccines';

export type VaccineImportResult = {
  readonly created: readonly string[];
  /** Já existiam sem a linha do cartão ou sem as linhas cobertas: recebem as da lista (`vaccine.updated`). */
  readonly grouped: readonly string[];
  /** Já existiam na rede (mesmo nome normalizado) e não mudam. */
  readonly skipped: readonly string[];
};

/**
 * Cadastra as vacinas que faltam na rede, com as regras do cadastro (`VaccineCreateRequestSchema` e o nome
 * normalizado único), numa transação da rede. As que já existem só recebem a linha do cartão de vacinas
 * quando ainda não têm uma (0.9.0); nome, sigla e via não mudam. Cada mudança entra na auditoria
 * (`vaccine.created` ou `vaccine.updated`), sem ator, com `changes.origin`. Rodar de novo não muda nada.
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
  const existing = new Map(
    (
      await tx.vaccine.findMany({
        where: { tenantId, nameKey: { in: keys } },
        select: { id: true, name: true, nameKey: true, cardGroup: true, alsoCovers: true, sipniCode: true },
      })
    ).map((v) => [v.nameKey, v]),
  );
  const created: string[] = [];
  const grouped: string[] = [];
  const skipped: string[] = [];
  for (const [i, vaccine] of parsed.entries()) {
    const current = existing.get(keys[i]!);
    if (current) {
      const before: { cardGroup?: null; alsoCovers?: string[]; sipniCode?: null } = {};
      const after: { cardGroup?: string; alsoCovers?: string[]; sipniCode?: string } = {};
      if (current.cardGroup === null && vaccine.cardGroup !== null) {
        before.cardGroup = null;
        after.cardGroup = vaccine.cardGroup;
      }
      if (current.alsoCovers.length === 0 && vaccine.alsoCovers.length > 0) {
        before.alsoCovers = [];
        after.alsoCovers = vaccine.alsoCovers;
      }
      // Envio à RNDS (0.22.2): o código do SI-PNI entra só onde ainda falta; o cadastrado à mão fica.
      if (current.sipniCode === null && vaccine.sipniCode !== null) {
        before.sipniCode = null;
        after.sipniCode = vaccine.sipniCode;
      }
      if (Object.keys(after).length === 0) {
        skipped.push(vaccine.name);
        continue;
      }
      grouped.push(current.name);
      if (options.dryRun) continue;
      await tx.vaccine.update({ where: { id: current.id }, data: { ...after, version: { increment: 1 } } });
      await tx.auditEvent.create({
        data: {
          tenantId,
          action: 'vaccine.updated',
          outcome: 'success',
          entityType: 'vaccine',
          entityId: current.id,
          entityLabel: current.name,
          changes: { before, after, origin: IMPORT_ORIGIN },
        },
      });
      continue;
    }
    created.push(vaccine.name);
    if (options.dryRun) continue;
    const data = {
      name: vaccine.name,
      abbreviation: vaccine.abbreviation,
      route: vaccine.route,
      cardGroup: vaccine.cardGroup,
      alsoCovers: vaccine.alsoCovers,
      sipniCode: vaccine.sipniCode,
    };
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
  return { created, grouped, skipped };
}
