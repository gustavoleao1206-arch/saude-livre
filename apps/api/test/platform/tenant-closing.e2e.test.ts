import { AppointmentDetailSchema, CSRF_HEADER, CSRF_HEADER_VALUE, type TenantExport } from '@sl/contracts';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOSING_DETAIL } from '../../src/core/auth/session.guard.js';
import { JobTenantsService } from '../../src/core/maintenance/job-tenants.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { AppointmentsJobService } from '../../src/modules/appointments/appointments-job.service.js';
import { InboundMessagesService } from '../../src/modules/messaging/inbound-messages.service.js';
import { MessageQueueService } from '../../src/modules/messaging/message-queue.service.js';
import { reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { closeTenant, startClosing } from '../../src/scripts/platform/tenant-close.js';
import { exportTenant } from '../../src/scripts/platform/tenant-export/run-export.js';
import { runAdminRecovery } from '../../src/scripts/recover/run-recovery.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  HOUR,
  signIn,
  type TestApp,
  TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import {
  type Agenda,
  agendaDe,
  GRADE,
  naUnidade,
  relogioDaAgenda,
  respostaWhatsapp,
  soUnidade,
  statusWhatsapp,
  venderDoses,
} from '../appointments/support.js';

const DIA = 24 * HOUR;
const MINUTE = 60_000;
const OPERATOR = 'Operador Fictício da Plataforma';

/**
 * ADR-0034, achados 1, 2, 3 e 10 da terceira revisão: desde o começo do encerramento a rede não recebe dado novo. As
 * rotinas e as filas a pulam (mesmo com a lista da rodada lida antes), o webhook guarda o que chega fora das tabelas
 * conferidas, as telas recusam (menos o login, o perfil e a exportação) e o lacre fecha com a exportação final de
 * verdade. Na rede só suspensa, o SAIR do paciente vale (inclusive o digitado, sem responder a uma mensagem).
 */
describe('a rede em encerramento não recebe dado novo: rotinas, filas, webhook e telas (ADR-0034)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let adminSecret: string;
  let recepcao: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let ana: { id: string; telefone: string };
  let ag: Agenda;
  let slug: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ clock: relogioDaAgenda() });
    net = await seedNetwork(owner, t.clock.now());
    admin = new TestBrowser(t);
    adminSecret = (
      await signIn(admin, t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
      })
    ).secret!;
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    unidade = net.reception.unitId;
    const unit = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
    ag = agendaDe(t.clock, unit.timezone);
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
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
    ana = { id: (pessoa.body as { id: string }).id, telefone: '5582988771122' };
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    slug = row!.slug;
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectStatus(await gerente.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade)), 200);
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const job = () => t.app.get(AppointmentsJobService).runOnce();
  const fila = () => t.app.get(MessageQueueService).runOnce();
  const responder = (corpo: object) => t.app.get(InboundMessagesService).handle(corpo);
  const agendar = async (corpo: Record<string, unknown>) => {
    const res = await recepcao.post('/appointments', { unitId: unidade, ...corpo }, naUnidade(unidade));
    expectStatus(res, 201);
    return AppointmentDetailSchema.parse(res.body);
  };
  /** As mensagens da rede, com os eventos, e o que está guardado. */
  const estado = () =>
    inTenant(owner, net.tenantId, async (tx) => ({
      events: await tx.outboundMessageEvent.count(),
      held: await tx.heldMessageEvent.count(),
      optOuts: await tx.serviceMessageOptOut.count({ where: { channel: 'whatsapp', endedAt: null } }),
    }));
  const mensagens = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.outboundMessage.findMany({
        select: { id: true, appointmentId: true, recipientPersonId: true },
        orderBy: { createdAt: 'asc' },
      }),
    );

  /** Dois horários a 5 dias (a confirmação da véspera vai para a fila em 4 dias) e o envio delas. */
  const enviarConfirmacoes = async () => {
    const { direitos } = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: familia.filhoId,
      pagadorId: familia.maeId,
      quantidade: 1,
    });
    const filho = await agendar({
      patientId: familia.filhoId,
      startsAt: ag.horario(5, '14:00'),
      items: [{ entitlementId: direitos[0]! }],
    });
    const daAna = await agendar({
      patientId: ana.id,
      startsAt: ag.horario(5, '15:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    t.clock.advance(4 * DIA);
    expect(await job()).toMatchObject({ confirmations: 2 });
    expect(await fila()).toMatchObject({ sent: 2 });
    const all = await mensagens();
    return {
      filho,
      daAna,
      paraMae: all.find((m) => m.appointmentId === filho.id)!,
      paraAna: all.find((m) => m.appointmentId === daAna.id)!,
    };
  };

  it('rede só suspensa: o SAIR digitado, sem responder a uma mensagem, vale; reativada, nada sai para quem saiu', async () => {
    await enviarConfirmacoes();
    await suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator: OPERATOR });
    // Pelo número (`outbound_message_by_phone_hash`): a rede suspensa continua recebendo a oposição (regra 11).
    expect(await responder(respostaWhatsapp({ from: ana.telefone, text: 'SAIR' }))).toMatchObject({
      replies: 1,
      held: 0,
    });
    expect(await estado()).toMatchObject({ held: 0, optOuts: 1 });
    await reactivateTenant(owner, { slug, operator: OPERATOR });
    // Reativada: o aviso para ela não sai.
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const outro = await agendar({
      patientId: ana.id,
      startsAt: ag.horario(2, '10:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    const cancelado = await recepcao.post(
      `/appointments/${outro.id}/cancel`,
      { version: outro.version, reason: 'patient_request' },
      naUnidade(unidade),
    );
    expectStatus(cancelado, 200);
    expect(await fila()).toMatchObject({ sent: 0, cancelled: 1 });
  });

  it('em encerramento e lacrada: rotinas, filas, webhook e telas param; reativada, o guardado volta antes de enviar', async () => {
    const { filho, paraMae, paraAna } = await enviarConfirmacoes();
    const antes = await estado();

    // O começo do encerramento (pelo relógio de verdade, como o comando no servidor). As sessões caem.
    const started = await startClosing(owner, { slug, operator: OPERATOR }, new Date(Date.now() - 10 * MINUTE));
    expect(started.sessionsRevoked).toBeGreaterThan(0);
    expectProblem(await admin.get('/me'), 401, 'auth.session_expired');
    await signIn(admin, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret: adminSecret });

    // As telas recusam, menos o login, o perfil e a exportação.
    expectStatus(await admin.get('/me'), 200);
    expectStatus(await admin.get('/tenant-exports'), 200);
    const recusa = await admin.get('/users');
    expectProblem(recusa, 403, 'access.forbidden');
    expect((recusa.body as { detail?: string }).detail).toBe(CLOSING_DETAIL);

    // As rotinas e as filas pulam a rede, mesmo com a lista da rodada lida antes do começo.
    t.clock.advance(DIA);
    const lista = vi.spyOn(t.app.get(JobTenantsService), 'activeTenantIds').mockResolvedValue([net.tenantId]);
    try {
      expect(await job()).toMatchObject({ reserved: 0, confirmations: 0, noShows: 0 });
      expect(await fila()).toMatchObject({ sent: 0, cancelled: 0, failed: 0 });
    } finally {
      lista.mockRestore();
    }
    expect(await job()).toMatchObject({ tenants: 0 });

    // O webhook guarda tudo, fora das tabelas conferidas: a situação, a resposta e o SAIR digitado.
    expect(await responder(statusWhatsapp(`sim-${paraAna.id}`, 'read'))).toMatchObject({ statuses: 1, held: 1 });
    expect(
      await responder(respostaWhatsapp({ from: '5582988776655', context: `sim-${paraMae.id}`, button: 'confirm' })),
    ).toMatchObject({ replies: 1, held: 1 });
    expect(await responder(respostaWhatsapp({ from: ana.telefone, text: 'SAIR' }))).toMatchObject({ held: 1 });
    expect(await estado()).toEqual({ ...antes, held: 3 });

    // A exportação final de verdade: pedida e baixada pelo administrador, gerada pela plataforma, e o lacre. (Um dia
    // se passou: a sessão ociosa venceu, ele entra de novo.)
    await signIn(admin, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret: adminSecret });
    const pedido = await admin.post('/tenant-exports', { confirm: true });
    expectStatus(pedido, 201);
    const exportId = (pedido.body as TenantExport).id;
    const gerada = await exportTenant(
      owner,
      { slug, requestId: exportId, operator: OPERATOR },
      { DATA_ENCRYPTION_KEY: t.env.DATA_ENCRYPTION_KEY },
      // O prazo de download conta pelo relógio da API (o do teste).
      t.clock.now(),
    );
    expect(gerada.final).toBe(true);
    const baixado = await request(t.app.getHttpServer())
      .get(`/api/v1/tenant-exports/${exportId}/file`)
      .set('X-Forwarded-For', admin.ip)
      .set('User-Agent', admin.userAgent)
      .set(
        'Cookie',
        [...admin.cookies].map(([name, value]) => `${name}=${value}`),
      )
      .set(CSRF_HEADER, CSRF_HEADER_VALUE);
    expect(baixado.status).toBe(200);
    expectStatus(await admin.post(`/tenant-exports/${exportId}/confirm`), 200);
    expect(await closeTenant(owner, { slug, operator: OPERATOR })).toMatchObject({ kind: 'closed', exportId });

    // Lacrada: o login é recusado, e o webhook continua guardando.
    expectProblem(await admin.get('/me'), 403, 'auth.tenant_suspended');
    expect(await responder(statusWhatsapp(`sim-${paraMae.id}`, 'delivered'))).toMatchObject({ held: 1 });
    expect(await estado()).toEqual({ ...antes, held: 4 });

    // A reativação desfaz o lacre. A fila aplica o guardado, na ordem, antes de qualquer envio: o SAIR vale, a
    // confirmação confirma, e a situação entra.
    expect(await reactivateTenant(owner, { slug, operator: OPERATOR })).toMatchObject({ unsealed: true });
    await fila();
    const depois = await estado();
    expect(depois).toMatchObject({ held: 0, optOuts: 1 });
    expect(depois.events).toBe(antes.events + 4);
    const confirmado = await inTenant(owner, net.tenantId, (tx) =>
      tx.appointment.findUniqueOrThrow({ where: { id: filho.id }, select: { status: true, confirmedVia: true } }),
    );
    expect(confirmado).toEqual({ status: 'confirmed', confirmedVia: 'whatsapp' });
  });

  it('a recuperação do administrador na rede em encerramento: a senha e o MFA passam (achado 15)', async () => {
    await startClosing(owner, { slug, operator: OPERATOR }, new Date(Date.now() - 10 * MINUTE));
    const recovered = await runAdminRecovery(owner, { email: net.admin.email });
    expect(recovered.actions).toMatchObject({
      reactivated: false,
      membershipCreated: false,
      systemRolesCreated: [],
      permissionsRestored: [],
      mfaRemoved: true,
    });
  });
});
