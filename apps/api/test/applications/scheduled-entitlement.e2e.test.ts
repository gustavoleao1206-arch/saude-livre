import { addDays, ApplicationOptionsSchema, AppointmentDetailSchema, nfeAccessKeyCheckDigit } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import {
  type Agenda,
  agendaDe,
  direitoDe,
  GRADE,
  naUnidade,
  relogioDaAgenda,
  soUnidade,
  venderDoses,
} from '../appointments/support.js';

/**
 * ADR-0045 (erro 3): a dose agendada sem reserva (o direito fica `scheduled`, nenhum lote vale na data do horário) é
 * aplicada antes, com um lote que vale hoje. A API e a guarda do direito aceitavam; a guarda da aplicação recusava.
 */
describe('aplicação de dose agendada sem reserva (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let ag: Agenda;
  let familia: Familia;
  let sup: Suprimentos;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ clock: relogioDaAgenda() });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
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
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  /** Recebe um lote de validade curta (vale hoje, não vale no dia do horário). */
  const receberLoteCurto = async (lote: string, validade: string, doses: number) => {
    const me = (await admin.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
    const recipient = me.units.find((u) => u.id === unidade)!.legalEntityCnpj;
    const first43 = `272611${sup.fornecedorCnpj}55001${'000000951'}112345678`;
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId: unidade,
        supplierId: sup.fornecedorId,
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number: 951,
          series: 1,
          issuedOn: addDays(ag.hoje(), -1),
          issuerCnpj: sup.fornecedorCnpj,
          recipientCnpj: recipient,
          total: `${String(doses)}.00`,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Lote de validade curta',
        items: [
          {
            productId: sup.apresentacaoId,
            commercialUnit: 'dose',
            quantity: doses,
            costs: { product: `${String(doses)}.00` },
            confirmShortExpiry: true,
            lots: [{ lotNumber: lote, expiresOn: validade, doses }],
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { items: { lots: { lot: { id: string } }[] }[] }).items[0]!.lots[0]!.lot.id;
  };

  it('o direito agendado (sem reserva) é aplicado com o lote que vale hoje', async () => {
    expectStatus(await gerente.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade)), 200);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    // O lote da semente fica todo bloqueado (11 doses na perda pendente, as outras 9 num bloqueio manual); o único
    // lote disponível vence antes do horário.
    expectStatus(
      await admin.post(
        '/stock/blocks',
        { unitId: unidade, lotId: sup.loteId, doses: 9, reason: 'Frascos com o rótulo danificado' },
        naUnidade(unidade),
      ),
      201,
    );
    const curto = await receberLoteCurto('LCURTO', addDays(ag.hoje(), 2), 5);
    const { direitos } = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: familia.filhoId,
      pagadorId: familia.maeId,
    });
    const direito = direitos[0]!;
    const horario = await admin.post(
      '/appointments',
      {
        unitId: unidade,
        patientId: familia.filhoId,
        startsAt: ag.horario(5, '10:00'),
        items: [{ entitlementId: direito }],
      },
      naUnidade(unidade),
    );
    expectStatus(horario, 201);
    expect(AppointmentDetailSchema.parse(horario.body).items[0]).toMatchObject({
      reservationState: 'no_stock',
      reservation: null,
    });
    expect((await direitoDe(owner, net.tenantId, direito)).status).toBe('scheduled');

    const opcoes = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${direito}`, soUnidade(unidade))).body,
    );
    expect(opcoes.lots.map((l) => l.lotId)).toEqual([curto]);
    const aplicada = await gerente.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId: direito,
        lotId: curto,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: opcoes.screening.version,
        screening: opcoes.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      naUnidade(unidade),
    );
    expectStatus(aplicada, 201);
    expect(await direitoDe(owner, net.tenantId, direito)).toMatchObject({
      status: 'applied',
      applicationUnitId: unidade,
    });
    expect(
      await inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`),
    ).toEqual([]);
  });
});
