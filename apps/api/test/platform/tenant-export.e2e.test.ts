import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CSRF_HEADER, CSRF_HEADER_VALUE, type TenantExport, type TenantExportList } from '@sl/contracts';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { buildBootstrapPlan } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import { createTenant, listTenants, PlatformRefusedError } from '../../src/scripts/platform/platform-ops.js';
import { ExportDecryptError } from '../../src/scripts/platform/tenant-export/build-export.js';
import { ExportClassificationError, planColumns } from '../../src/scripts/platform/tenant-export/export-catalog.js';
import { startClosing } from '../../src/scripts/platform/tenant-close.js';
import {
  compareFingerprint,
  type ExportFingerprint,
  FINGERPRINT_VERSION,
} from '../../src/scripts/platform/tenant-export/fingerprint.js';
import { exportTenant } from '../../src/scripts/platform/tenant-export/run-export.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createTestApp, expectProblem, expectStatus, signIn, TestBrowser, type TestApp } from '../support/auth-app.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { semearFamilia } from '../support/patients.js';
import { parseExportCsv, readZipAes } from '../support/zip-aes-reader.js';

// M15a e M15c (ADR-0027): a exportação completa da rede, do pedido do administrador à confirmação do recebimento.

const OPERATOR = 'Operador Fictício da Plataforma';
/** O 7-Zip da máquina, quando existe (na CI, a conferência fica com o leitor dos testes). */
const SEVEN_ZIP = spawnSync('7zz', ['i'], { stdio: 'ignore' }).status === 0 ? '7zz' : null;

describe('exportação da rede (M15a e M15c, ADR-0027)', () => {
  let owner: PrismaClient;
  let appDb: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let slug: string;
  let admin: TestBrowser;
  let key: { DATA_ENCRYPTION_KEY: string };

  /** Baixa o arquivo como o web: cookies, CSRF e o corpo binário. */
  const download = (browser: TestBrowser, id: string) =>
    request(t.app.getHttpServer())
      .get(`/api/v1/tenant-exports/${id}/file`)
      .set('X-Forwarded-For', browser.ip)
      .set('User-Agent', browser.userAgent)
      .set(
        'Cookie',
        [...browser.cookies].map(([name, value]) => `${name}=${value}`),
      )
      .set(CSRF_HEADER, CSRF_HEADER_VALUE)
      .buffer(true)
      .parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
      });
  /** Resposta de erro do download: o corpo binário volta a ser o Problem em JSON. */
  const asProblem = (res: request.Response): request.Response => {
    res.body = JSON.parse((res.body as Buffer).toString('utf8')) as unknown;
    return res;
  };

  const requestExport = async (browser = admin): Promise<TenantExport> => {
    const res = await browser.post('/tenant-exports', { confirm: true });
    expectStatus(res, 201);
    return res.body as TenantExport;
  };
  const chunks = async (exportId: string) => {
    const [row] = await runInTenantTransaction(
      owner,
      { tenantId: net.tenantId },
      (tx) =>
        tx.$queryRaw<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM tenant_export_chunks WHERE export_id = ${exportId}::uuid`,
    );
    return row?.n ?? 0;
  };
  const auditActions = async () =>
    (
      await runInTenantTransaction(owner, { tenantId: net.tenantId }, (tx) =>
        tx.auditEvent.findMany({
          where: { tenantId: net.tenantId, action: { startsWith: 'tenant_export.' } },
          orderBy: { id: 'asc' },
          select: { action: true, actorUserId: true },
        }),
      )
    ).map((e) => e.action);

  beforeAll(async () => {
    owner = createOwnerClient();
    appDb = createAppClient();
    t = await createTestApp();
    key = { DATA_ENCRYPTION_KEY: t.env.DATA_ENCRYPTION_KEY };
  });

  beforeEach(async () => {
    net = await seedNetwork(owner);
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    slug = row!.slug;
    admin = await signInAdmin(t, net);
  });

  afterAll(async () => {
    await t?.close();
    await appDb?.$disconnect();
    await owner?.$disconnect();
  });

  it('do pedido à entrega: pedida pela rede, gerada pela plataforma, cifrada, completa e sem segredos', async () => {
    const familia = await semearFamilia(admin, 'Exportação');
    // Outra rede no mesmo banco: nada dela pode sair na exportação desta.
    const other = await createTenant(
      owner,
      buildBootstrapPlan({
        tenantName: 'Rede B Fictícia',
        cnpj: '11.444.777/0001-61',
        corporateName: 'Rede B Vacinas Ltda',
        unitName: 'Unidade B Centro',
        unitCode: 'b-01',
        unitCity: 'Arapiraca',
        unitUf: 'al',
        adminEmail: 'admin@rede-b.test',
      }),
      { operator: OPERATOR },
    );

    // Sem pedido da rede, a plataforma não exporta.
    await expect(
      exportTenant(owner, { slug, requestId: randomUUID(), operator: OPERATOR }, key),
    ).rejects.toBeInstanceOf(PlatformRefusedError);

    const requested = await requestExport();
    expect(requested).toMatchObject({ status: 'requested', file: null, downloads: 0, maxDownloads: 5 });
    expect(requested.requested.userId).toBe(net.admin.id);
    expectProblem(await admin.post('/tenant-exports', { confirm: true }), 409, 'tenant_export.already_open');
    expectProblem(await admin.post('/tenant-exports', {}), 400, 'validation_failed');
    expectProblem(await download(admin, requested.id).then(asProblem), 409, 'tenant_export.not_ready');

    // A listagem da plataforma mostra o código do pedido (sem dado de negócio).
    const listed = await listTenants(owner, OPERATOR);
    expect(listed.find((r) => r.slug === slug)?.exportRequestId).toBe(requested.id);
    expect(listed.find((r) => r.slug !== slug)?.exportRequestId).toBeNull();

    const generated = await exportTenant(owner, { slug, requestId: requested.id, operator: OPERATOR }, key);
    expect(generated.password).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){5}$/);
    await expect(
      exportTenant(owner, { slug, requestId: requested.id, operator: OPERATOR }, key),
    ).rejects.toBeInstanceOf(PlatformRefusedError);

    const list = (await admin.get('/tenant-exports')).body as TenantExportList;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: requested.id,
      status: 'ready',
      file: { name: generated.fileName, size: generated.bytes, sha256: generated.sha256, rows: generated.rows },
    });
    // A senha não aparece em nenhuma resposta da API.
    expect(JSON.stringify(list)).not.toContain(generated.password);

    const res = await download(admin, requested.id);
    expectStatus(res, 200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${generated.fileName}"`);
    const zip = res.body as Buffer;
    expect(zip.length).toBe(generated.bytes);
    expect(createHash('sha256').update(zip).digest('hex')).toBe(generated.sha256);
    // Cifrado: nem o CPF nem o nome aparecem às claras no arquivo.
    expect(zip.includes(Buffer.from(familia.maeCpf))).toBe(false);
    expect(zip.includes(Buffer.from(familia.nomeMae))).toBe(false);

    if (SEVEN_ZIP) {
      const dir = mkdtempSync(join(tmpdir(), 'sl-export-'));
      try {
        writeFileSync(join(dir, generated.fileName), zip, { mode: 0o600 });
        const opened = spawnSync(SEVEN_ZIP, ['t', `-p${generated.password}`, join(dir, generated.fileName)], {
          encoding: 'utf8',
        });
        expect(opened.status, opened.stdout).toBe(0);
        expect(opened.stdout).toMatch(/Everything is Ok/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const files = new Map(readZipAes(zip, generated.password).map((f) => [f.name, f.content.toString('utf8')]));
    expect([...files.keys()]).toEqual(expect.arrayContaining(['manifesto.json', 'LEIA-ME.txt', 'dados/patients.csv']));
    // Segredos e controles técnicos não saem.
    for (const name of [
      'sessions',
      'trusted_devices',
      'calendar_feeds',
      'password_reset_tokens',
      'mfa_totp',
      'mfa_recovery_codes',
      'idempotency_keys',
      'tenant_export_chunks',
    ]) {
      expect(files.has(`dados/${name}.csv`)).toBe(false);
    }
    const everything = [...files.values()].join('\n');
    expect(everything).not.toContain('$argon2');
    // O nome dos índices cegos só aparece no LEIA-ME e no manifesto, na lista do que ficou de fora.
    const data = [...files]
      .filter(([name]) => name.startsWith('dados/'))
      .map(([, content]) => content)
      .join('\n');
    expect(data).not.toContain('cpf_index');

    const patients = parseExportCsv(files.get('dados/patients.csv')!);
    expect(patients.header).toEqual(expect.arrayContaining(['id', 'cpf', 'cns', 'foreign_document']));
    expect(patients.header).not.toContain('cpf_ciphertext');
    const cpfAt = patients.header.indexOf('cpf');
    const idAt = patients.header.indexOf('id');
    const mother = patients.rows.find((r) => r[idAt] === familia.maeId)!;
    expect(mother[cpfAt]).toBe(familia.maeCpf);
    const child = patients.rows.find((r) => r[idAt] === familia.filhoId)!;
    expect(child[cpfAt]).toBeNull();

    const users = parseExportCsv(files.get('dados/users.csv')!);
    expect(users.header).not.toContain('password_hash');
    const emails = users.rows.map((r) => r[users.header.indexOf('email')]);
    expect(emails).toContain(net.admin.email);
    expect(emails).not.toContain('admin@rede-b.test');
    const tenants = parseExportCsv(files.get('dados/tenants.csv')!);
    expect(tenants.rows.map((r) => r[tenants.header.indexOf('id')])).toEqual([net.tenantId]);
    expect(everything).not.toContain(other.tenant.id);

    // O manifesto confere com cada CSV (linhas e SHA-256) e lista o que ficou de fora.
    const manifest = JSON.parse(files.get('manifesto.json')!) as {
      rede: { id: string };
      tabelas: { arquivo: string; linhas: number; sha256: string }[];
      tabelasForaDaExportacao: { tabela: string }[];
    };
    expect(manifest.rede.id).toBe(net.tenantId);
    for (const table of manifest.tabelas) {
      const csv = files.get(table.arquivo)!;
      expect(createHash('sha256').update(csv, 'utf8').digest('hex')).toBe(table.sha256);
      expect(parseExportCsv(csv).rows).toHaveLength(table.linhas);
    }
    expect(manifest.tabelas.reduce((n, t2) => n + t2.linhas, 0)).toBe(generated.rows);
    expect(manifest.tabelasForaDaExportacao.map((x) => x.tabela)).toEqual(
      expect.arrayContaining(['sessions', 'mfa_totp', 'tenant_export_chunks', 'platform_events']),
    );
    expect(files.get('LEIA-ME.txt')).toContain('7-Zip');
    // A tabela do que o WhatsApp mandou durante o encerramento é explicada, com o SAIR como oposição.
    expect(files.get('LEIA-ME.txt')).toContain('dados/held_message_events.csv');
    expect(files.get('LEIA-ME.txt')).toMatch(/opt_out \(SAIR: a pessoa NÃO QUER MAIS/);

    // A auditoria da plataforma só tem números; a da rede, o caminho inteiro.
    const [event] = await owner.platformEvent.findMany({ where: { action: 'tenant.exported' } });
    expect(event).toMatchObject({ operator: OPERATOR, tenantId: net.tenantId });
    expect(JSON.stringify(event!.details)).not.toContain(familia.maeCpf);
    expect(JSON.stringify(event!.details)).not.toContain(generated.password);

    // Confirmar o recebimento apaga o arquivo do servidor.
    const confirmed = await admin.post(`/tenant-exports/${requested.id}/confirm`);
    expectStatus(confirmed, 200);
    expect(confirmed.body).toMatchObject({ status: 'delivered', file: null, downloads: 1 });
    expect(await chunks(requested.id)).toBe(0);
    expectProblem(await download(admin, requested.id).then(asProblem), 409, 'tenant_export.not_ready');
    expect(await auditActions()).toEqual([
      'tenant_export.requested',
      'tenant_export.generated',
      'tenant_export.downloaded',
      'tenant_export.delivered',
    ]);
    // Entregue: a rede pode pedir outra.
    await requestExport();
  });

  it('a exportação final, da rede em encerramento, grava a impressão digital; a comum, não (ADR-0034)', async () => {
    await semearFamilia(admin, 'Impressão');
    const fingerprintOf = (id: string) =>
      runInTenantTransaction(owner, { tenantId: net.tenantId }, async (tx) => {
        const [row] = await tx.$queryRaw<{ fingerprint: ExportFingerprint | null }[]>`
          SELECT fingerprint FROM tenant_exports WHERE id = ${id}::uuid`;
        return row!.fingerprint;
      });
    // A exportação comum não é conferida por ninguém: sem impressão (e sem o tempo de tirá-la).
    const comum = await requestExport();
    expect((await exportTenant(owner, { slug, requestId: comum.id, operator: OPERATOR }, key)).final).toBe(false);
    expect(await fingerprintOf(comum.id)).toBeNull();
    expectStatus(await download(admin, comum.id), 200);
    expectStatus(await admin.post(`/tenant-exports/${comum.id}/confirm`), 200);

    // O começo do encerramento derruba as sessões; o administrador entra de novo (só para baixar e confirmar).
    await startClosing(owner, { slug, operator: OPERATOR }, new Date(Date.now() - 10 * 60_000));
    await signIn(admin, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew });
    const requested = await requestExport();
    const generated = await exportTenant(owner, { slug, requestId: requested.id, operator: OPERATOR }, key);
    expect(generated.final).toBe(true);
    const diff = () =>
      runInTenantTransaction(owner, { tenantId: net.tenantId }, async (tx) => {
        const [row] = await tx.$queryRaw<{ fingerprint: ExportFingerprint }[]>`
          SELECT fingerprint FROM tenant_exports WHERE id = ${requested.id}::uuid`;
        expect(row?.fingerprint.version).toBe(FINGERPRINT_VERSION);
        expect(row?.fingerprint.tables.patients?.rows).toBeGreaterThan(0);
        // Só nomes, contagens e resumos: nada de dado da rede.
        expect(JSON.stringify(row?.fingerprint)).not.toMatch(/Isolamento|Impressão/);
        return compareFingerprint(tx, net.tenantId, row!.fingerprint);
      });
    expect(await diff()).toMatchObject({ tables: [], actions: [] });
    // O banco garante que a API não lê a impressão (SELECT por coluna, sem ela).
    expect(
      await dbError(
        runInTenantTransaction(
          appDb,
          { tenantId: net.tenantId },
          (tx) => tx.$queryRaw`SELECT fingerprint FROM tenant_exports WHERE id = ${requested.id}::uuid`,
        ),
      ),
    ).toMatch(/permission denied/);

    expectStatus(await download(admin, requested.id), 200);
    expectStatus(await admin.post(`/tenant-exports/${requested.id}/confirm`), 200);
    expect(await diff()).toMatchObject({ tables: [], actions: [] });

    // As telas não gravam na rede em encerramento; uma gravação de fora (que furasse o congelamento) aparece.
    expectProblem(
      await admin.post('/consent-terms', {
        purpose: 'vaccination_reminders',
        body: 'Termo novo depois da exportação. Texto de demonstração, sem validade jurídica.',
      }),
      403,
      'access.forbidden',
    );
    await runInTenantTransaction(
      owner,
      { tenantId: net.tenantId },
      (tx) => tx.$executeRaw`UPDATE units SET name = name || ' (renomeada)' WHERE tenant_id = ${net.tenantId}::uuid`,
    );
    expect(await diff()).toMatchObject({ tables: ['units'], actions: [] });
  });

  it('outra rede não vê, não baixa nem cancela; quem não tem a permissão não entra', async () => {
    const requested = await requestExport();
    const generated = await exportTenant(owner, { slug, requestId: requested.id, operator: OPERATOR }, key);
    const other = await createTenant(
      owner,
      buildBootstrapPlan({
        tenantName: 'Rede C Fictícia',
        cnpj: '11.222.333/0001-81',
        corporateName: 'Rede C Vacinas Ltda',
        unitName: 'Unidade C Centro',
        unitCode: 'c-01',
        unitCity: 'Penedo',
        unitUf: 'al',
        adminEmail: 'admin@rede-c.test',
      }),
      { operator: OPERATOR },
    );
    const otherAdmin = new TestBrowser(t);
    await signIn(otherAdmin, t.clock, {
      email: 'admin@rede-c.test',
      password: other.credentials.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    expect(((await otherAdmin.get('/tenant-exports')).body as TenantExportList).items).toEqual([]);
    const stolen = await download(otherAdmin, requested.id);
    expectProblem(asProblem(stolen), 404, 'resource.not_found');
    expectProblem(await otherAdmin.post(`/tenant-exports/${requested.id}/cancel`), 404, 'resource.not_found');
    expectProblem(await otherAdmin.post(`/tenant-exports/${requested.id}/confirm`), 404, 'resource.not_found');
    // O pedido da outra rede não serve para exportar esta (nem o contrário).
    await expect(
      exportTenant(owner, { slug: other.tenant.slug, requestId: requested.id, operator: OPERATOR }, key),
    ).rejects.toBeInstanceOf(PlatformRefusedError);

    const reception = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(await reception.get('/tenant-exports'), 403, 'access.forbidden');
    expectProblem(await reception.post('/tenant-exports', { confirm: true }), 403, 'access.forbidden');
    const noPermission = await download(reception, requested.id);
    expect(noPermission.status).toBe(403);

    // Sem o CSRF, o download não sai (um link de outro site não baixa em nome do administrador).
    const noCsrf = await admin.get(`/tenant-exports/${requested.id}/file`, { csrf: false });
    expectProblem(noCsrf, 403, 'auth.csrf_failed');

    // O sl_app nunca grava o arquivo nem muda o tamanho ou o resumo (privilégio por coluna).
    for (const sql of [
      `INSERT INTO tenant_export_chunks (tenant_id, export_id, seq, data) VALUES ('${net.tenantId}', '${requested.id}', 999, '\\x00')`,
      `UPDATE tenant_export_chunks SET data = '\\x00' WHERE export_id = '${requested.id}'`,
      `UPDATE tenant_exports SET file_sha256 = repeat('0', 64) WHERE id = '${requested.id}'`,
      `DELETE FROM tenant_exports WHERE id = '${requested.id}'`,
    ]) {
      await expect(
        runInTenantTransaction(appDb, { tenantId: net.tenantId }, (tx) => tx.$executeRawUnsafe(sql)),
      ).rejects.toThrow(/permission denied/);
    }
    expect(generated.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('cancelar apaga o arquivo; o vencimento apaga e libera outro pedido; o limite de downloads vale', async () => {
    const first = await requestExport();
    // Confirmar antes de baixar: recusado.
    await exportTenant(owner, { slug, requestId: first.id, operator: OPERATOR }, key);
    expectProblem(await admin.post(`/tenant-exports/${first.id}/confirm`), 409, 'tenant_export.not_downloaded');
    for (let i = 0; i < 5; i++) expectStatus(await download(admin, first.id), 200);
    const limit = await download(admin, first.id);
    expectProblem(asProblem(limit), 429, 'tenant_export.download_limit_reached');
    const canceled = await admin.post(`/tenant-exports/${first.id}/cancel`);
    expectStatus(canceled, 200);
    expect(canceled.body).toMatchObject({ status: 'canceled', file: null });
    expect(await chunks(first.id)).toBe(0);
    expectProblem(await admin.post(`/tenant-exports/${first.id}/cancel`), 409, 'tenant_export.not_open');

    // Pronta e vencida: a limpeza operacional apaga o arquivo e marca vencida.
    const second = await requestExport();
    await exportTenant(owner, { slug, requestId: second.id, operator: OPERATOR }, key);
    expect(await chunks(second.id)).toBeGreaterThan(0);
    await runInTenantTransaction(
      owner,
      { tenantId: net.tenantId },
      (tx) =>
        tx.$executeRaw`UPDATE tenant_exports SET expires_at = now() - interval '1 minute' WHERE id = ${second.id}::uuid`,
    );
    const [expired] = await appDb.$queryRaw<{ n: bigint }[]>`SELECT expire_tenant_exports() AS n`;
    expect(Number(expired!.n)).toBe(1);
    expect(await chunks(second.id)).toBe(0);
    const items = ((await admin.get('/tenant-exports')).body as TenantExportList).items;
    expect(items.find((i) => i.id === second.id)).toMatchObject({ status: 'expired', file: null });
    await requestExport();
    expect(await auditActions()).toContain('tenant_export.canceled');
  });

  it('falha fechada: chave errada ou coluna sem classificação não geram nada', async () => {
    await semearFamilia(admin, 'Chave');
    const requested = await requestExport();
    await expect(
      exportTenant(
        owner,
        { slug, requestId: requested.id, operator: OPERATOR },
        { DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64') },
      ),
    ).rejects.toBeInstanceOf(ExportDecryptError);
    expect(await chunks(requested.id)).toBe(0);
    const items = ((await admin.get('/tenant-exports')).body as TenantExportList).items;
    expect(items[0]).toMatchObject({ status: 'requested' });
    expect(await owner.platformEvent.count({ where: { action: 'tenant.exported' } })).toBe(0);

    expect(() => planColumns('patients', [{ name: 'new_secret_column', type: 'text' }])).toThrow(
      ExportClassificationError,
    );
    expect(() => planColumns('units', [{ name: 'photo', type: 'bytea' }])).toThrow(/units\.photo/);
    expect(
      planColumns('users', [
        { name: 'password_hash', type: 'text' },
        { name: 'email', type: 'text' },
      ]),
    ).toEqual([{ source: 'email', as: 'email', type: 'text', decrypt: null }]);

    // Rede suspensa: o administrador não entraria para baixar; o comando recusa.
    await runInTenantTransaction(owner, { tenantId: net.tenantId }, (tx) =>
      tx.tenant.update({
        where: { id: net.tenantId },
        data: { status: 'inactive', suspendedAt: new Date(), suspendReason: 'Teste fictício' },
      }),
    );
    await expect(
      exportTenant(owner, { slug, requestId: requested.id, operator: OPERATOR }, key),
    ).rejects.toBeInstanceOf(PlatformRefusedError);
  });
});
