import { AUDIT_ACTIONS } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  listTenants,
  PlatformRefusedError,
  reactivateTenant,
  suspendTenant,
} from '../../src/scripts/platform/platform-ops.js';
import { ALLOWED_AFTER_EXPORT, takeFingerprint } from '../../src/scripts/platform/tenant-export/fingerprint.js';
import { checkTenantPurge, PURGE_DAYS_AFTER_DELIVERY, purgeTenant } from '../../src/scripts/platform/tenant-purge.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData, TENANT_TABLES } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';
import { createFullTenantFixture, type FullTenantFixture } from '../support/full-tenant.js';

// M15a, passo 3 do encerramento (decisão M15-6 A, ADR-0034): a eliminação dos dados da rede pela plataforma.

const OPERATOR = 'Operador Fictício da Plataforma';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const REASON = 'Encerramento do contrato (fictício)';

describe('eliminação da rede encerrada (M15-6, ADR-0034)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: FullTenantFixture;
  let b: FullTenantFixture;
  let c: TenantFixture;
  /** A hora "zero" do teste: o arquivo é gerado 1 hora depois, entregue com 2 e a rede suspensa com 3. */
  let t0: number;

  const slugOf = async (tenantId: string) => {
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${tenantId}::uuid`;
    return row!.slug;
  };
  /** Linhas da rede em cada tabela de tenant (pelo papel de migração, com o contexto da rede). */
  const rowsOf = (tenantId: string) =>
    runInTenantTransaction(owner, { tenantId }, async (tx) => {
      const out: Record<string, number> = {};
      for (const table of TENANT_TABLES) {
        const column = table === 'tenants' ? 'id' : 'tenant_id';
        const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1::uuid`,
          tenantId,
        );
        out[table] = row?.n ?? -1;
      }
      return out;
    });
  /** Os gatilhos, o RLS forçado e os índices de todas as tabelas: têm que voltar iguais depois da eliminação. */
  const guards = async () =>
    owner.$queryRaw<{ name: string; state: string }[]>`
      SELECT c.relname || '.' || t.tgname AS name, t.tgenabled::text AS state
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
      UNION ALL
      SELECT relname || ' (rls forçado)', relforcerowsecurity::text FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
      UNION ALL
      SELECT i.indexrelid::regclass::text || ' (índice)', i.indrelid::regclass::text FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid WHERE c.relnamespace = 'public'::regnamespace
      ORDER BY 1`;

  /**
   * O ciclo da exportação como no uso real: pedida pelo administrador, gerada (com a impressão digital do retrato, como
   * a `exportTenant` tira) e entregue, com um download.
   */
  const deliverExport = async (f: TenantFixture, readyAt: Date, deliveredAt: Date) => {
    const id = await runInTenantTransaction(app, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO tenant_exports (tenant_id, requested_by, requested_at, expires_at)
        VALUES (${f.tenantId}::uuid, ${f.userId}::uuid, ${new Date(readyAt.getTime() - HOUR)},
                ${new Date(readyAt.getTime() + 30 * DAY)})
        RETURNING id`;
      return row!.id;
    });
    await runInTenantTransaction(owner, { tenantId: f.tenantId }, async (tx) => {
      const fingerprint = await takeFingerprint(tx, f.tenantId);
      await tx.$executeRaw`
        UPDATE tenant_exports SET status = 'delivered', ready_at = ${readyAt}, file_name = 'exportacao-teste.zip',
          file_size = 1024, file_sha256 = ${'a'.repeat(64)}, chunk_count = 1, table_count = 100, row_count = 1000,
          downloads = 1, last_download_at = ${deliveredAt}, delivered_at = ${deliveredAt},
          delivered_by = ${f.userId}::uuid, fingerprint = ${JSON.stringify(fingerprint)}::jsonb
        WHERE id = ${id}::uuid`;
    });
    return id;
  };
  const audit = (f: TenantFixture, action: string, occurredAt: Date) =>
    runInTenantTransaction(owner, { tenantId: f.tenantId }, (tx) =>
      tx.auditEvent.create({
        data: { tenantId: f.tenantId, occurredAt, action, outcome: 'success', actorUserId: f.userId },
      }),
    );
  const at = (offset: number) => new Date(t0 + offset);

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createFullTenantFixture(app, owner, 'a');
    b = await createFullTenantFixture(app, owner, 'b');
    c = await createTenantFixture(app, 'c');
    t0 = Date.now();
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('depois do arquivo, só a entrega dele e a entrada e saída de quem confirma passam (lista fechada)', () => {
    const known = new Set<string>(AUDIT_ACTIONS);
    for (const action of ALLOWED_AFTER_EXPORT) expect(known.has(action), action).toBe(true);
    expect(ALLOWED_AFTER_EXPORT.has('tenant_export.delivered')).toBe(true);
    expect(ALLOWED_AFTER_EXPORT.has('auth.login_succeeded')).toBe(true);
    // Consultas também são registro da rede: depois do arquivo, recusam.
    expect(ALLOWED_AFTER_EXPORT.has('patient.viewed')).toBe(false);
    expect(ALLOWED_AFTER_EXPORT.has('fiscal.document_xml_downloaded')).toBe(false);
  });

  it('confere as condições sem apagar nada: ativa, sem exportação entregue e dentro do prazo são recusadas', async () => {
    const slug = await slugOf(a.tenantId);

    const active = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(active.blockers.map((x) => x.code).sort()).toEqual(['no_delivered_export', 'tenant_active']);

    await deliverExport(a, at(1 * HOUR), at(2 * HOUR));
    await suspendTenant(owner, { slug, reason: REASON, operator: OPERATOR }, at(3 * HOUR));
    const before = await rowsOf(a.tenantId);

    const early = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(10 * DAY));
    expect(early.blockers.map((x) => x.code)).toEqual(['too_early']);
    expect(early.eligibleAt).toEqual(at(2 * HOUR + PURGE_DAYS_AFTER_DELIVERY * DAY));
    await expect(purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(10 * DAY))).rejects.toThrow(
      /termina em/,
    );

    const ready = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(ready.blockers).toEqual([]);
    expect(ready.changesAfterExport).toEqual({ tables: [], actions: [] });
    // Todas as tabelas da rede, pelo catálogo do banco (a auditoria da plataforma fica de fora).
    expect(ready.tables.map((x) => x.table).sort()).toEqual(TENANT_TABLES.filter((x) => x !== 'tenants').sort());

    expect(await rowsOf(a.tenantId)).toEqual(before);
    const checks = await owner.platformEvent.findMany({
      where: { tenantId: a.tenantId, action: 'tenant.purge_checked' },
      orderBy: { occurredAt: 'asc' },
      select: { details: true },
    });
    expect(checks).toHaveLength(3);
    expect(checks[2]!.details).toMatchObject({ eligible: true, blockers: [], tables: ready.tables.length });
  });

  it('recusa quando a rede mudou depois do retrato do arquivo, com auditoria ou sem, ou pediu outra exportação', async () => {
    const slug = await slugOf(c.tenantId);
    await deliverExport(c, at(1 * HOUR), at(2 * HOUR));
    // A entrega do arquivo e a entrada de quem confirma não mudam dado da rede (o último acesso é do acesso).
    await audit(c, 'tenant_export.downloaded', at(90 * 60_000));
    await audit(c, 'auth.login_succeeded', at(95 * 60_000));
    await runInTenantTransaction(
      owner,
      { tenantId: c.tenantId },
      (tx) => tx.$executeRaw`UPDATE users SET last_login_at = now() WHERE tenant_id = ${c.tenantId}::uuid`,
    );
    await suspendTenant(owner, { slug, reason: REASON, operator: OPERATOR }, at(3 * HOUR));
    expect((await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY))).blockers).toEqual([]);

    // Uma gravação sem auditoria (como a de uma rotina ou de um webhook) e uma consulta depois do arquivo.
    await runInTenantTransaction(
      owner,
      { tenantId: c.tenantId },
      (tx) => tx.$executeRaw`UPDATE units SET name = name || ' (renomeada)' WHERE tenant_id = ${c.tenantId}::uuid`,
    );
    await audit(c, 'patient.viewed', at(100 * 60_000));
    const changed = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(changed.blockers.map((x) => x.code)).toEqual(['changed_after_export']);
    expect(changed.changesAfterExport).toEqual({
      tables: ['units'],
      actions: [{ action: 'patient.viewed', count: 1 }],
    });
    await expect(purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(31 * DAY))).rejects.toThrow(
      /mudou depois do retrato/,
    );

    // A rede pediu de novo (pedido aberto): espera a entrega ou o vencimento.
    await runInTenantTransaction(
      app,
      { tenantId: c.tenantId, userId: c.userId },
      (tx) =>
        tx.$executeRaw`
        INSERT INTO tenant_exports (tenant_id, requested_by, expires_at)
        VALUES (${c.tenantId}::uuid, ${c.userId}::uuid, now() + interval '30 days')`,
    );
    const again = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(again.blockers.map((x) => x.code)).toContain('export_in_progress');
    expect((await rowsOf(c.tenantId)).users).toBeGreaterThan(0);
  });

  it('a exportação de antes da impressão digital não serve para eliminar', async () => {
    const d = await createTenantFixture(app, 'd');
    const slug = await slugOf(d.tenantId);
    await deliverExport(d, at(1 * HOUR), at(2 * HOUR));
    await runInTenantTransaction(
      owner,
      { tenantId: d.tenantId },
      (tx) => tx.$executeRaw`UPDATE tenant_exports SET fingerprint = NULL WHERE tenant_id = ${d.tenantId}::uuid`,
    );
    await suspendTenant(owner, { slug, reason: REASON, operator: OPERATOR }, at(3 * HOUR));
    const check = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(check.blockers.map((x) => x.code)).toEqual(['export_without_fingerprint']);
  });

  it('exige o identificador repetido, e uma falha no meio desfaz tudo, com os gatilhos, o RLS e os índices de volta', async () => {
    const slug = await slugOf(a.tenantId);
    const before = await rowsOf(a.tenantId);
    const guardsBefore = await guards();

    await expect(
      purgeTenant(owner, { slug, operator: OPERATOR, confirm: 'outra-rede' }, at(31 * DAY)),
    ).rejects.toBeInstanceOf(PlatformRefusedError);

    await expect(
      purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(31 * DAY), {
        afterDelete: async (tx) => {
          const [left] = await tx.$queryRaw<{ n: number; tmp: number }[]>`
            SELECT (SELECT count(*)::int FROM patients WHERE tenant_id = ${a.tenantId}::uuid) AS n,
                   (SELECT count(*)::int FROM pg_class WHERE relname LIKE 'sl_purge_tmp_%') AS tmp`;
          expect(left?.n).toBe(0);
          // As chaves estrangeiras sem índice ganharam um, só nesta transação.
          expect(left?.tmp).toBeGreaterThan(0);
          throw new Error('falha simulada no meio da eliminação');
        },
      }),
    ).rejects.toThrow(/falha simulada/);

    expect(await rowsOf(a.tenantId)).toEqual(before);
    expect(await guards()).toEqual(guardsBefore);
    const [row] = await owner.$queryRaw<{ purged_at: Date | null }[]>`
      SELECT purged_at FROM tenants WHERE id = ${a.tenantId}::uuid`;
    expect(row?.purged_at).toBeNull();
    expect(await owner.platformEvent.count({ where: { tenantId: a.tenantId, action: 'tenant.purged' } })).toBe(0);
  });

  it('elimina todos os dados da rede, sem tocar na outra, e deixa só a linha da rede e a auditoria da plataforma', async () => {
    const slug = await slugOf(a.tenantId);
    const otherBefore = await rowsOf(b.tenantId);
    const guardsBefore = await guards();
    const total = Object.entries(await rowsOf(a.tenantId))
      .filter(([table]) => table !== 'tenants')
      .reduce((sum, [, n]) => sum + n, 0);

    const result = await purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(31 * DAY));
    expect(result).toMatchObject({ tenantId: a.tenantId, rows: total, tables: TENANT_TABLES.length - 1 });

    const after = await rowsOf(a.tenantId);
    for (const table of TENANT_TABLES) expect(after[table], table).toBe(table === 'tenants' ? 1 : 0);
    expect(await rowsOf(b.tenantId)).toEqual(otherBefore);
    expect(await guards()).toEqual(guardsBefore);

    const [tenant] = await owner.$queryRaw<{ status: string; purged_at: Date | null }[]>`
      SELECT status, purged_at FROM tenants WHERE id = ${a.tenantId}::uuid`;
    expect(tenant).toEqual({ status: 'inactive', purged_at: at(31 * DAY) });
    const [event] = await owner.platformEvent.findMany({
      where: { tenantId: a.tenantId, action: 'tenant.purged' },
      select: { operator: true, details: true },
    });
    expect(event).toMatchObject({
      operator: OPERATOR,
      details: { slug, rows: total, tables: TENANT_TABLES.length - 1 },
    });
    expect(Object.keys(event!.details as object).sort()).toEqual(
      ['deliveredAt', 'exportId', 'exportReadyAt', 'rows', 'slug', 'tables'].sort(),
    );

    // As travas de "só inclusão" continuam valendo para a outra rede, até para o dono.
    expect(
      await dbError(
        runInTenantTransaction(
          owner,
          { tenantId: b.tenantId },
          (tx) => tx.$executeRaw`DELETE FROM audit_events WHERE tenant_id = ${b.tenantId}::uuid`,
        ),
      ),
    ).toMatch(/audit_events é somente inserção/);
  });

  it('a rede eliminada não volta: a eliminação, a reativação e as outras operações recusam, e o banco também', async () => {
    const slug = await slugOf(a.tenantId);
    await expect(purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug })).rejects.toThrow(
      /já teve os dados eliminados/,
    );
    await expect(checkTenantPurge(owner, { slug, operator: OPERATOR })).rejects.toBeInstanceOf(PlatformRefusedError);
    await expect(reactivateTenant(owner, { slug, operator: OPERATOR })).rejects.toThrow(/eliminados/);
    expect(
      await dbError(
        runInTenantTransaction(
          owner,
          { tenantId: a.tenantId },
          (tx) =>
            tx.$executeRaw`
            UPDATE tenants SET status = 'active', suspended_at = NULL, suspend_reason = NULL
            WHERE id = ${a.tenantId}::uuid`,
        ),
      ),
    ).toMatch(/tenants_purged_check/);
    const listed = await listTenants(owner, OPERATOR);
    expect(listed.find((x) => x.slug === slug)).toMatchObject({ purgedAt: at(31 * DAY), units: 0, activeUsers: 0 });
  });
});
