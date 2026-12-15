import { PatientCpfLookupResultSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { cpfValido } from '../support/patients.js';

/**
 * ADR-0012, ADR-0046 e ADR-0047: consulta de CPF no cadastro, só com o CPF, com o fornecedor simulado (padrão fora de
 * produção), no sl_test.
 */
describe('pacientes: consulta de CPF (simulada, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let recepcao: TestBrowser;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
  });
  afterEach(async () => {
    expectNoInternalFields(recepcao.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const consultar = (cpf: string, birthDate?: string) =>
    recepcao.post('/patients/cpf-lookup', birthDate === undefined ? { cpf } : { cpf, birthDate });
  const auditoria = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'patient.searched' }, orderBy: { id: 'asc' } }),
    );

  it('só com o CPF: encontrado (nome e nascimento), não encontrado e fora do ar; a auditoria não guarda o CPF', async () => {
    const cpf = cpfValido('529982247');
    const ok = await consultar('529.982.247-25');
    expectStatus(ok, 200);
    const achado = PatientCpfLookupResultSchema.parse(ok.body);
    // Data fictícia fixa para o CPF (ADR-0046): ano 1950 + 998 % 60, mês 1 + 22 % 12, dia 1 + 47 % 28.
    expect(achado).toMatchObject({
      matched: true,
      birthDate: '1988-11-20',
      situation: null,
      socialName: null,
      source: 'simulated',
    });
    expect(achado.fullName).toMatch(/\S+ \S+/);
    // (ADR-0047) A mãe, o telefone, o WhatsApp e o endereço fictícios, fixos para o CPF.
    expect(achado.motherName).toMatch(/\S+ \S+/);
    expect(achado.phones).toEqual([
      { number: '+558233334725', whatsapp: false },
      { number: '+5582999994725', whatsapp: true },
    ]);
    expect(achado.address).toMatchObject({ postalCode: '57000000', city: 'Maceió', uf: 'AL' });
    // (ADR-0048) O sexo do primeiro nome e o e-mail fictício, também fixos para o CPF.
    expect(achado.sex).toMatch(/^(female|male)$/);
    expect(achado.email).toBe('pessoa.4725@exemplo.test');
    // Aba antiga, com a data: aceita, não usada (a mesma resposta).
    expect(PatientCpfLookupResultSchema.parse((await consultar(cpf, '1985-03-02')).body)).toEqual(achado);

    // CPF que começa com 000: não encontrado.
    expect(PatientCpfLookupResultSchema.parse((await consultar(cpfValido('000123456'))).body)).toEqual({
      matched: false,
      fullName: null,
      socialName: null,
      birthDate: null,
      situation: null,
      sex: null,
      motherName: null,
      phones: [],
      email: null,
      address: null,
      source: 'simulated',
    });
    // CPF que começa com 999: fornecedor fora do ar, e o cadastro segue à mão.
    expectProblem(await consultar(cpfValido('999123456')), 503, 'patient.cpf_lookup_unavailable');
    // CPF inválido, sem CPF e nascimento futuro: recusados antes da consulta.
    expectProblem(await consultar('111.111.111-11'), 400, 'validation_failed');
    expectProblem(await recepcao.post('/patients/cpf-lookup', {}), 400, 'validation_failed');
    expectProblem(await consultar(cpf, '2999-01-02'), 400, 'validation_failed');

    const eventos = (await auditoria()).filter((e) => (e.changes as { kind?: string } | null)?.kind === 'cpf_lookup');
    expect(eventos.map((e) => (e.changes as { result: string }).result)).toEqual([
      'matched',
      'matched',
      'not_matched',
      'unavailable',
    ]);
    expect(eventos.map((e) => (e.changes as { source: string }).source)).toEqual(Array(4).fill('simulated'));
    const texto = JSON.stringify(eventos);
    expect(texto).not.toContain(cpf);
    expect(texto).not.toContain('1988-11-20');
    expect(texto).not.toContain('1985-03-02');
    expect(texto).not.toContain(achado.fullName!);
    expect(texto).not.toContain(achado.motherName!);
    expect(texto).not.toContain('99999');
    expect(texto).not.toContain('57000000');
    expect(texto).not.toContain('@exemplo.test');
  });

  it('limite próprio: 20 consultas por hora por pessoa, depois 429 e um registro do limite', async () => {
    const cpf = (i: number) => cpfValido(String(123456000 + i));
    for (let i = 0; i < 20; i += 1) expectStatus(await consultar(cpf(i)), 200);
    expectProblem(await consultar(cpf(20)), 429, 'patient.usage_limit_reached');
    expectProblem(await consultar(cpf(21)), 429, 'patient.usage_limit_reached');
    const limites = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'patient.usage_limit_reached' } }),
    );
    expect(limites.map((e) => (e.changes as { bucket: string }).bucket)).toEqual(['cpf_lookup']);
  });
});
