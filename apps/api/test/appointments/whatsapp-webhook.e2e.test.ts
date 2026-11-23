import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AppointmentDetailSchema } from '@sl/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppointmentsJobService } from '../../src/modules/appointments/appointments-job.service.js';
import { MessageQueueService } from '../../src/modules/messaging/message-queue.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp } from '../support/auth-app.js';
import { inTenant, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { adulto } from '../support/patients.js';
import { semearSuprimentos } from '../support/supplies.js';
import { agendaDe, GRADE, naUnidade, relogioDaAgenda, respostaWhatsapp, soUnidade, statusWhatsapp } from './support.js';

const SECRET = 'segredo-ficticio-do-aplicativo';
const VERIFY = 'verificacao-ficticia-da-inscricao';
const WEBHOOK = '/api/v1/webhooks/whatsapp';
const assinar = (raw: string) => `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;

/**
 * ADR-0019: o webhook só existe no modo real e confere a assinatura antes de qualquer efeito. A "Meta" aqui é um
 * servidor local (nada sai da máquina) e os valores são fictícios.
 */
describe('WhatsApp oficial (modo real com servidor local): envio, webhook assinado e respostas (sl_test)', () => {
  let owner: PrismaClient;
  let meta: Server;
  const recebidos: { url: string; auth: string; body: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    owner = createOwnerClient();
    meta = createServer((req, res) => {
      let data = '';
      req.on('data', (c: Buffer) => (data += c.toString('utf8')));
      req.on('end', () => {
        recebidos.push({
          url: req.url ?? '',
          auth: String(req.headers.authorization),
          body: JSON.parse(data) as Record<string, unknown>,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ messages: [{ id: `wamid.TESTE${String(recebidos.length)}` }] }));
      });
    });
    await new Promise<void>((resolve) => meta.listen(0, '127.0.0.1', resolve));
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => meta.close(() => resolve()));
    await owner.$disconnect();
  });

  it('no modo simulado o webhook não existe', async () => {
    const t = await createTestApp();
    try {
      expect((await request(t.app.getHttpServer()).get(WEBHOOK).query({ 'hub.mode': 'subscribe' })).status).toBe(404);
      const raw = JSON.stringify({ entry: [] });
      const res = await request(t.app.getHttpServer())
        .post(WEBHOOK)
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', assinar(raw))
        .send(raw);
      expect(res.status).toBe(404);
    } finally {
      await t.close();
    }
  });

  it('verifica a inscrição, envia pelo provedor, recusa assinatura errada e aplica a situação e a resposta', async () => {
    const port = (meta.address() as AddressInfo).port;
    const t: TestApp = await createTestApp({
      clock: relogioDaAgenda(),
      env: {
        WHATSAPP_PROVIDER: 'meta',
        WHATSAPP_API_URL: `http://127.0.0.1:${String(port)}/v23.0`,
        WHATSAPP_PHONE_NUMBER_ID: '1234567890',
        WHATSAPP_ACCESS_TOKEN: 'token-ficticio-de-teste',
        WHATSAPP_APP_SECRET: SECRET,
        WHATSAPP_VERIFY_TOKEN: VERIFY,
      },
    });
    try {
      const http = () => request(t.app.getHttpServer());
      const ok = await http()
        .get(WEBHOOK)
        .query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': 'desafio-123' });
      expect(ok.status).toBe(200);
      expect(ok.text).toBe('desafio-123');
      expect(
        (
          await http()
            .get(WEBHOOK)
            .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'errado', 'hub.challenge': 'x' })
        ).status,
      ).toBe(403);

      const net = await seedNetwork(owner, t.clock.now());
      const admin = await signInAdmin(t, net);
      const gerente = await signInWith(t, net.manager.email, net.manager.password);
      const unidade = net.reception.unitId;
      const unit = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
      const ag = agendaDe(t.clock, unit.timezone);
      const sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
      expectStatus(await gerente.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade)), 200);
      const pessoa = await admin.post('/patients', adulto(t.clock.now()), naUnidade(unidade));
      expectStatus(pessoa, 201);
      const criado = await gerente.post(
        '/appointments',
        {
          unitId: unidade,
          patientId: (pessoa.body as { id: string }).id,
          startsAt: ag.horario(1, '09:00'),
          items: [{ vaccineId: sup.vacinaId }],
        },
        naUnidade(unidade),
      );
      expectStatus(criado, 201);
      const a = AppointmentDetailSchema.parse(criado.body);
      await t.app.get(AppointmentsJobService).runOnce();
      expect(await t.app.get(MessageQueueService).runOnce()).toMatchObject({ sent: 1 });
      expect(recebidos).toHaveLength(1);
      expect(recebidos[0]).toMatchObject({
        url: '/v23.0/1234567890/messages',
        auth: 'Bearer token-ficticio-de-teste',
        body: { to: '5582988771122', type: 'template', template: { name: 'sl_confirmacao_agendamento' } },
      });
      expect(JSON.stringify(recebidos[0]!.body)).not.toMatch(/Vacina|cpf/i);

      const postar = (corpo: object, assinatura?: string) => {
        const raw = JSON.stringify(corpo);
        return http()
          .post(WEBHOOK)
          .set('Content-Type', 'application/json')
          .set('X-Hub-Signature-256', assinatura ?? assinar(raw))
          .send(raw);
      };
      const ver = async () =>
        AppointmentDetailSchema.parse((await gerente.get(`/appointments/${a.id}`, soUnidade(unidade))).body);

      // Assinatura errada ou ausente: nada acontece.
      expect((await postar(statusWhatsapp('wamid.TESTE1', 'read'), 'sha256=00')).status).toBe(403);
      expect((await http().post(WEBHOOK).set('Content-Type', 'application/json').send('{}')).status).toBe(403);
      expect((await ver()).messages[0]!.status).toBe('sent');

      expect((await postar(statusWhatsapp('wamid.TESTE1', 'delivered'))).status).toBe(200);
      expect((await postar(statusWhatsapp('wamid.TESTE1', 'read'))).status).toBe(200);
      expect((await ver()).messages[0]).toMatchObject({ status: 'read', simulated: false });

      const resposta = respostaWhatsapp({
        id: 'wamid.RESP1',
        from: '5582988771122',
        context: 'wamid.TESTE1',
        button: 'confirm',
      });
      expect((await postar(resposta)).status).toBe(200);
      expect((await postar(resposta)).status).toBe(200);
      const confirmado = await ver();
      expect(confirmado).toMatchObject({ status: 'confirmed', confirmation: { via: 'whatsapp' } });
      expect(confirmado.messages[0]!.reply).toBe('confirm');
      const respostas = await inTenant(owner, net.tenantId, (tx) =>
        tx.outboundMessageEvent.count({ where: { kind: 'reply' } }),
      );
      expect(respostas).toBe(1);
      // Corpo que não é JSON (com a assinatura certa): recusado sem efeito.
      expect(
        (
          await http()
            .post(WEBHOOK)
            .set('Content-Type', 'application/json')
            .set('X-Hub-Signature-256', assinar('{x'))
            .send('{x')
        ).status,
      ).toBe(400);
    } finally {
      await t.close();
    }
  });
});
