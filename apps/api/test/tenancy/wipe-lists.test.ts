import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { GLOBAL_STATE_TABLES, TENANT_TABLES } from '../support/db.js';

/**
 * A limpeza dos dados de teste tem duas listas: a dos testes da API (`support/db.ts`) e a do E2E de ponta a ponta
 * (`scripts/lib/tenant-data.sh`). Sem uma tabela nova na segunda, o E2E falha só na CI, meia hora depois do envio.
 */
it('as duas listas de limpeza têm as mesmas tabelas', () => {
  const script = readFileSync(new URL('../../../../scripts/lib/tenant-data.sh', import.meta.url), 'utf8');
  const list = /const TABLES = \[([^\]]+)\]/.exec(script)?.[1] ?? '';
  const inScript = [...list.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
  expect(inScript.toSorted()).toEqual([...TENANT_TABLES, ...GLOBAL_STATE_TABLES].toSorted());
});
