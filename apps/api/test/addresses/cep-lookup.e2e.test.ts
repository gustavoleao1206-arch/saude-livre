import { CepAddressSchema } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import {
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

/**
 * ADR-0039 (pedido do proprietário de 04/12/2026: "inicie com o cep onde ao digitar aparece o endereco do cep"): o
 * cadastro de endereço começa pelo CEP. O provedor é o simulado dos testes: `00…` não existe, `99…` está fora do ar
 * e o CEP terminado em `000` é o CEP geral da cidade.
 */
describe('consulta do CEP no cadastro de endereço (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let recepcao: TestBrowser;
  let gerente: TestBrowser;

  const lookup = (b: TestBrowser, cep: string, options?: { csrf?: boolean }) =>
    b.post('/addresses/cep-lookup', { cep }, options);
  const auditCount = () => inTenant(owner, net.tenantId, (tx) => tx.auditEvent.count());

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
  });
  afterAll(async () => {
    expectNoInternalFields([...admin.responses, ...recepcao.responses, ...gerente.responses]);
    await t.close();
    await owner.$disconnect();
  });

  it('com ou sem hífen: o logradouro, o bairro, a cidade e a UF do CEP, sem gravar nada', async () => {
    const before = await auditCount();
    for (const cep of ['57035-123', '57035123']) {
      const res = await lookup(admin, cep);
      expectStatus(res, 200);
      expect(CepAddressSchema.parse(res.body)).toEqual({
        postalCode: '57035123',
        street: 'Rua Simulada 123',
        district: 'Bairro Simulado',
        city: 'Maceió',
        uf: 'AL',
        source: 'simulated',
      });
      // A resposta é exatamente o contrato (nada a mais).
      expect(Object.keys(res.body as object).sort()).toEqual(
        ['city', 'district', 'postalCode', 'source', 'street', 'uf'].sort(),
      );
    }
    expect(await auditCount()).toBe(before);
  });

  it('CEP geral da cidade: só a cidade e a UF', async () => {
    const res = await lookup(recepcao, '57000000');
    expectStatus(res, 200);
    expect(CepAddressSchema.parse(res.body)).toMatchObject({ street: null, district: null, city: 'Maceió', uf: 'AL' });
  });

  it('quem cadastra paciente (recepção, gerente) ou unidade (administrador) consulta', async () => {
    expectStatus(await lookup(recepcao, '57035124'), 200);
    expectStatus(await lookup(gerente, '57035125'), 200);
  });

  it('CEP que não existe, provedor fora do ar e CEP inválido', async () => {
    expectProblem(await lookup(admin, '00123456'), 422, 'address.cep_not_found');
    expectProblem(await lookup(admin, '99123456'), 503, 'address.cep_lookup_unavailable');
    expectProblem(await lookup(admin, '5703512'), 400, 'validation_failed');
    expectProblem(await lookup(admin, '57035-1234'), 400, 'validation_failed');
    expectProblem(await lookup(admin, ''), 400, 'validation_failed');
    expectProblem(await admin.post('/addresses/cep-lookup', {}), 400, 'validation_failed');
  });

  it('sem cabeçalho anti-CSRF é recusado; sem sessão também', async () => {
    expectProblem(await lookup(admin, '57035126', { csrf: false }), 403, 'auth.csrf_failed');
    expectProblem(
      await new TestBrowser(t).post('/addresses/cep-lookup', { cep: '57035126' }),
      401,
      'auth.unauthenticated',
    );
  });

  it('quem não cadastra paciente nem unidade (aplicador, auditor) não consulta', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const aplicador = (
      await createUser(
        t,
        admin,
        { memberships: [{ roleId: roles.vaccinator, unitId: unitId(net, net.units[0]!.code) }] },
        { login: true },
      )
    ).browser!;
    const auditor = (
      await createUser(t, admin, { memberships: [{ roleId: roles.auditor, unitId: null }] }, { login: true })
    ).browser!;
    expectProblem(await lookup(aplicador, '57035127'), 403, 'access.forbidden');
    expectProblem(await lookup(auditor, '57035127'), 403, 'access.forbidden');
    expectNoInternalFields([...aplicador.responses, ...auditor.responses]);
  });

  it('consulta desligada no servidor: indisponível (a tela deixa preencher à mão)', async () => {
    await t.close();
    t = await createTestApp({ env: { CEP_LOOKUP_PROVIDER: 'disabled' } });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectProblem(await lookup(admin, '57035123'), 503, 'address.cep_lookup_unavailable');
  });
});
