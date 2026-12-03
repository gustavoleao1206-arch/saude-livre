import { randomBytes } from 'node:crypto';
import type { BrandSettings, PublicBrand, SessionContext } from '@sl/contracts';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { buildBootstrapPlan } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import { createTenant, PlatformRefusedError, setTenantDomain } from '../../src/scripts/platform/platform-ops.js';
import { exportTenant } from '../../src/scripts/platform/tenant-export/run-export.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createTestApp, expectProblem, expectStatus, TestBrowser, type TestApp } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { fakeJpeg, fakePng } from '../support/images.js';
import { readZipAes } from '../support/zip-aes-reader.js';

// M15d (decisão M15-4; ADR-0029): o nome e o logotipo da rede na sessão; a marca do endereço no login.

const OPERATOR = 'Operador Fictício da Plataforma';

describe('marca por rede (M15d, ADR-0029)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let slug: string;
  let admin: TestBrowser;

  /** Corpo binário (o logotipo) como o navegador recebe. */
  const binary = (path: string, browser?: TestBrowser, headers: Record<string, string> = {}) => {
    let req = request(t.app.getHttpServer()).get(`/api/v1${path}`);
    if (browser) {
      req = req.set('X-Forwarded-For', browser.ip).set(
        'Cookie',
        [...browser.cookies].map(([name, value]) => `${name}=${value}`),
      );
    }
    for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
    return req.buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (part: Buffer) => parts.push(part));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });
  };
  const putLogo = (bytes: Buffer, contentType: string, browser = admin) =>
    browser.put('/settings/brand/logo', bytes, { headers: { 'Content-Type': contentType } });
  const platformActions = async () =>
    (await owner.platformEvent.findMany({ orderBy: { id: 'asc' }, select: { action: true } })).map((e) => e.action);

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp({ env: { MAIL_PROVIDER: 'disabled' } });
  });

  beforeEach(async () => {
    net = await seedNetwork(owner);
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    slug = row!.slug;
    admin = await signInAdmin(t, net);
  });

  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it('nome de exibição e logotipo na sessão (barra e impressos), com cache versionado e auditoria', async () => {
    const initial = (await admin.get('/settings/brand')).body as BrandSettings;
    expect(initial).toMatchObject({ displayName: null, logo: null, domains: [] });
    let me = (await admin.get('/me')).body as SessionContext;
    expect(me.brand).toEqual({ name: me.tenant.name, logoUrl: null });
    expect(me.demonstration).toBe(true);

    expectStatus(await admin.patch('/settings/brand', { displayName: 'Clínica Fictícia Vacinas' }), 200);
    const png = fakePng(320, 96);
    const put = await putLogo(png, 'image/png');
    expectStatus(put, 200);
    const settings = put.body as BrandSettings;
    expect(settings.logo).toMatchObject({ contentType: 'image/png', size: png.length, width: 320, height: 96 });

    me = (await admin.get('/me')).body as SessionContext;
    expect(me.brand?.name).toBe('Clínica Fictícia Vacinas');
    expect(me.brand?.logoUrl).toBe(`/api/v1/brand/logo?v=${settings.logo!.sha256.slice(0, 16)}`);
    const logo = await binary(me.brand!.logoUrl!.replace('/api/v1', ''), admin);
    expectStatus(logo, 200);
    expect((logo.body as Buffer).equals(png)).toBe(true);
    expect(logo.headers['content-type']).toBe('image/png');
    expect(logo.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(logo.headers['x-content-type-options']).toBe('nosniff');
    const again = await binary('/brand/logo', admin, { 'If-None-Match': logo.headers.etag as string });
    expect(again.status).toBe(304);

    // Qualquer sessão completa da rede vê a marca; só o Administrador a muda.
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    expect(((await reception.get('/me')).body as SessionContext).brand?.name).toBe('Clínica Fictícia Vacinas');
    expectStatus(await binary('/brand/logo', reception), 200);
    expectProblem(await reception.get('/settings/brand'), 403, 'access.forbidden');
    expectProblem(await reception.patch('/settings/brand', { displayName: 'Invasão' }), 403, 'access.forbidden');
    expectProblem(await putLogo(png, 'image/png', reception), 403, 'access.forbidden');
    // Sem sessão, o logotipo da sessão não sai.
    expect((await binary('/brand/logo')).status).toBe(401);

    // Tirar o logotipo: a barra fica só com o nome.
    // Só com o SHA-256 do logotipo atual (como um If-Match).
    expectProblem(await admin.delete(`/settings/brand/logo?sha256=${'0'.repeat(64)}`), 404, 'resource.not_found');
    expectProblem(await admin.delete('/settings/brand/logo'), 400, 'validation_failed');
    const removed = await admin.delete(`/settings/brand/logo?sha256=${settings.logo!.sha256}`);
    expect((removed.body as BrandSettings).logo).toBeNull();
    expect((await binary('/brand/logo', admin)).status).toBe(404);
    expectStatus(await admin.patch('/settings/brand', { displayName: null }), 200);
    me = (await admin.get('/me')).body as SessionContext;
    expect(me.brand).toEqual({ name: me.tenant.name, logoUrl: null });

    const actions = await runInTenantTransaction(owner, { tenantId: net.tenantId }, (tx) =>
      tx.auditEvent.findMany({
        where: { tenantId: net.tenantId, action: { startsWith: 'settings.brand' } },
        orderBy: { id: 'asc' },
        select: { action: true },
      }),
    );
    expect(actions.map((a) => a.action)).toEqual([
      'settings.brand_updated',
      'settings.brand_logo_updated',
      'settings.brand_logo_removed',
      'settings.brand_updated',
    ]);
  });

  it('recusa SVG, tipo que não bate com os bytes, imagem pequena demais e arquivo grande demais', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expectProblem(await putLogo(svg, 'image/svg+xml'), 422, 'brand.logo_invalid');
    expectProblem(await putLogo(svg, 'image/png'), 422, 'brand.logo_invalid');
    expectProblem(await putLogo(fakePng(64, 64), 'image/jpeg'), 422, 'brand.logo_invalid');
    expectProblem(await putLogo(fakePng(8, 8), 'image/png'), 422, 'brand.logo_invalid');
    expectProblem(await putLogo(fakePng(5000, 10), 'image/png'), 422, 'brand.logo_invalid');
    // Acima de 200 KB: recusado pelo serviço; acima de 256 KB, pelo leitor (413).
    const big = Buffer.concat([fakeJpeg(800, 600), randomBytes(210 * 1024)]);
    expectProblem(await putLogo(big, 'image/jpeg'), 422, 'brand.logo_invalid');
    const huge = Buffer.concat([fakeJpeg(800, 600), randomBytes(300 * 1024)]);
    expectProblem(await putLogo(huge, 'image/jpeg'), 413, 'validation_failed');
    expect(((await admin.get('/settings/brand')).body as BrandSettings).logo).toBeNull();
    // JPEG válido entra.
    expectStatus(await putLogo(fakeJpeg(640, 200), 'image/jpeg'), 200);
  });

  it('no login, a marca do endereço: só domínios da plataforma, nunca o id da rede', async () => {
    expectStatus(await admin.patch('/settings/brand', { displayName: 'Clínica Fictícia Vacinas' }), 200);
    const png = fakePng(120, 40);
    expectStatus(await putLogo(png, 'image/png'), 200);

    const anonymous = new TestBrowser(t);
    const none = (await anonymous.get('/public/brand?host=ninguem.exemplo.test')).body as PublicBrand;
    // (ADR-0035) Com o e-mail desligado (padrão dos testes), o login manda procurar o administrador.
    expect(none).toEqual({ tenant: null, demonstration: true, passwordResetByEmail: false });

    await setTenantDomain(owner, { slug, hostname: 'Clinica.Exemplo.TEST', operator: OPERATOR });
    const brand = (await anonymous.get('/public/brand?host=clinica.exemplo.test:3100')).body as PublicBrand;
    expect(brand.tenant?.name).toBe('Clínica Fictícia Vacinas');
    expect(brand.tenant?.logoUrl).toMatch(
      /^\/api\/v1\/public\/brand\/logo\?host=clinica\.exemplo\.test&v=[0-9a-f]{16}$/,
    );
    expect(JSON.stringify(brand)).not.toContain(net.tenantId);
    const logo = await binary(brand.tenant!.logoUrl!.replace('/api/v1', ''));
    expectStatus(logo, 200);
    expect((logo.body as Buffer).equals(png)).toBe(true);
    expect(logo.headers['cache-control']).toBe('public, max-age=86400');
    expect((await binary('/public/brand/logo?host=ninguem.exemplo.test')).status).toBe(404);
    expectProblem(await anonymous.get('/public/brand?host=10.0.0.1'), 400, 'validation_failed');
    expectProblem(await anonymous.get('/public/brand?host=*.exemplo.test'), 400, 'validation_failed');

    // A rede vê os próprios endereços; outro não pode tomar o mesmo; remover volta à marca do produto.
    expect(((await admin.get('/settings/brand')).body as BrandSettings).domains).toEqual(['clinica.exemplo.test']);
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
    await expect(
      setTenantDomain(owner, { slug: other.tenant.slug, hostname: 'clinica.exemplo.test', operator: OPERATOR }),
    ).rejects.toBeInstanceOf(PlatformRefusedError);
    await expect(setTenantDomain(owner, { slug, hostname: 'http://x', operator: OPERATOR })).rejects.toBeInstanceOf(
      PlatformRefusedError,
    );
    await setTenantDomain(owner, { slug, hostname: 'clinica.exemplo.test', operator: OPERATOR, remove: true });
    expect(((await anonymous.get('/public/brand?host=clinica.exemplo.test')).body as PublicBrand).tenant).toBeNull();
    expect(await platformActions()).toEqual(['tenant.domain_added', 'tenant.created', 'tenant.domain_removed']);
  });

  it('a exportação da rede leva a marca, sem o arquivo do logotipo (ADR-0027)', async () => {
    expectStatus(await putLogo(fakePng(64, 64), 'image/png'), 200);
    const requested = await admin.post('/tenant-exports', { confirm: true });
    expectStatus(requested, 201);
    const generated = await exportTenant(
      owner,
      { slug, requestId: (requested.body as { id: string }).id, operator: OPERATOR },
      { DATA_ENCRYPTION_KEY: t.env.DATA_ENCRYPTION_KEY },
    );
    const zip = await request(t.app.getHttpServer())
      .get(`/api/v1/tenant-exports/${(requested.body as { id: string }).id}/file`)
      .set('X-Forwarded-For', admin.ip)
      .set(
        'Cookie',
        [...admin.cookies].map(([name, value]) => `${name}=${value}`),
      )
      .set('x-sl-requested-with', 'fetch')
      .buffer(true)
      .parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
      });
    expectStatus(zip, 200);
    const files = new Map(
      readZipAes(zip.body as Buffer, generated.password).map((f) => [f.name, f.content.toString()]),
    );
    const header = files.get('dados/tenant_brands.csv')!.split('\r\n')[0]!;
    expect(header).toContain('logo_sha256');
    expect(header.split(',')).not.toContain('"logo"');
  });
});
