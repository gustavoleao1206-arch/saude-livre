import 'reflect-metadata';
import { config } from 'dotenv';

// Testes usam o banco sl_test (nunca o sl_dev). Valores vêm do .env da raiz.
config({ path: new URL('../../../.env', import.meta.url), quiet: true });

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
if (process.env.DATABASE_URL_TEST) {
  process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
}
