import {
  ApplicationOptionsSchema,
  DoseEntitlementPageSchema,
  type VaccineApplication,
  VaccineApplicationListSchema,
  VaccineApplicationSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/** M08 (ADR-0013): aplicar e estornar pela API, com o estoque, o direito de dose e a auditoria (sl_test). */
describe('aplicações: triagem, aplicação, estorno e histórico (sl_test)', () => {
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

  const saldo = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.stockBalance.findUniqueOrThrow({
        where: { tenantId_unitId_lotId: { tenantId: net.tenantId, unitId: unidade, lotId: sup.loteId } },
      }),
    );
  const direito = () =>
    inTenant(owner, net.tenantId, (tx) => tx.doseEntitlement.findUniqueOrThrow({ where: { id: com.direitoId } }));

  it('a Aplicadora vê a fila de doses da unidade dela, sem ver as vendas', async () => {
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { browser } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.vaccinator, unitId: unidade }] },
      { login: true },
    );
    const aplicadora = browser!;
    const fila = await aplicadora.get(`/dose-entitlements?unitId=${unidade}&status=pending`);
    expectStatus(fila, 200);
    expect(DoseEntitlementPageSchema.parse(fila.body).items.map((i) => i.id)).toContain(com.direitoId);
    // Vendas continuam fora do papel; outra unidade, fora do vínculo.
    expectProblem(await aplicadora.get(`/sales?unitId=${unidade}`), 403, 'access.forbidden');
    const outra = net.units.find((u) => u.id !== unidade)!.id;
    expectStatus(await aplicadora.get(`/dose-entitlements?unitId=${outra}`), 400);
    expectNoInternalFields(aplicadora.responses);
  });

  it('aplica com triagem, responsável e lote FEFO; não aplica duas vezes; estorno por outra pessoa devolve a dose', async () => {
    const opcoes = await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${com.direitoId}`);
    expectStatus(opcoes, 200);
    const o = ApplicationOptionsSchema.parse(opcoes.body);
    expect(o.patient).toMatchObject({ personId: familia.filhoId, isMinor: true });
    expect(o.lots.map((l) => l.lotId)).toContain(sup.loteId);
    expect(o.screening.version).toBe(1);
    const lote = o.lots[0]!;
    const semRisco = o.screening.questions.map((q) => ({
      questionId: q.id,
      answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
    }));
    const corpo = {
      unitId: unidade,
      entitlementId: com.direitoId,
      lotId: lote.lotId,
      dose: 'D1',
      route: 'intramuscular',
      site: 'left_vastus_lateralis',
      screeningVersion: o.screening.version,
      screening: semRisco,
      guardianId: familia.maeId,
    };

    // Sem registro profissional, não aplica.
    expectProblem(await gerente.post('/applications', corpo, chave()), 422, 'application.registry_required');
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    // Menor sem o responsável presente; resposta de risco que bloqueia; risco sem motivo.
    expectProblem(
      await gerente.post('/applications', { ...corpo, guardianId: null }, chave()),
      422,
      'application.guardian_required',
    );
    const bloqueia = o.screening.questions.find((q) => q.blocking)!;
    const comBloqueio = semRisco.map((a) => (a.questionId === bloqueia.id ? { ...a, answer: bloqueia.riskAnswer } : a));
    expectProblem(
      await gerente.post('/applications', { ...corpo, screening: comBloqueio }, chave()),
      422,
      'application.screening_blocked',
    );
    const leve = o.screening.questions.find((q) => !q.blocking)!;
    const comRisco = semRisco.map((a) => (a.questionId === leve.id ? { ...a, answer: leve.riskAnswer } : a));
    expectProblem(
      await gerente.post('/applications', { ...corpo, screening: comRisco }, chave()),
      400,
      'validation_failed',
    );

    const antes = await saldo();
    const res = await gerente.post(
      '/applications',
      { ...corpo, screening: comRisco, riskConfirmation: 'Febre baixa, avaliada pela enfermagem' },
      chave(),
    );
    expectStatus(res, 201);
    const aplicada: VaccineApplication = VaccineApplicationSchema.parse(res.body);
    expect(aplicada).toMatchObject({
      patient: { personId: familia.filhoId },
      guardian: { personId: familia.maeId },
      dose: 'D1',
      vaccinatorRegistry: { council: 'COREN', number: '123456', uf: 'AL' },
      alerts: ['screening_risk'],
      reversed: null,
    });
    expect((await saldo()).onHand).toBe(antes.onHand - 1);
    expect(await direito()).toMatchObject({ status: 'applied', applicationUnitId: unidade });
    // O mesmo direito não é aplicado de novo.
    expectProblem(
      await gerente.post('/applications', { ...corpo, screening: comRisco, riskConfirmation: 'Outra vez' }, chave()),
      409,
      'application.entitlement_unavailable',
    );

    // Estorno: quem aplicou não estorna; outra pessoa estorna, a dose volta e o direito fica pendente.
    expectProblem(
      await gerente.post(`/applications/${aplicada.id}/reversal`, { reason: 'Registro errado' }, chave()),
      403,
      'application.self_reversal',
    );
    const estorno = await admin.post(
      `/applications/${aplicada.id}/reversal`,
      { reason: 'Vacina registrada na pessoa errada' },
      chave(),
    );
    expectStatus(estorno, 200);
    expect(VaccineApplicationSchema.parse(estorno.body).reversed).toMatchObject({
      userId: net.admin.id,
      reason: 'Vacina registrada na pessoa errada',
    });
    expect((await saldo()).onHand).toBe(antes.onHand);
    expect(await direito()).toMatchObject({ status: 'pending', applicationUnitId: null });
    expectProblem(
      await admin.post(`/applications/${aplicada.id}/reversal`, { reason: 'De novo' }, chave()),
      409,
      'application.already_reversed',
    );

    // Histórico: a aplicação estornada aparece; a leitura é auditada sem dado de saúde.
    const hist = await gerente.get(`/patients/${familia.filhoId}/applications`, { csrf: true });
    expectStatus(hist, 200);
    expect(VaccineApplicationListSchema.parse(hist.body).items.map((i) => i.id)).toEqual([aplicada.id]);
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: { in: ['application.created', 'application.reversed', 'application.history_viewed'] } },
        orderBy: { occurredAt: 'asc' },
      }),
    );
    expect(eventos.map((e) => e.action)).toEqual([
      'application.created',
      'application.reversed',
      'application.history_viewed',
    ]);
    const texto = JSON.stringify(eventos);
    for (const proibido of ['Febre baixa', 'pessoa errada', familia.nomeMae]) expect(texto).not.toContain(proibido);
  });
});
