import {
  ApplicationOptionsSchema,
  OfficialRecordPageSchema,
  OfficialRecordRetryResponseSchema,
  OfficialRecordSummarySchema,
  VaccineApplicationSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { RiaAssembler } from '../../src/modules/official-records/ria-assembler.js';
import { RndsQueueService } from '../../src/modules/official-records/rnds-queue.service.js';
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

  const aplicar = async () => {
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
    return VaccineApplicationSchema.parse(res.body);
  };

  it('completa contexto somente pelo aplicador, uma vez, com motivo protegido e sem alterar a aplicação', async () => {
    const app = await aplicar();
    expect(app.officialRecord?.contextPending).toBe(true);
    const path = `/applications/${app.id.toUpperCase()}/official-record/context`;
    const input = {
      unitId: unidade,
      ria: { group: '000210', maternal: '1' },
      reason: 'Conferência de prontuário sintético',
    };
    const before = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccineApplication.findUniqueOrThrow({ where: { id: app.id } }),
    );
    expectProblem(await admin.post(path, input, chave()), 404, 'resource.not_found');
    expectProblem(
      await gerente.post(path, { ...input, ria: { group: '999999', maternal: '1' } }, chave()),
      400,
      'validation_failed',
    );
    const result = await gerente.post(path, input, chave());
    expectStatus(result, 200);
    expect(VaccineApplicationSchema.parse(result.body).officialRecord).toMatchObject({
      status: 'pending',
      contextPending: false,
      attempts: 0,
    });
    const assembled = await t.app.get(RiaAssembler).load({ tenantId: net.tenantId, applicationId: app.id });
    expect(assembled.context).toEqual(input.ria);
    expectProblem(await gerente.post(path, input, chave()), 409, 'application.official_record_not_retryable');
    await inTenant(owner, net.tenantId, async (tx) => {
      expect(await tx.vaccineApplication.findUniqueOrThrow({ where: { id: app.id } })).toEqual(before);
      const rows = await tx.rndsOutbox.findMany({ where: { applicationId: app.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.contextSealed).toBeTruthy();
      expect(Buffer.from(rows[0]!.contextSealed!).toString()).not.toContain(input.reason);
      const events = await tx.auditEvent.findMany({
        where: { entityId: app.id, action: 'application.official_context_completed' },
      });
      expect(events).toMatchObject([{ actorUserId: net.manager.id, changes: { kind: 'register', attempts: 0 } }]);
      expect(JSON.stringify(events)).not.toContain(input.reason);
      expect(JSON.stringify(events)).not.toContain(input.ria.group);
    });
  });

  it('calcula quinze dias em sala sem conexão, preserva o prazo e bloqueia repetição de resultado incerto', async () => {
    await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.update({ where: { id: unidade }, data: { rndsOffline: true } }),
    );
    const app = await aplicar();
    await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.update({ where: { id: unidade }, data: { rndsOffline: false } }),
    );
    const at = new Date(t.clock.now().getTime() - 336 * 3_600_000);
    await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccineApplication.update({ where: { id: app.id }, data: { appliedAt: at } }),
    );
    const summary = async () =>
      OfficialRecordSummarySchema.parse((await gerente.get(`/official-records/summary?unitId=${unidade}`)).body);
    const page = OfficialRecordPageSchema.parse((await gerente.get(`/official-records?unitId=${unidade}`)).body);
    const row = page.items[0]!;
    expect(row).toMatchObject({
      dueSoon: true,
      late: false,
      deadlineAt: new Date(at.getTime() + 360 * 3_600_000).toISOString(),
    });
    expect(row.missing).toContain('grupo de atendimento e condição maternal');
    expect(await summary()).toMatchObject({ late: 0, dueSoon: 1 });
    await inTenant(owner, net.tenantId, async (tx) => {
      await tx.vaccineApplication.update({
        where: { id: app.id },
        data: { appliedAt: new Date(at.getTime() - 24 * 3_600_000) },
      });
      await tx.rndsOutbox.update({
        where: { id: row.outboxId },
        data: { status: 'error', lastErrorCode: 'RNDS-CONFERIR' },
      });
    });
    expect(await summary()).toMatchObject({ late: 1, review: 1, dueSoon: 0 });
    expectProblem(
      await gerente.post(
        `/applications/${app.id}/official-record/context`,
        {
          unitId: unidade,
          ria: { group: '000210', maternal: '1' },
          reason: 'Conferência de prontuário sintético',
        },
        chave(),
      ),
      409,
      'application.official_record_not_retryable',
    );

    const bulk = await gerente.post('/official-records/retry', { unitId: unidade, outboxIds: [row.outboxId] }, chave());
    expect(OfficialRecordRetryResponseSchema.parse(bulk.body)).toEqual({ retried: 0, skipped: 1 });
    expectProblem(
      await gerente.post(`/applications/${app.id}/official-record/retry`, {}, chave()),
      409,
      'application.official_record_not_retryable',
    );
    expectStatus(
      await admin.post(
        `/applications/${app.id}/reversal`,
        { reason: 'Registro errado conferido pelo responsável' },
        chave(),
      ),
      200,
    );
    const records = await inTenant(owner, net.tenantId, (tx) =>
      tx.rndsOutbox.findMany({ where: { applicationId: app.id }, orderBy: { kind: 'desc' } }),
    );
    expect(records).toMatchObject([
      { kind: 'register', status: 'error', deadlineHours: 360 },
      { kind: 'cancel', status: 'pending', deadlineHours: 360 },
    ]);
  });

  it('lista com a pessoa, a vacina e o vacinador, conta, marca o atraso e audita sem nomes', async () => {
    const aplicacao = await aplicar();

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
    await t.app.get(RndsQueueService).runOnce();
    const confirmed = await inTenant(owner, net.tenantId, (tx) =>
      tx.rndsOutbox.findUniqueOrThrow({ where: { id: envio.outboxId } }),
    );
    expect(confirmed).toMatchObject({ status: 'confirmed', environment: 'simulated', contextSealed: null });
    expectProblem(
      await gerente.post(
        `/applications/${aplicacao.id}/official-record/context`,
        {
          unitId: unidade,
          ria: { group: '000210', maternal: '1' },
          reason: 'Conferência de prontuário sintético',
        },
        chave(),
      ),
      409,
      'application.official_record_not_retryable',
    );
  });
});
