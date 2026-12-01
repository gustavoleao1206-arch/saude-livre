import { AUDIT_ACTIONS } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  listTenants,
  PlatformRefusedError,
  reactivateTenant,
  setTenantDomain,
  suspendTenant,
} from '../../src/scripts/platform/platform-ops.js';
import {
  ALLOWED_AFTER_EXPORT,
  compareFingerprint,
  type ExportFingerprint,
  takeFingerprint,
} from '../../src/scripts/platform/tenant-export/fingerprint.js';
import {
  checkTenantPurge,
  CLOSE_MIN_SUSPENDED_MINUTES,
  closeTenant,
  PURGE_DAYS_AFTER_DELIVERY,
  purgeTenant,
} from '../../src/scripts/platform/tenant-purge.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData, TENANT_TABLES } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';
import { createFullTenantFixture, type FullTenantFixture } from '../support/full-tenant.js';

// Encerramento da rede (ADR-0034): o lacre (a exportação entregue conferida contra o banco, com a rede suspensa) e a
// eliminação dos dados 30 dias depois da confirmação do recebimento (decisão M15-6 A).

const OPERATOR = 'Operador Fictício da Plataforma';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REASON = 'Encerramento do contrato (fictício)';

describe('encerramento e eliminação da rede (M15-6, ADR-0034)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: FullTenantFixture;
  let b: FullTenantFixture;
  let c: TenantFixture;
  let d: TenantFixture;
  let e: TenantFixture;
  let f: TenantFixture;
  /** A hora "zero": o arquivo é gerado 1 hora depois, entregue com 2 e a rede suspensa com 3. */
  let t0: number;
  const at = (offset: number) => new Date(t0 + offset);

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
  const tenantRow = async (tenantId: string) => {
    const [row] = await owner.$queryRaw<
      { status: string; closed_at: Date | null; closing_export_id: string | null; purged_at: Date | null }[]
    >`SELECT status, closed_at, closing_export_id, purged_at FROM tenants WHERE id = ${tenantId}::uuid`;
    return row!;
  };

  /**
   * O ciclo da exportação como no uso real: pedida pelo administrador, gerada (com a impressão digital do retrato, como
   * a `exportTenant` tira) e entregue, com um download.
   */
  const deliverExport = async (x: TenantFixture, readyAt: Date, deliveredAt: Date) => {
    const id = await runInTenantTransaction(app, { tenantId: x.tenantId, userId: x.userId }, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO tenant_exports (tenant_id, requested_by, requested_at, expires_at)
        VALUES (${x.tenantId}::uuid, ${x.userId}::uuid, ${new Date(readyAt.getTime() - HOUR)},
                ${new Date(readyAt.getTime() + 30 * DAY)})
        RETURNING id`;
      return row!.id;
    });
    await runInTenantTransaction(owner, { tenantId: x.tenantId }, async (tx) => {
      const fingerprint = await takeFingerprint(tx, x.tenantId);
      await tx.$executeRaw`
        UPDATE tenant_exports SET status = 'delivered', ready_at = ${readyAt}, file_name = 'exportacao-teste.zip',
          file_size = 1024, file_sha256 = ${'a'.repeat(64)}, chunk_count = 1, table_count = 100, row_count = 1000,
          downloads = 1, last_download_at = ${deliveredAt}, delivered_at = ${deliveredAt},
          delivered_by = ${x.userId}::uuid, fingerprint = ${JSON.stringify(fingerprint)}::jsonb
        WHERE id = ${id}::uuid`;
    });
    return id;
  };
  const fingerprintOf = async (exportId: string, tenantId: string) => {
    const [row] = await runInTenantTransaction(
      owner,
      { tenantId },
      (tx) =>
        tx.$queryRaw<{ fingerprint: ExportFingerprint }[]>`
        SELECT fingerprint FROM tenant_exports WHERE id = ${exportId}::uuid`,
    );
    return row!.fingerprint;
  };
  const audit = (x: TenantFixture, action: string, occurredAt: Date) =>
    runInTenantTransaction(owner, { tenantId: x.tenantId }, (tx) =>
      tx.auditEvent.create({
        data: { tenantId: x.tenantId, occurredAt, action, outcome: 'success', actorUserId: x.userId },
      }),
    );
  /** Entrega, suspensão e lacre, como no uso real (o lacre 10 minutos depois da suspensão). */
  const closeFlow = async (x: TenantFixture) => {
    const slug = await slugOf(x.tenantId);
    await deliverExport(x, at(1 * HOUR), at(2 * HOUR));
    await suspendTenant(owner, { slug, reason: REASON, operator: OPERATOR }, at(3 * HOUR));
    const result = await closeTenant(owner, { slug, operator: OPERATOR }, at(3 * HOUR + 10 * MINUTE));
    expect(result.kind).toBe('closed');
    return slug;
  };

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createFullTenantFixture(app, owner, 'a');
    b = await createFullTenantFixture(app, owner, 'b');
    c = await createTenantFixture(app, 'c');
    d = await createTenantFixture(app, 'd');
    e = await createTenantFixture(app, 'e');
    f = await createTenantFixture(app, 'f');
    t0 = Date.now();
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('listas fechadas: as ações aceitas depois do arquivo existem, e as tabelas sem tenant_id são as conhecidas', async () => {
    const known = new Set<string>(AUDIT_ACTIONS);
    for (const action of ALLOWED_AFTER_EXPORT) expect(known.has(action), action).toBe(true);
    // Consultas também são registro da rede: depois do arquivo, recusam.
    expect(ALLOWED_AFTER_EXPORT.has('patient.viewed')).toBe(false);
    expect(ALLOWED_AFTER_EXPORT.has('fiscal.document_xml_downloaded')).toBe(false);
    // Uma tabela nova sem tenant_id ficaria fora da exportação, da impressão e da eliminação: precisa de classificação.
    const rows = await owner.$queryRaw<{ relname: string }[]>`
      SELECT relname FROM pg_class c
      WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
        AND NOT EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid = c.oid AND x.attname = 'tenant_id')
      ORDER BY relname`;
    expect(rows.map((r) => r.relname)).toEqual(['_prisma_migrations', 'login_attempts', 'permissions', 'tenants']);
  });

  it('o lacre: sem exportação entregue recusa; ativa, suspende e manda esperar; depois confere e lacra', async () => {
    const slug = await slugOf(a.tenantId);
    await expect(closeTenant(owner, { slug, operator: OPERATOR }, at(1 * HOUR))).rejects.toThrow(
      /Nenhuma exportação completa/,
    );
    const exportId = await deliverExport(a, at(1 * HOUR), at(2 * HOUR));

    const first = await closeTenant(owner, { slug, operator: OPERATOR }, at(3 * HOUR));
    expect(first).toEqual({
      kind: 'wait',
      suspendedNow: true,
      retryAt: at(3 * HOUR + CLOSE_MIN_SUSPENDED_MINUTES * MINUTE),
    });
    expect((await tenantRow(a.tenantId)).status).toBe('inactive');
    expect(await closeTenant(owner, { slug, operator: OPERATOR }, at(3 * HOUR + 2 * MINUTE))).toMatchObject({
      kind: 'wait',
      suspendedNow: false,
    });

    const sealed = await closeTenant(owner, { slug, operator: OPERATOR }, at(3 * HOUR + 10 * MINUTE));
    expect(sealed).toEqual({
      kind: 'closed',
      closedAt: at(3 * HOUR + 10 * MINUTE),
      exportId,
      eligibleAt: at(2 * HOUR + PURGE_DAYS_AFTER_DELIVERY * DAY),
    });
    expect(await tenantRow(a.tenantId)).toMatchObject({
      status: 'inactive',
      closed_at: at(3 * HOUR + 10 * MINUTE),
      closing_export_id: exportId,
    });
    expect(await owner.platformEvent.count({ where: { tenantId: a.tenantId, action: 'tenant.closed' } })).toBe(1);

    await expect(closeTenant(owner, { slug, operator: OPERATOR })).rejects.toThrow(/já está encerrada/);
    // A rede encerrada só aceita a reativação (que desfaz o lacre) e a eliminação.
    await expect(setTenantDomain(owner, { slug, hostname: 'rede-a.example.com', operator: OPERATOR })).rejects.toThrow(
      /encerrada/,
    );
  });

  it('a rede suspensa não recebe mais nada do webhook do WhatsApp; a ativa recebe', async () => {
    const providerId = async (x: TenantFixture) => {
      const [row] = await runInTenantTransaction(
        owner,
        { tenantId: x.tenantId },
        (tx) =>
          tx.$queryRaw<{ id: string }[]>`
          SELECT provider_message_id AS id FROM outbound_message_events
          WHERE tenant_id = ${x.tenantId}::uuid AND kind = 'sent' LIMIT 1`,
      );
      return row!.id;
    };
    const lookup = async (id: string) =>
      app.$queryRaw<{ tenant_id: string }[]>`SELECT tenant_id::text FROM outbound_message_by_provider_id(${id}::text)`;
    expect(await lookup(await providerId(a))).toEqual([]);
    expect(await lookup(await providerId(b))).toEqual([{ tenant_id: b.tenantId }]);
  });

  it('o lacre aceita a entrega do arquivo e o acesso de quem confirma; a reativação desfaz o lacre', async () => {
    const slug = await slugOf(c.tenantId);
    await deliverExport(c, at(1 * HOUR), at(2 * HOUR));
    // A entrega, a entrada e a recuperação do acesso de quem confirma não mudam dado da rede.
    await audit(c, 'tenant_export.downloaded', at(90 * MINUTE));
    await audit(c, 'auth.login_succeeded', at(95 * MINUTE));
    await audit(c, 'user.password_reset_by_admin', at(96 * MINUTE));
    await runInTenantTransaction(
      owner,
      { tenantId: c.tenantId },
      (tx) =>
        tx.$executeRaw`UPDATE users SET last_login_at = now(), must_change_password = true,
        temporary_password_expires_at = now() + interval '72 hours' WHERE tenant_id = ${c.tenantId}::uuid`,
    );
    await suspendTenant(owner, { slug, reason: REASON, operator: OPERATOR }, at(3 * HOUR));
    expect((await closeTenant(owner, { slug, operator: OPERATOR }, at(3 * HOUR + 10 * MINUTE))).kind).toBe('closed');

    expect(await reactivateTenant(owner, { slug, operator: OPERATOR })).toMatchObject({ unsealed: true });
    expect(await tenantRow(c.tenantId)).toMatchObject({ status: 'active', closed_at: null, closing_export_id: null });
    const check = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(check.blockers.map((x) => x.code)).toEqual(expect.arrayContaining(['tenant_active', 'not_closed']));
  });

  it('o lacre recusa quando a rede mudou depois do retrato, com auditoria ou sem, e a rede fica suspensa', async () => {
    const slug = await slugOf(d.tenantId);
    const exportId = await deliverExport(d, at(1 * HOUR), at(2 * HOUR));
    const fingerprint = await fingerprintOf(exportId, d.tenantId);
    // Uma gravação sem auditoria (como a de uma rotina ou de um webhook), uma consulta auditada, uma consulta só nos
    // "vistos recentemente" e uma linha de auditoria com hora anterior ao retrato gravada depois dele.
    await runInTenantTransaction(owner, { tenantId: d.tenantId }, async (tx) => {
      await tx.$executeRaw`UPDATE units SET name = name || ' (renomeada)' WHERE tenant_id = ${d.tenantId}::uuid`;
      await tx.$executeRaw`
        INSERT INTO patient_recent_views (tenant_id, user_id, patient_id, viewed_at)
        VALUES (${d.tenantId}::uuid, ${d.userId}::uuid, ${d.patientId}::uuid, now())
        ON CONFLICT (tenant_id, user_id, patient_id) DO UPDATE SET viewed_at = now()`;
    });
    await audit(d, 'patient.viewed', at(100 * MINUTE));
    await audit(d, 'sale.confirmed', new Date(new Date(fingerprint.takenAt).getTime() - 10 * MINUTE));
    await suspendTenant(owner, { slug, reason: REASON, operator: OPERATOR }, at(3 * HOUR));

    const result = await closeTenant(owner, { slug, operator: OPERATOR }, at(3 * HOUR + 10 * MINUTE));
    expect(result).toEqual({
      kind: 'changed',
      exportId,
      diff: {
        tables: ['audit_events', 'patient_recent_views', 'units'],
        actions: [{ action: 'patient.viewed', count: 1 }],
      },
    });
    expect(await tenantRow(d.tenantId)).toMatchObject({ status: 'inactive', closed_at: null });

    // Estrutura estrita: uma tabela nova com linha da rede e uma coluna nova recusam (numa transação desfeita no fim).
    await expect(
      runInTenantTransaction(owner, { tenantId: d.tenantId }, async (tx) => {
        await tx.$executeRawUnsafe(`CREATE TABLE purge_test_new (tenant_id uuid NOT NULL, x int)`);
        await tx.$executeRaw`INSERT INTO purge_test_new (tenant_id, x) VALUES (${d.tenantId}::uuid, 1)`;
        await tx.$executeRawUnsafe(`ALTER TABLE suppliers ADD COLUMN purge_test_col int`);
        const diff = await compareFingerprint(tx, d.tenantId, fingerprint);
        expect(diff.tables).toEqual(expect.arrayContaining(['purge_test_new', 'suppliers']));
        throw new Error('desfaz');
      }),
    ).rejects.toThrow(/desfaz/);
  });

  it('a eliminação recusa: antes do prazo, e com ação de pessoa da rede depois do lacre', async () => {
    const slug = await slugOf(a.tenantId);
    const early = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(10 * DAY));
    expect(early.blockers.map((x) => x.code)).toEqual(['too_early']);
    await expect(purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(10 * DAY))).rejects.toThrow(
      /termina em/,
    );

    const slugE = await closeFlow(e);
    await audit(e, 'patient.updated', at(5 * HOUR));
    const check = await checkTenantPurge(owner, { slug: slugE, operator: OPERATOR }, at(31 * DAY));
    expect(check.blockers.map((x) => x.code)).toEqual(['activity_after_close']);
    expect(check.activityAfterClose).toEqual([{ action: 'patient.updated', count: 1 }]);
  });

  it('confere de novo com as travas: o que entra entre a conferência e as travas recusa, sem apagar nada', async () => {
    const slug = await closeFlow(f);
    const before = await rowsOf(f.tenantId);
    await expect(
      purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(31 * DAY), {
        afterPreCheck: async () => {
          await audit(f, 'patient.updated', at(5 * HOUR));
        },
      }),
    ).rejects.toThrow(/depois do lacre/);
    const after = await rowsOf(f.tenantId);
    expect({ ...after, audit_events: after.audit_events! - 1 }).toEqual(before);
  });

  it('com uma tabela em uso por outra sessão, desiste sem esperar e sem apagar nada', async () => {
    const slug = await slugOf(a.tenantId);
    const before = await rowsOf(a.tenantId);
    const guardsBefore = await guards();
    const other = createOwnerClient(1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    const holder = runInTenantTransaction(
      other,
      { tenantId: b.tenantId },
      async (tx) => {
        await tx.$executeRawUnsafe(`LOCK TABLE units IN ROW EXCLUSIVE MODE`);
        holding();
        await gate;
      },
      { timeout: 30_000 },
    );
    try {
      await held;
      await expect(
        purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(31 * DAY), {
          lock: { attempts: 2, pauseMs: 50 },
        }),
      ).rejects.toThrow(/em uso/);
    } finally {
      release();
      await holder;
      await other.$disconnect();
    }
    expect(await rowsOf(a.tenantId)).toEqual(before);
    expect(await guards()).toEqual(guardsBefore);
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
        forceTemporaryIndexes: true,
        afterDelete: async (tx) => {
          const [left] = await tx.$queryRaw<{ n: number; tmp: number }[]>`
            SELECT (SELECT count(*)::int FROM patients WHERE tenant_id = ${a.tenantId}::uuid) AS n,
                   (SELECT count(*)::int FROM pg_class WHERE relname LIKE 'sl_purge_tmp_%') AS tmp`;
          expect(left?.n).toBe(0);
          expect(left?.tmp).toBeGreaterThan(0);
          throw new Error('falha simulada no meio da eliminação');
        },
      }),
    ).rejects.toThrow(/falha simulada/);

    expect(await rowsOf(a.tenantId)).toEqual(before);
    expect(await guards()).toEqual(guardsBefore);
    expect((await tenantRow(a.tenantId)).purged_at).toBeNull();
    expect(await owner.platformEvent.count({ where: { tenantId: a.tenantId, action: 'tenant.purged' } })).toBe(0);
  });

  it('elimina todos os dados da rede, sem tocar na outra, e deixa só a linha da rede e a auditoria da plataforma', async () => {
    const slug = await slugOf(a.tenantId);
    const ready = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(ready.blockers).toEqual([]);
    // Todas as tabelas da rede, pelo catálogo do banco (a auditoria da plataforma fica de fora).
    expect(ready.tables.map((x) => x.table).sort()).toEqual(TENANT_TABLES.filter((x) => x !== 'tenants').sort());

    const otherBefore = await rowsOf(b.tenantId);
    const guardsBefore = await guards();
    const total = Object.entries(await rowsOf(a.tenantId))
      .filter(([table]) => table !== 'tenants')
      .reduce((sum, [, n]) => sum + n, 0);

    const result = await purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(31 * DAY), {
      forceTemporaryIndexes: true,
    });
    expect(result).toMatchObject({ tenantId: a.tenantId, rows: total, tables: TENANT_TABLES.length - 1 });
    expect(result.temporaryIndexes).toBeGreaterThan(0);

    const after = await rowsOf(a.tenantId);
    for (const table of TENANT_TABLES) expect(after[table], table).toBe(table === 'tenants' ? 1 : 0);
    expect(await rowsOf(b.tenantId)).toEqual(otherBefore);
    expect(await guards()).toEqual(guardsBefore);

    expect(await tenantRow(a.tenantId)).toMatchObject({ status: 'inactive', purged_at: at(31 * DAY) });
    const [event] = await owner.platformEvent.findMany({
      where: { tenantId: a.tenantId, action: 'tenant.purged' },
      select: { operator: true, details: true },
    });
    expect(event).toMatchObject({
      operator: OPERATOR,
      details: { slug, rows: total, tables: TENANT_TABLES.length - 1 },
    });
    expect(Object.keys(event!.details as object).sort()).toEqual(
      ['deliveredAt', 'exportId', 'exportReadyAt', 'rows', 'slug', 'tables', 'temporaryIndexes'].sort(),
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

  it('a rede eliminada não volta: a eliminação, o lacre, a reativação e o banco recusam', async () => {
    const slug = await slugOf(a.tenantId);
    await expect(purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug })).rejects.toThrow(
      /já teve os dados eliminados/,
    );
    await expect(checkTenantPurge(owner, { slug, operator: OPERATOR })).rejects.toBeInstanceOf(PlatformRefusedError);
    await expect(closeTenant(owner, { slug, operator: OPERATOR })).rejects.toThrow(/já teve os dados eliminados/);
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
    ).toMatch(/tenants_purged_check|tenants_closed_check/);
    const listed = await listTenants(owner, OPERATOR);
    expect(listed.find((x) => x.slug === slug)).toMatchObject({ purgedAt: at(31 * DAY), units: 0, activeUsers: 0 });
  });
});
