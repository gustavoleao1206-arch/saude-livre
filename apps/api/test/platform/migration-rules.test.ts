import { describe, expect, it } from 'vitest';
import { sqlStatements, unfilteredTenantWrites } from '../support/migration-rules.js';

// ADR-0034: a conferência da regra das migrações de dados (o teste de verdade, contra as migrações, fica em
// tenant-purge.e2e.test.ts). Aqui, que ela acha o que deve achar e não acusa o que não grava.
describe('a regra das migrações de dados (ADR-0034)', () => {
  const tenantTables = new Set(['patients', 'units', 'outbound_messages']);
  const check = (sql: string) => unfilteredTenantWrites(sql, tenantTables);

  it('separa os comandos sem quebrar strings, blocos $$ e comentários', () => {
    expect(
      sqlStatements(`-- um comentário; com ponto e vírgula
        UPDATE patients SET name = 'a;b';
        DO $$ BEGIN PERFORM 1; PERFORM 2; END $$;
        SELECT 'it''s; ok'`),
    ).toEqual(["UPDATE patients SET name = 'a;b'", 'DO $$ BEGIN PERFORM 1; PERFORM 2; END $$', "SELECT 'it''s; ok'"]);
  });

  it('acusa cada comando que grava em tabela de rede sem o filtro, mesmo com outro filtrado no arquivo', () => {
    expect(check(`UPDATE patients SET status = 'x'`)).toEqual(['patients']);
    expect(check(`INSERT INTO "public"."units" (tenant_id) SELECT id FROM tenants`)).toEqual(['units']);
    expect(check(`DELETE FROM outbound_messages WHERE id IS NULL`)).toEqual(['outbound_messages']);
    expect(check(`TRUNCATE TABLE patients`)).toEqual(['patients']);
    // O filtro num comando não cobre o outro (o furo da conferência anterior, que olhava o arquivo inteiro).
    expect(
      check(`UPDATE patients SET a = 1 WHERE tenant_id IN (SELECT job_tenant_ids());
             UPDATE units SET b = 2`),
    ).toEqual(['units']);
    // SQL dinâmico que grava, sem o filtro: alguém precisa olhar.
    expect(check(`DO $$ BEGIN EXECUTE format('UPDATE %I SET a = 1', 'patients'); END $$`)).toEqual(['SQL dinâmico']);
  });

  it('não acusa o comando filtrado nem o que não grava em tabela de rede', () => {
    expect(check(`UPDATE patients SET a = 1 WHERE tenant_id IN (SELECT t FROM job_tenant_ids() t)`)).toEqual([]);
    expect(
      check(`UPDATE units u SET a = 1 FROM tenants t WHERE t.id = u.tenant_id AND t.closing_started_at IS NULL`),
    ).toEqual([]);
    expect(check(`CREATE INDEX CONCURRENTLY "x" ON "patients" ("a")`)).toEqual([]);
    expect(check(`CREATE TRIGGER t BEFORE UPDATE ON patients FOR EACH ROW EXECUTE FUNCTION f()`)).toEqual([]);
    expect(check(`GRANT UPDATE ("a") ON "patients" TO sl_app`)).toEqual([]);
    expect(check(`UPDATE platform_settings SET a = 1`)).toEqual([]);
  });
});
