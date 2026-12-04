import { SUPPLIER_CNPJ_LOOKUPS_PER_HOUR, SupplierCnpjLookupSchema, SupplierSchema } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hourWindowOf } from '../../src/core/usage/usage.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { cnpjFrom, expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/**
 * ADR-0037 (pedido do proprietário de 03/12/2026: "o operador digita o mínimo possível"): o cadastro do fornecedor
 * pelo CNPJ. A Receita é a simulada dos testes (ADR-0022): `00…` não existe, `99…` está fora do ar.
 */
describe('busca do fornecedor pelo CNPJ (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;

  const lookup = (b: TestBrowser, cnpj: string) => b.post('/suppliers/cnpj-lookup', { cnpj });
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const counted = async () =>
    (
      await inT((tx) =>
        tx.usageCounter.findMany({ where: { bucket: 'supplier_cnpj_lookup' }, select: { count: true } }),
      )
    ).reduce((sum, row) => sum + row.count, 0);

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
  });
  afterAll(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    await t.close();
    await owner.$disconnect();
  });

  it('CNPJ novo: os dados da Receita para preencher o cadastro, sem gravar nada; depois de cadastrado, volta o cadastro', async () => {
    const cnpj = cnpjFrom('114447770001');
    const masked = `${cnpj.slice(0, 2)}.${cnpj.slice(2, 5)}.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`;
    const res = await lookup(admin, masked);
    expectStatus(res, 200);
    const found = SupplierCnpjLookupSchema.parse(res.body);
    expect(found).toEqual({
      cnpj,
      existing: null,
      receita: {
        corporateName: `EMPRESA SIMULADA ${cnpj.slice(8, 12)} LTDA`,
        tradeName: `SIMULADA ${cnpj.slice(8, 12)}`,
        status: 'ATIVA',
        city: 'MACEIO',
        uf: 'AL',
        source: 'simulated',
      },
    });
    expect(await inT((tx) => tx.supplier.count({ where: { cnpj } }))).toBe(0);
    expect(await counted()).toBe(1);

    const created = await admin.post(
      '/suppliers',
      { cnpj, corporateName: found.receita!.corporateName, tradeName: found.receita!.tradeName },
      chave(),
    );
    expectStatus(created, 201);
    const supplier = SupplierSchema.parse(created.body);
    const again = SupplierCnpjLookupSchema.parse((await lookup(admin, cnpj)).body);
    expect(again).toEqual({
      cnpj,
      existing: {
        id: supplier.id,
        corporateName: supplier.corporateName,
        tradeName: supplier.tradeName,
        status: 'active',
      },
      receita: null,
    });
    // O já cadastrado não consulta a Receita nem conta no limite.
    expect(await counted()).toBe(1);
  });

  it('CNPJ que a Receita não tem, Receita fora do ar e CNPJ inválido; só quem gere os fornecedores da rede busca', async () => {
    expectProblem(await lookup(admin, cnpjFrom('001234560001')), 422, 'legal_entity.receita_not_found');
    expectProblem(await lookup(admin, cnpjFrom('991234560001')), 503, 'legal_entity.receita_unavailable');
    expectProblem(await lookup(admin, '11444777000100'), 400, 'validation_failed');
    expectProblem(await lookup(admin, ''), 400, 'validation_failed');
    expectProblem(await lookup(gerente, cnpjFrom('223334440001')), 403, 'access.forbidden');
  });

  it(`limite de ${String(SUPPLIER_CNPJ_LOOKUPS_PER_HOUR)} buscas por hora por pessoa; o fornecedor já cadastrado continua aparecendo`, async () => {
    const adminUserId = (
      await inT((tx) => tx.user.findFirstOrThrow({ where: { email: net.admin.email }, select: { id: true } }))
    ).id;
    const windowStart = hourWindowOf(t.clock.now());
    await inT((tx) =>
      tx.usageCounter.upsert({
        where: {
          tenantId_userId_bucket_windowStart: {
            tenantId: net.tenantId,
            userId: adminUserId,
            bucket: 'supplier_cnpj_lookup',
            windowStart,
          },
        },
        update: { count: SUPPLIER_CNPJ_LOOKUPS_PER_HOUR },
        create: {
          tenantId: net.tenantId,
          userId: adminUserId,
          bucket: 'supplier_cnpj_lookup',
          windowStart,
          count: SUPPLIER_CNPJ_LOOKUPS_PER_HOUR,
        },
      }),
    );
    const refused = await lookup(admin, cnpjFrom('556667770001'));
    expectProblem(refused, 429, 'supplier.cnpj_lookup_limit_reached');
    expect((refused.body as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
    const known = SupplierCnpjLookupSchema.parse((await lookup(admin, cnpjFrom('114447770001'))).body);
    expect(known.existing).not.toBeNull();
  });

  it('consulta desligada no servidor: o CNPJ novo responde que a Receita está indisponível', async () => {
    await t.close();
    t = await createTestApp({ env: { CNPJ_LOOKUP_PROVIDER: 'disabled' } });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectProblem(await lookup(admin, cnpjFrom('114447770001')), 503, 'legal_entity.receita_unavailable');
    expect(await counted()).toBe(0);
  });
});
