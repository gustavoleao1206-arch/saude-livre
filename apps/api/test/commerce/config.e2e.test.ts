import {
  CardAcquirerSchema,
  FINANCE_SYSTEM_CATEGORIES,
  FinanceAccountListSchema,
  FinanceAccountSchema,
  FinanceCategoryListSchema,
  FinanceOpeningSchema,
  FinanceUnitSettingsSchema,
  SaleCurrentPriceListSchema,
  SaleDiscountLimitListSchema,
  SalePriceEntrySchema,
  SalePriceHistoryPageSchema,
  SaleServiceSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/** Etapa 4a (C-12): configuração do financeiro e das vendas, com o razão escrito só pela finance_post. */
describe('Etapa 4a: configuração do financeiro e das vendas (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let legalEntityId: string;

  const unit = (code: string) => net.units.find((u) => u.code === code)!.id;
  const events = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));
  const divergences = () =>
    inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$queryRaw<{ check_name: string }[]>`SELECT * FROM finance_ledger_divergences()`,
    );

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    legalEntityId = (
      await inTenant(owner, net.tenantId, (tx) =>
        tx.unit.findUniqueOrThrow({ where: { id: unit('MCZ-01') }, select: { legalEntityId: true } }),
      )
    ).legalEntityId;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const bankBody = (name = 'Conta principal') => ({
    kind: 'bank',
    name,
    legalEntityId,
    bankCode: '001',
    branch: '1234-5',
    accountNumber: '12345-6',
  });
  const create = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const financeUser = async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    return (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
      .browser!;
  };

  describe('contas', () => {
    it('cadastra banco, caixa e cofre; um cofre ativo por unidade; trânsito não se cadastra; audita', async () => {
      const bank = FinanceAccountSchema.parse(await create('/finance/accounts', bankBody()));
      expect(bank).toMatchObject({ kind: 'bank', unitId: null, balance: '0.00', hasMovements: false });
      const safe = await create('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: unit('MCZ-01') });
      await create('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: unit('MCZ-01') });

      const second = await admin.post(
        '/finance/accounts',
        { kind: 'safe', name: 'Cofre 2', unitId: unit('MCZ-01') },
        chave(),
      );
      expect(expectProblem(second, 400, 'validation_failed').errors?.[0]?.path).toBe('unitId');
      expectProblem(
        await admin.post('/finance/accounts', { kind: 'transit', name: 'Trânsito', unitId: null }, chave()),
        400,
        'validation_failed',
      );
      expectProblem(await admin.post('/finance/accounts', bankBody(), chave()), 409, 'finance.name_duplicate');
      // Banco de outro CNPJ como unidade padrão: recusado.
      const otherUnit = await inTenant(owner, net.tenantId, (tx) =>
        tx.unit.findFirstOrThrow({ where: { legalEntityId: { not: legalEntityId } }, select: { id: true } }),
      );
      const wrong = await admin.post('/finance/accounts', { ...bankBody('Outra'), unitId: otherUnit.id }, chave());
      expect(expectProblem(wrong, 400, 'validation_failed').errors?.[0]?.path).toBe('unitId');

      // Desativar cofre vazio e reativar.
      expectStatus(await admin.post(`/finance/accounts/${safe.id}/deactivate`, { version: 1 }), 200);
      expectStatus(await admin.post(`/finance/accounts/${safe.id}/reactivate`, { version: 2 }), 200);
      expect((await events('finance.account_created')).map((e) => e.changes)).toContainEqual(
        expect.objectContaining({ kind: 'bank', name: 'Conta principal' }),
      );
    });

    it('o Gerente vê as contas da própria unidade e o saldo do caixa, mas não a conta bancária da rede', async () => {
      await create('/finance/accounts', bankBody());
      await create('/finance/accounts', { kind: 'safe', name: 'Cofre MCZ', unitId: unit('MCZ-01') });
      await create('/finance/accounts', { kind: 'safe', name: 'Cofre SSA', unitId: unit('SSA-01') });
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      const res = await manager.get('/finance/accounts', { headers: { 'X-Unit-Id': unit('MCZ-01') } });
      expectStatus(res, 200);
      const names = FinanceAccountListSchema.parse(res.body).items.map((a) => [a.name, a.balance]);
      expect(names).toEqual([['Cofre MCZ', '0.00']]);
      expectProblem(await manager.post('/finance/accounts', bankBody('Do gerente'), chave()), 403, 'access.forbidden');
    });
  });

  describe('saldo inicial (controle duplo, pela finance_post)', () => {
    it('quem pede não aprova; outra pessoa aprova e o saldo entra; depois do primeiro movimento, não há outro', async () => {
      const safe = await create('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: unit('MCZ-01') });
      const opening = FinanceOpeningSchema.parse(
        await create('/finance/openings', { accountId: safe.id, amount: '250.00', note: 'Fundo da implantação' }),
      );
      expect(opening.status).toBe('pending');
      expectProblem(
        await admin.post('/finance/openings', { accountId: safe.id, amount: '1.00' }, chave()),
        409,
        'finance.opening_closed',
      );
      expectProblem(
        await admin.post(`/finance/openings/${opening.id}/approve`, {}, chave()),
        403,
        'finance.self_approval',
      );

      const finance = await financeUser();
      const key = chave();
      const approved = await finance.post(`/finance/openings/${opening.id}/approve`, {}, key);
      expectStatus(approved, 200);
      expect(FinanceOpeningSchema.parse(approved.body)).toMatchObject({ status: 'approved' });
      // Repetição com a mesma chave: a mesma resposta, sem lançar de novo.
      expect((await finance.post(`/finance/openings/${opening.id}/approve`, {}, key)).body).toEqual(approved.body);
      const account = FinanceAccountSchema.parse((await admin.get(`/finance/accounts/${safe.id}`)).body);
      expect(account).toMatchObject({ balance: '250.00', hasMovements: true });
      expectProblem(
        await admin.post('/finance/openings', { accountId: safe.id, amount: '1.00' }, chave()),
        409,
        'finance.opening_closed',
      );
      expectProblem(
        await admin.post(`/finance/accounts/${safe.id}/deactivate`, { version: 1 }),
        409,
        'finance.account_has_balance',
      );
      expect(await divergences()).toEqual([]);
      // O razão só tem o lançamento da função; o sl_app não escreve nele (privilégio).
      const movements = await inTenant(owner, net.tenantId, (tx) => tx.financeMovement.findMany());
      expect(movements.map((m) => [m.kind, m.amount.toFixed(2)])).toEqual([['opening', '250.00']]);
    });

    it('rejeição exige motivo e não lança nada', async () => {
      const safe = await create('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: unit('MCZ-01') });
      const opening = await create('/finance/openings', { accountId: safe.id, amount: '10.00' });
      const finance = await financeUser();
      expectProblem(
        await finance.post(`/finance/openings/${opening.id}/reject`, { reason: '' }, chave()),
        400,
        'validation_failed',
      );
      const rejected = await finance.post(
        `/finance/openings/${opening.id}/reject`,
        { reason: 'Valor errado' },
        chave(),
      );
      expect(FinanceOpeningSchema.parse(rejected.body)).toMatchObject({
        status: 'rejected',
        rejected: { reason: 'Valor errado' },
      });
      expect(await inTenant(owner, net.tenantId, (tx) => tx.financeMovement.count())).toBe(0);
    });
  });

  describe('configurações da unidade, adquirentes e categorias', () => {
    it('conta de recebimento só bancária do CNPJ da unidade; padrões das decisões 6 e 19; versão', async () => {
      const bank = await create('/finance/accounts', bankBody());
      const safe = await create('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: unit('MCZ-01') });
      const path = `/finance/unit-settings/${unit('MCZ-01')}`;
      expect(FinanceUnitSettingsSchema.parse((await admin.get(path)).body)).toMatchObject({
        receivingAccount: null,
        cashTolerance: '1.00',
        cashExpenseLimit: '100.00',
        version: 1,
      });
      const body = { receivingAccountId: safe.id, cashTolerance: '2.00', cashExpenseLimit: '150.00', version: 1 };
      expect(expectProblem(await admin.put(path, body), 400, 'validation_failed').errors?.[0]?.path).toBe(
        'receivingAccountId',
      );
      const ok = await admin.put(path, { ...body, receivingAccountId: bank.id });
      expect(FinanceUnitSettingsSchema.parse(ok.body)).toMatchObject({
        cashTolerance: '2.00',
        receivingAccount: { id: bank.id },
      });
      expectProblem(await admin.put(path, { ...body, receivingAccountId: bank.id }), 409, 'resource.version_conflict');
    });

    it('regra de taxa por inclusão: sem vigência retroativa nem sobreposição na mesma vigência', async () => {
      const bank = await create('/finance/accounts', bankBody());
      const acquirer = await create('/finance/acquirers', {
        name: 'Maquininha Fictícia',
        settlementAccountId: bank.id,
      });
      const rule = {
        mode: 'installment_merchant',
        installmentsFrom: 2,
        installmentsTo: 6,
        feePercent: '3.49',
        firstSettlementDays: 30,
        intervalDays: 30,
      };
      const validFrom = new Date(t.clock.now().getTime() + 3_600_000).toISOString();
      const res = await admin.post(`/finance/acquirers/${acquirer.id}/fee-rules`, { ...rule, validFrom }, chave());
      expectStatus(res, 201);
      expect(CardAcquirerSchema.parse(res.body).feeRules).toHaveLength(1);
      const overlap = await admin.post(
        `/finance/acquirers/${acquirer.id}/fee-rules`,
        { ...rule, installmentsFrom: 4, installmentsTo: 10, validFrom },
        chave(),
      );
      expect(expectProblem(overlap, 400, 'validation_failed').errors?.[0]?.path).toBe('installmentsFrom');
      const past = await admin.post(
        `/finance/acquirers/${acquirer.id}/fee-rules`,
        { ...rule, validFrom: new Date(t.clock.now().getTime() - 86_400_000).toISOString() },
        chave(),
      );
      expect(expectProblem(past, 400, 'validation_failed').errors?.[0]?.path).toBe('validFrom');
      const safe = await create('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: unit('MCZ-01') });
      const wrong = await admin.post('/finance/acquirers', { name: 'Outra', settlementAccountId: safe.id }, chave());
      expect(expectProblem(wrong, 400, 'validation_failed').errors?.[0]?.path).toBe('settlementAccountId');
    });

    it('categorias do sistema existem e não mudam; dois níveis do mesmo tipo', async () => {
      const list = FinanceCategoryListSchema.parse((await admin.get('/finance/categories')).body).items;
      const system = list.filter((c) => c.systemKey);
      expect(system.map((c) => c.systemKey).sort()).toEqual(FINANCE_SYSTEM_CATEGORIES.map((c) => c.key).sort());
      expectProblem(
        await admin.patch(`/finance/categories/${system[0]!.id}`, { name: 'Outro nome', version: 1 }),
        409,
        'finance.category_system',
      );
      const parent = await create('/finance/categories', { direction: 'expense', name: 'Material' });
      const child = await create('/finance/categories', {
        direction: 'expense',
        name: 'Escritório',
        parentId: parent.id,
      });
      const grandchild = await admin.post(
        '/finance/categories',
        { direction: 'expense', name: 'Papel', parentId: child.id },
        chave(),
      );
      expect(expectProblem(grandchild, 400, 'validation_failed').errors?.[0]?.path).toBe('parentId');
      const crossed = await admin.post(
        '/finance/categories',
        { direction: 'income', name: 'Receita', parentId: parent.id },
        chave(),
      );
      expect(expectProblem(crossed, 400, 'validation_failed').errors?.[0]?.path).toBe('parentId');
    });
  });

  describe('serviços, preços e alçadas de desconto', () => {
    it('preço da unidade vale antes do da rede; aviso de preço da unidade anterior ao reajuste; sem retroativo', async () => {
      const vaccine = await create('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' });
      const service = SaleServiceSchema.parse(await create('/sale-services', { name: 'Taxa domiciliar' }));
      expectProblem(
        await admin.post('/sale-services', { name: 'TAXA domiciliar' }, chave()),
        409,
        'finance.name_duplicate',
      );
      await create('/sale-prices', { itemKind: 'vaccine', itemId: vaccine.id, unitId: null, price: '150.00' });
      await create('/sale-prices', { itemKind: 'service', itemId: service.id, unitId: null, price: '40.00' });
      t.clock.advance(60_000);
      await create('/sale-prices', {
        itemKind: 'vaccine',
        itemId: vaccine.id,
        unitId: unit('MCZ-01'),
        price: '140.00',
      });

      const current = async (code: string) =>
        SaleCurrentPriceListSchema.parse((await admin.get(`/sale-prices/current?unitId=${unit(code)}`)).body).items;
      expect((await current('MCZ-01')).find((p) => p.itemId === vaccine.id)).toMatchObject({
        price: '140.00',
        source: 'unit',
        unitPriceOlderThanNetwork: false,
      });
      expect((await current('REC-01')).find((p) => p.itemId === vaccine.id)).toMatchObject({
        price: '150.00',
        source: 'network',
      });

      t.clock.advance(60_000);
      await create('/sale-prices', { itemKind: 'vaccine', itemId: vaccine.id, unitId: null, price: '160.00' });
      expect((await current('MCZ-01')).find((p) => p.itemId === vaccine.id)).toMatchObject({
        price: '140.00',
        unitPriceOlderThanNetwork: true,
      });
      const past = await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: vaccine.id, unitId: null, price: '1.00', validFrom: '2020-01-01T00:00:00Z' },
        chave(),
      );
      expect(expectProblem(past, 400, 'validation_failed').errors?.[0]?.path).toBe('validFrom');
      const history = await admin.get(`/sale-prices/history?itemKind=vaccine&itemId=${vaccine.id}`);
      expect((history.body as { items: unknown[] }).items).toHaveLength(3);

      // O Gerente consulta, mas não altera a tabela (só de rede).
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expectStatus(await manager.get(`/sale-prices/current?unitId=${unit('MCZ-01')}`), 200);
      expectProblem(
        await manager.post(
          '/sale-prices',
          { itemKind: 'vaccine', itemId: vaccine.id, unitId: unit('MCZ-01'), price: '1.00' },
          chave(),
        ),
        403,
        'access.forbidden',
      );
    });

    it('C-23 (G7): cancela o preço agendado antes da vigência; o cancelado não vale nem ocupa a vigência', async () => {
      const vaccine = await create('/vaccines', { name: 'Hepatite B', route: 'intramuscular' });
      const inEffect = SalePriceEntrySchema.parse(
        await create('/sale-prices', { itemKind: 'vaccine', itemId: vaccine.id, unitId: null, price: '90.00' }),
      );
      const validFrom = new Date(t.clock.now().getTime() + 24 * 60 * 60 * 1000).toISOString();
      const scheduled = SalePriceEntrySchema.parse(
        await create('/sale-prices', {
          itemKind: 'vaccine',
          itemId: vaccine.id,
          unitId: null,
          price: '95.00',
          validFrom,
        }),
      );
      expect(scheduled.cancelled).toBeNull();
      expectProblem(await admin.post(`/sale-prices/${inEffect.id}/cancel`, {}, chave()), 409, 'sale.price_in_effect');
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expectProblem(await manager.post(`/sale-prices/${scheduled.id}/cancel`, {}, chave()), 403, 'access.forbidden');

      const res = await admin.post(`/sale-prices/${scheduled.id}/cancel`, {}, chave());
      expectStatus(res, 200);
      const cancelled = SalePriceEntrySchema.parse(res.body);
      expect(cancelled).toMatchObject({ price: '95.00', cancelled: { userId: net.admin.id } });
      // Repetir devolve o mesmo preço; o cancelado não ocupa a vigência.
      const again = SalePriceEntrySchema.parse(
        (await admin.post(`/sale-prices/${scheduled.id}/cancel`, {}, chave())).body,
      );
      expect(again.cancelled).toEqual(cancelled.cancelled);
      const replaced = SalePriceEntrySchema.parse(
        await create('/sale-prices', {
          itemKind: 'vaccine',
          itemId: vaccine.id,
          unitId: null,
          price: '96.00',
          validFrom,
        }),
      );

      t.clock.advance(2 * 24 * 60 * 60 * 1000);
      const reader = await signInWith(t, net.reception.email, net.reception.password);
      const current = SaleCurrentPriceListSchema.parse(
        (await reader.get(`/sale-prices/current?unitId=${unit('MCZ-01')}`)).body,
      ).items.find((p) => p.itemId === vaccine.id);
      expect(current).toMatchObject({ price: '96.00' });
      const history = SalePriceHistoryPageSchema.parse(
        (await reader.get(`/sale-prices/history?itemKind=vaccine&itemId=${vaccine.id}`)).body,
      ).items;
      expect(history.map((h) => [h.price, h.cancelled !== null])).toEqual([
        ['96.00', false],
        ['95.00', true],
        ['90.00', false],
      ]);
      // O banco recusa mexer no valor, na vigência e no cancelamento já feito, mesmo pela API.
      await expect(
        inTenant(
          owner,
          net.tenantId,
          (tx) => tx.$executeRaw`UPDATE sale_prices SET price = 1 WHERE id = ${replaced.id}::uuid`,
        ),
      ).rejects.toThrow(/sale_price_immutable/);
      const events = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({ where: { action: 'sale_price.cancelled' } }),
      );
      expect(events.map((e) => e.changes)).toEqual([
        { itemKind: 'vaccine', itemId: vaccine.id, unitId: null, price: '95.00', validFrom },
      ]);
    });

    it('alçadas de desconto padrão da decisão 2; papel que não vende não recebe alçada', async () => {
      const res = await admin.get('/settings/sale-discount-limits');
      const items = SaleDiscountLimitListSchema.parse(res.body).items;
      const byName = Object.fromEntries(items.map((i) => [i.roleName, i.maxPercent]));
      expect(byName).toMatchObject({
        'Administrador da rede': '100.00',
        'Gerente de unidade': '15.00',
        Recepção: '5.00',
        Caixa: '5.00',
      });
      const roles = await systemRoleIds(owner, net.tenantId);
      const bad = await admin.put('/settings/sale-discount-limits', {
        limits: [{ roleId: roles.auditor, maxPercent: '10' }],
      });
      expect(expectProblem(bad, 400, 'validation_failed').errors?.[0]?.path).toBe('limits.0.roleId');
      const ok = await admin.put('/settings/sale-discount-limits', {
        limits: [{ roleId: roles.unit_manager, maxPercent: '20' }],
      });
      const after = Object.fromEntries(
        SaleDiscountLimitListSchema.parse(ok.body).items.map((i) => [i.roleName, i.maxPercent]),
      );
      expect(after).toMatchObject({ 'Gerente de unidade': '20.00', Caixa: null });
    });
  });
});
