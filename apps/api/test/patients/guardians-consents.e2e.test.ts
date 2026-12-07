import { randomUUID } from 'node:crypto';
import {
  type ConsentTerm,
  ConsentTermListSchema,
  ConsentTermSchema,
  type GuardianLink,
  GuardianLinkSchema,
  type Patient,
  PatientConsentsSchema,
  PatientSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { cnpjFrom, expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave, cnsValido, criancaComMae, maeNova, nascidoHa } from '../support/patients.js';

const DAY = 86_400_000;

/** Responsáveis, inativação (com unificação), consentimentos e termos (M02 2.4.4–2.4.7), no sl_test. */
describe('pacientes: responsáveis, inativação, consentimentos e termos (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let recepcao: TestBrowser;
  let hoje: Date;
  let termos: Record<'vaccination_reminders' | 'promotions', ConsentTerm>;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    hoje = t.clock.now();
    net = await seedNetwork(owner, hoje);
    admin = await signInAdmin(t, net);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const publicar = async (purpose: 'vaccination_reminders' | 'promotions') => {
      const draft = await admin.post('/consent-terms', {
        purpose,
        body: `Texto de demonstração para ${purpose}, sem validade.`,
      });
      expectStatus(draft, 201);
      const pub = await admin.post(`/consent-terms/${(draft.body as ConsentTerm).id}/publish`);
      expectStatus(pub, 200);
      return ConsentTermSchema.parse(pub.body);
    };
    termos = {
      vaccination_reminders: await publicar('vaccination_reminders'),
      promotions: await publicar('promotions'),
    };
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...recepcao.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const criar = async (corpo: object, nav = recepcao): Promise<Patient> => {
    const res = await nav.post('/patients', corpo, chave());
    expectStatus(res, 201);
    return PatientSchema.parse(res.body);
  };
  const abrir = async (id: string, nav = recepcao): Promise<Patient> => {
    const res = await nav.get(`/patients/${id}`);
    expectStatus(res, 200);
    return PatientSchema.parse(res.body);
  };
  const vincular = (id: string, corpo: object) => recepcao.post(`/patients/${id}/guardians`, corpo, chave());
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));

  // ---------------------------------------------------------------- responsáveis

  it('vínculos: pessoa existente, ciclo, repetido, inativo e limite de 4; vínculo de outra pessoa → 404', async () => {
    const filho = await criar(criancaComMae(hoje, 7));
    const mae = filho.guardians[0]!.guardian;
    const pai = await criar(adulto(hoje, { sex: 'male', isPatient: false }));
    const res = await vincular(filho.id, {
      guardianId: pai.id,
      relationship: 'father',
      isLegal: true,
      isFinancial: false,
    });
    expectStatus(res, 201);
    const link = GuardianLinkSchema.parse(res.body);
    expect(link).toMatchObject({ relationship: 'father', isLegal: true, legalEffective: true, endedAt: null });

    // A mãe não pode virar dependente do filho (ciclo), nem ser vinculada de novo.
    const ciclo = await vincular(mae.id, {
      guardianId: filho.id,
      relationship: 'other',
      isLegal: false,
      isFinancial: true,
    });
    expect(expectProblem(ciclo, 422, 'patient.guardian_invalid').errors?.[0]?.path).toBe('guardianId');
    expectProblem(
      await vincular(filho.id, { guardianId: mae.id, relationship: 'mother', isLegal: true, isFinancial: true }),
      422,
      'patient.guardian_invalid',
    );
    expectProblem(
      await vincular(filho.id, { guardianId: filho.id, relationship: 'other', isLegal: false, isFinancial: true }),
      422,
      'patient.guardian_invalid',
    );
    expectProblem(
      await vincular(filho.id, { guardianId: randomUUID(), relationship: 'other', isLegal: false, isFinancial: true }),
      422,
      'patient.guardian_invalid',
    );
    // Até 4 ativos.
    for (let i = 0; i < 2; i += 1) {
      expectStatus(
        await vincular(filho.id, {
          newGuardian: { ...adulto(hoje), isPatient: false },
          relationship: 'other',
          isLegal: false,
          isFinancial: true,
        }),
        201,
      );
    }
    const quinto = await vincular(filho.id, {
      newGuardian: { ...adulto(hoje), isPatient: false },
      relationship: 'grandparent',
      isLegal: false,
      isFinancial: true,
    });
    expectProblem(quinto, 422, 'patient.guardian_invalid');

    // Vínculo de outra pessoa do mesmo tenant: preso ao registro.
    const outro = await criar(criancaComMae(hoje, 3));
    expectProblem(
      await recepcao.patch(`/patients/${outro.id}/guardians/${link.id}`, { isFinancial: true }),
      404,
      'resource.not_found',
    );
    expectProblem(
      await recepcao.post(`/patients/${outro.id}/guardians/${link.id}/end`, { reason: 'Tentativa cruzada' }),
      404,
      'resource.not_found',
    );
    // Responsável legal já cadastrado sem data de nascimento: corrigir o cadastro dele antes (2.4.2).
    const semData = await criar(adulto(hoje, { isPatient: false, birthDate: null }));
    const semDataRes = await vincular(outro.id, {
      guardianId: semData.id,
      relationship: 'tutor',
      isLegal: true,
      isFinancial: false,
    });
    expect(expectProblem(semDataRes, 422, 'patient.guardian_invalid').errors?.[0]?.path).toBe('guardianId');
    // Inativo não recebe vínculo novo.
    const inativo = await criar(adulto(hoje));
    expectStatus(
      await recepcao.post(`/patients/${inativo.id}/inactivate`, { reason: 'titular_request', version: 1 }),
      200,
    );
    expectProblem(
      await vincular(filho.id, { guardianId: inativo.id, relationship: 'other', isLegal: false, isFinancial: true }),
      422,
      'patient.guardian_invalid',
    );
  });

  it('o último responsável legal de um menor não sai: encerrar, desmarcar o legal ou inativar; com outro legal, pode', async () => {
    const filho = await criar(criancaComMae(hoje, 9));
    const vinculoMae = filho.guardians[0]!;
    expectProblem(
      await recepcao.post(`/patients/${filho.id}/guardians/${vinculoMae.id}/end`, { reason: 'Mudança de guarda' }),
      409,
      'patient.last_legal_guardian',
    );
    expectProblem(
      await recepcao.patch(`/patients/${filho.id}/guardians/${vinculoMae.id}`, { isLegal: false }),
      409,
      'patient.last_legal_guardian',
    );
    const mae = await abrir(vinculoMae.guardian.id);
    expectProblem(
      await recepcao.post(`/patients/${mae.id}/inactivate`, { reason: 'titular_request', version: mae.version }),
      409,
      'patient.last_legal_guardian',
    );
    // Parentesco que nunca é legal não pode ser marcado como legal.
    expectProblem(
      await recepcao.patch(`/patients/${filho.id}/guardians/${vinculoMae.id}`, { relationship: 'grandparent' }),
      422,
      'patient.guardian_invalid',
    );

    const pai = await criar(adulto(hoje, { sex: 'male', isPatient: false }));
    expectStatus(
      await vincular(filho.id, { guardianId: pai.id, relationship: 'father', isLegal: true, isFinancial: false }),
      201,
    );
    const alterado = GuardianLinkSchema.parse(
      (await recepcao.patch(`/patients/${filho.id}/guardians/${vinculoMae.id}`, { isLegal: false })).body,
    );
    expect(alterado).toMatchObject({ isLegal: false, isFinancial: true, legalEffective: false });
    const encerrado = GuardianLinkSchema.parse(
      (await recepcao.post(`/patients/${filho.id}/guardians/${vinculoMae.id}/end`, { reason: 'Mudança de guarda' }))
        .body,
    );
    expect(encerrado.endedAt).not.toBeNull();
    const depois = await abrir(filho.id);
    expect(depois.guardians.map((g) => g.relationship)).toEqual(['father']);
    expect(depois.endedGuardians.map((g) => [g.relationship, g.endReason])).toEqual([['mother', 'Mudança de guarda']]);
    // Encerrado não reabre nem muda.
    expectProblem(
      await recepcao.patch(`/patients/${filho.id}/guardians/${vinculoMae.id}`, { isFinancial: false }),
      404,
      'resource.not_found',
    );
    const [evento] = await auditoria('patient.guardian_updated');
    expect(evento!.changes).toEqual({
      patientId: filho.id,
      guardianId: vinculoMae.guardian.id,
      before: { isLegal: true },
      after: { isLegal: false },
    });
  });

  it('óbito do responsável é aceito: o menor fica com a pendência "sem responsável legal"; reverter exige vínculo de rede', async () => {
    const filho = await criar(criancaComMae(hoje, 2));
    const mae = await abrir(filho.guardians[0]!.guardian.id);
    const obito = await recepcao.post(`/patients/${mae.id}/inactivate`, {
      reason: 'deceased',
      deceasedOn: nascidoHa(0, hoje),
      version: mae.version,
    });
    expectStatus(obito, 200);
    expect(PatientSchema.parse(obito.body).inactivation).toMatchObject({ reason: 'deceased' });
    const depois = await abrir(filho.id);
    expect(depois.pendingIssues.map((p) => p.code)).toContain('legal_guardian_missing');
    expect(depois.guardians[0]!.legalEffective).toBe(false);

    // O vínculo só financeiro da avó continua editável e encerrável (o menor já estava sem legal efetivo).
    const avo = await criar(adulto(hoje, { isPatient: false }));
    const linkAvo = GuardianLinkSchema.parse(
      (await vincular(filho.id, { guardianId: avo.id, relationship: 'grandparent', isLegal: false, isFinancial: true }))
        .body,
    );
    expectStatus(await recepcao.patch(`/patients/${filho.id}/guardians/${linkAvo.id}`, { relationship: 'other' }), 200);
    expectStatus(
      await recepcao.post(`/patients/${filho.id}/guardians/${filho.guardians[0]!.id}/end`, { reason: 'Óbito da mãe' }),
      200,
    );
    expectStatus(
      await recepcao.post(`/patients/${filho.id}/guardians/${linkAvo.id}/end`, { reason: 'Avó mudou' }),
      200,
    );

    const atual = await abrir(mae.id);
    expectProblem(
      await recepcao.post(`/patients/${mae.id}/reactivate`, { version: atual.version }),
      403,
      'access.forbidden',
    );
    const reativada = await admin.post(`/patients/${mae.id}/reactivate`, { version: atual.version });
    expectStatus(reativada, 200);
    expect(PatientSchema.parse(reativada.body)).toMatchObject({ status: 'active', inactivation: null });
    expect((await auditoria('patient.reactivated'))[0]!.changes).toEqual({ previousReason: 'deceased' });
  });

  it('aos 18 anos o vínculo da mãe deixa de ser legal, o registro dela perde efeito e volta a valer o cadastro (ADR-0043)', async () => {
    // Faz 18 anos em 10 dias.
    const nascimento = new Date(hoje.getTime() - 18 * 365.25 * DAY + 10 * DAY).toISOString().slice(0, 10);
    const filho = await criar({
      ...criancaComMae(hoje, 17),
      birthDate: nascimento,
      initialConsents: [
        {
          purpose: 'vaccination_reminders',
          channels: ['whatsapp', 'sms'],
          termId: termos.vaccination_reminders.id,
          givenBy: 'guardian',
          givenByGuardianIndex: 0,
          method: 'signed_form',
        },
      ],
    });
    const antes = PatientConsentsSchema.parse((await recepcao.get(`/patients/${filho.id}/consents`)).body);
    expect(antes.current.find((c) => c.purpose === 'vaccination_reminders' && c.channel === 'whatsapp')).toMatchObject({
      authorized: true,
      canContact: true,
    });
    t.clock.advance(15 * DAY);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const adulto18 = await abrir(filho.id);
    expect(adulto18.isMinor).toBe(false);
    expect(adulto18.guardians[0]).toMatchObject({ relationship: 'mother', isLegal: true, legalEffective: false });
    expect(adulto18.pendingIssues.map((p) => p.code)).toEqual(expect.arrayContaining(['cpf_missing', 'phone_missing']));
    const depois = PatientConsentsSchema.parse((await recepcao.get(`/patients/${filho.id}/consents`)).body);
    // Autorizado pelo cadastro em todos os canais, mas sem contato próprio (o da mãe não conta mais).
    for (const channel of ['whatsapp', 'email'] as const) {
      expect(depois.current.find((c) => c.purpose === 'vaccination_reminders' && c.channel === channel)).toMatchObject({
        authorized: true,
        canContact: false,
        blockedBy: 'no_contact',
      });
    }
  });

  it('revogação parcial mantém quem autorizou e o termo; o registro vencido dá lugar ao cadastro (ADR-0043)', async () => {
    const nascimento = new Date(hoje.getTime() - 18 * 365.25 * DAY + 10 * DAY).toISOString().slice(0, 10);
    const filho = await criar({
      ...criancaComMae(hoje, 17),
      birthDate: nascimento,
      phones: [{ number: '82 98123-4567', whatsapp: true }],
      email: 'jovem.ficticio@rede-demo.test',
      initialConsents: [
        {
          purpose: 'vaccination_reminders',
          channels: ['whatsapp', 'sms', 'email'],
          termId: termos.vaccination_reminders.id,
          givenBy: 'guardian',
          givenByGuardianIndex: 0,
          method: 'signed_form',
        },
      ],
    });
    const mae = filho.guardians[0]!.guardian.id;
    // Versão 2 do termo, publicada antes de o relógio avançar (a sessão do administrador expiraria).
    const rascunho = ConsentTermSchema.parse(
      (
        await admin.post('/consent-terms', {
          purpose: 'vaccination_reminders',
          body: 'Versão 2 do termo de lembretes, fictícia.',
        })
      ).body,
    );
    const outroTermo = ConsentTermSchema.parse((await admin.post(`/consent-terms/${rascunho.id}/publish`)).body);
    t.clock.advance(15 * DAY);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const registrar = (corpo: Record<string, unknown>) =>
      recepcao.post(
        `/patients/${filho.id}/consents`,
        { purpose: 'vaccination_reminders', method: 'verbal_in_person', ...corpo },
        chave(),
      );
    const estado = async () =>
      PatientConsentsSchema.parse((await recepcao.get(`/patients/${filho.id}/consents`)).body).current.filter(
        (c) => c.purpose === 'vaccination_reminders',
      );

    // Tirar só o SMS em nome da mãe (quem autorizou): aceito. O registro dela não vale mais (ele fez 18), e
    // vale o cadastro: todos os canais com contato.
    const parcial = await registrar({
      channels: ['whatsapp', 'email'],
      givenBy: 'guardian',
      givenByGuardianId: mae,
      termId: termos.vaccination_reminders.id,
    });
    expectStatus(parcial, 201);
    expect(parcial.body).toMatchObject({ term: { id: termos.vaccination_reminders.id }, givenBy: 'guardian' });
    expect((await estado()).filter((c) => c.canContact).map((c) => c.channel)).toEqual([
      'whatsapp',
      'sms',
      'email',
      'phone_call',
    ]);

    // Outro termo numa revogação parcial: recusado (a prova é a do termo aceito antes).
    expectProblem(
      await registrar({ channels: ['whatsapp'], givenBy: 'guardian', givenByGuardianId: mae, termId: outroTermo.id }),
      422,
      'consent.term_invalid',
    );

    // Os mesmos canais em nome do próprio titular é AUTORIZAÇÃO nova (exige o termo e conta como dele).
    const semTermo = await registrar({ channels: ['whatsapp'], givenBy: 'self' });
    expectProblem(semTermo, 400, 'validation_failed');
    const propria = await registrar({ channels: ['whatsapp'], givenBy: 'self', termId: outroTermo.id });
    expectStatus(propria, 201);
    // O registro do próprio titular vale e limita os canais.
    expect((await estado()).filter((c) => c.canContact).map((c) => c.channel)).toEqual(['whatsapp']);
  });

  it('menor sem responsável legal efetivo: retirar canais só em nome de quem autorizou; "o próprio menor" é recusado', async () => {
    const filho = await criar({
      ...criancaComMae(hoje, 6),
      initialConsents: [
        {
          purpose: 'promotions',
          channels: ['whatsapp', 'sms'],
          termId: termos.promotions.id,
          givenBy: 'guardian',
          givenByGuardianIndex: 0,
          method: 'signed_form',
        },
      ],
    });
    const mae = await abrir(filho.guardians[0]!.guardian.id);
    expectStatus(
      await recepcao.post(`/patients/${mae.id}/inactivate`, {
        reason: 'deceased',
        deceasedOn: nascidoHa(0, hoje),
        version: mae.version,
      }),
      200,
    );
    const registrar = (corpo: Record<string, unknown>) =>
      recepcao.post(
        `/patients/${filho.id}/consents`,
        { purpose: 'promotions', method: 'verbal_in_person', ...corpo },
        chave(),
      );
    const termId = termos.promotions.id;
    expectProblem(
      await registrar({ channels: ['whatsapp'], givenBy: 'self', termId }),
      422,
      'consent.guardian_required',
    );
    expectStatus(
      await registrar({ channels: ['whatsapp'], givenBy: 'guardian', givenByGuardianId: mae.id, termId }),
      201,
    );
    expectStatus(await registrar({ channels: [], givenBy: 'self' }), 201);
    const historico = PatientConsentsSchema.parse((await recepcao.get(`/patients/${filho.id}/consents`)).body).history;
    expect(historico.map((h) => [h.channels, h.givenBy])).toEqual([
      [[], 'self'],
      [['whatsapp'], 'guardian'],
      [['whatsapp', 'sms'], 'guardian'],
    ]);
  });

  // ---------------------------------------------------------------- unificação

  it('marcar como duplicado: identificadores que faltam, vínculos e interseção dos consentimentos vão para o correto', async () => {
    const cns = cnsValido();
    const duplicado = await criar(adulto(hoje, { cns }));
    const correto = await criar(adulto(hoje));
    const dependente = await criar({
      ...criancaComMae(hoje, 6),
      guardians: [{ guardianId: duplicado.id, relationship: 'mother', isLegal: true, isFinancial: true }],
    });
    const consentir = (id: string, channels: string[]) =>
      recepcao.post(
        `/patients/${id}/consents`,
        {
          purpose: 'promotions',
          channels,
          termId: termos.promotions.id,
          givenBy: 'self',
          method: 'verbal_in_person',
        },
        chave(),
      );
    expectStatus(await consentir(duplicado.id, ['whatsapp', 'sms']), 201);
    expectStatus(await consentir(correto.id, ['sms', 'email']), 201);

    // Alvos inválidos: o próprio, inexistente, inativo ou ligado a ele por vínculo.
    const marcar = (alvo: string, version: number) =>
      recepcao.post(`/patients/${duplicado.id}/inactivate`, { reason: 'duplicate', duplicateOfId: alvo, version });
    expectProblem(await marcar(duplicado.id, 1), 422, 'patient.invalid_duplicate_target');
    expectProblem(await marcar(randomUUID(), 1), 422, 'patient.invalid_duplicate_target');
    expectProblem(await marcar(dependente.id, 1), 422, 'patient.invalid_duplicate_target');

    const res = await marcar(correto.id, 1);
    expectStatus(res, 200);
    expect(PatientSchema.parse(res.body).inactivation).toMatchObject({
      reason: 'duplicate',
      duplicateOfId: correto.id,
    });
    const depois = await abrir(correto.id);
    expect(depois.cnsHint).toBe(`••• •••• •••• ••${cns.slice(-2)}`);
    expect(depois.dependents.map((d) => d.dependent.id)).toEqual([dependente.id]);
    const consentimentos = PatientConsentsSchema.parse((await recepcao.get(`/patients/${correto.id}/consents`)).body);
    expect(consentimentos.history[0]).toMatchObject({
      origin: 'duplicate_merge',
      channels: ['sms'],
      purpose: 'promotions',
    });
    // O CNS mudou de cadastro (decifrado e cifrado de novo para o correto): a busca acha o correto.
    const busca = (await recepcao.post('/patients/search', { query: cns, includeInactive: true })).body as {
      items: { id: string }[];
    };
    expect(busca.items.map((i) => i.id)).toEqual([correto.id]);
    const filho = await abrir(dependente.id);
    expect(filho.guardians.map((g) => g.guardian.id)).toEqual([correto.id]);
    expect(filho.endedGuardians.map((g) => g.endReason)).toEqual(['Unificação de cadastro duplicado']);
    const [evento] = await auditoria('patient.marked_duplicate');
    expect(evento!.changes).toEqual({
      duplicateOfId: correto.id,
      moved: { identifiers: ['cns'], guardians: 0, dependents: 1, consents: 1 },
    });
    // O duplicado fica fora da busca padrão e da provável duplicidade.
    const check = (
      await recepcao.post('/patients/duplicate-check', {
        fullName: duplicado.fullName,
        birthDate: duplicado.birthDate,
      })
    ).body as { possible: { id: string }[] };
    expect(check.possible.map((c) => c.id)).not.toContain(duplicado.id);
  });

  it('revisão final (S5): unificação soma os papéis no vínculo existente, recusa ciclo e leva o consentimento dado pelo duplicado', async () => {
    // A mesma mãe cadastrada duas vezes: D é a legal da criança; T (correto) já é só financeira.
    const duplicado = await criar(adulto(hoje, { isPatient: false }));
    const correto = await criar(adulto(hoje, { isPatient: false }));
    const filho = await criar({
      ...criancaComMae(hoje, 4),
      guardians: [
        { guardianId: duplicado.id, relationship: 'mother', isLegal: true, isFinancial: false },
        { guardianId: correto.id, relationship: 'other', isLegal: false, isFinancial: true },
      ],
      initialConsents: [
        {
          purpose: 'vaccination_reminders',
          channels: ['sms'],
          termId: termos.vaccination_reminders.id,
          givenBy: 'guardian',
          givenByGuardianIndex: 0,
          method: 'signed_form',
        },
      ],
    });
    const res = await recepcao.post(`/patients/${duplicado.id}/inactivate`, {
      reason: 'duplicate',
      duplicateOfId: correto.id,
      version: 1,
    });
    expectStatus(res, 200);
    const depois = await abrir(filho.id);
    expect(depois.guardians).toEqual([
      expect.objectContaining({ isLegal: true, isFinancial: true, legalEffective: true, relationship: 'mother' }),
    ]);
    expect(depois.guardians[0]!.guardian.id).toBe(correto.id);
    expect(depois.pendingIssues.map((p) => p.code)).not.toContain('legal_guardian_missing');
    const consentimentos = PatientConsentsSchema.parse((await recepcao.get(`/patients/${filho.id}/consents`)).body);
    expect(consentimentos.history[0]).toMatchObject({ origin: 'duplicate_merge', givenByGuardian: { id: correto.id } });
    expect(
      consentimentos.current.find((c) => c.purpose === 'vaccination_reminders' && c.channel === 'sms')?.blockedBy,
    ).not.toBe('giver_no_longer_valid');

    // Ciclo: X é responsável de A; B (correto) é responsável de X. Marcar A como duplicado de B faria
    // de X responsável de B e de B responsável de X.
    const a = await criar(adulto(hoje));
    const b = await criar(adulto(hoje));
    const x = await criar(adulto(hoje));
    expectStatus(
      await vincular(a.id, { guardianId: x.id, relationship: 'other', isLegal: false, isFinancial: true }),
      201,
    );
    expectStatus(
      await vincular(x.id, { guardianId: b.id, relationship: 'other', isLegal: false, isFinancial: true }),
      201,
    );
    expectProblem(
      await recepcao.post(`/patients/${a.id}/inactivate`, { reason: 'duplicate', duplicateOfId: b.id, version: 1 }),
      422,
      'patient.invalid_duplicate_target',
    );
  });

  it('revisão final (S6): revogação no duplicado vale no correto; reativar duplicado exige rede e revoga o que ele tinha', async () => {
    const duplicado = await criar(adulto(hoje));
    const correto = await criar(adulto(hoje));
    const autorizar = (id: string, channels: string[]) =>
      recepcao.post(
        `/patients/${id}/consents`,
        { purpose: 'promotions', channels, termId: termos.promotions.id, givenBy: 'self', method: 'digital' },
        chave(),
      );
    expectStatus(await autorizar(duplicado.id, ['whatsapp', 'sms']), 201);
    expectStatus(await autorizar(correto.id, ['whatsapp', 'sms']), 201);
    expectStatus(
      await recepcao.post(`/patients/${duplicado.id}/inactivate`, {
        reason: 'duplicate',
        duplicateOfId: correto.id,
        version: 1,
      }),
      200,
    );
    // A pessoa pede para sair do SMS e a recepção registra no cadastro antigo (duplicado).
    expectStatus(await autorizar(duplicado.id, ['whatsapp']), 201);
    const doCorreto = PatientConsentsSchema.parse((await recepcao.get(`/patients/${correto.id}/consents`)).body);
    expect(doCorreto.current.filter((c) => c.purpose === 'promotions' && c.authorized).map((c) => c.channel)).toEqual([
      'whatsapp',
    ]);

    const atual = await abrir(duplicado.id);
    expectProblem(
      await recepcao.post(`/patients/${duplicado.id}/reactivate`, { version: atual.version }),
      403,
      'access.forbidden',
    );
    expectStatus(await admin.post(`/patients/${duplicado.id}/reactivate`, { version: atual.version }), 200);
    const reativado = PatientConsentsSchema.parse((await recepcao.get(`/patients/${duplicado.id}/consents`)).body);
    expect(reativado.current.every((c) => !c.authorized)).toBe(true);
  });

  it('revisão final (S7, F11, S10): termo sem o CNPJ da unidade, aviso só na versão vigente, nascimento e óbito', async () => {
    // S7: unidade nova num CNPJ novo; o termo publicado antes não o nomeia.
    const le = await admin.post('/legal-entities', {
      cnpj: cnpjFrom('77ABC1230001'),
      corporateName: 'Vacinas Nordeste Filial Recife Ltda',
    });
    expectStatus(le, 201);
    const unidade = await admin.post('/units', {
      legalEntityId: (le.body as { id: string }).id,
      name: 'Unidade Boa Viagem',
      code: 'BVG-01',
      city: 'Recife',
      uf: 'PE',
      timezone: 'America/Recife',
    });
    expectStatus(unidade, 201);
    const novaUnidade = (unidade.body as { id: string }).id;
    const pessoa = await criar(adulto(hoje));
    const naNova = (termId: string) =>
      admin.post(
        `/patients/${pessoa.id}/consents`,
        { purpose: 'promotions', channels: ['sms'], termId, givenBy: 'self', method: 'digital' },
        { headers: { 'Idempotency-Key': randomUUID(), 'X-Unit-Id': novaUnidade } },
      );
    expect(expectProblem(await naNova(termos.promotions.id), 422, 'consent.term_invalid').errors?.[0]?.message).toMatch(
      /não nomeia o CNPJ desta unidade/,
    );
    const v2 = ConsentTermSchema.parse(
      (await admin.post('/consent-terms', { purpose: 'promotions', body: 'Segunda versão com o CNPJ novo do grupo.' }))
        .body,
    );
    expectStatus(await admin.post(`/consent-terms/${v2.id}/publish`), 200);
    expectStatus(await naNova(v2.id), 201);
    // F11: a v1 não pede nova publicação depois da v2.
    const lista = ConsentTermListSchema.parse((await admin.get('/consent-terms')).body);
    expect(lista.items.find((i) => i.id === termos.promotions.id)?.controllersOutdated).toBe(false);
    expect(lista.items.find((i) => i.id === v2.id)?.controllersOutdated).toBe(false);

    // S10: marcar como legal um responsável sem data de nascimento é recusado; óbito no futuro também.
    const filho = await criar(criancaComMae(hoje, 7));
    const semData = await criar(adulto(hoje, { isPatient: false, birthDate: null, sex: null }));
    const link = GuardianLinkSchema.parse(
      (await vincular(filho.id, { guardianId: semData.id, relationship: 'tutor', isLegal: false, isFinancial: true }))
        .body,
    );
    expectProblem(
      await recepcao.patch(`/patients/${filho.id}/guardians/${link.id}`, { isLegal: true }),
      422,
      'patient.guardian_invalid',
    );
    const amanha = new Date(hoje.getTime() + 2 * DAY).toISOString().slice(0, 10);
    expect(
      expectProblem(
        await recepcao.post(`/patients/${pessoa.id}/inactivate`, {
          reason: 'deceased',
          deceasedOn: amanha,
          version: 1,
        }),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('deceasedOn');
  });

  // ---------------------------------------------------------------- consentimentos

  it('consentimentos: menor só pelo responsável legal, termo publicado da finalidade, revogação sempre aceita', async () => {
    const filho = await criar(criancaComMae(hoje, 8));
    const mae = filho.guardians[0]!.guardian;
    const registrar = (id: string, corpo: Record<string, unknown>) =>
      recepcao.post(
        `/patients/${id}/consents`,
        { purpose: 'vaccination_reminders', method: 'verbal_in_person', givenBy: 'self', ...corpo },
        chave(),
      );
    const term = termos.vaccination_reminders.id;
    expectProblem(await registrar(filho.id, { channels: ['sms'], termId: term }), 422, 'consent.guardian_required');
    const avo = await criar(adulto(hoje, { isPatient: false }));
    expectStatus(
      await vincular(filho.id, { guardianId: avo.id, relationship: 'grandparent', isLegal: false, isFinancial: true }),
      201,
    );
    expectProblem(
      await registrar(filho.id, { channels: ['sms'], termId: term, givenBy: 'guardian', givenByGuardianId: avo.id }),
      422,
      'consent.guardian_required',
    );
    expectProblem(
      await registrar(filho.id, {
        channels: ['sms'],
        termId: termos.promotions.id,
        givenBy: 'guardian',
        givenByGuardianId: mae.id,
      }),
      422,
      'consent.term_invalid',
    );
    const rascunho = await admin.post('/consent-terms', {
      purpose: 'vaccination_reminders',
      body: 'Nova versão em revisão pela assessoria.',
    });
    expectProblem(
      await registrar(filho.id, {
        channels: ['sms'],
        termId: (rascunho.body as ConsentTerm).id,
        givenBy: 'guardian',
        givenByGuardianId: mae.id,
      }),
      422,
      'consent.term_invalid',
    );
    const ok = await registrar(filho.id, {
      channels: ['whatsapp', 'sms'],
      termId: term,
      givenBy: 'guardian',
      givenByGuardianId: mae.id,
    });
    expectStatus(ok, 201);
    expect(ok.body).toMatchObject({ channels: ['whatsapp', 'sms'], term: { version: 1 }, givenBy: 'guardian' });

    // Revogação parcial (fica só o WhatsApp) e "pode contatar?" por canal.
    expectStatus(
      await registrar(filho.id, {
        channels: ['whatsapp'],
        termId: term,
        givenBy: 'guardian',
        givenByGuardianId: mae.id,
      }),
      201,
    );
    const estado = PatientConsentsSchema.parse((await recepcao.get(`/patients/${filho.id}/consents`)).body);
    const de = (channel: string) =>
      estado.current.find((c) => c.purpose === 'vaccination_reminders' && c.channel === channel);
    expect(de('whatsapp')).toMatchObject({ authorized: true, canContact: true, blockedBy: null });
    expect(de('sms')).toMatchObject({ authorized: false, canContact: false, blockedBy: 'not_authorized' });
    expect(estado.history.map((h) => h.channels)).toEqual([['whatsapp'], ['whatsapp', 'sms']]);

    // Pessoa inativa: autorização nova recusada, revogação aceita; nenhum inativo é contatado.
    const adultoInativo = await criar(adulto(hoje, { email: 'pessoa.inativa@rede-demo.test' }));
    expectStatus(await registrar(adultoInativo.id, { channels: ['email'], termId: term }), 201);
    expectStatus(
      await recepcao.post(`/patients/${adultoInativo.id}/inactivate`, { reason: 'titular_request', version: 1 }),
      200,
    );
    expectProblem(
      await registrar(adultoInativo.id, { channels: ['email', 'sms'], termId: term }),
      409,
      'patient.inactive',
    );
    expectStatus(await registrar(adultoInativo.id, { channels: [] }), 201);
    const inativo = PatientConsentsSchema.parse((await recepcao.get(`/patients/${adultoInativo.id}/consents`)).body);
    expect(inativo.current.every((c) => !c.canContact && c.blockedBy === 'inactive')).toBe(true);

    // Livro-razão: o banco recusa alteração mesmo para o dono.
    await expect(
      inTenant(owner, net.tenantId, (tx) => tx.consentEvent.updateMany({ data: { channels: [] } })),
    ).rejects.toThrow();
  });

  // ---------------------------------------------------------------- termos

  it('termos: rascunhos só para quem gere a rede; publicação grava os CNPJs; CNPJ novo pede nova versão', async () => {
    const publicados = ConsentTermListSchema.parse((await recepcao.get('/consent-terms')).body);
    expect(publicados.items.every((i) => i.status === 'published')).toBe(true);
    expectProblem(
      await recepcao.post('/consent-terms', { purpose: 'promotions', body: 'Tentativa de rascunho sem permissão.' }),
      403,
      'access.forbidden',
    );
    const draft = ConsentTermSchema.parse(
      (await admin.post('/consent-terms', { purpose: 'promotions', body: 'Segunda versão do termo de promoções.' }))
        .body,
    );
    expect(draft).toMatchObject({ status: 'draft', version: 2, publishedAt: null });
    expect(ConsentTermListSchema.parse((await admin.get('/consent-terms')).body).items.map((i) => i.id)).toContain(
      draft.id,
    );
    expect(
      ConsentTermListSchema.parse((await recepcao.get('/consent-terms')).body).items.map((i) => i.id),
    ).not.toContain(draft.id);

    const ativos = await inTenant(owner, net.tenantId, (tx) =>
      tx.legalEntity.findMany({ where: { status: 'active' }, select: { cnpj: true, corporateName: true } }),
    );
    expect(termos.promotions.controllers.map((c) => c.cnpj).sort()).toEqual(ativos.map((a) => a.cnpj).sort());
    expect(termos.promotions.controllersOutdated).toBe(false);

    const novo = await admin.post('/legal-entities', {
      cnpj: cnpjFrom('12ABC345000'.padEnd(12, '1')),
      corporateName: 'Vacinas Nordeste Filial Ltda',
    });
    expectStatus(novo, 201);
    const lista = ConsentTermListSchema.parse((await recepcao.get('/consent-terms')).body);
    expect(lista.items.find((i) => i.id === termos.promotions.id)!.controllersOutdated).toBe(true);
    const publicado = ConsentTermSchema.parse((await admin.post(`/consent-terms/${draft.id}/publish`)).body);
    expect(publicado.controllers).toHaveLength(ativos.length + 1);
    expect(publicado.controllersOutdated).toBe(false);
    // Publicar de novo devolve o termo como está; o texto nunca muda.
    expect((await admin.post(`/consent-terms/${draft.id}/publish`)).body).toEqual(publicado);
    await expect(
      inTenant(owner, net.tenantId, (tx) =>
        tx.consentTerm.update({ where: { id: draft.id }, data: { body: 'Outro texto qualquer aqui.' } }),
      ),
    ).rejects.toThrow();
    const [evento] = await auditoria('consent_term.published').then((e) => e.filter((x) => x.entityId === draft.id));
    expect((evento!.changes as { controllers: unknown[] }).controllers).toHaveLength(ativos.length + 1);
  });

  // ---------------------------------------------------------------- concorrência

  it('concorrência: mesmo CPF ao mesmo tempo, remoções dos dois responsáveis e vínculos cruzados — um passa, o outro é recusado', async () => {
    const corpo = adulto(hoje);
    const [r1, r2] = await Promise.all([
      recepcao.post('/patients', corpo, chave()),
      admin.post('/patients', { ...corpo, fullName: `${corpo.fullName} Outro` }, chave()),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const recusado = [r1, r2].find((r) => r.status === 409)!;
    expect((recusado.body as { code: string }).code).toBe('patient.cpf_duplicate');

    const filho = await criar(criancaComMae(hoje, 10));
    const pai = await criar(adulto(hoje, { sex: 'male', isPatient: false }));
    const linkPai = GuardianLinkSchema.parse(
      (await vincular(filho.id, { guardianId: pai.id, relationship: 'father', isLegal: true, isFinancial: true })).body,
    );
    const linkMae = filho.guardians[0]!;
    const fins = await Promise.all([
      recepcao.post(`/patients/${filho.id}/guardians/${linkMae.id}/end`, { reason: 'Encerramento simultâneo A' }),
      admin.post(`/patients/${filho.id}/guardians/${linkPai.id}/end`, { reason: 'Encerramento simultâneo B' }),
    ]);
    expect(fins.map((f) => f.status).sort()).toEqual([200, 409]);
    expect((await abrir(filho.id)).guardians.filter((g: GuardianLink) => g.legalEffective)).toHaveLength(1);

    const a = await criar(adulto(hoje));
    const b = await criar(adulto(hoje));
    const cruzados = await Promise.all([
      recepcao.post(
        `/patients/${a.id}/guardians`,
        { guardianId: b.id, relationship: 'other', isLegal: false, isFinancial: true },
        chave(),
      ),
      admin.post(
        `/patients/${b.id}/guardians`,
        { guardianId: a.id, relationship: 'other', isLegal: false, isFinancial: true },
        chave(),
      ),
    ]);
    expect(cruzados.map((c) => c.status).sort()).toEqual([201, 422]);
  });

  it('nova versão de cadastro: maeNova e cpfPending continuam válidos para o fluxo do formulário', async () => {
    // Responsável novo com provável duplicidade também é conferido.
    const mae = await criar(adulto(hoje, { isPatient: false }));
    const corpo = criancaComMae(hoje, 4, {
      guardians: [
        {
          ...maeNova(hoje),
          newGuardian: { ...adulto(hoje), fullName: mae.fullName, birthDate: mae.birthDate, isPatient: false },
        },
      ],
    });
    const problema = expectProblem(await recepcao.post('/patients', corpo, chave()), 409, 'patient.possible_duplicate');
    expect(problema.duplicates?.map((d) => d.id)).toEqual([mae.id]);
    expectStatus(await recepcao.post('/patients', { ...corpo, acknowledgedDuplicateIds: [mae.id] }, chave()), 201);
  });
});
