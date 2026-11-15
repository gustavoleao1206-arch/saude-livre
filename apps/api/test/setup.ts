import 'reflect-metadata';
import { config } from 'dotenv';

// Testes usam o banco sl_test (nunca o sl_dev). Valores vêm do .env da raiz (ou do ambiente da CI).
config({ path: new URL('../../../.env', import.meta.url), quiet: true });

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? 'silent';
if (process.env.DATABASE_URL_TEST) {
  process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
}
// Papel de migração (sl_owner) apontando para o banco de TESTE: usado para limpar dados entre
// testes, semear o catálogo e rodar o bootstrap. test/support/db.ts recusa banco sem sufixo _test.
if (process.env.DATABASE_MIGRATION_URL_TEST) {
  process.env.DATABASE_MIGRATION_URL = process.env.DATABASE_MIGRATION_URL_TEST;
}
