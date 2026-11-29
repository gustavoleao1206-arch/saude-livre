import {
  ApplicationOptionsSchema,
  OfficialRecordPageSchema,
  OfficialRecordRetryResponseSchema,
  OfficialRecordSummarySchema,
  VaccineApplicationSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/** Envio à RNDS, F3 (.ai/architecture/M08-datasus.md): o painel dos envios da unidade (sl_test, dados fictícios). */
describe('painel dos envios oficiais: lista, contagens, prazo de 24 horas e reprocessar em lote (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    unidade = net.manager.unitIds[0]!;
    const legalEntityId = (
      await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }))
    ).legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, legalEntityId, sup.vacinaId, familia);
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('lista com a pessoa, a vacina e o vacinador; conta; marca o atraso; reprocessa só os com erro; audita sem nomes', async () => {
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'AL' },
      }),
      200,
    );
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${com.direitoId}`)).body,
    );
    const res = await gerente.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId: com.direitoId,
        lotId: o.lots[0]!.lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: o.screening.version,
        screening: o.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      chave(),
    );
    expectStatus(res, 201);
    const aplicacao = VaccineApplicationSchema.parse(res.body);

    const lista = OfficialRecordPageSchema.parse((await gerente.get(`/official-records?unitId=${unidade}`)).body);
    expect(lista.items).toHaveLength(1);
    const envio = lista.items[0]!;
    expect(envio).toMatchObject({
      kind: 'register',
      status: 'pending',
      late: false,
      applicationId: aplicacao.id,
      patient: { personId: familia.filhoId, name: aplicacao.patient.name },
      vaccine: { id: sup.vacinaId },
      vaccinator: { id: net.manager.id },
    });
    expect(
      OfficialRecordSummarySchema.parse((await gerente.get(`/official-records/summary?unitId=${unidade}`)).body),
    ).toMatchObject({ pending: 1, error: 0, late: 0, oldestUnconfirmedAt: envio.appliedAt });

    // Filtros: por situação e pelo período da aplicação.
    expect(
      OfficialRecordPageSchema.parse((await gerente.get(`/official-records?unitId=${unidade}&status=error`)).body)
        .items,
    ).toEqual([]);
    expect(
      OfficialRecordPageSchema.parse((await gerente.get(`/official-records?unitId=${unidade}&to=2000-01-01`)).body)
        .items,
    ).toEqual([]);

    // Aplicada há 25 horas, sem confirmação: atrasada (a portaria pede até 24 horas). A data recua direto no banco
    // do teste (o dono da base não passa pela guarda da aplicação).
    await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccineApplication.update({
        where: { id: aplicacao.id },
        data: { appliedAt: new Date(t.clock.now().getTime() - 25 * 3_600_000) },
      }),
    );
    expect(
      OfficialRecordPageSchema.parse((await gerente.get(`/official-records?unitId=${unidade}&late=true`)).body).items,
    ).toMatchObject([{ outboxId: envio.outboxId, late: true }]);
    expect(
      OfficialRecordSummarySchema.parse((await gerente.get(`/official-records/summary?unitId=${unidade}`)).body).late,
    ).toBe(1);

    // Reprocessar: só o que está com erro volta para a fila; envio desconhecido é 404.
    let lote = await gerente.post('/official-records/retry', { unitId: unidade, outboxIds: [envio.outboxId] }, chave());
    expectStatus(lote, 200);
    expect(OfficialRecordRetryResponseSchema.parse(lote.body)).toEqual({ retried: 0, skipped: 1 });
    await inTenant(owner, net.tenantId, (tx) =>
      tx.rndsOutbox.update({
        where: { id: envio.outboxId },
        data: { status: 'error', lastErrorCode: 'RNDS-FALTA', lastErrorMessage: 'Falta no cadastro: CNES da unidade.' },
      }),
    );
    lote = await gerente.post('/official-records/retry', { unitId: unidade, outboxIds: [envio.outboxId] }, chave());
    expect(OfficialRecordRetryResponseSchema.parse(lote.body)).toEqual({ retried: 1, skipped: 0 });
    const linha = await inTenant(owner, net.tenantId, (tx) =>
      tx.rndsOutbox.findUniqueOrThrow({ where: { id: envio.outboxId } }),
    );
    expect(linha.status).toBe('pending');
    expectProblem(
      await gerente.post(
        '/official-records/retry',
        { unitId: unidade, outboxIds: [envio.outboxId, '019a0000-0000-7000-8000-000000000999'] },
        chave(),
      ),
      404,
      'resource.not_found',
    );

    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: { in: ['application.official_records_listed', 'application.official_record_retried'] } },
        orderBy: { occurredAt: 'asc' },
      }),
    );
    expect(eventos.filter((e) => e.action === 'application.official_records_listed')).toHaveLength(4);
    expect(eventos.filter((e) => e.action === 'application.official_record_retried').map((e) => e.changes)).toEqual([
      { kind: 'register', attempts: 0, batch: true },
    ]);
    expect(JSON.stringify(eventos)).not.toContain(aplicacao.patient.name);
  });
});
