import { Controller, Get, Logger, Module, Post } from '@nestjs/common';
import { ProblemSchema } from '@sl/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildOpenApiDocument } from '../../src/bootstrap.js';
import { RequirePermission } from '../../src/core/access/require-permission.decorator.js';
import { Public } from '../../src/core/auth/request-auth.js';
import { ResponseSchema } from '../../src/core/serialization/response-schema.decorator.js';
import { TenantContext } from '../../src/core/tenancy/tenant-context.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  setCookies,
  signIn,
  TestBrowser,
  type TestApp,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';

const Ok = z.object({ ok: z.literal(true) });
const Scope = z.object({ tenantId: z.uuid(), userId: z.uuid(), unitId: z.uuid().nullable() });

/** Rotas de sonda, só nos testes, para exercitar os guards e o serializador globais. */
@Controller({ path: 'probe', version: '1' })
class ProbeController {
  constructor(private readonly tenantContext: TenantContext) {}

  @Get('users')
  @RequirePermission('admin.users.manage')
  @ResponseSchema(Ok, { description: 'ok' })
  users() {
    return { ok: true };
  }

  @Get('network-users')
  @RequirePermission('admin.users.manage', { scope: 'network' })
  @ResponseSchema(Ok, { description: 'ok' })
  networkUsers() {
    return { ok: true };
  }

  @Get('units')
  @RequirePermission('admin.units.manage')
  @ResponseSchema(Ok, { description: 'ok' })
  units() {
    return { ok: true };
  }

  @Get('scope')
  @ResponseSchema(Scope, { description: 'escopo' })
  scope() {
    const scope = this.tenantContext.require();
    return { tenantId: scope.tenantId, userId: scope.userId, unitId: scope.unitId };
  }

  @Get('leak')
  @Public()
  @ResponseSchema(Ok, { description: 'ok' })
  leak() {
    return { ok: true, passwordHash: '$argon2id$v=19$segredo', secretCiphertext: 'abc', tokenHash: 'def' };
  }

  @Get('broken')
  @Public()
  @ResponseSchema(Ok, { description: 'ok' })
  broken() {
    return { ok: 'sim', passwordHash: '$argon2id$v=19$segredo' };
  }

  @Get('unschematized')
  @Public()
  unschematized() {
    return { ok: true, passwordHash: '$argon2id$v=19$segredo' };
  }

  @Get('boom')
  @Public()
  boom(): never {
    throw new Error('detalhe interno: conexão postgres://usuario:senha@host');
  }

  @Post('echo')
  @Public()
  @ResponseSchema(Ok, { description: 'ok' })
  echo() {
    return { ok: true };
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

describe('guards, erros e serialização (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let reception: TestBrowser;
  let manager: TestBrowser;
  let admin: TestBrowser;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp({ imports: [ProbeModule] });
    net = await seedNetwork(owner, t.clock.now());
    reception = new TestBrowser(t);
    await signIn(reception, t.clock, { email: net.reception.email, password: net.reception.password });
    manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    admin = new TestBrowser(t);
    await signIn(admin, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
  });
  afterAll(async () => {
    await t.close();
    await owner.$disconnect();
  });

  it('sem sessão → 401 auth.unauthenticated; cookie desconhecido → 401, sem mexer no cookie', async () => {
    expectProblem(await request(t.app.getHttpServer()).get('/api/v1/probe/users'), 401, 'auth.unauthenticated');
    const forged = new TestBrowser(t);
    forged.cookies.set('sl_session', 'A'.repeat(43));
    // Sem Set-Cookie: o token desconhecido pode ser o anterior a uma troca, e a resposta atrasada apagaria o cookie
    // NOVO do navegador (ver SessionGuard). O valor desconhecido não abre nada, com ou sem o cookie.
    const refused = await forged.get('/probe/users');
    expectProblem(refused, 401, 'auth.unauthenticated');
    expect(setCookies(refused)).toEqual([]);
  });

  it('PermissionGuard: permissão efetiva na unidade, escopo de rede e permissões só de rede', async () => {
    // Recepção: sem admin.users.manage.
    expectProblem(await reception.get('/probe/users'), 403, 'access.forbidden');
    // Gerente de unidade: tem admin.users.manage na unidade, mas não de rede; nada só de rede.
    expectStatus(await manager.get('/probe/users'), 200);
    expectProblem(await manager.get('/probe/network-users'), 403, 'access.forbidden');
    expectProblem(await manager.get('/probe/units'), 403, 'access.forbidden');
    // Administrador da rede: tudo.
    expectStatus(await admin.get('/probe/network-users'), 200);
    expectStatus(await admin.get('/probe/units'), 200);

    const denied = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'auth.access_denied' }, orderBy: { id: 'asc' } }),
    );
    expect(denied.map((e) => e.actorUserId)).toEqual([net.reception.id, net.manager.id, net.manager.id]);
    expect(denied[0]).toMatchObject({ outcome: 'denied', actorUserId: net.reception.id, unitId: net.reception.unitId });
    expect(denied[0]!.changes).toMatchObject({
      reason: 'access.forbidden',
      permission: 'admin.users.manage',
      route: 'GET /api/v1/probe/users',
    });
  });

  it('UnitScopeGuard + TenantContext: X-Unit-Id validado e propagado ao handler', async () => {
    const [mcz, rec] = net.manager.unitIds;
    let res = await manager.get('/probe/scope');
    expect(Scope.parse(res.body)).toEqual({ tenantId: net.tenantId, userId: net.manager.id, unitId: mcz });
    res = await manager.get('/probe/scope', { headers: { 'x-unit-id': rec! } });
    expect(Scope.parse(res.body).unitId).toBe(rec);
    const salvador = net.units.find((u) => u.code === 'SSA-01')!.id;
    expectProblem(
      await manager.get('/probe/scope', { headers: { 'x-unit-id': salvador } }),
      403,
      'access.unit_not_allowed',
    );
    // A permissão é avaliada na unidade do cabeçalho.
    expectProblem(
      await manager.get('/probe/users', { headers: { 'x-unit-id': salvador } }),
      403,
      'access.unit_not_allowed',
    );
    expectStatus(await manager.get('/probe/users', { headers: { 'x-unit-id': rec! } }), 200);
    // Vínculo de rede vale para todas as unidades ativas.
    expect(Scope.parse((await admin.get('/probe/scope', { headers: { 'x-unit-id': salvador } })).body).unitId).toBe(
      salvador,
    );
  });

  it('serialização: campos fora do contrato são descartados; saída inválida ou sem esquema vira 500', async () => {
    const server = t.app.getHttpServer();
    let res = await request(server).get('/api/v1/probe/leak');
    expectStatus(res, 200);
    expect(res.body).toEqual({ ok: true });
    for (const path of ['/api/v1/probe/broken', '/api/v1/probe/unschematized', '/api/v1/probe/boom']) {
      res = await request(server).get(path);
      const problem = expectProblem(res, 500, 'internal_error');
      expect(problem.detail).toBeUndefined();
      expect(res.text).not.toMatch(/argon2|postgres:|senha@|stack|Error/);
    }
  });

  it('erros do framework também saem no formato Problem', async () => {
    const server = t.app.getHttpServer();
    expectProblem(await request(server).get('/api/v1/nao-existe'), 404, 'resource.not_found');
    const malformed = await request(server)
      .post('/api/v1/probe/echo')
      .set('x-sl-requested-with', 'fetch')
      .set('Content-Type', 'application/json')
      .send('{"quebrado":');
    expectProblem(malformed, 400, 'validation_failed');
    const invalid = await new TestBrowser(t).post('/auth/login', { email: 'nao-e-email', password: '' });
    const problem = expectProblem(invalid, 400, 'validation_failed');
    expect(problem.errors?.map((e) => e.path).sort()).toEqual(['email', 'password']);
    expect(problem.errors?.find((e) => e.path === 'email')?.message).toBe('E-mail inválido');
    expect(ProblemSchema.safeParse(invalid.body).success).toBe(true);
  });

  it('corpo grande demais → 413 e Content-Encoding inválido → 415, sem virar 500 nem pilha no log (S9)', async () => {
    const server = t.app.getHttpServer();
    const logged = vi.spyOn(Logger.prototype, 'error');
    try {
      const big = await request(server)
        .post('/api/v1/probe/echo')
        .set('x-sl-requested-with', 'fetch')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ texto: 'x'.repeat(200 * 1024) }));
      expect(expectProblem(big, 413, 'validation_failed').detail).toBe('O corpo da requisição é grande demais.');
      const encoded = await request(server)
        .post('/api/v1/probe/echo')
        .set('x-sl-requested-with', 'fetch')
        .set('Content-Type', 'application/json')
        .set('Content-Encoding', 'bogus')
        .send('{"ok":true}');
      expect(expectProblem(encoded, 415, 'validation_failed').detail).toBe(
        'Codificação do corpo não suportada. Envie o JSON sem compressão.',
      );
      const charset = await request(server)
        .post('/api/v1/probe/echo')
        .set('x-sl-requested-with', 'fetch')
        .set('Content-Type', 'application/json; charset=klingon')
        .send('{"ok":true}');
      expectProblem(charset, 415, 'validation_failed');
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it('respostas da API não são guardadas em cache', async () => {
    const res = await admin.get('/me');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('OpenAPI publica as rotas do M01 com os erros em application/problem+json', () => {
    const document = buildOpenApiDocument(t.app);
    const login = document.paths['/api/v1/auth/login']?.post;
    expect(login?.operationId).toBe('login');
    const locked = login?.responses['423'] as { content: Record<string, { schema: { $ref: string } }> };
    expect(Object.keys(locked.content).sort()).toEqual(['application/json', 'application/problem+json']);
    expect(locked.content['application/problem+json']!.schema.$ref).toBe('#/components/schemas/Problem');
    for (const path of [
      '/api/v1/auth/mfa/verify',
      '/api/v1/auth/mfa/enroll',
      '/api/v1/auth/mfa/enroll/confirm',
      '/api/v1/auth/password/change-required',
      '/api/v1/auth/logout',
      '/api/v1/me',
      '/api/v1/me/active-unit',
      '/api/v1/me/password',
      '/api/v1/me/sessions',
      '/api/v1/me/sessions/{id}',
      '/api/v1/me/trusted-devices',
      '/api/v1/me/trusted-devices/{id}',
    ]) {
      expect(document.paths[path], path).toBeDefined();
    }
  });
});
