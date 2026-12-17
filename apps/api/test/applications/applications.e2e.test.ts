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
import { adulto, chave, type Familia, nomeFicticio, semearFamilia } from '../support/patients.js';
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

  it('(0.37.0) o Aplicador, sem patients.read, vê nas opções só os responsáveis ativos do menor; o registro os confere', async () => {
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { created, browser } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.vaccinator, unitId: unidade }] },
      { login: true },
    );
    const aplicadora = browser!;
    expectStatus(
      await admin.put(`/users/${created.user.id}/professional-registry`, {
        registry: { council: 'COREN', number: '654321', uf: 'al' },
      }),
      200,
    );
    // De propósito (LGPD, mínimo necessário): o papel não lê a ficha do paciente.
    expectProblem(await aplicadora.get(`/patients/${familia.filhoId}`, { csrf: true }), 403, 'access.forbidden');

    // Mais dois responsáveis do menor: a avó, com o vínculo encerrado, e o tio, com o cadastro inativado.
    const hoje = t.clock.now();
    const pessoa = async (nome: string) => {
      const res = await admin.post('/patients', adulto(hoje, { fullName: nome, isPatient: false }), chave());
      expectStatus(res, 201);
      return res.body as { id: string; version: number };
    };
    const vincular = async (guardianId: string, relationship: string) => {
      const res = await admin.post(
        `/patients/${familia.filhoId}/guardians`,
        { guardianId, relationship, isLegal: false, isFinancial: true },
        chave(),
      );
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    const avo = await pessoa(nomeFicticio('Avó'));
    const tio = await pessoa(nomeFicticio('Tio'));
    const vinculoAvo = await vincular(avo.id, 'grandparent');
    await vincular(tio.id, 'other');
    let resposta: unknown;
    const opcoes = async () => {
      const res = await aplicadora.get(`/applications/options?unitId=${unidade}&entitlementId=${com.direitoId}`);
      expectStatus(res, 200);
      resposta = res.body;
      return ApplicationOptionsSchema.parse(res.body);
    };
    expect((await opcoes()).patient.guardians?.map((g) => g.id)).toEqual([familia.maeId, avo.id, tio.id]);
    expectStatus(
      await admin.post(`/patients/${familia.filhoId}/guardians/${vinculoAvo}/end`, { reason: 'Mudança de guarda' }),
      200,
    );
    expectStatus(
      await admin.post(`/patients/${tio.id}/inactivate`, { reason: 'titular_request', version: tio.version }),
      200,
    );
    const o = await opcoes();
    // Só o id da pessoa e o nome de exibição (nada de CPF, parentesco ou contato).
    const bruto = (resposta as { patient: { guardians: Record<string, unknown>[] } }).patient;
    expect(Object.keys(bruto).sort()).toEqual(['guardians', 'isMinor', 'name', 'personId']);
    expect(bruto.guardians.map((g) => Object.keys(g).sort())).toEqual([['displayName', 'id']]);
    expect(o.patient).toMatchObject({ personId: familia.filhoId, isMinor: true });
    expect(o.patient.guardians).toEqual([{ id: familia.maeId, displayName: familia.nomeMae }]);
    const corpo = {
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
    };
    // Responsável fora da lista (vínculo encerrado, pessoa inativa, pessoa sem vínculo): recusado.
    for (const guardianId of [avo.id, tio.id, net.admin.id])
      expectProblem(
        await aplicadora.post('/applications', { ...corpo, guardianId }, chave()),
        422,
        'application.guardian_required',
      );
    const res = await aplicadora.post('/applications', { ...corpo, guardianId: familia.maeId }, chave());
    expectStatus(res, 201);
    expect(VaccineApplicationSchema.parse(res.body).guardian).toMatchObject({ personId: familia.maeId });
    expectNoInternalFields(aplicadora.responses);
  });

  it('(0.37.0) adulto: as opções vêm sem responsáveis e um guardianId fora da lista é recusado no campo', async () => {
    const hoje = t.clock.now();
    const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
    // Uma paciente adulta é a beneficiária de uma dose avulsa vendida na unidade (a mãe da família só é responsável).
    const paciente = await admin.post('/patients', adulto(hoje), chave());
    expectStatus(paciente, 201);
    const adultaId = (paciente.body as { id: string }).id;
    const rascunho = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: adultaId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: sup.vacinaId,
            beneficiaryPersonId: adultaId,
            quantity: 1,
            intent: 'scheduled',
          },
        ],
      },
      naUnidade(),
    );
    expectStatus(rascunho, 201);
    const venda = rascunho.body as { id: string; version: number };
    expectStatus(await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, naUnidade()), 200);
    const dose = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${venda.id}`)).body,
    ).items[0]!;
    const opcoes = await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${dose.id}`);
    expectStatus(opcoes, 200);
    const o = ApplicationOptionsSchema.parse(opcoes.body);
    expect(o.patient).toMatchObject({ personId: adultaId, isMinor: false, guardians: [] });
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const criado = await admin.post('/patients', adulto(hoje), chave());
    expectStatus(criado, 201);
    const outro = criado.body as { id: string };
    const corpo = {
      unitId: unidade,
      entitlementId: dose.id,
      lotId: o.lots[0]!.lotId,
      dose: 'D1',
      route: 'intramuscular',
      site: 'left_deltoid',
      screeningVersion: o.screening.version,
      screening: o.screening.questions.map((q) => ({
        questionId: q.id,
        answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
      })),
    };
    const recusa = expectProblem(
      await gerente.post('/applications', { ...corpo, guardianId: outro.id }, chave()),
      400,
      'validation_failed',
    );
    expect(recusa.errors?.map((e) => e.path)).toEqual(['guardianId']);
    const res = await gerente.post('/applications', corpo, chave());
    expectStatus(res, 201);
    expect(VaccineApplicationSchema.parse(res.body).guardian).toBeNull();
  });

  it('FEFO · rejeita validade divergente ou recolhimento iniciado após a seleção, sem baixar a dose', async () => {
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const options = async () =>
      ApplicationOptionsSchema.parse(
        (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${com.direitoId}`)).body,
      );
    const o = await options();
    const lot = o.lots[0]!;
    const body = {
      unitId: unidade,
      entitlementId: com.direitoId,
      lotId: lot.lotId,
      dose: 'D1',
      route: 'intramuscular',
      site: 'left_vastus_lateralis',
      screeningVersion: o.screening.version,
      screening: o.screening.questions.map((q) => ({
        questionId: q.id,
        answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
      })),
      guardianId: familia.maeId,
      verifiedLot: { lotNumber: lot.lotNumber, expiresOn: lot.expiresOn },
    };
    expectProblem(
      await gerente.post(
        '/applications',
        { ...body, verifiedLot: { ...body.verifiedLot, expiresOn: '2001-01-01' } },
        chave(),
      ),
      422,
      'application.lot_unavailable',
    );
    expectStatus(
      await admin.post(
        '/stock/recalls',
        { vaccineId: sup.vacinaId, lotNumber: lot.lotNumber, reason: 'Recolhimento durante a conferência' },
        chave(),
      ),
      201,
    );
    const blocked = await options();
    expect(blocked.lots).toEqual([]);
    expect(blocked.lotUnavailability).toEqual(expect.arrayContaining(['blocked', 'recalled']));
    expectProblem(await gerente.post('/applications', body, chave()), 422, 'application.lot_unavailable');
    expect((await saldo()).onHand).toBe(20);
    expect((await direito()).status).toBe('pending');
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
        orderBy: { id: 'asc' },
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

  it('(ADR-0045, erro 2) o estorno num lote em recolhimento devolve a dose ao bloqueio do recolhimento, não ao disponível', async () => {
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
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
        lotId: sup.loteId,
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
    const aplicada = VaccineApplicationSchema.parse(res.body);
    const lote = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockLot.findUniqueOrThrow({ where: { id: sup.loteId }, select: { lotNumber: true } }),
    );
    const recolhimento = await admin.post(
      '/stock/recalls',
      { vaccineId: sup.vacinaId, lotNumber: lote.lotNumber, reason: 'Alerta sintético do fabricante' },
      chave(),
    );
    expectStatus(recolhimento, 201);
    const recallId = (recolhimento.body as { id: string }).id;
    const antes = await saldo();
    expect(antes.onHand - antes.reserved - antes.blocked).toBe(0);

    expectStatus(
      await admin.post(`/applications/${aplicada.id}/reversal`, { reason: 'Registro na pessoa errada' }, chave()),
      200,
    );
    const depois = await saldo();
    expect(depois.onHand).toBe(antes.onHand + 1);
    expect(depois.blocked).toBe(antes.blocked + 1);
    expect(depois.onHand - depois.reserved - depois.blocked).toBe(0);
    const bloqueio = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockBlock.findFirstOrThrow({ where: { recallId, dosesInitial: 1 }, orderBy: { id: 'desc' } }),
    );
    expect(bloqueio).toMatchObject({ origin: 'recall', lotId: sup.loteId, unitId: unidade, dosesRemaining: 1 });
    const evento = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { action: 'application.reversed' } }),
    );
    expect(evento.changes).toMatchObject({ productDiscarded: false, recallId });
    expect(
      await inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`),
    ).toEqual([]);
  });
});
