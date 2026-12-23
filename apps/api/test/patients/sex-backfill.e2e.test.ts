import { randomUUIDv7 } from 'node:crypto';
import {
  type Patient,
  PatientSchema,
  type SexBackfillPreview,
  SexBackfillPreviewSchema,
  SexBackfillResultSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { dateColumn, nameColumns } from '../../src/modules/patients/patient-rules.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave, nascidoHa } from '../support/patients.js';

interface Pessoa {
  readonly fullName: string;
  readonly sex?: string | null;
  readonly isPatient?: boolean;
  readonly status?: 'active' | 'inactive';
  readonly anos?: number;
}

/**
 * O sexo que falta, preenchido pelo primeiro nome (ADR-0069): a prévia (só contagens), o número da prévia, a gravação
 * em lote, o que a rotina não toca e a auditoria. Cadastros sintéticos gravados direto no banco, como a carga inicial
 * (sem sexo), no sl_test.
 */
describe('pacientes: o sexo pelo primeiro nome (ADR-0069, sl_test)', () => {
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
          isPatient: p.isPatient ?? true,
          fullName: p.fullName,
          ...nameColumns({ fullName: p.fullName, socialName: null, motherName: null }),
          birthDate: dateColumn(nascidoHa(p.anos ?? 30, hoje)),
          sex: p.sex === undefined ? null : p.sex,
          cpfPending: false,
          registeredUnitId: unitId(net, 'MCZ-01'),
          status: p.status ?? 'active',
          ...(p.status === 'inactive' ? { inactivationReason: 'other', inactivatedAt: hoje } : {}),
        },
      }),
    );
    return id;
  };

  const previa = async (nav = admin): Promise<SexBackfillPreview> => {
    const res = await nav.get('/patients/sex-backfill/preview');
    expectStatus(res, 200);
    return SexBackfillPreviewSchema.parse(res.body);
  };
  const abrir = async (id: string): Promise<Patient> => {
    const res = await admin.get(`/patients/${id}`);
    expectStatus(res, 200);
    return PatientSchema.parse(res.body);
  };
  const sexoDe = async (id: string): Promise<string | null> =>
    (await inTenant(owner, net.tenantId, (tx) => tx.patient.findUnique({ where: { id }, select: { sex: true } })))
      ?.sex ?? null;
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));

  /** Dois preenchíveis, um ambíguo e quatro que a rotina não pode tocar. */
  const semear = async () => {
    const feminino = await gravar({ fullName: 'Mariana Sintética Teste' });
    const masculino = await gravar({ fullName: 'Thiago Sintético Teste', anos: 8 });
    const ambiguo = await gravar({ fullName: 'Ariel Sintético Teste' });
    const foraDoDicionario = await gravar({ fullName: 'Xpto Inventado Sintético' });
    // Não toca: "não informado" é escolha de quem cadastra, o já preenchido, o inativo e quem não é paciente.
    const naoInformado = await gravar({ fullName: 'Carla Sintética Teste', sex: 'not_informed' });
    const jaPreenchido = await gravar({ fullName: 'Mariana Já Preenchida Sintética', sex: 'male' });
    const inativo = await gravar({ fullName: 'Bruno Inativo Sintético', status: 'inactive' });
    const soResponsavel = await gravar({ fullName: 'Helena Só Responsável Sintética', isPatient: false });
    return {
      feminino,
      masculino,
      ambiguo,
      foraDoDicionario,
      naoInformado,
      jaPreenchido,
      inativo,
      soResponsavel,
    };
  };

  it('a prévia só conta (nenhum nome) e só o administrador da rede a vê', async () => {
    const s = await semear();
    const p = await previa();
    expect(p).toMatchObject({ withoutSex: 4, fillable: 2, female: 1, male: 1, ambiguousName: 2 });

    const resposta = JSON.stringify(p);
    for (const parte of ['Mariana', 'Thiago', 'Ariel', 'Sintétic', 'Sintetic']) {
      expect(resposta).not.toContain(parte);
    }

    // Nada foi gravado.
    expect(await sexoDe(s.feminino)).toBeNull();
    expect(await auditoria('patient.sex_backfill_applied')).toHaveLength(0);

    // Recepção e gerente não têm `admin.data.import`.
    for (const [email, senha] of [
      [net.reception.email, net.reception.password],
      [net.manager.email, net.manager.password],
    ] as const) {
      const nav = await signInWith(t, email, senha);
      navegadores.push(nav);
      expectProblem(await nav.get('/patients/sex-backfill/preview'), 403, 'access.forbidden');
      expectProblem(
        await nav.post('/patients/sex-backfill', { expectedFillable: 2 }, chave()),
        403,
        'access.forbidden',
      );
    }
  });

  it('grava com o número da prévia, auditado; repetir não grava de novo', async () => {
    const s = await semear();

    // Sem a chave de idempotência e com o número errado: nada acontece.
    expectProblem(await admin.post('/patients/sex-backfill', { expectedFillable: 2 }), 400, 'validation_failed');
    expectProblem(
      await admin.post('/patients/sex-backfill', { expectedFillable: 3 }, chave()),
      409,
      'patient.sex_backfill_changed',
    );
    expectProblem(
      await admin.post('/patients/sex-backfill', { expectedFillable: 0 }, chave()),
      400,
      'validation_failed',
    );
    expect(await sexoDe(s.feminino)).toBeNull();

    const res = await admin.post('/patients/sex-backfill', { expectedFillable: 2 }, chave());
    expectStatus(res, 200);
    const resultado = SexBackfillResultSchema.parse(res.body);
    expect(resultado).toMatchObject({ filled: 2, skipped: 0 });
    expect(resultado.preview).toMatchObject({ withoutSex: 2, fillable: 0, ambiguousName: 2 });

    expect(await sexoDe(s.feminino)).toBe('female');
    expect(await sexoDe(s.masculino)).toBe('male');
    // A pendência do cadastro some junto.
    expect((await abrir(s.feminino)).pendingIssues.map((i) => i.code)).not.toContain('sex_missing');

    // Uma linha por cadastro (só o nome do campo e a origem) e uma de fecho, sem id e só com contagens.
    const edicoes = (await auditoria('patient.updated')).filter(
      (e) => (e.changes as { source?: string } | null)?.source === 'first_name',
    );
    expect(edicoes).toHaveLength(2);
    expect(edicoes[0]?.changes).toMatchObject({ fields: ['sex'], source: 'first_name' });
    const [fecho, ...outros] = await auditoria('patient.sex_backfill_applied');
    expect(outros).toHaveLength(0);
    expect(fecho?.entityId).toBeNull();
    expect(fecho?.changes).toMatchObject({ expectedFillable: 2, filled: 2, skipped: 0, remaining: 0 });

    // Repetir: já não há nada a preencher.
    expectProblem(
      await admin.post('/patients/sex-backfill', { expectedFillable: 2 }, chave()),
      409,
      'patient.sex_backfill_changed',
    );
  });

  it('não toca em "não informado", no já preenchido, no inativo nem em quem não é paciente', async () => {
    const s = await semear();
    const res = await admin.post('/patients/sex-backfill', { expectedFillable: 2 }, chave());
    expectStatus(res, 200);

    expect(await sexoDe(s.naoInformado)).toBe('not_informed');
    expect(await sexoDe(s.jaPreenchido)).toBe('male');
    expect(await sexoDe(s.inativo)).toBeNull();
    expect(await sexoDe(s.soResponsavel)).toBeNull();
    expect(await sexoDe(s.ambiguo)).toBeNull();
    expect(await sexoDe(s.foraDoDicionario)).toBeNull();
  });

  it('pula o cadastro que deixou de estar em branco entre a prévia e a gravação', async () => {
    const s = await semear();
    expect((await previa()).fillable).toBe(2);

    // O balcão preenche um deles pela tela, com o número da prévia já na mão.
    const atual = await abrir(s.masculino);
    const editado = await admin.patch(`/patients/${s.masculino}`, { sex: 'not_informed', version: atual.version });
    expectStatus(editado, 200);

    // O número da prévia antiga ainda bate? Não: a prévia nova tem 1. É o 409 que protege.
    expectProblem(
      await admin.post('/patients/sex-backfill', { expectedFillable: 2 }, chave()),
      409,
      'patient.sex_backfill_changed',
    );
    const res = await admin.post('/patients/sex-backfill', { expectedFillable: 1 }, chave());
    expectStatus(res, 200);
    expect(SexBackfillResultSchema.parse(res.body)).toMatchObject({ filled: 1, skipped: 0 });
    // A escolha do balcão prevaleceu.
    expect(await sexoDe(s.masculino)).toBe('not_informed');
    expect(await sexoDe(s.feminino)).toBe('female');
  });
});
