import { PatientCpfLookupResultSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { cpfValido } from '../support/patients.js';

/** ADR-0012: consulta de CPF no cadastro, com o fornecedor simulado (padrão fora de produção), no sl_test. */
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

  const consultar = (cpf: string, birthDate: string) => recepcao.post('/patients/cpf-lookup', { cpf, birthDate });
  const auditoria = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'patient.searched' }, orderBy: { id: 'asc' } }),
    );

  it('confere, não confere, suspensa e fora do ar; a auditoria não guarda o CPF nem o nome', async () => {
    const cpf = cpfValido('529982247');
    const ok = await consultar('529.982.247-25', '1990-05-17');
    expectStatus(ok, 200);
    const achado = PatientCpfLookupResultSchema.parse(ok.body);
    expect(achado).toMatchObject({ matched: true, situation: 'regular', socialName: null, source: 'simulated' });
    expect(achado.fullName).toMatch(/\S+ \S+/);
    // O mesmo CPF devolve o mesmo nome fictício.
    expect(PatientCpfLookupResultSchema.parse((await consultar(cpf, '1985-03-02')).body).fullName).toBe(
      achado.fullName,
    );

    // Nascimento em 1º de janeiro: CPF e nascimento não conferem.
    expect(PatientCpfLookupResultSchema.parse((await consultar(cpf, '1990-01-01')).body)).toEqual({
      matched: false,
      fullName: null,
      socialName: null,
      situation: null,
      source: 'simulated',
    });
    // CPF que começa com 000: situação suspensa.
    expect((await consultar(cpfValido('000123456'), '1990-05-17')).body).toMatchObject({ situation: 'suspended' });
    // CPF que começa com 999: fornecedor fora do ar, e o cadastro segue à mão.
    expectProblem(await consultar(cpfValido('999123456'), '1990-05-17'), 503, 'patient.cpf_lookup_unavailable');
    // CPF inválido e nascimento futuro: recusados antes da consulta.
    expectProblem(await consultar('111.111.111-11', '1990-05-17'), 400, 'validation_failed');
    expectProblem(await consultar(cpf, '2999-01-02'), 400, 'validation_failed');

    const eventos = (await auditoria()).filter((e) => (e.changes as { kind?: string } | null)?.kind === 'cpf_lookup');
    expect(eventos.map((e) => (e.changes as { result: string }).result)).toEqual([
      'matched',
      'matched',
      'not_matched',
      'matched',
      'unavailable',
    ]);
    const texto = JSON.stringify(eventos);
    expect(texto).not.toContain(cpf);
    expect(texto).not.toContain('1990-05-17');
    expect(texto).not.toContain(achado.fullName!);
  });

  it('limite próprio: 20 consultas por hora por pessoa, depois 429 e um registro do limite', async () => {
    const cpf = (i: number) => cpfValido(String(123456000 + i));
    for (let i = 0; i < 20; i += 1) expectStatus(await consultar(cpf(i), '1990-05-17'), 200);
    expectProblem(await consultar(cpf(20), '1990-05-17'), 429, 'patient.usage_limit_reached');
    expectProblem(await consultar(cpf(21), '1990-05-17'), 429, 'patient.usage_limit_reached');
    const limites = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'patient.usage_limit_reached' } }),
    );
    expect(limites.map((e) => (e.changes as { bucket: string }).bucket)).toEqual(['cpf_lookup']);
  });
});
