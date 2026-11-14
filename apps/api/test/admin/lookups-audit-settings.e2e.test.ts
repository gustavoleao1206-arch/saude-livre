import {
  ASSIGNABLE_ROLES_BATCH_MAX,
  AssignableRolesByUnitSchema,
  type AuditEvent,
  AuditEventPageSchema,
  DEFAULT_SECURITY_SETTINGS,
  RoleOptionListSchema,
  SecuritySettingsSchema,
  SessionContextSchema,
  UserOptionListSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  MINUTE,
  type TestApp,
  type TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import {
  cnpjFrom,
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  type SystemRoleKey,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

const DAY = 86_400_000;

describe('administração: opções, auditoria e configurações (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let roles: Record<SystemRoleKey, string>;
  let admin: TestBrowser;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    roles = await systemRoleIds(owner, net.tenantId);
    admin = await signInAdmin(t, net);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const roleNames = async (browser: TestBrowser, query = '') => {
    const res = await browser.get(`/lookups/assignable-roles${query}`);
    expectStatus(res, 200);
    return RoleOptionListSchema.parse(res.body).items.map((r) => r.name);
  };
  const userNames = async (browser: TestBrowser, query = '') => {
    const res = await browser.get(`/lookups/users${query}`);
    expectStatus(res, 200);
    for (const item of (res.body as { items: object[] }).items)
      expect(Object.keys(item).sort()).toEqual(['id', 'name']);
    return UserOptionListSchema.parse(res.body).items.map((u) => u.name);
  };

  describe('lookups', () => {
    it('assignable-roles: rede sem unitId, unidade com unitId, filtrado pelo alcance do operador', async () => {
      const UNIT_ROLES = ['Aplicador (enfermagem)', 'Caixa', 'Gerente de unidade', 'Recepção'];
      const MANAGER_ROLES = UNIT_ROLES.filter((name) => name !== 'Gerente de unidade');
      expect(await roleNames(admin)).toEqual(['Administrador da rede', 'Auditor', 'Financeiro']);
      expect(await roleNames(admin, `?unitId=${unitId(net, 'SSA-01')}`)).toEqual(UNIT_ROLES);

      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expect(await roleNames(manager)).toEqual([]);
      // Decisão 17 (Etapa 4): o Gerente não concede o papel de Gerente (tem permissão de aprovação).
      expect(await roleNames(manager, `?unitId=${unitId(net, 'MCZ-01')}`)).toEqual(MANAGER_ROLES);
      expect(await roleNames(manager, `?unitId=${unitId(net, 'SSA-01')}`)).toEqual([]);

      expectStatus(await admin.post(`/units/${unitId(net, 'FOR-01')}/deactivate`), 200);
      expect(await roleNames(admin, `?unitId=${unitId(net, 'FOR-01')}`)).toEqual([]);
      expect(await roleNames(admin, '?unitId=019a0000-0000-7000-8000-000000000999')).toEqual([]);
      expectProblem(await admin.get('/lookups/assignable-roles?unitId=x'), 400, 'validation_failed');

      const reception = await signInWith(t, net.reception.email, net.reception.password);
      expectProblem(await reception.get('/lookups/assignable-roles'), 403, 'access.forbidden');
    });

    it('assignable-roles/by-unit: um item por entrada, na ordem pedida, com a mesma regra da rota de uma unidade', async () => {
      const UNIT_ROLES = ['Aplicador (enfermagem)', 'Caixa', 'Gerente de unidade', 'Recepção'];
      const MANAGER_ROLES = UNIT_ROLES.filter((name) => name !== 'Gerente de unidade');
      expectStatus(await admin.post(`/units/${unitId(net, 'FOR-01')}/deactivate`), 200);
      const missing = '019a0000-0000-7000-8000-000000000999';
      const entries: (string | null)[] = [
        unitId(net, 'SSA-01'),
        null,
        unitId(net, 'MCZ-01'),
        unitId(net, 'REC-01'),
        unitId(net, 'FOR-01'), // desativada
        missing,
      ];
      // UUID em maiúsculas é aceito (e sai em minúsculas).
      const query = entries.map((id, i) => (id === null ? 'network' : i === 0 ? id.toUpperCase() : id)).join(',');
      const batch = async (browser: TestBrowser) => {
        const res = await browser.get(`/lookups/assignable-roles/by-unit?unitIds=${query}`);
        expectStatus(res, 200);
        const body = AssignableRolesByUnitSchema.parse(res.body);
        expect(body.items.map((item) => item.unitId)).toEqual(entries);
        return body.items.map((item) => item.roles.map((r) => r.name));
      };
      const single = (browser: TestBrowser) =>
        Promise.all(entries.map((id) => roleNames(browser, id === null ? '' : `?unitId=${id}`)));

      const fromAdmin = await batch(admin);
      expect(fromAdmin).toEqual([
        UNIT_ROLES,
        ['Administrador da rede', 'Auditor', 'Financeiro'],
        UNIT_ROLES,
        UNIT_ROLES,
        [],
        [],
      ]);
      expect(fromAdmin).toEqual(await single(admin));

      const manager = await signInWith(t, net.manager.email, net.manager.password);
      const fromManager = await batch(manager);
      expect(fromManager).toEqual([[], [], MANAGER_ROLES, MANAGER_ROLES, [], []]);
      expect(fromManager).toEqual(await single(manager));

      // Entrada: obrigatória, até 50, sem repetição, só UUID ou `network`.
      const fifty = Array.from(
        { length: ASSIGNABLE_ROLES_BATCH_MAX },
        (_, i) => `019a0000-0000-7000-8000-${String(i).padStart(12, '0')}`,
      );
      expectStatus(await admin.get(`/lookups/assignable-roles/by-unit?unitIds=${fifty.join(',')}`), 200);
      for (const [path, field] of [
        ['', 'unitIds'],
        ['?unitIds=', 'unitIds'],
        ['?unitIds=network,NETWORK', 'unitIds'],
        [`?unitIds=${fifty.join(',')},network`, 'unitIds'],
        ['?unitIds=network,x', 'unitIds.1'],
      ] as const) {
        const problem = expectProblem(
          await admin.get(`/lookups/assignable-roles/by-unit${path}`),
          400,
          'validation_failed',
        );
        expect(problem.errors?.map((e) => e.path)).toContain(field);
      }

      const reception = await signInWith(t, net.reception.email, net.reception.password);
      expectProblem(await reception.get('/lookups/assignable-roles/by-unit?unitIds=network'), 403, 'access.forbidden');
    });

    it('users: só { id, name }; gerente vê quem gerencia; auditor vê a rede; curingas escapados', async () => {
      expect(await userNames(admin)).toEqual([
        'Gil Gerente Fictício',
        'Luis Thiago Leão Amorim',
        'Rita Recepção Fictícia',
      ]);
      expect(await userNames(admin, '?q=gil')).toEqual(['Gil Gerente Fictício']);
      expect(await userNames(admin, '?q=recepcao%40rede')).toEqual(['Rita Recepção Fictícia']);
      expect(await userNames(admin, '?limit=1')).toEqual(['Gil Gerente Fictício']);
      expect(await userNames(admin, '?q=%25')).toEqual([]);
      expectProblem(await admin.get('/lookups/users?limit=51'), 400, 'validation_failed');

      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expect(await userNames(manager)).toEqual(['Gil Gerente Fictício', 'Rita Recepção Fictícia']);

      const { browser } = await createUser(
        t,
        admin,
        { name: 'Ana Auditora Fictícia', memberships: [{ roleId: roles.auditor, unitId: null }] },
        { login: true },
      );
      const auditor = browser!;
      expect(await userNames(auditor)).toEqual([
        'Ana Auditora Fictícia',
        'Gil Gerente Fictício',
        'Luis Thiago Leão Amorim',
        'Rita Recepção Fictícia',
      ]);
      // S3: quem só tem `admin.audit.read` busca só pelo nome — pedaços de e-mail não remontam
      // os endereços da rede (o administrador, que gerencia usuários, ainda busca por e-mail).
      expect(await userNames(auditor, '?q=rita')).toEqual(['Rita Recepção Fictícia']);
      for (const fragment of ['recepcao%40rede', 'recepcao', '%40rede-demo.test', 'gerente%40']) {
        expect(await userNames(auditor, `?q=${fragment}`), fragment).toEqual([]);
      }
      expect(await userNames(manager, '?q=recepcao%40rede')).toEqual(['Rita Recepção Fictícia']);
      // O auditor não gerencia usuários.
      expectProblem(await auditor.get('/users'), 403, 'access.forbidden');
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      const denied = expectProblem(await reception.get('/lookups/users'), 403, 'access.forbidden');
      expect(denied.code).toBe('access.forbidden');
      const [event] = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({ where: { action: 'auth.access_denied', actorUserId: net.reception.id } }),
      );
      expect(event!.changes).toMatchObject({ permission: 'admin.users.manage|admin.audit.read' });
    });
  });

  describe('auditoria', () => {
    const page = async (browser: TestBrowser, query: string) => {
      const res = await browser.get(`/audit-events?${query}`);
      expectStatus(res, 200);
      return AuditEventPageSchema.parse(res.body);
    };
    const walk = async (query: string, limit: number, start: string | null = null): Promise<AuditEvent[]> => {
      const events: AuditEvent[] = [];
      let cursor: string | null = start;
      do {
        const current = await page(admin, `${query}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
        events.push(...current.items);
        cursor = current.nextCursor;
      } while (cursor);
      return events;
    };

    it('paginação estável por (occurred_at, id), inclusive com eventos no mesmo instante', async () => {
      // O relógio falso não anda: os 5 cadastros têm o mesmo occurred_at (desempate pelo id).
      for (let i = 0; i < 5; i += 1) {
        expectStatus(
          await admin.post('/legal-entities', {
            cnpj: cnpjFrom(`3344455500${i}1`),
            corporateName: `Empresa ${i} Ltda`,
          }),
          201,
        );
      }
      const all = (await page(admin, 'action=legal_entity.created&limit=100')).items;
      expect(all).toHaveLength(7); // 2 do bootstrap + 5
      expect(new Set(all.slice(0, 5).map((e) => e.occurredAt)).size).toBe(1);
      expect(all.slice(0, 5).map((e) => e.entityLabel)).toEqual([4, 3, 2, 1, 0].map((i) => `Empresa ${i} Ltda`));
      expect(all.slice(5).every((e) => e.actor === null)).toBe(true);

      const first = await page(admin, 'action=legal_entity.created&limit=3');
      // Evento novo entre as páginas entra no topo e não desloca a página seguinte.
      expectStatus(
        await admin.post('/legal-entities', { cnpj: cnpjFrom('334445550091'), corporateName: 'Empresa nova Ltda' }),
        201,
      );
      const rest = await walk('action=legal_entity.created', 2, first.nextCursor);
      expect([...first.items, ...rest].map((e) => e.id)).toEqual(all.map((e) => e.id));
      expect(await walk('action=legal_entity.created', 1)).toHaveLength(8);

      const [latest] = (await page(admin, 'action=legal_entity.created&limit=1')).items;
      expect(latest).toMatchObject({
        outcome: 'success',
        actor: { userId: net.admin.id, name: 'Luis Thiago Leão Amorim' },
        entityType: 'legal_entity',
        entityLabel: 'Empresa nova Ltda',
      });
      expect(latest!.ipHint).toMatch(/^10\.\d+\.x\.x$/);
      expect(latest!.unitName).not.toBeNull();
    });

    it('filtros por ação, resultado, autor, unidade e entidade', async () => {
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      expectProblem(await reception.get('/users'), 403, 'access.forbidden');
      expectStatus(await admin.patch(`/users/${net.reception.id}`, { name: 'Rita Nova' }), 200);

      const denied = (await page(admin, 'outcome=denied')).items;
      expect(denied.map((e) => [e.action, e.actor?.userId])).toEqual([['auth.access_denied', net.reception.id]]);
      expect(denied[0]!.changes).toMatchObject({ reason: 'access.forbidden', route: 'GET /api/v1/users' });

      const byActor = (await page(admin, `actorUserId=${net.reception.id}&limit=100`)).items.map((e) => e.action);
      expect(byActor).toContain('auth.login_succeeded');
      expect(byActor).toContain('auth.access_denied');

      const byEntity = (await page(admin, `entityType=user&entityId=${net.reception.id}&limit=100`)).items;
      expect(byEntity.map((e) => e.action)).toContain('user.updated');
      expect(byEntity.every((e) => e.entityId === net.reception.id)).toBe(true);

      const mcz = unitId(net, 'MCZ-01');
      const byUnit = (await page(admin, `unitId=${mcz}&action=unit.created`)).items;
      expect(byUnit.map((e) => [e.unitId, e.entityLabel])).toEqual([[mcz, 'MCZ-01']]);
      expect((await page(admin, 'action=role.deleted')).items).toEqual([]);
      expectProblem(await admin.get('/audit-events?action=nao.existe'), 400, 'validation_failed');
      expectProblem(await admin.get('/audit-events?entityId=%00'), 400, 'validation_failed');
    });

    it('período: até 366 dias; sem `to` vale agora; sem `from` os 366 dias anteriores', async () => {
      const now = t.clock.now().getTime();
      const iso = (ms: number) => new Date(ms).toISOString();
      const fail = async (query: string, path: string) => {
        const problem = expectProblem(await admin.get(`/audit-events?${query}`), 400, 'validation_failed');
        expect(problem.errors?.[0]?.path).toBe(path);
      };
      await fail(`from=${iso(now)}&to=${iso(now - DAY)}`, 'to');
      await fail(`from=${iso(now - 400 * DAY)}&to=${iso(now)}`, 'to');
      await fail(`from=${iso(now - 367 * DAY)}`, 'from');
      await fail(`from=${iso(now + DAY)}`, 'from');
      await fail('from=ontem', 'from');

      // Evento antigo (fora da janela padrão) só aparece com um período que o inclua.
      await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.create({
          data: {
            tenantId: net.tenantId,
            action: 'settings.security_updated',
            outcome: 'success',
            occurredAt: new Date(now - 400 * DAY),
          },
        }),
      );
      expect((await page(admin, 'action=settings.security_updated')).items).toEqual([]);
      const old = await page(admin, `action=settings.security_updated&to=${iso(now - 300 * DAY)}`);
      expect(old.items).toHaveLength(1);
      const window = await page(
        admin,
        `action=settings.security_updated&from=${iso(now - 401 * DAY)}&to=${iso(now - 399 * DAY)}`,
      );
      expect(window.items).toHaveLength(1);
    });

    it('cursor inválido → 400; só de rede: gerente 403, auditor 200', async () => {
      expectProblem(await admin.get('/audit-events?cursor=xyz'), 400, 'validation_failed');
      const idCursor = Buffer.from(JSON.stringify(['id', net.admin.id])).toString('base64url');
      expectProblem(await admin.get(`/audit-events?cursor=${idCursor}`), 400, 'validation_failed');
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expectProblem(await manager.get('/audit-events'), 403, 'access.forbidden');
      const { browser } = await createUser(
        t,
        admin,
        { memberships: [{ roleId: roles.auditor, unitId: null }] },
        { login: true },
      );
      expectStatus(await browser!.get('/audit-events'), 200);
      expectProblem(await browser!.get('/settings/security'), 403, 'access.forbidden');
    });
  });

  describe('configurações de segurança', () => {
    it('PATCH parcial mesclado e revalidado com os valores atuais; audita só o que mudou', async () => {
      expect(SecuritySettingsSchema.parse((await admin.get('/settings/security')).body)).toEqual(
        DEFAULT_SECURITY_SETTINGS,
      );
      let res = await admin.patch('/settings/security', { sessionMaxHours: 1 });
      expect(res.body).toEqual({ ...DEFAULT_SECURITY_SETTINGS, sessionMaxHours: 1 });
      // 90 min com duração máxima ATUAL de 1 h: recusado no campo da inatividade.
      res = await admin.patch('/settings/security', { sessionIdleMinutes: 90 });
      expect(expectProblem(res, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['sessionIdleMinutes']);
      res = await admin.patch('/settings/security', { sessionIdleMinutes: 90, sessionMaxHours: 1 });
      expectProblem(res, 400, 'validation_failed');
      expectProblem(await admin.patch('/settings/security', {}), 400, 'validation_failed');
      expectProblem(await admin.patch('/settings/security', { mfaReauthIdleHours: 0 }), 400, 'validation_failed');
      expectStatus(await admin.patch('/settings/security', { sessionMaxHours: 1 }), 200);

      const events = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({ where: { action: 'settings.security_updated' } }),
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        entityType: 'settings',
        entityId: net.tenantId,
        entityLabel: 'Segurança da rede',
      });
      // A sessão do próprio administrador (12 h) foi encurtada para 1 h (S6).
      expect(events[0]!.changes).toEqual({
        before: { sessionMaxHours: 12 },
        after: { sessionMaxHours: 1 },
        sessionsShortened: 1,
      });
    });

    it('"MFA para todos" (M02, decisão 8): vale na hora para quem está sem MFA, e o painel mostra', async () => {
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      const me = SessionContextSchema.parse((await reception.get('/me')).body);
      expect(me.user.mfaRequired).toBe(false);

      let res = await admin.patch('/settings/security', { mfaRequiredForAll: true });
      expect(res.body).toEqual({ ...DEFAULT_SECURITY_SETTINGS, mfaRequiredForAll: true });
      // A sessão aberta da Recepção (sem MFA cumprido) volta ao cadastro do MFA na próxima requisição.
      expectProblem(await reception.get('/me'), 403, 'auth.mfa_enrollment_required');
      // A do administrador (MFA cumprido no login) segue.
      expectStatus(await admin.get('/me'), 200);
      const users = (await admin.get('/users')).body as { items: { email: string; mfaRequired: boolean }[] };
      expect(users.items.find((u) => u.email === net.reception.email)?.mfaRequired).toBe(true);

      res = await admin.patch('/settings/security', { mfaRequiredForAll: false });
      expectStatus(res, 200);
      const events = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({ where: { action: 'settings.security_updated' }, orderBy: { id: 'asc' } }),
      );
      expect(events.map((e) => e.changes)).toMatchObject([
        { before: { mfaRequiredForAll: false }, after: { mfaRequiredForAll: true } },
        { before: { mfaRequiredForAll: true }, after: { mfaRequiredForAll: false } },
      ]);
    });

    it('limites de uso: padrões do M02, ajustáveis, e por hora não passa do por dia', async () => {
      const res = await admin.patch('/settings/security', { identifierRevealsPerHour: 50 });
      expect(res.body).toMatchObject({ identifierRevealsPerHour: 50, identifierRevealsPerDay: 100 });
      const bad = await admin.patch('/settings/security', { identifierRevealsPerHour: 101 });
      expect(expectProblem(bad, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual([
        'identifierRevealsPerHour',
      ]);
      expectProblem(await admin.patch('/settings/security', { patientSearchesPerHour: 5 }), 400, 'validation_failed');
    });

    it('reduzir a duração máxima e a inatividade encurta as sessões JÁ abertas (S6)', async () => {
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      const openedAt = t.clock.now().getTime();
      t.clock.advance(20 * MINUTE);
      expectStatus(await reception.get('/me'), 200);
      const seenAt = t.clock.now().getTime();

      // Duração máxima 12 h → 1 h: a sessão aberta passa a vencer 1 h depois de criada.
      expectStatus(await admin.patch('/settings/security', { sessionMaxHours: 1 }), 200);
      let context = SessionContextSchema.parse((await reception.get('/me')).body);
      expect(new Date(context.session.expiresAt).getTime()).toBe(openedAt + 60 * MINUTE);
      expect(new Date(context.session.idleExpiresAt).getTime()).toBeLessThanOrEqual(openedAt + 60 * MINUTE);

      // Inatividade 30 min → 10 min: conta do último acesso registrado.
      expectStatus(await admin.patch('/settings/security', { sessionIdleMinutes: 10 }), 200);
      context = SessionContextSchema.parse((await reception.get('/me')).body);
      expect(new Date(context.session.idleExpiresAt).getTime()).toBe(seenAt + 10 * MINUTE);
      t.clock.advance(10 * MINUTE);
      expectProblem(await reception.get('/me'), 401, 'auth.session_expired');

      const [event] = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({ where: { action: 'settings.security_updated' }, orderBy: { id: 'asc' } }),
      );
      expect(event!.changes).toMatchObject({ sessionsShortened: 2 });
    });

    it('a nova inatividade vale para as sessões seguintes; só de rede', async () => {
      expectStatus(await admin.patch('/settings/security', { sessionIdleMinutes: 10 }), 200);
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      const context = SessionContextSchema.parse((await reception.get('/me')).body);
      expect(new Date(context.session.idleExpiresAt).getTime()).toBe(t.clock.now().getTime() + 10 * MINUTE);
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expectProblem(await manager.get('/settings/security'), 403, 'access.forbidden');
      expectProblem(await manager.patch('/settings/security', { sessionMaxHours: 2 }), 403, 'access.forbidden');
    });
  });
});
