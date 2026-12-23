import { type Notification, NotificationListSchema, NotificationSettingListSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, systemRoleIds } from '../support/admin.js';
import { expectStatus, MINUTE, type TestBrowser } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { type FakeRnds, startFakeRnds } from '../support/fake-rnds.js';
import { chave } from '../support/patients.js';
import { CNES, RndsWorld } from '../support/rnds-world.js';

const HOUR = 60 * MINUTE;

/** ADR-0072: o prazo oficial do envio ao DATASUS na central de avisos (ADR-0025). Dados fictícios e RNDS falsa local. */
describe('Aviso de prazo do DATASUS no sino (banco de teste, RNDS falsa)', () => {
  let owner: PrismaClient;
  let rnds: FakeRnds;
  let w: RndsWorld;

  beforeAll(async () => {
    owner = createOwnerClient();
    rnds = await startFakeRnds();
  });
  beforeEach(() => rnds.reset());
  afterEach(async () => {
    expectNoInternalFields([...w.admin.responses, ...w.gerente.responses]);
    await w.close();
  });
  afterAll(async () => {
    await rnds.close();
    await owner.$disconnect();
  });

  const avisos = async (nav: TestBrowser = w.gerente, unitId = w.mcz): Promise<Notification[]> => {
    const res = await nav.get(`/notifications?unitId=${unitId}`, { headers: { 'X-Unit-Id': unitId } });
    expectStatus(res, 200);
    return NotificationListSchema.parse(res.body).items.filter((n) => n.source === 'official_records');
  };
  const ligar = (enabled: boolean) => w.db((tx) => tx.rndsUnitSettings.updateMany({ data: { enabled } }));
  const pronto = async (certificateUntil?: Date) => {
    w = await RndsWorld.create(owner, rnds);
    await w.completeRegistry();
    await w.enableUnit(w.mcz, CNES.mcz, '99', certificateUntil);
  };

  it('avisa antes do prazo, destaca o atraso e mostra os mesmos números da lista filtrada, sem dado da pessoa', async () => {
    await pronto();
    const a = await w.dose();
    await w.dose({ dose: 'D2' });
    expect(await avisos()).toEqual([]);

    // Perto do prazo: duas horas antes das 24.
    await w.advance(22 * HOUR + 5 * MINUTE);
    const [perto, ...resto] = await avisos();
    expect(resto).toEqual([]);
    expect(perto).toMatchObject({
      kind: 'send_due_soon',
      severity: 'warning',
      unitId: w.mcz,
      refId: null,
      entityType: null,
      message: '2 registros perto do prazo de envio ao DATASUS',
      seen: false,
    });
    expect((await w.list({ deadline: 'soon' })).items).toHaveLength(2);

    // Passou: o aviso de "perto" dá lugar ao de atraso.
    await w.advance(2 * HOUR);
    const [atraso, ...outros] = await avisos();
    expect(outros).toEqual([]);
    expect(atraso).toMatchObject({
      kind: 'send_late',
      severity: 'critical',
      message: '2 registros fora do prazo de envio ao DATASUS',
    });
    const lista = await w.list({ deadline: 'late' });
    expect(lista.items).toHaveLength(2);
    expect(atraso!.at).toBe(lista.items.map((i) => i.deadlineAt!).sort()[0]);

    // Só a contagem: nada que identifique a pessoa, a dose ou a aplicação.
    const texto = JSON.stringify([perto, atraso]);
    for (const segredo of [w.childCns, a.id, a.patient.personId, a.patient.name, a.vaccine.name, a.lot.number])
      expect(texto).not.toContain(segredo);

    // Enviadas, o aviso some sozinho.
    await w.queue();
    expect(await avisos()).toEqual([]);
  });

  it('o visto é da pessoa, volta no dia seguinte e volta na hora quando mais um registro atrasa', async () => {
    await pronto();
    await w.dose();
    await w.advance(24 * HOUR + MINUTE);
    const marcar = async (key: string) =>
      expectStatus(await w.gerente.post('/notifications/seen', { keys: [key] }, chave()), 200);
    const [primeiro] = await avisos();
    await marcar(primeiro!.key);
    expect((await avisos())[0]).toMatchObject({ key: primeiro!.key, seen: true });
    expect((await avisos(w.admin))[0]).toMatchObject({ key: primeiro!.key, seen: false });

    // Outra dose atrasa: não fica escondida atrás do aviso já visto.
    const nova = await w.dose({ dose: 'D2' });
    await w.db(async (tx) => {
      await tx.$executeRaw`ALTER TABLE vaccine_applications DISABLE TRIGGER USER`;
      await tx.$executeRaw`UPDATE vaccine_applications SET applied_at = applied_at + interval '30 seconds' WHERE id = ${nova.id}::uuid`;
      await tx.$executeRaw`ALTER TABLE vaccine_applications ENABLE TRIGGER USER`;
    });
    await w.advance(5 * MINUTE);
    const [segundo] = await avisos();
    expect(segundo).toMatchObject({ seen: false, message: '2 registros fora do prazo de envio ao DATASUS' });
    await marcar(segundo!.key);
    expect((await avisos())[0]!.seen).toBe(true);
    await w.advance(24 * HOUR);
    expect((await avisos())[0]).toMatchObject({ kind: 'send_late', seen: false });
  });

  it('a fila bloqueada também avisa; o envio desligado, a unidade sem credencial e a instalação sem envio, nunca', async () => {
    const validade = new Date(Date.now() + 40 * HOUR);
    await pronto(validade);
    await w.dose();
    await w.advance(24 * HOUR + MINUTE);
    // A RNDS fora do ar.
    await w.db((tx) =>
      tx.rndsUnitSettings.updateMany({
        data: { connectionOk: false, connectionCode: 'RNDS-REDE', connectionAt: w.t.clock.now() },
      }),
    );
    const parado = '1 registro fora do prazo de envio ao DATASUS. O envio da unidade está parado';
    expect(await avisos()).toMatchObject([{ kind: 'send_late', message: parado }]);
    // O certificado vencido.
    await w.advance(5 * 24 * HOUR);
    expect((await w.overview()).units.find((u) => u.id === w.mcz)!.channel).toBe('certificate_expired');
    expect(await avisos()).toMatchObject([{ kind: 'send_late', message: parado }]);

    // Desligado, mesmo com o certificado vencido (a situação mostra primeiro o que falta): nenhum aviso.
    await ligar(false);
    expect((await w.overview()).units.find((u) => u.id === w.mcz)!.channel).toBe('certificate_expired');
    expect((await w.overview()).late).toBe(1);
    expect(await avisos()).toEqual([]);
    expect(await avisos(w.admin)).toEqual([]);
    // A outra unidade nunca foi configurada.
    expect(await avisos(w.gerente, w.rec)).toEqual([]);
    await ligar(true);
    expect(await avisos()).toHaveLength(1);
    // O aviso é da unidade pedida, e só dela.
    expect(await avisos(w.gerente, w.rec)).toEqual([]);
  });

  it('sem envio na instalação (como está a produção), nenhum aviso', async () => {
    w = await RndsWorld.create(owner, rnds, { RNDS_PROVIDER: 'disabled' });
    await w.completeRegistry();
    await w.dose({ ria: null });
    await w.advance(48 * HOUR);
    expect((await w.overview()).late).toBe(1);
    expect(await avisos()).toEqual([]);
  });

  it('só quem lê as aplicações da unidade recebe, e a rede desliga cada rotina', async () => {
    await pronto();
    await w.dose();
    await w.advance(23 * HOUR);
    const roles = await systemRoleIds(owner, w.net.tenantId);
    const pessoa = async (roleId: string, unitId: string | null) =>
      (await createUser(w.t, w.admin, { memberships: [{ roleId, unitId }] }, { login: true })).browser!;
    const financeiro = await pessoa(roles.finance, null);
    const aplicador = await pessoa(roles.vaccinator, w.mcz);
    expect(await avisos(financeiro)).toEqual([]);
    expect(await avisos(aplicador)).toMatchObject([{ kind: 'send_due_soon' }]);

    const desligar = async (...off: string[]) => {
      const { items } = NotificationSettingListSchema.parse((await w.admin.get('/notification-settings')).body);
      const body = {
        items: items.map((s) => ({
          routine: s.routine,
          days: s.days,
          enabled: s.routine.startsWith('official_record_') ? !off.includes(s.routine) : s.enabled,
        })),
      };
      expectStatus(await w.admin.put('/notification-settings', body), 200);
    };
    await desligar('official_record_due_soon');
    expect(await avisos()).toEqual([]);
    await w.advance(2 * HOUR);
    expect(await avisos()).toMatchObject([{ kind: 'send_late' }]);
    await desligar('official_record_late');
    expect(await avisos()).toEqual([]);
    await desligar();
    expect(await avisos()).toHaveLength(1);
  });

  it('a dose anterior ao início e a que já terminou não têm prazo; a exclusão que espera decisão tem', async () => {
    w = await RndsWorld.create(owner, rnds);
    await w.completeRegistry();
    await w.dose();
    await w.advance(MINUTE);
    await w.enableUnit(w.mcz, CNES.mcz);
    const b = await w.dose({ dose: 'D2' });
    await w.queue();
    await w.advance(48 * HOUR);
    expect(await avisos()).toEqual([]);
    expectStatus(
      await w.admin.post(`/applications/${b.id}/reversal`, { reason: 'Lançamento errado (fictício)' }, chave()),
      200,
    );
    await w.advance(3 * 24 * HOUR);
    expect(await avisos()).toMatchObject([
      { kind: 'send_late', message: '1 registro fora do prazo de envio ao DATASUS' },
    ]);
    expect((await w.list({ deadline: 'late' })).items.map((i) => i.state)).toEqual(['exclusion_decision']);
  });
});
