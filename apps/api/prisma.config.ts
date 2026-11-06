import { config } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Variáveis ficam no .env da raiz do monorepo (fora do Git).
config({ path: new URL('../../.env', import.meta.url), quiet: true });

const migrationUrl = process.env.DATABASE_MIGRATION_URL;

// Migrações rodam com o papel dono do schema (sl_owner), nunca com o papel da aplicação.
// `prisma generate` não precisa de banco, por isso a URL é opcional aqui; os comandos
// de migração falham com mensagem clara se ela não estiver definida.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  ...(migrationUrl ? { datasource: { url: migrationUrl } } : {}),
});
