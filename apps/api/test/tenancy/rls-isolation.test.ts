import { randomBytes } from 'node:crypto';
import { PERMISSION_CATALOG } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createAppClient,
  createOwnerClient,
  dbError,
  resetTenantData,
  TENANT_TABLES,
  type TenantTable,
} from '../support/db.js';
import { createTenantFixture, FAKE_PASSWORD_HASH, type TenantFixture } from '../support/fixtures.js';

/**
 * Suíte de isolamento entre tenants no BANCO (ADR-0004), conectada como sl_app.
 * Cada tabela de tenant é exercitada: leitura, inserção, atualização e exclusão cruzadas.
 */
describe('RLS: isolamento entre tenants (papel sl_app)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  let b: TenantFixture;

  const asTenant = <T>(fixture: TenantFixture, fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: fixture.tenantId, userId: fixture.userId }, fn);

  const tenantColumn = (table: TenantTable) => (table === 'tenants' ? 'id' : 'tenant_id');

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
    b = await createTenantFixture(app, 'b');
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('conecta como sl_app, sem superusuário nem BYPASSRLS, e o RLS está ativo e forçado em toda tabela de tenant', async () => {
    const [role] = await app.$queryRaw<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ rolname: 'sl_app', rolsuper: false, rolbypassrls: false });

    const rows = await app.$queryRaw<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ANY(${[...TENANT_TABLES]})`;
    expect(rows).toHaveLength(TENANT_TABLES.length);
    for (const row of rows) {
      expect(row, row.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });

  describe('sem app.tenant_id nada é visível', () => {
    it.each(TENANT_TABLES)('%s: SELECT fora de transação de tenant devolve 0 linhas', async (table) => {
      const [row] = await app.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
      expect(row?.n).toBe(0);
    });

    it('na mesma conexão, depois de uma transação de tenant terminar, nada continua visível (e sem erro)', async () => {
      const single = createAppClient(1);
      try {
        const inside = await runInTenantTransaction(single, { tenantId: a.tenantId }, async (tx) => {
          const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
          return row?.n;
        });
        expect(inside).toBe(2);
        const [setting] = await single.$queryRaw<{ v: string | null }[]>`
          SELECT current_setting('app.tenant_id', true) AS v`;
        expect(setting?.v ?? '').toBe('');
        for (const table of TENANT_TABLES) {
          const [row] = await single.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
          expect(row?.n, table).toBe(0);
        }
      } finally {
        await single.$disconnect();
      }
    });

    it('com app.tenant_id de um tenant inexistente nada é visível', async () => {
      const [ghost] = await app.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
      const counts = await runInTenantTransaction(app, { tenantId: ghost!.id }, async (tx) => {
        const out: Record<string, number> = {};
        for (const table of TENANT_TABLES) {
          const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
          out[table] = row?.n ?? -1;
        }
        return out;
      });
      expect(Object.values(counts).every((n) => n === 0)).toBe(true);
    });

    it('o catálogo global de permissões é legível sem tenant (e só legível)', async () => {
      const [row] = await app.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM permissions`;
      expect(row?.n).toBe(PERMISSION_CATALOG.length);
    });
  });

  describe('tenant A não lê dados do tenant B', () => {
    it.each(TENANT_TABLES)('%s', async (table) => {
      const column = tenantColumn(table);
      const result = await asTenant(a, async (tx) => {
        const [ofB] = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1::uuid`,
          b.tenantId,
        );
        const [all] = await tx.$queryRawUnsafe<{ n: number; others: number }[]>(
          `SELECT count(*)::int AS n, count(*) FILTER (WHERE ${column} <> $1::uuid)::int AS others FROM ${table}`,
          a.tenantId,
        );
        return { ofB: ofB?.n, all: all?.n, others: all?.others };
      });
      expect(result.ofB).toBe(0);
      expect(result.others).toBe(0);
      expect(result.all).toBeGreaterThan(0);
    });

    it('o mesmo vale pelo client do Prisma (findMany sem filtro devolve só o tenant do contexto)', async () => {
      const seen = await asTenant(b, async (tx) => ({
        units: await tx.unit.findMany({ select: { tenantId: true } }),
        users: await tx.user.findMany({ select: { tenantId: true } }),
        sessions: await tx.session.findMany({ select: { tenantId: true } }),
        byId: await tx.user.findUnique({ where: { id: a.userId } }),
      }));
      expect(seen.byId).toBeNull();
      for (const row of [...seen.units, ...seen.users, ...seen.sessions]) expect(row.tenantId).toBe(b.tenantId);
    });
  });

  describe('tenant A não altera nem apaga dados do tenant B', () => {
    // Livros-razão e tabelas sem exclusão: o privilégio já nega a operação (testado à parte).
    const NO_UPDATE = new Set<TenantTable>(['audit_events', 'consent_events', 'consent_terms']);
    const NO_DELETE = new Set<TenantTable>([
      'audit_events',
      'consent_events',
      'consent_terms',
      'patients',
      'patient_guardians',
    ]);
    const updatable = TENANT_TABLES.filter((t) => !NO_UPDATE.has(t));
    const deletable = TENANT_TABLES.filter((t) => !NO_DELETE.has(t));

    it.each(updatable)('%s: UPDATE de linhas do B atinge 0 linhas', async (table) => {
      const column = tenantColumn(table);
      const affected = await asTenant(a, (tx) =>
        tx.$executeRawUnsafe(`UPDATE ${table} SET ${column} = ${column} WHERE ${column} = $1::uuid`, b.tenantId),
      );
      expect(affected).toBe(0);
    });

    it.each(deletable)('%s: DELETE de linhas do B atinge 0 linhas', async (table) => {
      const column = tenantColumn(table);
      const affected = await asTenant(a, (tx) =>
        tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE ${column} = $1::uuid`, b.tenantId),
      );
      expect(affected).toBe(0);
    });

    it('as linhas do B continuam intactas', async () => {
      const total = await asTenant(b, async (tx) => {
        const out: Record<string, number> = {};
        for (const table of TENANT_TABLES) {
          const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
          out[table] = row?.n ?? 0;
        }
        return out;
      });
      expect(total).toMatchObject({
        tenants: 1,
        legal_entities: 1,
        units: 1,
        users: 2,
        roles: 2,
        role_permissions: 2,
        memberships: 2,
        sessions: 1,
        trusted_devices: 1,
        mfa_totp: 1,
        mfa_recovery_codes: 1,
        audit_events: 1,
        idempotency_keys: 1,
        patients: 2,
        patient_guardians: 1,
        consent_terms: 1,
        consent_events: 1,
        patient_recent_views: 1,
        usage_counters: 1,
        usage_subjects: 1,
      });
    });

    it('mover uma linha do A para o B é recusado (WITH CHECK)', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) => tx.$executeRaw`UPDATE units SET tenant_id = ${b.tenantId}::uuid WHERE id = ${a.unitId}::uuid`,
        ),
      );
      expect(error).toMatch(/row-level security/);
    });
  });

  describe('tenant A não insere linhas no tenant B', () => {
    const hash = () => randomBytes(32);
    const inserts: Record<TenantTable, (t: TenantFixture) => [string, ...unknown[]]> = {
      tenants: () => [`INSERT INTO tenants (id, name, slug) VALUES (uuidv7(), 'Rede intrusa', 'rede-intrusa')`],
      legal_entities: (t) => [
        `INSERT INTO legal_entities (tenant_id, cnpj, corporate_name) VALUES ($1::uuid, '11444777000161', 'Intrusa Ltda')`,
        t.tenantId,
      ],
      units: (t) => [
        `INSERT INTO units (tenant_id, legal_entity_id, name, code, city, uf, timezone)
         VALUES ($1::uuid, $2::uuid, 'Intrusa', 'INT-01', 'Recife', 'PE', 'America/Recife')`,
        t.tenantId,
        t.legalEntityId,
      ],
      users: (t) => [
        `INSERT INTO users (tenant_id, email, name, password_hash, temporary_password_expires_at)
         VALUES ($1::uuid, 'intruso@exemplo.test', 'Intruso', $2, now() + interval '1 hour')`,
        t.tenantId,
        FAKE_PASSWORD_HASH,
      ],
      roles: (t) => [
        `INSERT INTO roles (tenant_id, name, scope) VALUES ($1::uuid, 'Papel intruso', 'network')`,
        t.tenantId,
      ],
      role_permissions: (t) => [
        `INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES ($1::uuid, $2::uuid, 'reports.read')`,
        t.tenantId,
        t.networkRoleId,
      ],
      memberships: (t) => [
        `INSERT INTO memberships (tenant_id, user_id, role_id, unit_id) VALUES ($1::uuid, $2::uuid, $3::uuid, NULL)`,
        t.tenantId,
        t.user2Id,
        t.networkRoleId,
      ],
      sessions: (t) => [
        `INSERT INTO sessions (tenant_id, user_id, token_hash, idle_expires_at, expires_at)
         VALUES ($1::uuid, $2::uuid, $3, now() + interval '30 minutes', now() + interval '12 hours')`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      trusted_devices: (t) => [
        `INSERT INTO trusted_devices (tenant_id, user_id, token_hash, expires_at)
         VALUES ($1::uuid, $2::uuid, $3, now() + interval '1 day')`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      mfa_totp: (t) => [
        `INSERT INTO mfa_totp (tenant_id, user_id, secret_ciphertext) VALUES ($1::uuid, $2::uuid, $3)`,
        t.tenantId,
        t.user2Id,
        randomBytes(48),
      ],
      mfa_recovery_codes: (t) => [
        `INSERT INTO mfa_recovery_codes (tenant_id, user_id, code_hash) VALUES ($1::uuid, $2::uuid, $3)`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      audit_events: (t) => [
        `INSERT INTO audit_events (tenant_id, action, outcome) VALUES ($1::uuid, 'user.created', 'success')`,
        t.tenantId,
      ],
      idempotency_keys: (t) => [
        `INSERT INTO idempotency_keys (tenant_id, user_id, key, method, path, request_hash, expires_at)
         VALUES ($1::uuid, $2::uuid, 'idem-intrusa-0001', 'POST', '/api/v1/users', $3, now() + interval '1 day')`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      patients: (t) => [
        `INSERT INTO patients (tenant_id, id, full_name, name_key, search_name, registered_unit_id)
         VALUES ($1::uuid, uuidv7(), 'Pessoa Intrusa', 'pessoa intrusa', 'pessoa intrusa', $2::uuid)`,
        t.tenantId,
        t.unitId,
      ],
      patient_guardians: (t) => [
        `INSERT INTO patient_guardians (tenant_id, patient_id, guardian_id, relationship, is_legal, is_financial)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'other', false, true)`,
        t.tenantId,
        t.guardianPatientId,
        t.patientId,
      ],
      consent_terms: (t) => [
        `INSERT INTO consent_terms (tenant_id, purpose, version, body)
         VALUES ($1::uuid, 'promotions', 99, 'Texto intruso de termo de teste')`,
        t.tenantId,
      ],
      consent_events: (t) => [
        `INSERT INTO consent_events (tenant_id, patient_id, purpose, channels, given_by, method)
         VALUES ($1::uuid, $2::uuid, 'promotions', '{}', 'self', 'digital')`,
        t.tenantId,
        t.patientId,
      ],
      patient_recent_views: (t) => [
        `INSERT INTO patient_recent_views (tenant_id, user_id, patient_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.user2Id,
        t.patientId,
      ],
      usage_counters: (t) => [
        `INSERT INTO usage_counters (tenant_id, user_id, bucket, window_start, count)
         VALUES ($1::uuid, $2::uuid, 'patient_search', date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', 1)`,
        t.tenantId,
        t.user2Id,
      ],
      usage_subjects: (t) => [
        `INSERT INTO usage_subjects (tenant_id, user_id, bucket, subject_id) VALUES ($1::uuid, $2::uuid, 'patient_view', $3::uuid)`,
        t.tenantId,
        t.user2Id,
        t.patientId,
      ],
    };

    it.each(TENANT_TABLES)('%s: INSERT com tenant do B (no contexto do A) é recusado pelo RLS', async (table) => {
      const [sql, ...params] = inserts[table](b);
      const error = await dbError(asTenant(a, (tx) => tx.$executeRawUnsafe(sql, ...params)));
      expect(error).toMatch(/row-level security/);
    });

    it.each(TENANT_TABLES.filter((t) => t !== 'tenants'))(
      '%s: o mesmo INSERT no contexto do próprio B é aceito (controle do teste)',
      async (table) => {
        const [sql, ...params] = inserts[table](b);
        // Executa e desfaz: o objetivo é só provar que a linha seria válida para o B.
        const rollback = new Error('rollback');
        const error = await dbError(
          asTenant(b, async (tx) => {
            await tx.$executeRawUnsafe(sql, ...params);
            throw rollback;
          }),
        );
        expect(error).toContain('rollback');
      },
    );
  });

  describe('FKs compostas impedem vínculo entre tenants', () => {
    it('unidade do A não aponta para CNPJ do B', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.unit.create({
            data: {
              tenantId: a.tenantId,
              legalEntityId: b.legalEntityId,
              name: 'Cruzada',
              code: 'CRZ-01',
              city: 'Natal',
              uf: 'RN',
              timezone: 'America/Fortaleza',
            },
          }),
        ),
      );
      expect(error).toMatch(/units_tenant_id_legal_entity_id_fkey|foreign key/i);
    });

    it('vínculo do A não usa papel do B', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) =>
            tx.$executeRaw`INSERT INTO memberships (tenant_id, user_id, role_id, unit_id)
                         VALUES (${a.tenantId}::uuid, ${a.user2Id}::uuid, ${b.networkRoleId}::uuid, NULL)`,
        ),
      );
      expect(error).toMatch(/memberships_tenant_id_role_id_fkey|foreign key/i);
    });

    it('vínculo do A não usa unidade do B', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) =>
            tx.$executeRaw`INSERT INTO memberships (tenant_id, user_id, role_id, unit_id)
                         VALUES (${a.tenantId}::uuid, ${a.user2Id}::uuid, ${a.unitRoleId}::uuid, ${b.unitId}::uuid)`,
        ),
      );
      expect(error).toMatch(/memberships_tenant_id_unit_id_fkey|foreign key/i);
    });

    it('sessão do A não tem unidade ativa do B', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) =>
            tx.$executeRaw`UPDATE sessions SET active_unit_id = ${b.unitId}::uuid WHERE id = ${a.sessionId}::uuid`,
        ),
      );
      expect(error).toMatch(/sessions_tenant_id_active_unit_id_fkey|foreign key/i);
    });

    it('evento de auditoria do A não referencia unidade do B', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) =>
            tx.$executeRaw`INSERT INTO audit_events (tenant_id, action, outcome, unit_id, unit_name)
                         VALUES (${a.tenantId}::uuid, 'unit.updated', 'success', ${b.unitId}::uuid, 'X')`,
        ),
      );
      expect(error).toMatch(/audit_events_tenant_id_unit_id_fkey|foreign key/i);
    });
  });

  describe('regras do banco', () => {
    it('papel de unidade não recebe permissão só de rede (gatilho)', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.rolePermission.create({
            data: { tenantId: a.tenantId, roleId: a.unitRoleId, permissionCode: 'admin.audit.read' },
          }),
        ),
      );
      expect(error).toMatch(/só de rede/);
    });

    it('vínculo coerente com o escopo do papel (gatilho)', async () => {
      const networkWithUnit = await dbError(
        asTenant(a, (tx) =>
          tx.membership.create({
            data: { tenantId: a.tenantId, userId: a.user2Id, roleId: a.networkRoleId, unitId: a.unitId },
          }),
        ),
      );
      expect(networkWithUnit).toMatch(/papel de rede não pode ser vinculado/);
      const unitWithoutUnit = await dbError(
        asTenant(a, (tx) =>
          tx.membership.create({
            data: { tenantId: a.tenantId, userId: a.user2Id, roleId: a.unitRoleId, unitId: null },
          }),
        ),
      );
      expect(unitWithoutUnit).toMatch(/exige uma unidade/);
    });

    it('vínculo de rede repetido é recusado (UNIQUE NULLS NOT DISTINCT)', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.membership.create({
            data: { tenantId: a.tenantId, userId: a.userId, roleId: a.networkRoleId, unitId: null },
          }),
        ),
      );
      expect(error).toMatch(/memberships_tenant_id_user_id_role_id_unit_id_key|unique/i);
    });

    it('escopo do papel não muda depois de criado (gatilho)', async () => {
      const error = await dbError(
        asTenant(a, (tx) => tx.role.update({ where: { id: a.unitRoleId }, data: { scope: 'network' } })),
      );
      expect(error).toMatch(/escopo de um papel não pode ser alterado/);
    });

    it('nome de papel é único por tenant sem diferenciar maiúsculas, e em NFC', async () => {
      const duplicated = await dbError(
        asTenant(a, (tx) => tx.role.create({ data: { tenantId: a.tenantId, name: 'REDE A', scope: 'network' } })),
      );
      expect(duplicated).toMatch(/roles_tenant_id_name_key|unique/i);

      const otherTenant = await asTenant(b, (tx) =>
        tx.role.create({ data: { tenantId: b.tenantId, name: 'REDE A', scope: 'network' }, select: { id: true } }),
      );
      expect(otherTenant.id).toBeTruthy();

      const decomposed = await dbError(
        asTenant(a, (tx) => tx.role.create({ data: { tenantId: a.tenantId, name: 'Geréncia', scope: 'unit' } })),
      );
      expect(decomposed).toMatch(/roles_name_nfc_check|check/i);
    });

    it('e-mail é único no sistema inteiro (sem diferenciar maiúsculas), mesmo entre tenants', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.user.create({
            data: {
              tenantId: a.tenantId,
              email: b.email.toUpperCase(),
              name: 'Duplicado',
              passwordHash: FAKE_PASSWORD_HASH,
              mustChangePassword: false,
            },
          }),
        ),
      );
      expect(error).toMatch(/users_email_key|unique/i);
    });

    it('CNPJ: dígitos verificadores conferidos no banco; alfanumérico válido é aceito', async () => {
      const invalid = await dbError(
        asTenant(a, (tx) =>
          tx.legalEntity.create({ data: { tenantId: a.tenantId, cnpj: '11222333000182', corporateName: 'DV errado' } }),
        ),
      );
      expect(invalid).toMatch(/legal_entities_cnpj_check|check/i);
      const alnum = await asTenant(a, (tx) =>
        tx.legalEntity.create({
          data: { tenantId: a.tenantId, cnpj: '12ABC34501DE35', corporateName: 'Alfanumérica Ltda' },
          select: { cnpj: true },
        }),
      );
      expect(alnum.cnpj).toBe('12ABC34501DE35');
    });

    it('usuário com senha provisória precisa de validade', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.user.create({
            data: {
              tenantId: a.tenantId,
              email: 'sem.validade@exemplo.test',
              name: 'Sem validade',
              passwordHash: FAKE_PASSWORD_HASH,
              mustChangePassword: true,
            },
          }),
        ),
      );
      expect(error).toMatch(/users_temporary_password_check|check/i);
    });
  });

  describe('privilégios do papel da aplicação', () => {
    it('catálogo de permissões: sl_app não insere, altera nem apaga', async () => {
      for (const sql of [
        `INSERT INTO permissions (code, module, description, sensitive, network_only) VALUES ('x.read', 'x', 'X', false, false)`,
        `UPDATE permissions SET description = description`,
        `DELETE FROM permissions WHERE code = 'crm.read'`,
      ]) {
        expect(await dbError(app.$executeRawUnsafe(sql))).toMatch(/permission denied/);
      }
    });

    it('auditoria: sl_app só insere e lê; UPDATE/DELETE negados por privilégio', async () => {
      const update = await dbError(
        asTenant(
          a,
          (tx) => tx.$executeRaw`UPDATE audit_events SET outcome = 'failure' WHERE id = ${a.auditEventId}::uuid`,
        ),
      );
      expect(update).toMatch(/permission denied/);
      const remove = await dbError(
        asTenant(a, (tx) => tx.$executeRaw`DELETE FROM audit_events WHERE id = ${a.auditEventId}::uuid`),
      );
      expect(remove).toMatch(/permission denied/);
    });

    it('auditoria: nem o dono altera ou apaga eventos (gatilho append-only)', async () => {
      const asOwner = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
        runInTenantTransaction(owner, { tenantId: a.tenantId }, fn);
      const update = await dbError(
        asOwner((tx) => tx.$executeRaw`UPDATE audit_events SET outcome = 'failure' WHERE id = ${a.auditEventId}::uuid`),
      );
      expect(update).toMatch(/somente inserção/);
      const remove = await dbError(
        asOwner((tx) => tx.$executeRaw`DELETE FROM audit_events WHERE id = ${a.auditEventId}::uuid`),
      );
      expect(remove).toMatch(/somente inserção/);
      const kept = await asTenant(a, (tx) => tx.auditEvent.findUnique({ where: { id: a.auditEventId } }));
      expect(kept?.outcome).toBe('success');
    });

    it('sl_app não acessa a tabela de controle do Prisma', async () => {
      expect(await dbError(app.$queryRawUnsafe('SELECT count(*) FROM _prisma_migrations'))).toMatch(
        /permission denied/,
      );
    });
  });
});
