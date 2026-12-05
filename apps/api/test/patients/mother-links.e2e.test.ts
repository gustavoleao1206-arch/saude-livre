import { randomUUIDv7 } from 'node:crypto';
import {
  type MotherLinkPreview,
  MotherLinkPreviewSchema,
  MotherLinkResultSchema,
  type Patient,
  PatientSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { dateColumn, nameColumns } from '../../src/modules/patients/patient-rules.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave, criancaComMae, nascidoHa } from '../support/patients.js';

interface Pessoa {
  readonly fullName: string;
  readonly birthDate?: string | null;
  readonly sex?: string | null;
  readonly motherName?: string | null;
  readonly motherUndeclared?: boolean;
  readonly status?: 'active' | 'inactive';
}

/**
 * A mãe já cadastrada como responsável legal do menor (ADR-0040): a prévia (só contagens), a regra da mãe provável,
 * a sugestão no cadastro, a ligação com o número da prévia e a auditoria. Menores sintéticos gravados direto no banco,
 * como a carga inicial (sem responsável), no sl_test.
 */
describe('pacientes: as mães já cadastradas como responsáveis (ADR-0040, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let hoje: Date;
  const navegadores: TestBrowser[] = [];

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    hoje = t.clock.now();
    net = await seedNetwork(owner, hoje);
    admin = await signInAdmin(t, net);
    navegadores.splice(0, navegadores.length, admin);
  });
  afterEach(async () => {
    expectNoInternalFields(navegadores.flatMap((n) => n.responses));
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  /** Cadastro sintético direto no banco (como a carga inicial), com as colunas do nome calculadas pela regra da API. */
  const gravar = async (p: Pessoa): Promise<string> => {
    const id = randomUUIDv7();
    await inTenant(owner, net.tenantId, (tx) =>
      tx.patient.create({
        data: {
          tenantId: net.tenantId,
          id,
          isPatient: true,
          fullName: p.fullName,
          ...nameColumns({
            fullName: p.fullName,
            socialName: null,
            motherName: p.motherUndeclared ? null : (p.motherName ?? null),
          }),
          birthDate: p.birthDate ? dateColumn(p.birthDate) : null,
          sex: p.sex === undefined ? 'female' : p.sex,
          motherName: p.motherName ?? null,
          motherUndeclared: p.motherUndeclared ?? false,
          cpfPending: true,
          registeredUnitId: unitId(net, 'MCZ-01'),
          status: p.status ?? 'active',
          ...(p.status === 'inactive' ? { inactivationReason: 'other', inactivatedAt: hoje } : {}),
        },
      }),
    );
    return id;
  };
  const menor = (fullName: string, motherName: string | null, anos = 5, over: Partial<Pessoa> = {}) =>
    gravar({ fullName, birthDate: nascidoHa(anos, hoje), sex: 'male', motherName, ...over });
  const adulta = (fullName: string, over: Partial<Pessoa> = {}) =>
    gravar({ fullName, birthDate: nascidoHa(34, hoje), sex: 'female', ...over });

  const previa = async (nav = admin): Promise<MotherLinkPreview> => {
    const res = await nav.get('/patients/mother-links/preview');
    expectStatus(res, 200);
    return MotherLinkPreviewSchema.parse(res.body);
  };
  const abrir = async (id: string): Promise<Patient> => {
    const res = await admin.get(`/patients/${id}`);
    expectStatus(res, 200);
    return PatientSchema.parse(res.body);
  };
  const vinculosDe = (patientId: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.patientGuardian.findMany({ where: { patientId, endedAt: null } }));
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));

  /** Um caso de cada resultado, mais os que ficam fora da conta. */
  const semear = async () => {
    // A mãe com acento e o nome dela no filho em maiúsculas, sem acento: a normalização junta os dois.
    const ana = await adulta('Ana Lúcia Sintética Teste');
    const filho1 = await menor('Bruno Sintético Teste', 'ANA LUCIA SINTETICA TESTE');
    const filho2 = await menor('Caio Sintético Teste', 'Ana Lúcia Sintética Teste', 9);
    const semMae = await menor('Davi Sintético Teste', 'Mãe Não Cadastrada Sintética');
    await adulta('Beatriz Homônima Sintética');
    await adulta('Beatriz Homônima Sintética', { birthDate: nascidoHa(41, hoje) });
    const ambiguo = await menor('Enzo Sintético Teste', 'Beatriz Homônima Sintética');
    const carla = await adulta('Carla Sem Data Sintética', { birthDate: null });
    const semData = await menor('Felipe Sintético Teste', 'Carla Sem Data Sintética');
    // Homônimo masculino, a única "mãe" menor de idade e a inativa: nenhuma serve.
    await adulta('Dario Masculino Sintético', { sex: 'male' });
    const naoServe1 = await menor('Gael Sintético Teste', 'Dario Masculino Sintético');
    await adulta('Elisa Menor Sintética', { birthDate: nascidoHa(16, hoje) });
    const naoServe2 = await menor('Heitor Sintético Teste', 'Elisa Menor Sintética', 2);
    await adulta('Fabiana Inativa Sintética', { status: 'inactive' });
    const naoServe3 = await menor('Igor Sintético Teste', 'Fabiana Inativa Sintética');
    const naoDeclarada = await menor('João Sintético Teste', null, 4, { motherUndeclared: true });
    const semNome = await menor('Kaique Sintético Teste', null);
    // Fora da conta: o adulto com a mesma mãe, o menor inativo e o menor que já tem a mãe ligada (pela API).
    const adultoMesmaMae = await gravar({
      fullName: 'Lucas Adulto Sintético',
      birthDate: nascidoHa(19, hoje),
      sex: 'male',
      motherName: 'Ana Lúcia Sintética Teste',
    });
    await menor('Mateus Sintético Teste', 'Ana Lúcia Sintética Teste', 6, { status: 'inactive' });
    const criado = await admin.post('/patients', criancaComMae(hoje, 3), chave());
    expectStatus(criado, 201);
    const comResponsavel = PatientSchema.parse(criado.body).id;
    return {
      ana,
      filho1,
      filho2,
      semMae,
      ambiguo,
      carla,
      semData,
      naoServe: [naoServe1, naoServe2, naoServe3],
      naoDeclarada,
      semNome,
      adultoMesmaMae,
      comResponsavel,
    };
  };

  it('a prévia só conta (nenhum nome) e só o administrador da rede a vê', async () => {
    await semear();
    const p = await previa();
    expect(p).toMatchObject({
      minorsWithoutLegalGuardian: 11,
      // O não declarado, o sem nome e a "mãe" de 16 anos (menor, sem responsável e sem o nome da mãe dela).
      withoutMotherName: 3,
      linkable: 2,
      motherNotFound: 1,
      ambiguous: 1,
      motherMissingBirthDate: 1,
      notEligible: 3,
    });
    const resposta = JSON.stringify(p);
    for (const parte of ['Ana', 'Beatriz', 'Carla', 'Sintétic', 'Sintetic']) expect(resposta).not.toContain(parte);

    // Nada foi gravado.
    expect(await auditoria('patient.guardian_linked')).toHaveLength(1);
    expect(await auditoria('patient.mother_links_applied')).toHaveLength(0);

    // Recepção e gerente não têm `admin.data.import`.
    for (const [email, senha] of [
      [net.reception.email, net.reception.password],
      [net.manager.email, net.manager.password],
    ] as const) {
      const nav = await signInWith(t, email, senha);
      navegadores.push(nav);
      expectProblem(await nav.get('/patients/mother-links/preview'), 403, 'access.forbidden');
      expectProblem(
        await nav.post('/patients/mother-links', { expectedLinkable: 2 }, chave()),
        403,
        'access.forbidden',
      );
    }
  });

  it('a sugestão no cadastro do menor: a mãe encontrada, a sem data, e nula quando a regra não se aplica', async () => {
    const s = await semear();
    const filho1 = await abrir(s.filho1);
    expect(filho1.motherSuggestion?.outcome).toBe('linkable');
    expect(filho1.motherSuggestion?.mother?.id).toBe(s.ana);
    expect(filho1.pendingIssues.map((i) => i.code)).toContain('legal_guardian_missing');

    expect((await abrir(s.semMae)).motherSuggestion).toEqual({ outcome: 'mother_not_found', mother: null });
    expect((await abrir(s.ambiguo)).motherSuggestion).toEqual({ outcome: 'ambiguous', mother: null });
    const semData = (await abrir(s.semData)).motherSuggestion;
    expect(semData?.outcome).toBe('mother_missing_birth_date');
    expect(semData?.mother?.id).toBe(s.carla);
    for (const id of s.naoServe) {
      expect((await abrir(id)).motherSuggestion).toEqual({ outcome: 'not_eligible', mother: null });
    }
    for (const id of [s.naoDeclarada, s.semNome, s.adultoMesmaMae, s.comResponsavel, s.ana]) {
      expect((await abrir(id)).motherSuggestion).toBeNull();
    }

    // No balcão, a ligação sugerida usa a rota de sempre; depois dela a sugestão some.
    const res = await admin.post(
      `/patients/${s.filho1}/guardians`,
      { guardianId: s.ana, relationship: 'mother', isLegal: true, isFinancial: true },
      chave(),
    );
    expectStatus(res, 201);
    const depois = await abrir(s.filho1);
    expect(depois.motherSuggestion).toBeNull();
    expect(depois.pendingIssues.map((i) => i.code)).not.toContain('legal_guardian_missing');
    expect((await previa()).linkable).toBe(1);
  });

  it('liga com o número da prévia: mãe, responsável legal e financeira, auditado; repetir não liga de novo', async () => {
    const s = await semear();
    expect((await previa()).linkable).toBe(2);

    // Sem a chave de idempotência e com o número errado: nada acontece.
    expectProblem(await admin.post('/patients/mother-links', { expectedLinkable: 2 }), 400, 'validation_failed');
    expectProblem(
      await admin.post('/patients/mother-links', { expectedLinkable: 3 }, chave()),
      409,
      'patient.mother_links_changed',
    );
    expectProblem(
      await admin.post('/patients/mother-links', { expectedLinkable: 0 }, chave()),
      400,
      'validation_failed',
    );
    expect(await vinculosDe(s.filho1)).toHaveLength(0);

    const k = chave();
    const res = await admin.post('/patients/mother-links', { expectedLinkable: 2 }, k);
    expectStatus(res, 200);
    const resultado = MotherLinkResultSchema.parse(res.body);
    expect(resultado).toMatchObject({ linked: 2, skipped: 0 });
    expect(resultado.preview).toMatchObject({ minorsWithoutLegalGuardian: 9, linkable: 0, withoutMotherName: 3 });

    for (const filho of [s.filho1, s.filho2]) {
      const [link, ...resto] = await vinculosDe(filho);
      expect(resto).toHaveLength(0);
      expect(link).toMatchObject({ guardianId: s.ana, relationship: 'mother', isLegal: true, isFinancial: true });
      const aberto = await abrir(filho);
      expect(aberto.guardians[0]?.legalEffective).toBe(true);
      expect(aberto.motherSuggestion).toBeNull();
    }
    // Os outros continuam sem vínculo.
    for (const id of [s.semMae, s.ambiguo, s.semData, ...s.naoServe, s.naoDeclarada, s.semNome, s.adultoMesmaMae]) {
      expect(await vinculosDe(id)).toHaveLength(0);
    }

    // Auditoria: um registro por vínculo (com a origem) e o resumo, sem nomes.
    const ligados = (await auditoria('patient.guardian_linked')).filter(
      (e) => (e.changes as { source?: string } | null)?.source === 'mother_name',
    );
    expect(ligados.map((e) => (e.changes as { patientId: string }).patientId).sort()).toEqual(
      [s.filho1, s.filho2].sort(),
    );
    const [resumo, ...outros] = await auditoria('patient.mother_links_applied');
    expect(outros).toHaveLength(0);
    expect(resumo?.changes).toEqual({ expectedLinkable: 2, linked: 2, skipped: 0, remaining: 0 });
    expect(JSON.stringify(resumo)).not.toContain('Sintétic');

    // A mesma tentativa repetida devolve a mesma resposta, sem ligar de novo; uma nova vê que não há nada a ligar.
    const repetida = await admin.post('/patients/mother-links', { expectedLinkable: 2 }, k);
    expectStatus(repetida, 200);
    expect(MotherLinkResultSchema.parse(repetida.body)).toEqual(resultado);
    expect(await auditoria('patient.mother_links_applied')).toHaveLength(1);
    expectProblem(
      await admin.post('/patients/mother-links', { expectedLinkable: 2 }, chave()),
      409,
      'patient.mother_links_changed',
    );
  });

  it('a mãe que aparece como dependente do menor não é ligada (ciclo)', async () => {
    const ana = await adulta('Ana Lúcia Sintética Teste');
    const filho = await menor('Bruno Sintético Teste', 'Ana Lúcia Sintética Teste');
    // A "mãe" aparece como dependente do menor: ligar formaria um ciclo.
    await inTenant(owner, net.tenantId, (tx) =>
      tx.patientGuardian.create({
        data: {
          tenantId: net.tenantId,
          patientId: ana,
          guardianId: filho,
          relationship: 'other',
          isLegal: false,
          isFinancial: true,
          createdAt: hoje,
          createdBy: net.admin.id,
        },
      }),
    );
    expect(await previa()).toMatchObject({ minorsWithoutLegalGuardian: 1, linkable: 0, notEligible: 1 });
    expect((await abrir(filho)).motherSuggestion).toEqual({ outcome: 'not_eligible', mother: null });
  });
});
