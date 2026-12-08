import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { AppointmentDetailSchema, CSRF_HEADER, CSRF_HEADER_VALUE, type TenantExport } from '@sl/contracts';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALLOWED_WHILE_CLOSING } from '../../src/core/auth/request-auth.js';
import { CLOSING_DETAIL } from '../../src/core/auth/session.guard.js';
import { JobTenantsService } from '../../src/core/maintenance/job-tenants.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { AppointmentsJobService } from '../../src/modules/appointments/appointments-job.service.js';
import {
  InboundMessagesService,
  WebhookRetryLaterError,
} from '../../src/modules/messaging/inbound-messages.service.js';
import { MessageQueueService } from '../../src/modules/messaging/message-queue.service.js';
import { listTenants, reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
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
      // (M07c) O relógio está na sexta: dois dias depois seria domingo, que fecha; vai para segunda.
      startsAt: ag.horario(3, '10:00'),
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

    // Só quem baixa e confirma a exportação final entra: a recepção é recusada, sem registro na rede.
    const auditoria = () => inTenant(owner, net.tenantId, (tx) => tx.auditEvent.count());
    const antesDaRecusa = await auditoria();
    const recusado = await new TestBrowser(t).post('/auth/login', {
      email: net.reception.email,
      password: net.reception.password,
    });
    expectProblem(recusado, 403, 'auth.tenant_suspended');
    expect((recusado.body as { detail?: string }).detail).toBe(CLOSING_DETAIL);
    expect(await auditoria()).toBe(antesDaRecusa);

    // As telas recusam, menos o login, o perfil e a exportação.
    expectStatus(await admin.get('/me'), 200);
    expectStatus(await admin.get('/tenant-exports'), 200);
    const recusa = await admin.get('/users');
    expectProblem(recusa, 403, 'access.forbidden');
    expect((recusa.body as { detail?: string }).detail).toBe(CLOSING_DETAIL);
    // As rotas novas do develop (a dose de outra unidade pelo entitlementId e as opções da aplicação) recusam igual.
    for (const rota of [
      `/dose-entitlements?unitId=${unidade}&entitlementId=${filho.id}`,
      `/applications/options?unitId=${unidade}&personId=${familia.filhoId}`,
    ]) {
      const r = await admin.get(rota, soUnidade(unidade));
      expectProblem(r, 403, 'access.forbidden');
      expect((r.body as { detail?: string }).detail).toBe(CLOSING_DETAIL);
    }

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
    const lacre = await closeTenant(owner, { slug, operator: OPERATOR }, undefined, {
      // Lacrando (a marca gravada antes da comparação, C3 e C4 da quarta revisão): a sessão aberta caiu, o login não
      // acha mais a conta, a geração da exportação recusa e o webhook guarda fora das tabelas conferidas. Nada disso
      // muda o que a comparação confere: o lacre fecha.
      afterMark: async () => {
        const mesmaSessao = new TestBrowser(t);
        for (const [name, value] of admin.cookies) mesmaSessao.cookies.set(name, value);
        expectProblem(await mesmaSessao.get('/me'), 401, 'auth.session_expired');
        expectProblem(
          await new TestBrowser(t).post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew }),
          401,
          'auth.invalid_credentials',
        );
        await expect(
          exportTenant(
            owner,
            { slug, requestId: exportId, operator: OPERATOR },
            { DATA_ENCRYPTION_KEY: t.env.DATA_ENCRYPTION_KEY },
            t.clock.now(),
          ),
        ).rejects.toThrow(/lacre da rede .* está em curso/);
        expect(await responder(statusWhatsapp(`sim-${paraMae.id}`, 'read'))).toMatchObject({ held: 1 });
        expect(await inTenant(owner, net.tenantId, (tx) => tx.session.count({ where: { revokedAt: null } }))).toBe(0);
      },
    });
    expect(lacre).toMatchObject({ kind: 'closed', exportId });

    // Lacrada: o login é recusado, e o webhook continua guardando.
    expectProblem(await admin.get('/me'), 403, 'auth.tenant_suspended');
    // E3 da quinta revisão: na rede lacrada, o webhook trava a linha dela antes de guardar. Com a linha travada (como
    // no começo da eliminação), ele espera no máximo 2 s e desiste sem guardar (o WhatsApp tenta de novo).
    let soltar!: () => void;
    const travada = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    let travou!: () => void;
    const jaTravou = new Promise<void>((resolve) => {
      travou = resolve;
    });
    const trava = inTenant(owner, net.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${net.tenantId}::uuid FOR NO KEY UPDATE`;
      travou();
      await travada;
    });
    await jaTravou;
    try {
      await expect(responder(statusWhatsapp(`sim-${paraMae.id}`, 'delivered'))).rejects.toBeInstanceOf(
        WebhookRetryLaterError,
      );
    } finally {
      soltar();
      await trava;
    }
    expect(await responder(statusWhatsapp(`sim-${paraMae.id}`, 'delivered'))).toMatchObject({ held: 1 });
    expect(await estado()).toEqual({ ...antes, held: 5 });

    // A reativação desfaz o lacre. A fila aplica o guardado, na ordem, antes de qualquer envio: o SAIR vale, a
    // confirmação confirma, e a situação entra.
    expect(await reactivateTenant(owner, { slug, operator: OPERATOR })).toMatchObject({ unsealed: true });
    await fila();
    const depois = await estado();
    expect(depois).toMatchObject({ held: 0, optOuts: 1 });
    expect(depois.events).toBe(antes.events + 5);
    const confirmado = await inTenant(owner, net.tenantId, (tx) =>
      tx.appointment.findUniqueOrThrow({ where: { id: filho.id }, select: { status: true, confirmedVia: true } }),
    );
    expect(confirmado).toEqual({ status: 'confirmed', confirmedVia: 'whatsapp' });
  });

  it('a fila aplica o guardado fora da reserva: o que falha fica registrado e uma rede com erro não para as outras (A2)', async () => {
    const { paraAna } = await enviarConfirmacoes();
    await startClosing(owner, { slug, operator: OPERATOR }, new Date(Date.now() - 10 * MINUTE));
    expect(await responder(statusWhatsapp(`sim-${paraAna.id}`, 'read'))).toMatchObject({ held: 1 });
    expect(await responder(respostaWhatsapp({ from: ana.telefone, text: 'SAIR' }))).toMatchObject({ held: 1 });
    expect(await reactivateTenant(owner, { slug, operator: OPERATOR })).toMatchObject({ canceledClosing: true });

    const inbound = t.app.get(InboundMessagesService);
    const queue = t.app.get(MessageQueueService);
    const privado = inbound as unknown as Record<
      'writeStatus' | 'applyReply',
      (...args: unknown[]) => Promise<unknown>
    >;
    const reserva = vi.spyOn(queue as unknown as Record<'claim', (...args: unknown[]) => Promise<unknown[]>>, 'claim');
    const guardados = () =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.heldMessageEvent.findMany({
          select: { kind: true, reply: true, attempts: true, lastErrorCode: true },
          orderBy: { receivedAt: 'asc' },
        }),
      );
    // A situação e a oposição falham (um erro do banco, por exemplo): cada rodada conta a tentativa, registra o código e
    // segue; nada sai para a rede enquanto sobrar guardado por aplicar.
    const situacao = vi.spyOn(privado, 'writeStatus').mockRejectedValue(new TypeError('falha fictícia'));
    const resposta = vi.spyOn(privado, 'applyReply').mockRejectedValue(new TypeError('falha fictícia'));
    try {
      for (let rodada = 0; rodada < 5; rodada += 1) await fila();
      expect(reserva).not.toHaveBeenCalled();
      expect(await guardados()).toEqual([
        { kind: 'read', reply: null, attempts: 5, lastErrorCode: 'typeerror' },
        { kind: 'reply', reply: 'opt_out', attempts: 5, lastErrorCode: 'typeerror' },
      ]);
      // Depois de 5 tentativas, a situação para (fica registrada) e a oposição continua sendo tentada: ainda nada sai.
      await fila();
      expect(reserva).not.toHaveBeenCalled();
      expect((await guardados()).map((h) => h.attempts)).toEqual([5, 6]);
      // A plataforma vê o guardado com falha na lista das redes (D11 da quinta revisão).
      const listadas = await listTenants(owner, OPERATOR);
      expect(listadas.find((r) => r.slug === slug)!.heldFailing).toEqual({ optOuts: 1, stopped: 1 });
    } finally {
      situacao.mockRestore();
      resposta.mockRestore();
    }
    // A oposição entra; a situação que parou fica guardada sem impedir o envio, e a fila volta a reservar.
    await fila();
    expect(reserva).toHaveBeenCalledTimes(1);
    expect(await estado()).toMatchObject({ held: 1, optOuts: 1 });

    // Uma rede cujo guardado quebra a rodada (aqui, a primeira da lista) não impede as outras.
    const outra = '00000000-0000-4000-8000-00000000a2a2';
    const lista = vi.spyOn(t.app.get(JobTenantsService), 'activeTenantIds').mockResolvedValue([outra, net.tenantId]);
    const aplicar = inbound.applyHeld.bind(inbound);
    const quebra = vi
      .spyOn(inbound, 'applyHeld')
      .mockImplementation((tenantId, stillActive) =>
        tenantId === outra ? Promise.reject(new Error('falha fictícia')) : aplicar(tenantId, stillActive),
      );
    try {
      expect(await fila()).toMatchObject({ tenants: 2 });
      expect(reserva).toHaveBeenCalledTimes(2);
      expect(reserva.mock.calls.at(-1)?.[0]).toBe(net.tenantId);
    } finally {
      quebra.mockRestore();
      lista.mockRestore();
      reserva.mockRestore();
    }
  });

  it('o evento que esbarra na trava da rede fica para o reenvio, sem parar os outros eventos do lote', async () => {
    const { paraMae, paraAna } = await enviarConfirmacoes();
    const antes = await estado();
    const inbound = t.app.get(InboundMessagesService);
    const privado = inbound as unknown as Record<'status', (...args: unknown[]) => Promise<unknown>>;
    const original = privado.status.bind(inbound);
    // O primeiro evento esbarra na trava (como no começo da eliminação de outra rede); o segundo entra.
    const trava = vi
      .spyOn(privado, 'status')
      .mockImplementationOnce(() => Promise.reject(new Error('canceling statement due to lock timeout (55P03)')))
      .mockImplementation((...args: unknown[]) => original(...args));
    const lote = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'conta',
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  { id: `sim-${paraMae.id}`, status: 'read', timestamp: '1764000000' },
                  { id: `sim-${paraAna.id}`, status: 'read', timestamp: '1764000000' },
                ],
              },
            },
          ],
        },
      ],
    };
    try {
      const erro = await responder(lote).catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(WebhookRetryLaterError);
      expect((erro as WebhookRetryLaterError).deferred).toBe(1);
    } finally {
      trava.mockRestore();
    }
    expect((await estado()).events).toBe(antes.events + 1);
    // O reenvio do lote (o WhatsApp tenta de novo) aplica o que faltou, e o que já entrou fica uma vez.
    expect(await responder(lote)).toMatchObject({ statuses: 2 });
    expect((await estado()).events).toBe(antes.events + 2);
  });

  it('na rede em eliminação, o webhook não guarda nada: só a contagem, na auditoria da plataforma (E3)', async () => {
    const { paraAna } = await enviarConfirmacoes();
    await startClosing(owner, { slug, operator: OPERATOR }, new Date(Date.now() - 10 * MINUTE));
    // A rede lacrada com a eliminação começada (o estado, gravado direto: o fluxo inteiro está em tenant-purge).
    await inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$executeRaw`
        UPDATE tenants SET status = 'inactive', suspended_at = now(), suspend_reason = 'Encerramento (teste)', closed_at = now(),
          closing_export_id = gen_random_uuid(), purge_eligible_at = now(), purge_started_at = now()
        WHERE id = ${net.tenantId}::uuid`,
    );
    const antes = await estado();
    expect(await responder(statusWhatsapp(`sim-${paraAna.id}`, 'read'))).toMatchObject({ ignored: 1, held: 0 });
    expect(await responder(respostaWhatsapp({ from: ana.telefone, text: 'SAIR' }))).toMatchObject({ held: 0 });
    expect(await estado()).toEqual(antes);
    const contados = await owner.platformEvent.findMany({
      where: { tenantId: net.tenantId, action: 'tenant.webhook_ignored' },
      orderBy: { occurredAt: 'asc' },
      select: { details: true },
    });
    expect(contados.map((c) => c.details)).toEqual([{ kind: 'read' }, { kind: 'reply:opt_out' }]);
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

/**
 * ADR-0034 (C11 da quarta revisão e E9 da quinta): a lista fechada das rotas que continuam abertas na rede em
 * encerramento (a quem tem a permissão da exportação final), de qualquer método: um GET também grava (o download). Uma rota nova com `@AllowWhileClosing` numa dessas classes, ou uma
 * classe nova com ele, falha aqui até alguém conferir que ela só grava o que o lacre aceita (`ALLOWED_AFTER_EXPORT`, as
 * sessões, os links da redefinição e o pedido da exportação).
 */
describe('as rotas abertas à rede em encerramento (ADR-0034)', () => {
  it('a lista das rotas @AllowWhileClosing é fechada, inclusive os GET (o download grava)', async () => {
    const t = await createTestApp();
    try {
      const reflector = t.app.get(Reflector);
      const writes: string[] = [];
      const parts = (value: unknown): string[] =>
        [value]
          .flat()
          .map((p) => (typeof p === 'string' ? p : '').replace(/^\/+|\/+$/g, ''))
          .filter((p) => p.length > 0);
      for (const module of t.app.get(ModulesContainer).values()) {
        for (const { metatype } of module.controllers.values()) {
          if (typeof metatype !== 'function') continue;
          const proto = metatype.prototype as Record<string, unknown>;
          for (const name of Object.getOwnPropertyNames(proto)) {
            const handler = proto[name];
            if (name === 'constructor' || typeof handler !== 'function') continue;
            const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
            if (method === undefined) continue;
            const open = reflector.getAllAndOverride<boolean>(ALLOWED_WHILE_CLOSING, [handler, metatype]) === true;
            if (!open) continue;
            const path = [
              ...parts(Reflect.getMetadata(PATH_METADATA, metatype)),
              ...parts(Reflect.getMetadata(PATH_METADATA, handler)),
            ];
            writes.push(`${RequestMethod[method]} /${path.join('/')}`);
          }
        }
      }
      // O que cada uma grava: sessões, dispositivos confiáveis, o MFA, os links da redefinição e os pedidos de exportação
      // (tabelas fora do arquivo e da conferência), colunas de acesso de `users` (voláteis ou fora do arquivo) e as ações
      // de `ALLOWED_AFTER_EXPORT`. Os GET também entram (E9 da quinta revisão): o download grava a contagem e a
      // auditoria (`tenant_export.downloaded`), e o guard toca a sessão em todos.
      expect(writes.sort()).toEqual([
        'DELETE /me/sessions',
        'DELETE /me/sessions/:id',
        'DELETE /me/trusted-devices',
        'DELETE /me/trusted-devices/:id',
        'GET /me',
        'GET /me/sessions',
        'GET /me/trusted-devices',
        'GET /tenant-exports',
        'GET /tenant-exports/:id/file',
        'POST /auth/login',
        'POST /auth/login/tenant',
        'POST /auth/logout',
        'POST /auth/mfa/enroll',
        'POST /auth/mfa/enroll/confirm',
        'POST /auth/mfa/verify',
        'POST /auth/password/change-required',
        'POST /auth/password/forgot',
        'POST /auth/password/reset',
        'POST /tenant-exports',
        'POST /tenant-exports/:id/cancel',
        'POST /tenant-exports/:id/confirm',
        'PUT /me/active-unit',
        'PUT /me/password',
      ]);
    } finally {
      await t.close();
    }
  });
});
