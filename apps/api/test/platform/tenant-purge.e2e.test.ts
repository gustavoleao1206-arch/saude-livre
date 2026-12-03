import { AUDIT_ACTIONS } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedPermissionCatalog } from '../../src/core/access/permission-catalog.js';
import { tenantStillActive } from '../../src/core/tenancy/tenant-active.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { Prisma, type PrismaClient } from '../../src/generated/prisma/client.js';
import { runAdminRecovery } from '../../src/scripts/recover/run-recovery.js';
import {
  listTenants,
  PlatformRefusedError,
  reactivateTenant,
  setTenantDomain,
  setTenantLimits,
  suspendTenant,
} from '../../src/scripts/platform/platform-ops.js';
import { closeTenant, PURGE_DAYS_AFTER_DELIVERY, startClosing } from '../../src/scripts/platform/tenant-close.js';
import {
  ALLOWED_AFTER_EXPORT,
  compareFingerprint,
  type ExportFingerprint,
  FINGERPRINT_VERSION,
  takeFingerprint,
} from '../../src/scripts/platform/tenant-export/fingerprint.js';
import { confirmAddendum, generateAddendum, maskPhone } from '../../src/scripts/platform/tenant-addendum.js';
import {
  checkTenantPurge,
  PURGE_STEPS,
  purgeStructureProblems,
  purgeTenant,
  PurgeInterruptedError,
  SMALL_PARENT_TABLES,
} from '../../src/scripts/platform/tenant-purge.js';
import { readZipAes } from '../support/zip-aes-reader.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';
import { createFullTenantFixture, type FullTenantFixture } from '../support/full-tenant.js';

// Encerramento da rede (ADR-0034, quarta versão): o começo (a rede não recebe dado novo), o lacre (a exportação final
// conferida contra o banco) e a eliminação sem DDL, em etapas retomáveis, 30 dias depois da confirmação do recebimento
// (decisão M15-6 A). As rotinas, o webhook e as telas na rede em encerramento estão em tenant-closing.e2e.test.ts.

const OPERATOR = 'Operador Fictício da Plataforma';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('encerramento e eliminação da rede (M15-6, ADR-0034)', () => {
  let owner: PrismaClient;
  /**
   * Outro processo da plataforma (outro operador ao mesmo tempo). Os ganchos rodam dentro da transação do comando, e
   * `runInTenantTransaction` com o mesmo cliente reaproveitaria a transação aberta: a corrida precisa de outra conexão.
   */
  let other: PrismaClient;
  let app: PrismaClient;
  let a: FullTenantFixture;
  let b: FullTenantFixture;
  let c: TenantFixture;
  let d: TenantFixture;
  let e: TenantFixture;
  let f: TenantFixture;
  let g: TenantFixture;
  /** Redes pequenas dos testes da quarta revisão: a conferência da impressão no começo e as corridas e prazos. */
  let h: TenantFixture;
  let i: TenantFixture;
  let j: TenantFixture;
  let k: TenantFixture;
  let l: TenantFixture;
  /**
   * A hora "zero" (o relógio de verdade no começo). O encerramento começa 1 hora antes; o retrato da exportação final
   * é tirado pelo relógio do banco (agora), a entrega 1 minuto depois e o lacre 2 minutos depois.
   */
  let t0: number;
  const at = (offset: number) => new Date(t0 + offset);

  const slugOf = async (tenantId: string) => {
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${tenantId}::uuid`;
    return row!.slug;
  };
  /** As tabelas da rede pelo catálogo (como a eliminação as vê), menos a auditoria da plataforma. */
  const catalogTables = async () =>
    (
      await owner.$queryRaw<{ relname: string }[]>`
        SELECT c.relname FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> 'platform_events'
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id')
        ORDER BY 1`
    ).map((r) => r.relname);
  /** Linhas da rede em cada tabela de rede (pelo papel dono, com o contexto da rede). */
  const rowsOf = async (tenantId: string) => {
    const tables = await catalogTables();
    return runInTenantTransaction(owner, { tenantId }, async (tx) => {
      const out: Record<string, number> = {};
      for (const table of tables) {
        const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`,
          tenantId,
        );
        out[table] = row?.n ?? -1;
      }
      return out;
    });
  };
  /** Os gatilhos, o RLS forçado, as políticas e os índices de todas as tabelas: a eliminação não mexe em nada disso. */
  const guards = async () =>
    owner.$queryRaw<{ name: string; state: string }[]>`
      SELECT c.relname || '.' || t.tgname AS name, t.tgenabled::text AS state
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
      UNION ALL
      SELECT relname || ' (rls forçado)', relforcerowsecurity::text FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
      UNION ALL
      SELECT tablename || '.' || policyname || ' (política)', cmd FROM pg_policies WHERE schemaname = 'public'
      UNION ALL
      SELECT i.indexrelid::regclass::text || ' (índice)', i.indrelid::regclass::text FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid WHERE c.relnamespace = 'public'::regnamespace
      ORDER BY 1`;
  const tenantRow = async (tenantId: string) => {
    const [row] = await owner.$queryRaw<
      {
        status: string;
        closing_started_at: Date | null;
        closed_at: Date | null;
        closing_export_id: string | null;
        purge_started_at: Date | null;
        purged_at: Date | null;
      }[]
    >`SELECT status, closing_started_at, closed_at, closing_export_id, purge_started_at, purged_at
      FROM tenants WHERE id = ${tenantId}::uuid`;
    return row!;
  };
  const audit = (x: TenantFixture, action: string, occurredAt: Date, actor: boolean) =>
    runInTenantTransaction(owner, { tenantId: x.tenantId }, (tx) =>
      tx.auditEvent.create({
        data: { tenantId: x.tenantId, occurredAt, action, outcome: 'success', actorUserId: actor ? x.userId : null },
      }),
    );
  const start = async (x: TenantFixture, when = at(-HOUR)) =>
    startClosing(owner, { slug: await slugOf(x.tenantId), operator: OPERATOR }, when);

  /**
   * A exportação final como no uso real: pedida pelo administrador, gerada no retrato REPEATABLE READ (com a impressão
   * digital, como a `exportTenant` tira na rede em encerramento) e entregue, com um download. `takenAt` é o relógio do
   * banco (agora), uma hora depois do começo do encerramento dos testes.
   */
  const finalExport = async (x: TenantFixture, deliveredAt = at(MINUTE)) => {
    const id = await runInTenantTransaction(app, { tenantId: x.tenantId, userId: x.userId }, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO tenant_exports (tenant_id, requested_by, requested_at, expires_at)
        VALUES (${x.tenantId}::uuid, ${x.userId}::uuid, ${at(-30 * MINUTE)}, ${at(30 * DAY)})
        RETURNING id`;
      return row!.id;
    });
    await runInTenantTransaction(
      owner,
      { tenantId: x.tenantId },
      async (tx) => {
        const fingerprint = await takeFingerprint(tx, x.tenantId);
        await tx.$executeRaw`
          UPDATE tenant_exports SET status = 'delivered', ready_at = ${new Date(fingerprint.takenAt)},
            file_name = 'exportacao-teste.zip', file_size = 1024, file_sha256 = ${'a'.repeat(64)}, chunk_count = 1,
            table_count = 100, row_count = 1000, downloads = 1, last_download_at = ${deliveredAt},
            delivered_at = ${deliveredAt}, delivered_by = ${x.userId}::uuid,
            fingerprint = ${JSON.stringify(fingerprint)}::jsonb
          WHERE id = ${id}::uuid`;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return id;
  };
  /** Começo, exportação final e lacre, como no uso real. */
  const closeFlow = async (x: TenantFixture) => {
    const slug = await slugOf(x.tenantId);
    await start(x);
    const exportId = await finalExport(x);
    const result = await closeTenant(owner, { slug, operator: OPERATOR }, at(2 * MINUTE));
    expect(result).toMatchObject({ kind: 'closed', exportId });
    return slug;
  };
  const jobTenants = async () =>
    (await app.$queryRaw<{ id: string }[]>`SELECT t::text AS id FROM job_tenant_ids() AS t`).map((r) => r.id);

  beforeAll(async () => {
    owner = createOwnerClient();
    other = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createFullTenantFixture(app, owner, 'a');
    b = await createFullTenantFixture(app, owner, 'b');
    c = await createTenantFixture(app, 'c');
    d = await createTenantFixture(app, 'd');
    e = await createTenantFixture(app, 'e');
    f = await createTenantFixture(app, 'f');
    g = await createTenantFixture(app, 'g');
    h = await createTenantFixture(app, 'h');
    i = await createTenantFixture(app, 'i');
    j = await createTenantFixture(app, 'j');
    k = await createTenantFixture(app, 'k');
    l = await createTenantFixture(app, 'l');
    t0 = Date.now();
  });

  afterAll(async () => {
    await app?.$disconnect();
    await other?.$disconnect();
    await owner?.$disconnect();
  });

  it('listas fechadas: as ações aceitas existem, e as tabelas sem tenant_id são as conhecidas', async () => {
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

  it('a lista da eliminação: toda tabela de rede, uma vez, na ordem das chaves, com as políticas e os gatilhos', async () => {
    const flat = PURGE_STEPS.flat();
    expect(new Set(flat).size).toBe(flat.length);
    expect([...flat].sort()).toEqual(await catalogTables());
    // A redefinição de senha (ADR-0035) sai antes das pessoas, como toda tabela que aponta para elas.
    const step = (t: string) => PURGE_STEPS.findIndex((group) => group.includes(t));
    expect(step('password_reset_tokens')).toBeLessThan(step('users'));
    expect(step('held_message_events')).toBeLessThan(step('outbound_messages'));
    expect(await runInTenantTransaction(owner, { tenantId: a.tenantId }, (tx) => purgeStructureProblems(tx))).toEqual(
      [],
    );
    // Toda chave estrangeira para uma tabela que cresce com o uso tem índice que a conferência dela usa (a coluna na
    // frente, sem condição ou só com "não nulo"): sem ele, a eliminação leria a tabela de baixo a cada linha apagada.
    const unindexed = await owner.$queryRaw<{ fk: string }[]>`
      WITH tt AS (
        SELECT c.oid, c.relname FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> 'platform_events'
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id'))
      SELECT rel.relname || '.' || con.conname || ' -> ' || ref.relname AS fk
      FROM pg_constraint con JOIN tt rel ON rel.oid = con.conrelid JOIN tt ref ON ref.oid = con.confrelid
      WHERE con.contype = 'f' AND rel.oid <> ref.oid AND NOT (ref.relname = ANY(${[...SMALL_PARENT_TABLES]}::text[]))
        AND NOT EXISTS (
          SELECT 1 FROM pg_index i
          WHERE i.indrelid = con.conrelid
            AND (i.indpred IS NULL OR pg_get_expr(i.indpred, i.indrelid) =
                 '(' || (SELECT a.attname FROM pg_attribute a
                         WHERE a.attrelid = con.conrelid AND a.attnum = con.conkey[cardinality(con.conkey)])
                     || ' IS NOT NULL)')
            AND (SELECT array_agg(u.k ORDER BY u.k) FROM unnest(i.indkey::int2[]) WITH ORDINALITY u(k, o)
                 WHERE u.o <= cardinality(con.conkey)) = (SELECT array_agg(k ORDER BY k) FROM unnest(con.conkey) k))
      ORDER BY 1`;
    expect(unindexed.map((r) => r.fk)).toEqual([]);
    // A6 da quarta revisão: o sl_app lê todas as colunas da exportação, menos a impressão digital (privilégio por coluna).
    const granted = await owner.$queryRaw<{ column: string }[]>`
      SELECT column_name AS "column" FROM information_schema.column_privileges
      WHERE table_schema = 'public' AND table_name = 'tenant_exports' AND grantee = 'sl_app' AND privilege_type = 'SELECT'
      ORDER BY 1`;
    const all = await owner.$queryRaw<{ column: string }[]>`
      SELECT column_name AS "column" FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'tenant_exports' ORDER BY 1`;
    expect(granted.map((c) => c.column)).toEqual(all.map((c) => c.column).filter((c) => c !== 'fingerprint'));
    // A7: o gatilho de DELETE só deixa de disparar na linha da rede em eliminação (a linha sem rede continua barrada).
    const [when] = await owner.$queryRaw<{ def: string }[]>`
      SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t WHERE t.tgname = 'audit_events_append_only_on_delete'`;
    expect(when!.def).toContain('(old.tenant_id = tenant_purge_target()) IS NOT TRUE');

    // Uma tabela de rede nova, uma tabela de outro schema apontando para a rede, um gatilho sem a exceção e uma política
    // a menos: a eliminação recusa (numa transação desfeita no fim).
    await expect(
      runInTenantTransaction(owner, { tenantId: a.tenantId }, async (tx) => {
        await tx.$executeRawUnsafe(`CREATE TABLE purge_test_new (tenant_id uuid NOT NULL, x int)`);
        await tx.$executeRawUnsafe(`CREATE SCHEMA purge_test_fora`);
        await tx.$executeRawUnsafe(
          `CREATE TABLE purge_test_fora.ref (tenant_id uuid, patient_id uuid,
             FOREIGN KEY (tenant_id, patient_id) REFERENCES public.patients (tenant_id, id))`,
        );
        await tx.$executeRawUnsafe(
          `CREATE TRIGGER purge_test_guard BEFORE DELETE ON suppliers FOR EACH ROW EXECUTE FUNCTION supplies_append_only()`,
        );
        await tx.$executeRawUnsafe(`DROP POLICY tenant_purge_delete ON units`);
        const problems = (await purgeStructureProblems(tx)).join(' ');
        expect(problems).toMatch(/fora da lista da eliminação \(PURGE_STEPS\): purge_test_new/);
        expect(problems).toMatch(/ref \(outro schema\)/);
        expect(problems).toMatch(/suppliers\.purge_test_guard/);
        expect(problems).toMatch(/sem as políticas da eliminação: [^.]*units/);
        throw new Error('desfaz');
      }),
    ).rejects.toThrow(/desfaz/);
  });

  it('a resposta do WhatsApp é única por rede: o SAIR digitado que bate em duas redes entra nas duas (A2)', async () => {
    // Como o webhook grava (sl_app): o mesmo id da resposta nas mensagens de duas redes. Antes, o índice global recusava
    // a segunda, e a oposição não entrava nela.
    const reply = (x: FullTenantFixture) =>
      runInTenantTransaction(
        app,
        { tenantId: x.tenantId },
        (tx) =>
          tx.$executeRaw`
            INSERT INTO outbound_message_events (tenant_id, message_id, kind, reply, provider, provider_message_id)
            VALUES (${x.tenantId}::uuid, ${x.outboundMessageId}::uuid, 'reply', 'opt_out', 'simulated',
                    'wamid.SAIR-DUAS-REDES')`,
      );
    expect(await reply(a)).toBe(1);
    expect(await reply(b)).toBe(1);
    // Na mesma rede, a resposta repetida (o WhatsApp reenvia) continua recusada pelo banco.
    expect(await dbError(reply(a))).toMatch(/outbound_message_events_reply_provider_key/);
    const indexes = await owner.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE tablename = 'outbound_message_events' AND indexname LIKE '%provider%' ORDER BY 1`;
    expect(indexes.map((i) => i.name)).toEqual([
      'outbound_message_events_reply_provider_key',
      'outbound_message_events_sent_provider_key',
    ]);
  });

  it('o seed de permissões pula a rede em encerramento; a reativação concede o que entrou nesse tempo (achado 6)', async () => {
    // Um código "novo" do catálogo: some de todas as redes e do catálogo, e o seed o introduz de novo.
    const code = 'admin.units.manage';
    const slugG = await slugOf(g.tenantId);
    // Os papéis da rede de teste são personalizados: o código novo só vai para os papéis do sistema (crio um em cada).
    for (const x of [f, g]) {
      await runInTenantTransaction(owner, { tenantId: x.tenantId }, async (tx) => {
        const role = await tx.role.create({
          data: {
            tenantId: x.tenantId,
            name: 'Administrador',
            scope: 'network',
            isSystem: true,
            systemKey: 'network_admin',
          },
        });
        await tx.rolePermission.create({
          data: { tenantId: x.tenantId, roleId: role.id, permissionCode: 'admin.users.manage' },
        });
      });
    }
    await start(g);
    const tenants = await owner.$queryRaw<{ id: string }[]>`SELECT id FROM tenants`;
    for (const { id } of tenants) {
      await runInTenantTransaction(owner, { tenantId: id }, (tx) =>
        tx.rolePermission.deleteMany({ where: { tenantId: id, permissionCode: code } }),
      );
    }
    await owner.$executeRaw`DELETE FROM permissions WHERE code = ${code}`;
    const grants = (tenantId: string) =>
      runInTenantTransaction(owner, { tenantId }, (tx) =>
        tx.rolePermission.count({ where: { tenantId, permissionCode: code } }),
      );
    const seeded = await seedPermissionCatalog(owner);
    expect(seeded.inserted).toContain(code);
    expect(seeded.granted.map((x) => x.tenantId)).toEqual([f.tenantId]);
    expect(await grants(f.tenantId)).toBe(1);
    expect(await grants(g.tenantId)).toBe(0);
    // A reativação (aqui, o cancelamento do encerramento) concede o código introduzido enquanto a rede estava parada.
    await owner.$executeRaw`UPDATE permissions SET introduced_at = ${at(-30 * MINUTE)} WHERE code = ${code}`;
    expect(await reactivateTenant(owner, { slug: slugG, operator: OPERATOR })).toMatchObject({
      canceledClosing: true,
      rolesGranted: 1,
    });
    expect(await grants(g.tenantId)).toBe(1);
  });

  it('o começo do encerramento: as rotinas, as filas e os comandos param; a rede continua ativa só para baixar', async () => {
    const slug = await slugOf(c.tenantId);
    expect(await jobTenants()).toContain(c.tenantId);
    const started = await start(c);
    expect(started).toMatchObject({ tenantId: c.tenantId, wasSuspended: false, sessionsRevoked: 1, requestId: null });
    expect(started.exportFrom).toEqual(at(-HOUR + 5 * MINUTE));
    expect(await tenantRow(c.tenantId)).toMatchObject({
      status: 'active',
      closing_started_at: at(-HOUR),
      closed_at: null,
    });
    // As rotinas e as filas pulam a rede, pela lista e pela conferência em cada transação.
    expect(await jobTenants()).not.toContain(c.tenantId);
    expect(await runInTenantTransaction(app, { tenantId: c.tenantId }, (tx) => tenantStillActive(tx, c.tenantId))).toBe(
      false,
    );
    // Nada grava dado novo da rede: os comandos da plataforma recusam (menos a exportação, o lacre e a reativação).
    await expect(start(c)).rejects.toThrow(/em encerramento/);
    await expect(setTenantDomain(owner, { slug, hostname: 'rede-c.example.com', operator: OPERATOR })).rejects.toThrow(
      /em encerramento/,
    );
    await expect(setTenantLimits(owner, { slug, operator: OPERATOR, units: 3 })).rejects.toThrow(/em encerramento/);
    await expect(suspendTenant(owner, { slug, reason: 'Teste fictício', operator: OPERATOR })).rejects.toThrow(
      /em encerramento/,
    );
    // Sem a exportação final, o lacre espera (e não grava nada).
    const waiting = await closeTenant(owner, { slug, operator: OPERATOR }, at(2 * MINUTE));
    expect(waiting.kind === 'wait' && waiting.message).toMatch(/Falta a exportação final/);

    // A reativação cancela o encerramento: as rotinas voltam.
    expect(await reactivateTenant(owner, { slug, operator: OPERATOR })).toMatchObject({
      canceledClosing: true,
      unsealed: false,
    });
    expect(await tenantRow(c.tenantId)).toMatchObject({ status: 'active', closing_started_at: null });
    expect(await jobTenants()).toContain(c.tenantId);

    // A rede suspensa que vai encerrar volta a aceitar o login, só para baixar e confirmar.
    await suspendTenant(owner, { slug, reason: 'Teste fictício', operator: OPERATOR });
    expect(await start(c)).toMatchObject({ wasSuspended: true });
    expect(await tenantRow(c.tenantId)).toMatchObject({ status: 'active' });
    expect(await jobTenants()).not.toContain(c.tenantId);
  });

  it('o lacre: o que mudou depois do retrato recusa sem gravar nada, e uma exportação final nova converge', async () => {
    const slug = await slugOf(d.tenantId);
    await start(d);
    const first = await finalExport(d);
    // Uma gravação sem auditoria (como a de uma rotina ou de um webhook) e uma consulta auditada.
    await runInTenantTransaction(owner, { tenantId: d.tenantId }, async (tx) => {
      await tx.$executeRaw`UPDATE units SET name = name || ' (renomeada)' WHERE tenant_id = ${d.tenantId}::uuid`;
    });
    await audit(d, 'patient.viewed', at(MINUTE), true);
    const changed = await closeTenant(owner, { slug, operator: OPERATOR }, at(2 * MINUTE));
    expect(changed).toMatchObject({
      kind: 'changed',
      exportId: first,
      // A consulta caiu na janela da auditoria: aparece pela ação, não pelo resumo da tabela.
      diff: { tables: ['units'], actions: [{ action: 'patient.viewed', count: 1 }] },
    });
    // Nada foi gravado: a rede continua em encerramento, sem lacre.
    expect(await tenantRow(d.tenantId)).toMatchObject({ status: 'active', closed_at: null });
    expect(await owner.platformEvent.count({ where: { tenantId: d.tenantId, action: 'tenant.closed' } })).toBe(0);

    // A rede não recebe dado novo enquanto isso: outra exportação final bate, e o lacre grava.
    const second = await finalExport(d, at(90 * 1000));
    const before = Date.now();
    const sealed = await closeTenant(owner, { slug, operator: OPERATOR }, at(2 * MINUTE));
    expect(sealed).toMatchObject({
      kind: 'closed',
      exportId: second,
      eligibleAt: new Date(at(90 * 1000).getTime() + PURGE_DAYS_AFTER_DELIVERY * DAY),
    });
    // O lacre vale pelo relógio do banco, no fim da comparação (C3 da quarta revisão), não pela hora do comando.
    const closedAt = sealed.kind === 'closed' ? sealed.closedAt : new Date(0);
    expect(closedAt.getTime()).toBeGreaterThanOrEqual(before - 1_000);
    expect(closedAt.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
    expect(await tenantRow(d.tenantId)).toMatchObject({
      status: 'inactive',
      closed_at: closedAt,
      closing_export_id: second,
    });
    const [event] = await owner.platformEvent.findMany({
      where: { tenantId: d.tenantId, action: 'tenant.closed' },
      select: { details: true },
    });
    // Só números: as contagens do lacre, que a eliminação confere de novo, e a prova da entrega (as iniciais de quem
    // confirmou, os downloads e os ids da auditoria, que a eliminação não apaga).
    const details = event!.details as { rows: Record<string, number>; deliveredBy: string; downloads: number };
    expect(details.rows).toMatchObject({ units: 1, patients: 2 });
    expect(details).toMatchObject({
      downloads: 1,
      deliveredBy: expect.stringMatching(/^[A-Z]\.( [A-Z]\.)*$/) as string,
    });
    await expect(closeTenant(owner, { slug, operator: OPERATOR })).rejects.toThrow(/já está encerrada/);
    await expect(setTenantDomain(owner, { slug, hostname: 'rede-d.example.com', operator: OPERATOR })).rejects.toThrow(
      /encerrada/,
    );

    // A reativação desfaz o lacre. Para encerrar de novo, a exportação antiga não serve: o lacre pede uma final nova,
    // tirada durante o encerramento novo (o prazo da eliminação conta da nova confirmação).
    expect(await reactivateTenant(owner, { slug, operator: OPERATOR })).toMatchObject({ unsealed: true });
    expect(await tenantRow(d.tenantId)).toMatchObject({ status: 'active', closed_at: null, closing_started_at: null });
    await startClosing(owner, { slug, operator: OPERATOR }, at(10 * MINUTE));
    const again = await closeTenant(owner, { slug, operator: OPERATOR }, at(20 * MINUTE));
    expect(again.kind === 'wait' && again.message).toMatch(/Falta a exportação final/);
  });

  it('a impressão: a situação "em processamento" das filas não é mudança, e a final é (ADR-0034, achado 14)', async () => {
    const [outbox] = await runInTenantTransaction(
      owner,
      { tenantId: a.tenantId },
      (tx) =>
        tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status FROM rnds_outbox WHERE tenant_id = ${a.tenantId}::uuid`,
    );
    expect(outbox?.status).toBe('pending');
    await expect(
      runInTenantTransaction(owner, { tenantId: a.tenantId }, async (tx) => {
        const fingerprint = await takeFingerprint(tx, a.tenantId);
        expect(fingerprint.version).toBe(FINGERPRINT_VERSION);
        expect(fingerprint.tables.held_message_events).toBeUndefined();
        // A reserva e a nova tentativa mexem só na situação transitória e nas colunas da tentativa.
        await tx.$executeRaw`
          UPDATE rnds_outbox SET status = 'processing', processing_started_at = now(), attempts = attempts + 1,
            last_error_code = 'timeout', updated_at = now()
          WHERE id = ${outbox!.id}::uuid`;
        await tx.$executeRaw`
          INSERT INTO held_message_events (tenant_id, message_id, kind) VALUES (${a.tenantId}::uuid,
            ${a.outboundMessageId}::uuid, 'read')`;
        expect((await compareFingerprint(tx, a.tenantId, fingerprint)).tables).toEqual([]);
        await tx.$executeRaw`
          UPDATE rnds_outbox SET status = 'confirmed', environment = 'simulated', external_id = 'registro-ficticio',
            confirmed_at = now(), processing_started_at = NULL
          WHERE id = ${outbox!.id}::uuid`;
        expect((await compareFingerprint(tx, a.tenantId, fingerprint)).tables).toEqual(['rnds_outbox']);
        throw new Error('desfaz');
      }),
    ).rejects.toThrow(/desfaz/);
  });

  it('a recuperação do administrador: na rede em encerramento só a senha e o MFA; na lacrada, nada', async () => {
    const slug = await slugOf(e.tenantId);
    await start(e);
    // O administrador da rede de teste não está no papel do sistema: a recuperação recriaria o papel e o vínculo, que
    // estão no arquivo. Recusa, e nada é gravado.
    const before = await rowsOf(e.tenantId);
    await expect(runAdminRecovery(owner, { email: e.email, tenantSlug: slug })).rejects.toThrow(
      /só pode redefinir a senha e o MFA/,
    );
    expect(await rowsOf(e.tenantId)).toEqual(before);

    await finalExport(e);
    expect((await closeTenant(owner, { slug, operator: OPERATOR }, at(2 * MINUTE))).kind).toBe('closed');
    await expect(runAdminRecovery(owner, { email: e.email, tenantSlug: slug })).rejects.toThrow(/está encerrada/);
  });

  it('a eliminação recusa: antes do prazo, ação depois do lacre (com ator ou sem) e linha gravada sem auditoria', async () => {
    const slugF = await closeFlow(f);
    const early = await checkTenantPurge(owner, { slug: slugF, operator: OPERATOR }, at(10 * DAY));
    expect(early.blockers.map((x) => x.code)).toEqual(['too_early']);
    await expect(purgeTenant(owner, { slug: slugF, operator: OPERATOR, confirm: slugF }, at(10 * DAY))).rejects.toThrow(
      /termina em/,
    );
    // O acesso de quem baixou, terminando logo depois do lacre (um pedido que passou pela porta antes da marca de
    // "lacrando"), passa; depois da folga, não. Uma gravação sem ator (rotina, webhook, comando) nunca passa.
    const closedF = (await tenantRow(f.tenantId)).closed_at!;
    await audit(f, 'tenant_export.downloaded', new Date(closedF.getTime() + MINUTE), true);
    expect((await checkTenantPurge(owner, { slug: slugF, operator: OPERATOR }, at(31 * DAY))).blockers).toEqual([]);
    await audit(f, 'auth.login_failed', new Date(closedF.getTime() + 20 * MINUTE), false);
    await audit(f, 'fiscal.document_authorized', at(5 * HOUR), false);
    const check = await checkTenantPurge(owner, { slug: slugF, operator: OPERATOR }, at(31 * DAY));
    expect(check.blockers.map((x) => x.code)).toEqual(['activity_after_close']);
    expect(check.activityAfterClose).toEqual([
      { action: 'auth.login_failed', count: 1 },
      { action: 'fiscal.document_authorized', count: 1 },
    ]);

    // Uma linha gravada depois do lacre com a hora de antes dele também aparece (pela hora da gravação, no id).
    const slugG = await closeFlow(g);
    await audit(g, 'patient.updated', at(-2 * HOUR), true);
    const backdated = await checkTenantPurge(owner, { slug: slugG, operator: OPERATOR }, at(31 * DAY));
    expect(backdated.activityAfterClose).toEqual([{ action: 'patient.updated', count: 1 }]);

    // Uma gravação sem auditoria depois do lacre (a situação de uma mensagem) aparece na contagem.
    const slugB = await closeFlow(b);
    await runInTenantTransaction(owner, { tenantId: b.tenantId }, (tx) =>
      tx.outboundMessageEvent.create({ data: { tenantId: b.tenantId, messageId: b.outboundMessageId, kind: 'read' } }),
    );
    const changed = await checkTenantPurge(owner, { slug: slugB, operator: OPERATOR }, at(31 * DAY));
    expect(changed.blockers.map((x) => x.code)).toEqual(['rows_changed_after_close']);
    // Uma linha a mais que no lacre (a rede b já tem a resposta do teste da resposta única por rede).
    expect(changed.rowsChanged).toHaveLength(1);
    const [diff] = changed.rowsChanged;
    expect(diff!.table).toBe('outbound_message_events');
    expect(diff!.now - diff!.sealed).toBe(1);
    await expect(purgeTenant(owner, { slug: slugB, operator: OPERATOR, confirm: slugB }, at(31 * DAY))).rejects.toThrow(
      /outra quantidade de linhas/,
    );
  });

  it('o lacre espera o envio em andamento; a eliminação confere de novo com a linha travada', async () => {
    const slug = await slugOf(a.tenantId);
    await start(a);
    // Uma mensagem reservada de novo, sem resultado: o resultado ainda vai ser gravado.
    await runInTenantTransaction(owner, { tenantId: a.tenantId }, (tx) =>
      tx.outboundMessageEvent.create({
        data: {
          tenantId: a.tenantId,
          messageId: a.outboundMessageId,
          kind: 'attempt',
          attempt: 2,
          provider: 'simulated',
          createdAt: at(MINUTE),
        },
      }),
    );
    await finalExport(a);
    const busy = await closeTenant(owner, { slug, operator: OPERATOR }, at(2 * MINUTE));
    expect(busy.kind === 'wait' && busy.message).toMatch(/1 mensagem\(ns\) em envio pelo WhatsApp/);
    // Uma NFS-e ou um registro da RNDS "em processamento", de qualquer idade, também esperam: preso, ficaria congelado
    // no arquivo e sumiria na eliminação (B4 da quarta revisão). Só a fila resolve.
    await runInTenantTransaction(
      owner,
      { tenantId: a.tenantId },
      (tx) => tx.$executeRaw`
        UPDATE rnds_outbox SET status = 'processing', processing_started_at = ${at(-HOUR)}
        WHERE tenant_id = ${a.tenantId}::uuid`,
    );
    const stuck = await closeTenant(owner, { slug, operator: OPERATOR }, at(12 * MINUTE));
    expect(stuck.kind === 'wait' && stuck.message).toMatch(/presa\(s\) há mais de 10 minutos.*tenant-reactivate/);
    await runInTenantTransaction(
      owner,
      { tenantId: a.tenantId },
      (tx) => tx.$executeRaw`
        UPDATE rnds_outbox SET status = 'pending', processing_started_at = NULL WHERE tenant_id = ${a.tenantId}::uuid`,
    );
    // Passados 10 minutos, a tentativa da mensagem venceu (a fila a devolveria): o lacre segue.
    expect((await closeTenant(owner, { slug, operator: OPERATOR }, at(12 * MINUTE))).kind).toBe('closed');

    // O que entra entre a conferência sem trava e o começo recusa, sem apagar nada (na rede lacrada no teste da
    // recuperação).
    const slugE = await slugOf(e.tenantId);
    const before = await rowsOf(e.tenantId);
    await expect(
      purgeTenant(owner, { slug: slugE, operator: OPERATOR, confirm: slugE }, at(31 * DAY), {
        afterPreCheck: async () => {
          await audit(e, 'patient.updated', at(5 * HOUR), true);
        },
      }),
    ).rejects.toThrow(/depois do lacre/);
    const after = await rowsOf(e.tenantId);
    expect({ ...after, audit_events: after.audit_events! - 1 }).toEqual(before);
    expect((await tenantRow(e.tenantId)).purge_started_at).toBeNull();
  });

  it('a oposição guardada depois da exportação final vai num adendo entregue antes da eliminação (B1)', async () => {
    const slug = await slugOf(a.tenantId);
    // Depois do lacre, a pessoa manda SAIR e outra situação chega: o webhook guarda.
    await runInTenantTransaction(
      owner,
      { tenantId: a.tenantId },
      (tx) => tx.$executeRaw`
        INSERT INTO held_message_events (tenant_id, message_id, kind, reply, provider_message_id)
        VALUES (${a.tenantId}::uuid, ${a.outboundMessageId}::uuid, 'reply', 'opt_out', 'wamid.SAIR-DEPOIS-DO-LACRE')`,
    );
    const blocked = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(blocked.blockers.map((x) => x.code)).toContain('opt_outs_not_delivered');
    expect(blocked.optOutsPending).toBe(1);
    expect(blocked.held).toMatchObject({ 'reply:opt_out': 1, delivered: 1 });

    // A plataforma gera o adendo cifrado só com as oposições; a rede recebe e a plataforma registra.
    const addendum = await generateAddendum(owner, { slug, operator: OPERATOR });
    expect(addendum.optOuts).toBe(1);
    const files = readZipAes(addendum.bytes, addendum.password);
    const csv = files.find((x) => x.name === 'oposicoes.csv')!.content.toString('utf8');
    expect(csv.startsWith('pessoa_id;nome;telefone;recebido_em;mensagem_id;resposta_whatsapp\r\n')).toBe(true);
    expect(csv).toContain(a.patientId);
    expect(csv).toContain('wamid.SAIR-DEPOIS-DO-LACRE');
    // O número vai mascarado (a pessoa da rede de teste não tem telefone).
    expect(maskPhone('5582988771122')).toBe('(82) *****-1122');
    expect(maskPhone('(82) 98877-1122')).toBe('(82) *****-1122');
    await expect(
      confirmAddendum(owner, { slug, operator: OPERATOR, addendumId: addendum.addendumId, receivedBy: 'X' }),
    ).rejects.toThrow(/quem recebeu/);
    await confirmAddendum(owner, {
      slug,
      operator: OPERATOR,
      addendumId: addendum.addendumId,
      receivedBy: 'Responsável Fictícia da Rede',
    });
    const released = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(released.optOutsPending).toBe(0);
    expect(released.blockers).toEqual([]);
  });

  it('a eliminação sem DDL: para no meio, a rede não volta, e o mesmo comando continua de onde parou', async () => {
    const slug = await slugOf(a.tenantId);
    const ready = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY));
    expect(ready.blockers).toEqual([]);
    // Todas as tabelas da rede, pelo catálogo do banco (a auditoria da plataforma fica de fora).
    expect(ready.tables.map((x) => x.table).sort()).toEqual(await catalogTables());

    const otherBefore = await rowsOf(b.tenantId);
    const guardsBefore = await guards();
    const total = Object.values(await rowsOf(a.tenantId)).reduce((sum, n) => sum + n, 0);

    // Para no meio (a conexão caiu, o prazo acabou): o que foi apagado fica apagado. Enquanto isso, as outras redes
    // leem e gravam nas mesmas tabelas sem esperar trava nenhuma (lock_timeout de 1 s): a eliminação não para o sistema.
    const half = Math.floor(PURGE_STEPS.length / 2);
    const others: string[] = [];
    await expect(
      purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(31 * DAY), {
        afterStep: async (index, tables) => {
          if (index === 3 || index === half - 1) {
            await runInTenantTransaction(app, { tenantId: c.tenantId, userId: c.userId }, async (tx) => {
              await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '1s'`);
              await tx.user.count();
              await tx.auditEvent.create({
                data: { tenantId: c.tenantId, action: 'patient.viewed', outcome: 'success', actorUserId: c.userId },
              });
            });
            others.push(...tables);
          }
          if (index === half) throw new Error('falha simulada no meio da eliminação');
        },
      }),
    ).rejects.toThrow(/falha simulada/);
    expect(others).toContain('audit_events');
    const middle = await rowsOf(a.tenantId);
    expect(middle[PURGE_STEPS[0]![0]!]).toBe(0);
    expect(middle.users).toBeGreaterThan(0);
    expect(await tenantRow(a.tenantId)).toMatchObject({ purge_started_at: at(31 * DAY), purged_at: null });
    expect(await guards()).toEqual(guardsBefore);

    // Sem volta: a reativação e o lacre recusam, e o banco também.
    await expect(reactivateTenant(owner, { slug, operator: OPERATOR })).rejects.toThrow(/começou em .* não tem volta/);
    await expect(closeTenant(owner, { slug, operator: OPERATOR })).rejects.toThrow(/sendo ou foi eliminada/);
    expect(
      await dbError(
        runInTenantTransaction(
          owner,
          { tenantId: a.tenantId },
          (tx) => tx.$executeRaw`
            UPDATE tenants SET status = 'active', suspended_at = NULL, suspend_reason = NULL, closing_started_at = NULL,
              closed_at = NULL, closing_export_id = NULL, purge_eligible_at = NULL
            WHERE id = ${a.tenantId}::uuid`,
        ),
      ),
    ).toMatch(/tenants_purge_check/);

    // B7 da quarta revisão: com o app.purge_tenant_id da rede que está DE FATO em eliminação, só o comando do dono, na
    // sessão dele, apaga. O sl_app, uma função SECURITY DEFINER chamada pelo sl_app e o dono fazendo de conta que é o
    // sl_app, não: o gatilho de "só inclusão" continua barrando.
    await owner.$executeRawUnsafe(`
      CREATE FUNCTION purge_test_definer(p_tenant uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
      SET search_path = pg_catalog, public, pg_temp AS $f$
      BEGIN
        DELETE FROM public.patients WHERE tenant_id = p_tenant;
        RETURN coalesce(tenant_purge_target()::text, 'nulo');
      END
      $f$`);
    await owner.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION purge_test_definer(uuid) TO sl_app`);
    try {
      const asApp = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
        app.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${a.tenantId}, true),
                                      set_config('app.purge_tenant_id', ${a.tenantId}, true)`;
          return fn(tx);
        });
      expect(await asApp((tx) => tx.$queryRaw`SELECT tenant_purge_target()::text AS id`)).toEqual([{ id: null }]);
      expect(
        await dbError(asApp((tx) => tx.$executeRaw`DELETE FROM patients WHERE tenant_id = ${a.tenantId}::uuid`)),
      ).toMatch(/permission denied|não são excluídos/);
      expect(await dbError(asApp((tx) => tx.$queryRaw`SELECT purge_test_definer(${a.tenantId}::uuid) AS r`))).toMatch(
        /cadastros de pessoas não são excluídos/,
      );
      const pretended = await dbError(
        owner.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL ROLE sl_app`);
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${a.tenantId}, true),
                                      set_config('app.purge_tenant_id', ${a.tenantId}, true)`;
          return tx.$executeRaw`DELETE FROM patients WHERE tenant_id = ${a.tenantId}::uuid`;
        }),
      );
      expect(pretended).toMatch(/permission denied|não são excluídos/);
    } finally {
      await owner.$executeRawUnsafe(`DROP FUNCTION purge_test_definer(uuid)`);
    }
    expect(middle.patients).toBeGreaterThan(0);
    expect((await rowsOf(a.tenantId)).patients).toBe(middle.patients);
    const resuming = await checkTenantPurge(owner, { slug, operator: OPERATOR }, at(32 * DAY));
    expect(resuming).toMatchObject({ purgeStartedAt: at(31 * DAY), blockers: [] });

    // O mesmo comando continua (e o VACUUM de cada etapa roda).
    const result = await purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug }, at(32 * DAY), {
      vacuumMinRows: 1,
    });
    expect(result).toMatchObject({ tenantId: a.tenantId, resumed: true });
    expect(result.vacuumed).toBeGreaterThan(0);
    const after = await rowsOf(a.tenantId);
    for (const [table, n] of Object.entries(after)) expect(n, table).toBe(0);
    expect(result.rows).toBe(Object.values(middle).reduce((sum, n) => sum + n, 0));
    expect(total).toBeGreaterThan(result.rows);
    expect(await rowsOf(b.tenantId)).toEqual(otherBefore);
    expect(await guards()).toEqual(guardsBefore);

    expect(await tenantRow(a.tenantId)).toMatchObject({ status: 'inactive', purged_at: at(32 * DAY) });
    const [event] = await owner.platformEvent.findMany({
      where: { tenantId: a.tenantId, action: 'tenant.purged' },
      select: { operator: true, details: true },
    });
    expect(event).toMatchObject({ operator: OPERATOR, details: { slug, resumed: true } });
    expect(Object.keys(event!.details as object).sort()).toEqual(
      ['exportId', 'resumed', 'rows', 'slug', 'tables', 'vacuumed'].sort(),
    );
  });

  it('o começo da eliminação confere a impressão de novo: um UPDATE sem auditoria depois do lacre recusa (B2)', async () => {
    const slugH = await closeFlow(h);
    const fingerprint = await runInTenantTransaction(owner, { tenantId: h.tenantId }, async (tx) => {
      const [row] = await tx.$queryRaw<{ fingerprint: ExportFingerprint }[]>`
        SELECT e.fingerprint FROM tenant_exports e JOIN tenants t ON t.closing_export_id = e.id
        WHERE t.id = ${h.tenantId}::uuid`;
      return row!.fingerprint;
    });
    // Uma coluna nova (um deploy entre o lacre e a eliminação) não recusa; sem a folga, recusaria.
    await expect(
      runInTenantTransaction(owner, { tenantId: h.tenantId }, async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE suppliers ADD COLUMN purge_test_col int`);
        expect(
          (await compareFingerprint(tx, h.tenantId, fingerprint, undefined, { allowNewColumns: true })).tables,
        ).toEqual([]);
        expect((await compareFingerprint(tx, h.tenantId, fingerprint)).tables).toEqual(['suppliers']);
        throw new Error('desfaz');
      }),
    ).rejects.toThrow(/desfaz/);

    // Um UPDATE sem auditoria e sem mudar a contagem passa pelas contagens, mas não pela impressão.
    await runInTenantTransaction(
      owner,
      { tenantId: h.tenantId },
      (tx) =>
        tx.$executeRaw`UPDATE units SET name = name || ' (depois do lacre)' WHERE tenant_id = ${h.tenantId}::uuid`,
    );
    expect((await checkTenantPurge(owner, { slug: slugH, operator: OPERATOR }, at(31 * DAY))).blockers).toEqual([]);
    await expect(purgeTenant(owner, { slug: slugH, operator: OPERATOR, confirm: slugH }, at(31 * DAY))).rejects.toThrow(
      /mudou depois do lacre \(units\)/,
    );
    expect((await tenantRow(h.tenantId)).purge_started_at).toBeNull();

    // B6: nem por fora do comando a eliminação começa antes do prazo gravado no lacre.
    expect(
      await dbError(
        runInTenantTransaction(
          owner,
          { tenantId: h.tenantId },
          (tx) => tx.$executeRaw`
            UPDATE tenants SET purge_started_at = purge_eligible_at - interval '1 day' WHERE id = ${h.tenantId}::uuid`,
        ),
      ),
    ).toMatch(/tenants_purge_check/);
  });

  it('as corridas: duas eliminações juntas, a eliminação contra a reativação e o lacre contra a reativação (C11)', async () => {
    // Duas eliminações da mesma rede ao mesmo tempo: uma elimina, a outra recusa sem apagar nada.
    const slugI = await closeFlow(i);
    const both = await Promise.allSettled([
      purgeTenant(owner, { slug: slugI, operator: OPERATOR, confirm: slugI }, at(31 * DAY)),
      purgeTenant(owner, { slug: slugI, operator: OPERATOR, confirm: slugI }, at(31 * DAY)),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(PlatformRefusedError);
    expect((await tenantRow(i.tenantId)).purged_at).not.toBeNull();
    expect(Object.values(await rowsOf(i.tenantId)).every((n) => n === 0)).toBe(true);

    // A reativação entre a conferência e o começo: a eliminação recusa, e a rede volta inteira.
    const slugJ = await closeFlow(j);
    const beforeJ = await rowsOf(j.tenantId);
    await expect(
      purgeTenant(owner, { slug: slugJ, operator: OPERATOR, confirm: slugJ }, at(31 * DAY), {
        afterPreCheck: async () => {
          await reactivateTenant(other, { slug: slugJ, operator: OPERATOR });
        },
      }),
    ).rejects.toThrow(/não está lacrado/);
    expect(await tenantRow(j.tenantId)).toMatchObject({ status: 'active', closed_at: null, purge_started_at: null });
    // A reativação concede os códigos introduzidos desde o começo do encerramento (menos 10 min). O relógio do teste é
    // anterior ao catálogo do banco de teste, então todos contam como novos e a semente idempotente acrescenta as
    // categorias financeiras do sistema; fora isso, nenhuma linha muda.
    const afterJ = await rowsOf(j.tenantId);
    expect(afterJ.finance_categories).toBeGreaterThanOrEqual(beforeJ.finance_categories!);
    expect({ ...afterJ, finance_categories: 0 }).toEqual({ ...beforeJ, finance_categories: 0 });

    // A reativação no meio do lacre (depois da comparação, antes de gravar): o lacre recusa e não grava nada.
    const slugK = await slugOf(k.tenantId);
    await start(k);
    await finalExport(k);
    await expect(
      closeTenant(owner, { slug: slugK, operator: OPERATOR }, at(2 * MINUTE), {
        beforeSeal: async () => {
          await reactivateTenant(other, { slug: slugK, operator: OPERATOR });
        },
      }),
    ).rejects.toThrow(/ao mesmo tempo/);
    expect(await tenantRow(k.tenantId)).toMatchObject({ status: 'active', closed_at: null, closing_started_at: null });
    expect(await owner.platformEvent.count({ where: { tenantId: k.tenantId, action: 'tenant.closed' } })).toBe(0);
  });

  it('o prazo vencido e a conexão caída no meio de uma etapa: a eliminação para e o mesmo comando termina (C11)', async () => {
    const slugL = await closeFlow(l);
    const users = (x: Record<string, number>) => x.users ?? 0;
    // O lote passa do prazo da transação (o Prisma a encerra): a etapa é desfeita, o que veio antes fica apagado.
    await expect(
      purgeTenant(owner, { slug: slugL, operator: OPERATOR, confirm: slugL }, at(31 * DAY), {
        stepTimeoutMs: 2_000,
        inBatch: async (_tx, tables) => {
          if (tables[0] === 'users') await new Promise((resolve) => setTimeout(resolve, 2_600));
        },
      }),
    ).rejects.toThrow(/users passou do prazo/);
    expect(await tenantRow(l.tenantId)).toMatchObject({ purge_started_at: at(31 * DAY), purged_at: null });
    expect(users(await rowsOf(l.tenantId))).toBeGreaterThan(0);
    expect((await rowsOf(l.tenantId)).audit_events).toBe(0);

    // A conexão cai no meio do lote: a etapa é desfeita.
    await expect(
      purgeTenant(owner, { slug: slugL, operator: OPERATOR, confirm: slugL }, at(32 * DAY), {
        inBatch: async (tx, tables) => {
          if (tables[0] === 'users') await tx.$queryRawUnsafe('SELECT pg_terminate_backend(pg_backend_pid())');
        },
      }),
    ).rejects.toBeInstanceOf(PurgeInterruptedError);
    expect(users(await rowsOf(l.tenantId))).toBeGreaterThan(0);

    // O mesmo comando termina.
    const done = await purgeTenant(owner, { slug: slugL, operator: OPERATOR, confirm: slugL }, at(32 * DAY));
    expect(done.resumed).toBe(true);
    expect(Object.values(await rowsOf(l.tenantId)).every((n) => n === 0)).toBe(true);
    expect((await tenantRow(l.tenantId)).purged_at).not.toBeNull();
  });

  it('o banco só deixa apagar a rede lacrada em eliminação, e só pelo comando do dono', async () => {
    // A outra rede (lacrada, sem a eliminação começada), mesmo com o app.purge_tenant_id dela: o gatilho barra.
    const asOwner = (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      owner.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${b.tenantId}, true),
                                    set_config('app.purge_tenant_id', ${b.tenantId}, true)`;
        return fn(tx);
      });
    expect(
      await dbError(asOwner((tx) => tx.$executeRaw`DELETE FROM audit_events WHERE tenant_id = ${b.tenantId}::uuid`)),
    ).toMatch(/audit_events é somente inserção/);
    expect(await asOwner((tx) => tx.$queryRaw`SELECT tenant_purge_target() AS id`)).toEqual([{ id: null }]);
    // O sl_app, mesmo com o contexto da eliminação, também não.
    expect(
      await dbError(
        app.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${b.tenantId}, true),
                                      set_config('app.purge_tenant_id', ${b.tenantId}, true)`;
          return tx.$executeRaw`DELETE FROM audit_events WHERE tenant_id = ${b.tenantId}::uuid`;
        }),
      ),
    ).toMatch(/permission denied|somente inserção/);
  });

  it('a rede eliminada não volta: a eliminação, o lacre, a reativação e o banco recusam', async () => {
    const slug = await slugOf(a.tenantId);
    await expect(purgeTenant(owner, { slug, operator: OPERATOR, confirm: slug })).rejects.toThrow(
      /já teve os dados eliminados/,
    );
    await expect(checkTenantPurge(owner, { slug, operator: OPERATOR })).rejects.toBeInstanceOf(PlatformRefusedError);
    await expect(closeTenant(owner, { slug, operator: OPERATOR })).rejects.toThrow(/sendo ou foi eliminada/);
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
    ).toMatch(/tenants_closed_check/);
    const listed = await listTenants(owner, OPERATOR);
    expect(listed.find((x) => x.slug === slug)).toMatchObject({ purgedAt: at(32 * DAY), units: 0, activeUsers: 0 });
  });
});
