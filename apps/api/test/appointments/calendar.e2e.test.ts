import {
  AppointmentCalendarSchema,
  CalendarFeedAdminListSchema,
  CalendarFeedCreatedSchema,
  CalendarFeedListSchema,
  addDays,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { createTestApp, expectProblem, expectStatus, TestBrowser, type TestApp } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave } from '../support/patients.js';
import { semearSuprimentos } from '../support/supplies.js';
import { agendaDe, GRADE, naUnidade, relogioDaAgenda, soUnidade } from './support.js';

/** M07 (0.31.0, CE1 a CE5): o mês do calendário e o link de assinatura .ics, sem o nome do paciente (sl_test). */
describe('M07: calendário do mês e link de assinatura .ics (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let unidade: string;
  let nomeUnidade: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ clock: relogioDaAgenda() });
    net = await seedNetwork(owner, t.clock.now());
    unidade = net.reception.unitId;
    nomeUnidade = net.units.find((u) => u.id === unidade)!.name;
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('conta o mês sem nomes; o link entrega o .ics sem o paciente, renova, revoga e cai sem o acesso', async () => {
    const admin = await signInAdmin(t, net);
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const unit = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
    const ag = agendaDe(t.clock, unit.timezone);
    const sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: sup.vacinaId, unitId: null, price: '150.00' },
        chave(),
      ),
      201,
    );
    const pessoa = await admin.post('/patients', adulto(t.clock.now()), naUnidade(unidade));
    expectStatus(pessoa, 201);
    const { id: patientId, fullName } = pessoa.body as { id: string; fullName: string };
    expectStatus(await gerente.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade)), 200);
    const agendamento = await recepcao.post(
      '/appointments',
      { unitId: unidade, patientId, startsAt: ag.horario(2, '10:00'), items: [{ vaccineId: sup.vacinaId }] },
      naUnidade(unidade),
    );
    expectStatus(agendamento, 201);

    // Mês: só contagens, sem nomes.
    const hoje = ag.hoje();
    const mes = await recepcao.get(
      `/appointments/calendar?unitId=${unidade}&from=${hoje}&to=${addDays(hoje, 30)}`,
      soUnidade(unidade),
    );
    expectStatus(mes, 200);
    expect(AppointmentCalendarSchema.parse(mes.body).days).toEqual([
      { date: addDays(hoje, 2), active: 1, byStatus: { scheduled: 1 } },
    ]);
    expect(JSON.stringify(mes.body)).not.toContain(fullName);

    // Gerar o link: o endereço aparece uma vez.
    const gerado = await recepcao.post('/calendar-feeds', { unitId: unidade }, naUnidade(unidade));
    expectStatus(gerado, 201);
    const { feed, url } = CalendarFeedCreatedSchema.parse(gerado.body);
    const caminho = new URL(url).pathname.replace(/^\/api\/v1/, '');
    const anonimo = new TestBrowser(t);
    const ics = await anonimo.get(caminho);
    expectStatus(ics, 200);
    expect(ics.headers['content-type']).toMatch(/text\/calendar/);
    expect(ics.text).toContain(`SUMMARY:Agendamento · ${nomeUnidade}`);
    expect(ics.text).not.toContain(fullName);
    expect(ics.text).not.toContain(fullName.split(' ')[0]!);
    const lista = CalendarFeedListSchema.parse((await recepcao.get('/calendar-feeds')).body);
    expect(lista.items[0]).toMatchObject({ id: feed.id, fetchCount: 1 });
    expect(JSON.stringify(lista)).not.toContain(caminho.split('/').pop()!);

    // Renovar: o link antigo para; o novo funciona.
    const renovado = await recepcao.post(`/calendar-feeds/${feed.id}/renew`, {}, chave());
    expectStatus(renovado, 201);
    const novo = CalendarFeedCreatedSchema.parse(renovado.body);
    expectProblem(await anonimo.get(caminho), 404, 'resource.not_found');
    const caminhoNovo = new URL(novo.url).pathname.replace(/^\/api\/v1/, '');
    expectStatus(await anonimo.get(caminhoNovo), 200);

    // Sem o acesso (a Recepção perde a leitura da agenda), o link cai e fica revogado como "access_lost".
    await inTenant(owner, net.tenantId, async (tx) => {
      const role = await tx.role.findFirstOrThrow({ where: { systemKey: 'reception' }, select: { id: true } });
      await tx.rolePermission.deleteMany({ where: { roleId: role.id, permissionCode: 'appointments.read' } });
    });
    expectProblem(await anonimo.get(caminhoNovo), 404, 'resource.not_found');
    const caido = await inTenant(owner, net.tenantId, (tx) =>
      tx.calendarFeed.findUniqueOrThrow({ where: { id: novo.feed.id } }),
    );
    expect(caido.revokeReason).toBe('access_lost');

    // Auditoria: gerado, renovado e revogado, sem o token.
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: { startsWith: 'calendar_feed.' } }, orderBy: { id: 'asc' } }),
    );
    expect(eventos.map((e) => e.action)).toEqual([
      'calendar_feed.created',
      'calendar_feed.renewed',
      'calendar_feed.revoked',
    ]);
    expect(JSON.stringify(eventos)).not.toContain(caminho.split('/').pop()!.replace('.ics', ''));
  });

  it('a troca de senha derruba o link junto com as sessões', async () => {
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const gerado = CalendarFeedCreatedSchema.parse(
      (await recepcao.post('/calendar-feeds', { unitId: unidade }, naUnidade(unidade))).body,
    );
    const caminho = new URL(gerado.url).pathname.replace(/^\/api\/v1/, '');
    expectStatus(await new TestBrowser(t).get(caminho), 200);
    expectStatus(
      await recepcao.put('/me/password', {
        currentPassword: net.reception.password,
        newPassword: 'Uma senha nova e longa do calendario 2026',
      }),
      204,
    );
    expectProblem(await new TestBrowser(t).get(caminho), 404, 'resource.not_found');
    const link = await inTenant(owner, net.tenantId, (tx) =>
      tx.calendarFeed.findUniqueOrThrow({ where: { id: gerado.feed.id } }),
    );
    expect(link.revokeReason).toBe('access_lost');
  });

  it('a rede suspensa pela plataforma não serve o link, e a reativação o devolve (M15a)', async () => {
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const gerado = CalendarFeedCreatedSchema.parse(
      (await recepcao.post('/calendar-feeds', { unitId: unidade }, naUnidade(unidade))).body,
    );
    const caminho = new URL(gerado.url).pathname.replace(/^\/api\/v1/, '');
    expectStatus(await new TestBrowser(t).get(caminho), 200);
    const rows = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    const slug = rows[0]!.slug;
    const operator = 'Operador Fictício da Plataforma';
    await suspendTenant(owner, { slug, reason: 'Teste fictício de suspensão', operator });
    expectProblem(await new TestBrowser(t).get(caminho), 404, 'resource.not_found');
    await reactivateTenant(owner, { slug, operator });
    expectStatus(await new TestBrowser(t).get(caminho), 200);
    const link = await inTenant(owner, net.tenantId, (tx) =>
      tx.calendarFeed.findUniqueOrThrow({ where: { id: gerado.feed.id } }),
    );
    expect(link.revokedAt).toBeNull();
  });

  it('o administrador lista os links da rede sem o token e revoga, com o motivo na auditoria', async () => {
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const gerado = CalendarFeedCreatedSchema.parse(
      (await recepcao.post('/calendar-feeds', { unitId: unidade }, naUnidade(unidade))).body,
    );
    const token = new URL(gerado.url).pathname.split('/').pop()!.replace('.ics', '');
    const admin = await signInAdmin(t, net);
    const lista = await admin.get('/calendar-feeds/network');
    expectStatus(lista, 200);
    const itens = CalendarFeedAdminListSchema.parse(lista.body).items;
    expect(itens.map((f) => [f.id, f.user.id])).toEqual([[gerado.feed.id, net.reception.id]]);
    expect(JSON.stringify(lista.body)).not.toContain(token);
    // A Recepção não administra: não vê nem revoga os links dos outros.
    expectStatus(await recepcao.get('/calendar-feeds/network'), 403);
    expectStatus(await admin.post(`/calendar-feeds/network/${gerado.feed.id}/revoke`, {}, chave()), 200);
    const caminho = new URL(gerado.url).pathname.replace(/^\/api\/v1/, '');
    expectProblem(await new TestBrowser(t).get(caminho), 404, 'resource.not_found');
    const [evento] = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'calendar_feed.revoked', entityId: gerado.feed.id } }),
    );
    expect(evento).toMatchObject({ actorUserId: net.admin.id, changes: { reason: 'admin' } });
  });

  it('revogar pelo próprio funcionário; o link de outra pessoa não aparece', async () => {
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const gerado = CalendarFeedCreatedSchema.parse(
      (await recepcao.post('/calendar-feeds', { unitId: unidade }, naUnidade(unidade))).body,
    );
    const revogado = await recepcao.post(`/calendar-feeds/${gerado.feed.id}/revoke`, {}, chave());
    expectStatus(revogado, 200);
    expect((revogado.body as { revokedAt: string | null }).revokedAt).not.toBeNull();
    const caminho = new URL(gerado.url).pathname.replace(/^\/api\/v1/, '');
    expectProblem(await new TestBrowser(t).get(caminho), 404, 'resource.not_found');
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expect(CalendarFeedListSchema.parse((await gerente.get('/calendar-feeds')).body).items).toEqual([]);
  });
});
