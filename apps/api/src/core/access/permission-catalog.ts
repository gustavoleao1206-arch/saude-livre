import { PERMISSION_CATALOG } from '@sl/contracts';
import type { PrismaClient } from '../../generated/prisma/client.js';

export interface PermissionSeedResult {
  inserted: string[];
  updated: string[];
  unchanged: number;
  /** Códigos no banco que saíram do catálogo (não são apagados: podem estar em uso). */
  stale: string[];
  /**
   * Permissões existentes cujo `sensitive` ou `networkOnly` mudou: os papéis que as usam
   * precisam de revisão (uma permissão que passa a ser só de rede não pode ficar em papel de
   * unidade — o gatilho do banco só barra novas atribuições).
   */
  flagsChanged: string[];
}

/**
 * Semente idempotente do catálogo GLOBAL de permissões a partir de `PERMISSION_CATALOG`
 * (@sl/contracts, fonte única). Roda com o papel de migração (sl_owner): o papel da aplicação
 * só tem SELECT em `permissions`. Insere o que falta e corrige divergências; nunca apaga.
 */
export async function seedPermissionCatalog(owner: PrismaClient): Promise<PermissionSeedResult> {
  return owner.$transaction(async (tx) => {
    // Serializa execuções concorrentes (ex.: setup e CI em paralelo no mesmo banco).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sl:seed-permissions'))`;
    const existing = new Map((await tx.permission.findMany()).map((p) => [p.code, p]));
    const result: PermissionSeedResult = { inserted: [], updated: [], unchanged: 0, stale: [], flagsChanged: [] };

    for (const entry of PERMISSION_CATALOG) {
      const data = {
        module: entry.module,
        description: entry.description,
        sensitive: entry.sensitive,
        networkOnly: entry.networkOnly,
      };
      const current = existing.get(entry.code);
      if (!current) {
        await tx.permission.create({ data: { code: entry.code, ...data } });
        result.inserted.push(entry.code);
        continue;
      }
      const differs =
        current.module !== data.module ||
        current.description !== data.description ||
        current.sensitive !== data.sensitive ||
        current.networkOnly !== data.networkOnly;
      if (!differs) {
        result.unchanged += 1;
        continue;
      }
      if (current.sensitive !== data.sensitive || current.networkOnly !== data.networkOnly) {
        result.flagsChanged.push(entry.code);
      }
      await tx.permission.update({ where: { code: entry.code }, data });
      result.updated.push(entry.code);
    }

    const catalogCodes = new Set<string>(PERMISSION_CATALOG.map((p) => p.code));
    result.stale = [...existing.keys()].filter((code) => !catalogCodes.has(code)).sort();
    return result;
  });
}
