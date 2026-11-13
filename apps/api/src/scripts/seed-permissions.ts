import { config } from 'dotenv';
import { seedPermissionCatalog } from '../core/access/permission-catalog.js';
import { createPrismaClient, databaseNameOf } from '../core/prisma/create-prisma-client.js';

// Semente idempotente do catálogo de permissões (pnpm --filter @sl/api db:seed).
// Roda com o papel de migração (DATABASE_MIGRATION_URL, sl_owner): sl_app só lê `permissions`.
config({ path: new URL('../../../../.env', import.meta.url), quiet: true });

const url = process.env.DATABASE_MIGRATION_URL;
if (!url) {
  console.error('DATABASE_MIGRATION_URL ausente (papel de migração). Configure o .env da raiz.');
  process.exit(1);
}

const owner = createPrismaClient(url, { max: 1 });
try {
  const result = await seedPermissionCatalog(owner);
  const out = process.stdout;
  out.write(
    `Catálogo de permissões (${databaseNameOf(url)}): ${result.inserted.length} inserida(s), ` +
      `${result.updated.length} atualizada(s), ${result.unchanged} sem mudança.\n`,
  );
  for (const { tenantId, roles } of result.granted) {
    out.write(`Códigos novos concedidos a ${roles} papel(éis) do sistema no tenant ${tenantId}.\n`);
  }
  if (result.stale.length > 0) {
    console.warn(`AVISO: códigos fora do catálogo (mantidos): ${result.stale.join(', ')}`);
  }
  if (result.flagsChanged.length > 0) {
    console.warn(
      `AVISO: "sensitive"/"networkOnly" mudou em ${result.flagsChanged.join(', ')} — revise os papéis que as usam.`,
    );
  }
} catch (error) {
  console.error('Falha ao semear o catálogo de permissões:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await owner.$disconnect();
}
