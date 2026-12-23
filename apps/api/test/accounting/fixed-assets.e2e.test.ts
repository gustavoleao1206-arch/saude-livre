import { createHash } from 'node:crypto';
import {
  AccountingAccountListSchema,
  type AccountingClosingIssueKey,
  AccountingClosingOverviewSchema,
  type AccountingEntry,
  AccountingEntryPageSchema,
  AccountingStatementSchema,
  AccountingTrialBalanceSchema,
  CashOptionsSchema,
  CashSessionMineSchema,
  centsToMoney,
  DashboardBreakdownSchema,
  DashboardManagementSchema,
  depreciationOf,
  type FixedAsset,
  FIXED_ASSET_EXPORT_COLUMNS,
  FixedAssetOptionsSchema,
  type FixedAssetPage,
  FixedAssetPageSchema,
  FixedAssetSchema,
  moneyToCents,
} from '@sl/contracts';
import type request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { nextMonth } from '../../src/modules/accounting/accounting-scope.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import { cnpjFrom, createUser, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { readZip, unzipTest } from '../support/zip.js';

const DIA = 86_400_000;
const previousMonth = (month: string): string => {
  const [year = 0, mon = 0] = month.split('-').map(Number);
  return mon === 1 ? `${String(year - 1)}-12` : `${String(year)}-${String(mon - 1).padStart(2, '0')}`;
};
const soma = (valores: string[]): string => centsToMoney(valores.reduce((s, v) => s + moneyToCents(v), 0n));

/** ADR-0058: a compra vira bem, o bem deprecia todo mês, muda de CNPJ e sai do ativo (sl_test). */
describe('Imobilizado: cadastro, depreciação, mudança, baixa e mapa (ADR-0058, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  /** A Matriz, a Filial da mesma empresa e a unidade de outra empresa. */
  let matriz: { unidade: string; cnpjId: string; cnpj: string };
  let filial: { unidade: string; cnpjId: string };
  let outra: { unidade: string; cnpjId: string };
  let fuso: string;
  let segredo: string | undefined;

  const db = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const hoje = () => todayIn(fuso, t.clock.now());
  const mesAtual = () => hoje().slice(0, 7);
  const entrar = async () => {
    admin = new TestBrowser(t);
    segredo = (
      await signIn(
        admin,
        t.clock,
        segredo
          ? { email: net.admin.email, password: PASSWORDS.adminNew, secret: segredo }
          : { email: net.admin.email, password: net.admin.temporaryPassword, newPassword: PASSWORDS.adminNew },
      )
    ).secret;
  };
  const ler = async <T>(schema: { parse: (v: unknown) => T }, rota: string): Promise<T> => {
    const res = await admin.get(`/accounting/${rota}`);
    expectStatus(res, 200);
    return schema.parse(res.body);
  };
  const daEmpresa = () => `company=${matriz.cnpj.slice(0, 8)}`;
  const doCnpj = (id = matriz.cnpjId) => `legalEntityId=${id}`;
  const bens = (mes = mesAtual(), resto = '', escopo = daEmpresa()): Promise<FixedAssetPage> =>
    ler(FixedAssetPageSchema, `fixed-assets?${escopo}&month=${mes}${resto}`);
  const ficha = (id: string) => ler(FixedAssetSchema, `fixed-assets/${id}`);
  const opcoes = () => ler(FixedAssetOptionsSchema, 'fixed-assets/options');
  const diario = async (mes = mesAtual(), escopo = daEmpresa()): Promise<AccountingEntry[]> =>
    (await ler(AccountingEntryPageSchema, `entries?${escopo}&month=${mes}&limit=100`)).items;
  /** O saldo da conta no fim do mês, pela chave dela. */
  const saldo = async (chaveDaConta: string, mes = mesAtual(), escopo = daEmpresa()): Promise<string> => {
    const { code } = await db((tx) =>
      tx.accountingAccount.findFirstOrThrow({ where: { systemKey: chaveDaConta }, select: { code: true } }),
    );
    const b = await ler(AccountingTrialBalanceSchema, `trial-balance?${escopo}&month=${mes}`);
    expect(b.totals.debit).toBe(b.totals.credit);
    return b.rows.find((r) => r.code === code)?.closing ?? '0.00';
  };
  const categoria = async (systemKey: string) =>
    (await db((tx) => tx.financeCategory.findFirstOrThrow({ where: { systemKey }, select: { id: true } }))).id;
  const conta = async (corpo: object): Promise<{ id: string }[]> => {
    const res = await admin.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: matriz.unidade,
        counterparty: { kind: 'other', name: 'Fornecedor fictício' },
        categoryId: await categoria('fixed_asset_purchases'),
        description: 'Câmara fria de 400 litros',
        documentNumber: 'NF-900',
        dueOn: hoje(),
        amount: '18000.00',
        // Várias compras de teste usam o mesmo número de nota.
        acknowledgeDuplicate: true,
        ...corpo,
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { items: { id: string }[] }).items;
  };
  const corpo = (resto: object = {}) => ({
    source: 'prior',
    titleId: null,
    unitId: matriz.unidade,
    name: 'Câmara fria de 400 litros',
    kind: 'cold_chain',
    use: 'service',
    cost: '18000.00',
    acquiredOn: hoje(),
    inServiceOn: hoje(),
    lifeMonths: 120,
    ...resto,
  });
  const cadastrar = async (resto: object = {}, opcoesDaChave = chave()): Promise<FixedAsset> => {
    const res = await admin.post('/accounting/fixed-assets', corpo(resto), opcoesDaChave);
    expectStatus(res, 201);
    return FixedAssetSchema.parse(res.body);
  };
  const invalido = (res: request.Response, campo: string) => {
    expectProblem(res, 400, 'validation_failed');
    expect((res.body as { errors: { path: string }[] }).errors.map((e) => e.path)).toEqual([campo]);
  };
  const recusado = async (resto: object, campo: string) =>
    invalido(await admin.post('/accounting/fixed-assets', corpo(resto), chave()), campo);
  const agir = async (bem: FixedAsset, rota: string, dados: object): Promise<FixedAsset> => {
    const res = await admin.post(
      `/accounting/fixed-assets/${bem.id}/${rota}`,
      { version: bem.version, ...dados },
      chave(),
    );
    expectStatus(res, 200);
    return FixedAssetSchema.parse(res.body);
  };
  const pendencia = async (key: AccountingClosingIssueKey) =>
    (await ler(AccountingClosingOverviewSchema, 'closings')).issues.find((i) => i.key === key);
  const aRegistrar = () => pendencia('assets_to_register');
  const vincular = async (id: string, accountId: string | null) =>
    expectStatus(
      await admin.put('/accounting/mappings', { items: [{ target: 'category', id, accountId, costCenterId: null }] }),
      200,
    );
  const novaCategoria = async (name: string): Promise<string> => {
    const res = await admin.post('/finance/categories', { direction: 'expense', name }, chave());
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const contaDe = (systemKey: string) =>
    db((tx) => tx.accountingAccount.findFirstOrThrow({ where: { systemKey }, select: { id: true } }));
  const corrigir = (bem: FixedAsset, dados: object) =>
    admin.patch(`/accounting/fixed-assets/${bem.id}`, { ...detalhes(bem), ...dados });
  const detalhes = (b: FixedAsset) => ({
    name: b.name,
    kind: b.kind,
    use: b.use,
    cost: b.cost,
    acquiredOn: b.acquiredOn,
    inServiceOn: b.inServiceOn,
    lifeMonths: b.lifeMonths,
    firstUsedOn: b.firstUsedOn,
    manufacturer: b.manufacturer,
    model: b.model,
    serialNumber: b.serialNumber,
    equipmentId: b.equipment?.id ?? null,
    note: b.note,
    version: b.version,
  });

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    segredo = undefined;
    await entrar();
    gerente = new TestBrowser(t);
    await signIn(gerente, t.clock, { email: net.manager.email, password: net.manager.password });
    const unit = await db((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: net.manager.unitIds[0]! }, include: { legalEntity: true } }),
    );
    fuso = unit.timezone;
    matriz = { unidade: unit.id, cnpjId: unit.legalEntityId, cnpj: unit.legalEntity.cnpj };
    const fora = await db((tx) => tx.unit.findFirstOrThrow({ where: { legalEntityId: { not: unit.legalEntityId } } }));
    outra = { unidade: fora.id, cnpjId: fora.legalEntityId };
    filial = await db(async (tx) => {
      const entity = await tx.legalEntity.create({
        data: {
          tenantId: net.tenantId,
          cnpj: cnpjFrom(`${unit.legalEntity.cnpj.slice(0, 8)}0002`),
          corporateName: unit.legalEntity.corporateName,
          tradeName: 'Filial de teste',
        },
      });
      const { id } = await tx.unit.create({
        data: {
          tenantId: net.tenantId,
          legalEntityId: entity.id,
          name: 'Unidade da Filial',
          code: 'FIL-02',
          city: unit.city,
          uf: unit.uf,
          timezone: unit.timezone,
        },
      });
      return { unidade: id, cnpjId: entity.id };
    });
    expectStatus(await admin.get('/accounting/context'), 200);
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('a compra parcelada vira dois bens, o custo está no ativo e a depreciação vai para o custo da vacinação', async () => {
    const mes = mesAtual();
    const parcelas = await conta({ amount: '18000.00', installments: 3 });
    expect(parcelas).toHaveLength(3);
    // O custo já está no ativo antes do cadastro, e o fechamento avisa.
    expect(await saldo('fixed_assets')).toBe('18000.00');
    expect(await aRegistrar()).toMatchObject({ count: 1, amount: '18000.00', items: [{ target: 'title' }] });
    const antes = await opcoes();
    expect(antes.purchases).toMatchObject([
      {
        total: '18000.00',
        registered: '0.00',
        missing: '18000.00',
        documentNumber: 'NF-900',
        unit: { id: matriz.unidade },
      },
    ]);

    const compra = { source: 'purchase', titleId: antes.purchases[0]!.titleId };
    const mesma = chave();
    const camara = await cadastrar({ ...compra, cost: '15000' }, mesma);
    expect(camara).toMatchObject({ number: 1, quota: '125.00', accumulated: '125.00', bookValue: '14875.00' });
    // A repetição da mesma requisição não cadastra outro.
    expect((await cadastrar({ ...compra, cost: '15000' }, mesma)).id).toBe(camara.id);
    expect((await aRegistrar())!.amount).toBe('3000.00');
    expectProblem(
      await admin.post('/accounting/fixed-assets', corpo({ ...compra, cost: '3000.01' }), chave()),
      409,
      'accounting.asset_purchase_exceeded',
    );
    // Outra parcela da mesma compra serve. R$ 3.000 em 7 meses não fecha em centavos: a última quota acerta.
    const gerador = await cadastrar({
      ...compra,
      titleId: parcelas[2]!.id,
      name: 'Gerador',
      kind: 'power',
      cost: '3000.00',
      lifeMonths: 7,
    });
    expect(gerador).toMatchObject({
      number: 2,
      quota: '428.57',
      title: { documentNumber: 'NF-900', total: '18000.00', registered: '18000.00' },
    });
    expect(soma(gerador.years.map((y) => y.quota))).toBe('3000.00');
    expect(await aRegistrar()).toBeUndefined();
    expect((await opcoes()).purchases).toEqual([]);

    expect((await bens()).summary).toEqual({
      count: 2,
      cost: '18000.00',
      quota: '553.57',
      accumulated: '553.57',
      bookValue: '17446.43',
    });
    expect((await bens(mes, '&limit=1')).nextCursor).not.toBeNull();
    const segunda = await bens(mes, `&limit=1&cursor=${(await bens(mes, '&limit=1')).nextCursor!}`);
    expect(segunda).toMatchObject({ items: [{ number: 2 }], nextCursor: null });
    expect((await bens(mes, '&search=gerad')).items.map((b) => b.number)).toEqual([2]);
    expect((await bens(previousMonth(mes))).summary.count).toBe(0);

    // Um lançamento por CNPJ e mês, com o total dos bens.
    const depreciacao = (await diario()).filter((l) => l.kind === 'depreciation');
    expect(depreciacao).toMatchObject([{ total: '553.57' }]);
    expect(await saldo('accumulated_depreciation')).toBe('-553.57');
    const dre = await ler(AccountingStatementSchema, `income-statement?${doCnpj()}&from=${mes}&to=${mes}`);
    expect(dre.lines.find((l) => l.key === 'cost')!.total).toBe('-553.57');
    // Sete meses depois da entrada em uso, o gerador já não deprecia.
    let depois = mes;
    for (let i = 0; i < 7; i += 1) depois = nextMonth(depois);
    expect((await bens(depois)).items.map((b) => [b.number, b.quota])).toEqual([
      [1, '125.00'],
      [2, '0.00'],
    ]);

    // O custo corrigido para cima também não passa do valor da compra.
    expectProblem(await corrigir(camara, { cost: '15000.01' }), 409, 'accounting.asset_purchase_exceeded');

    // Cancelada uma parcela, a soma dos bens passa da compra, e o fechamento avisa.
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { browser: financeiro } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.finance, unitId: null }] },
      { login: true },
    );
    const titulo = await db((tx) => tx.financeTitle.findUniqueOrThrow({ where: { id: parcelas[0]!.id } }));
    expectStatus(
      await financeiro!.post(
        `/finance/titles/${titulo.id}/cancel`,
        { version: titulo.version, reason: 'Parcela abatida' },
        chave(),
      ),
      200,
    );
    expect(await aRegistrar()).toBeUndefined();
    expect(await pendencia('assets_over_purchase')).toMatchObject({
      count: 1,
      amount: '6000.00',
      items: [{ label: '0001 · Câmara fria de 400 litros, 0002 · Gerador' }],
    });
    expect((await ficha(camara.id)).title).toMatchObject({ total: '12000.00', registered: '18000.00' });
    // Diminuir o custo é a correção, mesmo em duas vezes; aumentar continua recusado.
    const menor = await corrigir(camara, { cost: '10000.00' });
    expectStatus(menor, 200);
    const corrigida = FixedAssetSchema.parse(menor.body);
    expectProblem(await corrigir(corrigida, { cost: '10000.01' }), 409, 'accounting.asset_purchase_exceeded');
    expectStatus(await corrigir(corrigida, { cost: '9000.00' }), 200);
    expect(await pendencia('assets_over_purchase')).toBeUndefined();
  });

  it('a categoria da rede ligada ao Imobilizado vale como compra, e o que ela já lançou guarda a conta da época', async () => {
    const { items: contas } = await ler(AccountingAccountListSchema, 'accounts');
    const grupo = contas.find((c) => c.id === contas.find((x) => x.name === 'Imobilizado')!.parentId)!;
    expect(grupo).toMatchObject({ postable: false, acceptsAccounts: false });
    expect(contas.filter((c) => c.acceptsAccounts).length).toBeGreaterThan(5);
    invalido(
      await admin.post('/accounting/accounts', {
        parentId: grupo.id,
        code: `${grupo.code}.50`,
        name: 'Móveis',
        deductible: true,
      }),
      'parentId',
    );

    const categoryId = await novaCategoria('Equipamentos');
    const { id: imobilizado } = await contaDe('fixed_assets');
    const { id: fornecedores } = await contaDe('suppliers');
    invalido(
      await admin.put('/accounting/mappings', {
        items: [{ target: 'category', id: categoryId, accountId: fornecedores, costCenterId: null }],
      }),
      'items.0.accountId',
    );
    // Uma despesa do caixa nesta categoria, de antes do vínculo.
    const noCaixa = () => ({ headers: { ...chave().headers, 'X-Unit-Id': matriz.unidade } });
    const caixa = await admin.post(
      '/finance/accounts',
      { kind: 'cash_register', name: 'Caixa 1', unitId: matriz.unidade },
      chave(),
    );
    const registerId = (caixa.body as { id: string }).id;
    const saldoInicial = await admin.post('/finance/openings', { accountId: registerId, amount: '60.00' }, chave());
    expectStatus(saldoInicial, 201);
    const { browser: financeiro } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: (await systemRoleIds(owner, net.tenantId)).finance, unitId: null }] },
      { login: true },
    );
    expectStatus(
      await financeiro!.post(`/finance/openings/${(saldoInicial.body as { id: string }).id}/approve`, {}, chave()),
      200,
    );
    const aberta = await admin.post(
      '/cash/sessions',
      { unitId: matriz.unidade, registerId, countedAmount: '60.00' },
      noCaixa(),
    );
    expectStatus(aberta, 201);
    const sessao = CashSessionMineSchema.parse(aberta.body);
    const ferramenta = { amount: '45.00', categoryId, description: 'Suporte de parede', documentNumber: '77' };
    expectStatus(await admin.post(`/cash/sessions/${sessao.id}/expenses`, ferramenta, noCaixa()), 201);
    expect(await pendencia('assets_outside_purchases')).toBeUndefined();

    await vincular(categoryId, imobilizado);
    expect(await pendencia('assets_outside_purchases')).toMatchObject({ count: 1, amount: '45.00' });
    const opcoesDoCaixa = CashOptionsSchema.parse(
      (await admin.get(`/cash/options?unitId=${matriz.unidade}`, noCaixa())).body,
    );
    expect(opcoesDoCaixa.expenseCategories.map((c) => c.id)).not.toContain(categoryId);
    invalido(await admin.post(`/cash/sessions/${sessao.id}/expenses`, ferramenta, noCaixa()), 'categoryId');

    const contado = await admin.post(
      `/cash/sessions/${sessao.id}/submit`,
      { countedAmount: '15.00', version: 1 },
      noCaixa(),
    );
    expectStatus(contado, 200);
    expectStatus(
      await gerente.post(
        `/cash/sessions/${sessao.id}/confirm`,
        { note: 'Conferido', version: CashSessionMineSchema.parse(contado.body).version },
        noCaixa(),
      ),
      200,
    );

    const [compra] = await conta({ categoryId, amount: '900.00', description: 'Balança' });
    expect((await opcoes()).purchases).toMatchObject([{ titleId: compra!.id, missing: '900.00' }]);
    const bem = await cadastrar({ source: 'purchase', titleId: compra!.id, cost: '900.00', lifeMonths: 60 });
    expect(await aRegistrar()).toBeUndefined();

    // Fechado o mês, trocar o vínculo não tira do ativo o que já foi lançado, nem o bem da compra dele.
    const mes = mesAtual();
    await vincularDespesa(categoryId, mes);
    expect(await saldo('fixed_assets', mes)).toBe('945.00');
    expect((await ficha(bem.id)).title).toMatchObject({ total: '900.00', registered: '900.00' });
    expect(await aRegistrar()).toBeUndefined();
    expect(await pendencia('assets_over_purchase')).toBeUndefined();
  });

  /** Fecha o mês e depois liga a categoria a uma conta de despesa. */
  const vincularDespesa = async (categoryId: string, mes: string) => {
    t.clock.advance(35 * DIA);
    await entrar();
    const pronto = await ler(AccountingClosingOverviewSchema, 'closings');
    expect(pronto.month).toBe(mes);
    expectStatus(
      await admin.post('/accounting/closings', { month: mes, acknowledged: pronto.issues.map((i) => i.key) }, chave()),
      200,
    );
    await vincular(categoryId, (await contaDe('petty_expenses')).id);
  };

  it('o painel gerencial troca a compra pela depreciação e pela baixa, e o resultado é o da DRE', async () => {
    const mes = mesAtual();
    const fim = new Date(Date.parse(`${nextMonth(mes)}-01T00:00:00Z`) - DIA).toISOString().slice(0, 10);
    const antes = previousMonth(mes);
    const painel = async () => {
      const res = await admin.get(`/dashboard/management?from=${mes}-01&to=${fim}`);
      expectStatus(res, 200);
      const { indicators } = DashboardManagementSchema.parse(res.body);
      return (key: string) => indicators.find((i) => i.key === key)!.current;
    };
    const daDre = async () =>
      (await ler(AccountingStatementSchema, `income-statement?${daEmpresa()}&from=${mes}&to=${mes}`)).lines.find(
        (l) => l.key === 'result',
      )!.total;

    const despesa = await novaCategoria('Energia');
    const { items: contas } = await ler(AccountingAccountListSchema, 'accounts');
    await vincular(despesa, contas.find((c) => c.postable && c.section === 'expense' && !c.automatic)!.id);
    await conta({ categoryId: despesa, amount: '100.00', description: 'Energia' });
    const [compra] = await conta({ amount: '12000.00' });
    expect((await painel())('expenses')).toBe('100.00');
    await cadastrar({ source: 'purchase', titleId: compra!.id, cost: '12000.00' });
    const usado = await cadastrar({
      acquiredOn: `${antes}-01`,
      inServiceOn: `${antes}-01`,
      cost: '6000.00',
      use: 'administrative',
    });
    // Duas quotas no mês: R$ 100,00 e R$ 50,00.
    expect((await painel())('expenses')).toBe('250.00');
    expect((await painel())('result')).toBe(await daDre());

    await conta({
      direction: 'receivable',
      categoryId: await categoria('fixed_asset_sales'),
      description: 'Venda do nobreak usado',
      amount: '6500.00',
    });
    await agir(usado, 'disposal', { kind: 'sold', disposedOn: hoje(), reason: 'Troca por um maior' });
    const depois = await painel();
    expect(depois('expenses')).toBe('6150.00');
    expect(depois('net_revenue')).toBe('6500.00');
    expect(depois('result')).toBe('350.00');
    expect(await daDre()).toBe('350.00');
    const quebra = await admin.get(
      `/dashboard/management/breakdown?from=${mes}-01&to=${fim}&indicator=expenses&dimension=category`,
    );
    expectStatus(quebra, 200);
    expect(DashboardBreakdownSchema.parse(quebra.body).rows.map((r) => [r.label, r.value])).toEqual([
      ['Baixa de imobilizado', '5900.00'],
      ['Depreciação do imobilizado', '150.00'],
      ['Energia', '100.00'],
    ]);
  });

  it('recusa o cadastro errado: outra compra, outro CNPJ, data futura e equipamento repetido', async () => {
    const [titulo] = await conta({});
    const compra = { source: 'purchase', titleId: titulo!.id };
    await recusado({ ...compra, unitId: filial.unidade }, 'unitId');
    await recusado({ source: 'purchase', titleId: null }, 'titleId');
    await recusado({ ...compra, titleId: net.tenantId }, 'titleId');
    const [luz] = await conta({ categoryId: await categoria('card_fees'), description: 'Taxa' });
    await recusado({ ...compra, titleId: luz!.id }, 'titleId');
    const amanha = new Date(t.clock.now().getTime() + 2 * DIA).toISOString().slice(0, 10);
    await recusado({ inServiceOn: amanha }, 'inServiceOn');
    await recusado({ acquiredOn: amanha, inServiceOn: null }, 'acquiredOn');
    await recusado({ unitId: net.tenantId }, 'unitId');
    await recusado({ equipmentId: net.tenantId }, 'equipmentId');

    const equipamento = await db((tx) =>
      tx.coldEquipment.create({
        data: {
          tenantId: net.tenantId,
          unitId: matriz.unidade,
          name: 'Câmara 1',
          kind: 'refrigerator',
          minC: 2,
          maxC: 8,
          serialNumber: 'SN-1',
        },
      }),
    );
    expect((await opcoes()).equipments).toMatchObject([{ id: equipamento.id, serialNumber: 'SN-1' }]);
    const bem = await cadastrar({ equipmentId: equipamento.id });
    expect(bem.equipment).toEqual({ id: equipamento.id, name: 'Câmara 1' });
    expect((await opcoes()).equipments).toEqual([]);
    expectProblem(
      await admin.post('/accounting/fixed-assets', corpo({ equipmentId: equipamento.id }), chave()),
      409,
      'accounting.asset_equipment_taken',
    );
    // Excluído o cadastro, o equipamento fica livre, e o bem sai das contas e da lista.
    const excluido = await agir(bem, 'cancel', { reason: 'Cadastrado em dobro' });
    expect(excluido.cancelled).toMatchObject({ reason: 'Cadastrado em dobro' });
    expect((await opcoes()).equipments).toHaveLength(1);
    expect((await bens()).summary.count).toBe(0);
    expect((await diario()).filter((l) => l.kind === 'depreciation' || l.kind === 'fixed_asset')).toEqual([]);
    expectProblem(
      await admin.patch(`/accounting/fixed-assets/${bem.id}`, { ...detalhes(excluido), cost: '1.00' }),
      409,
      'accounting.asset_invalid_transition',
    );

    // A compra de imobilizado só entra por Contas a pagar, e não pela despesa do caixa.
    const caixa = CashOptionsSchema.parse((await admin.get(`/cash/options?unitId=${matriz.unidade}`)).body);
    expect(caixa.expenseCategories.map((c) => c.id)).not.toContain(await categoria('fixed_asset_purchases'));
  });

  it('o bem que já era da empresa entra nos saldos de implantação, com a depreciação já corrida', async () => {
    const mes = mesAtual();
    const inicio = `${String(Number(mes.slice(0, 4)) - 2)}-${mes.slice(5)}-01`;
    const bem = await cadastrar({ acquiredOn: inicio, inServiceOn: inicio, cost: '12000.00', use: 'administrative' });
    // 24 meses inteiros antes deste.
    expect(bem).toMatchObject({ before: '2400.00', quota: '100.00', accumulated: '2500.00', bookValue: '9500.00' });
    expect(await saldo('fixed_assets')).toBe('12000.00');
    expect(await saldo('accumulated_depreciation')).toBe('-2500.00');
    expect(await saldo('opening_equity')).toBe('-9600.00');
    expect(await saldo('depreciation')).toBe('100.00');
    expect(await aRegistrar()).toBeUndefined();
  });

  it('a mudança da Matriz para a Filial leva o custo e a depreciação, e a empresa continua com o mesmo total', async () => {
    const mes = mesAtual();
    let anterior = previousMonth(mes);
    for (let i = 0; i < 4; i += 1) anterior = previousMonth(anterior);
    const bem = await cadastrar({ acquiredOn: `${anterior}-01`, inServiceOn: `${anterior}-01`, cost: '12000.00' });
    const recusa = async (dados: object, campo: string) =>
      invalido(
        await admin.post(
          `/accounting/fixed-assets/${bem.id}/moves`,
          { unitId: filial.unidade, movedOn: hoje(), reason: 'Abertura da Filial', version: bem.version, ...dados },
          chave(),
        ),
        campo,
      );
    await recusa({ unitId: matriz.unidade }, 'unitId');
    await recusa({ unitId: outra.unidade }, 'unitId');
    await recusa({ movedOn: '2020-01-01' }, 'movedOn');

    const movido = await agir(bem, 'moves', {
      unitId: filial.unidade,
      movedOn: hoje(),
      reason: 'Abertura da Filial',
    });
    expect(movido).toMatchObject({
      version: 2,
      unit: { id: filial.unidade },
      firstUnit: { id: matriz.unidade },
      legalEntity: { id: filial.cnpjId, branch: 'filial' },
      moves: [{ from: { id: matriz.unidade }, to: { id: filial.unidade }, moved: { reason: 'Abertura da Filial' } }],
    });
    // 5 meses na Matriz; a quota do mês da mudança é da Filial.
    for (const [conta_, naMatriz, naFilial] of [
      ['fixed_assets', '0.00', '12000.00'],
      ['accumulated_depreciation', '0.00', '-600.00'],
      ['internal_transfers', '11500.00', '-11500.00'],
      ['depreciation_service', '0.00', '100.00'],
    ] as const) {
      expect(await saldo(conta_, mes, doCnpj()), conta_).toBe(naMatriz);
      expect(await saldo(conta_, mes, doCnpj(filial.cnpjId)), conta_).toBe(naFilial);
    }
    expect(await saldo('internal_transfers')).toBe('0.00');
    const mudancas = (await diario()).filter((l) => l.kind === 'fixed_asset_move');
    expect(mudancas).toHaveLength(2);
    expect((await bens(mes, '', doCnpj())).items).toEqual([]);
    expect((await bens(mes, '', doCnpj(filial.cnpjId))).summary).toMatchObject({
      accumulated: '600.00',
      quota: '100.00',
    });
    expect((await bens(previousMonth(mes), '', doCnpj())).summary).toMatchObject({ count: 1, accumulated: '500.00' });

    // A tela aberta antes da mudança recarrega, e a compra não passa para depois dela.
    expectProblem(
      await admin.patch(`/accounting/fixed-assets/${bem.id}`, { ...detalhes(bem), name: 'Outro nome' }),
      409,
      'resource.version_conflict',
    );
  });

  it('a venda baixa o bem e deixa no resultado só o ganho; desfazer devolve tudo', async () => {
    const mes = mesAtual();
    const antes = previousMonth(mes);
    const bem = await cadastrar({ acquiredOn: `${antes}-01`, inServiceOn: `${antes}-01`, cost: '12000.00' });
    const baixar = (dados: object) =>
      admin.post(
        `/accounting/fixed-assets/${bem.id}/disposal`,
        { kind: 'sold', disposedOn: hoje(), reason: 'Troca por uma maior', version: bem.version, ...dados },
        chave(),
      );
    invalido(await baixar({ disposedOn: '2020-01-01' }), 'disposedOn');
    await conta({
      direction: 'receivable',
      categoryId: await categoria('fixed_asset_sales'),
      description: 'Venda da câmara usada',
      amount: '12500.00',
    });
    const baixado = await agir(bem, 'disposal', { kind: 'sold', disposedOn: hoje(), reason: 'Troca por uma maior' });
    expect(baixado).toMatchObject({
      accumulated: '200.00',
      bookValue: '0.00',
      disposal: { kind: 'sold', writtenOff: '11800.00', disposed: { reason: 'Troca por uma maior' } },
    });
    expect(await saldo('fixed_assets')).toBe('0.00');
    expect(await saldo('accumulated_depreciation')).toBe('0.00');
    // Vendido por R$ 12.500,00, com R$ 11.800,00 de valor contábil: ganho de R$ 700,00.
    expect(await saldo('asset_disposals')).toBe('-700.00');
    // No mês da baixa o bem ainda aparece, com a quota que está na DRE; o custo já saiu do ativo.
    expect(await bens()).toMatchObject({
      items: [{ id: bem.id, disposedOn: hoje(), quota: '100.00' }],
      summary: { count: 1, cost: '0.00', quota: '100.00', accumulated: '0.00', bookValue: '0.00' },
    });
    expect((await bens(nextMonth(mes))).summary.count).toBe(0);
    expect((await bens(mes, '&situation=disposed')).summary).toMatchObject({ cost: '12000.00', accumulated: '200.00' });
    expect((await bens(mes, '&situation=disposed')).items).toMatchObject([
      { id: bem.id, disposedOn: hoje(), quota: '100.00', bookValue: '0.00' },
    ]);
    expect((await bens(antes)).items).toMatchObject([{ id: bem.id, disposedOn: null, bookValue: '11900.00' }]);

    // Baixado, só aceita desfazer.
    for (const [rota, dados] of [
      ['moves', { unitId: filial.unidade, movedOn: hoje(), reason: 'Mudança' }],
      ['disposal', { kind: 'lost', disposedOn: hoje(), reason: 'De novo' }],
      ['cancel', { reason: 'Excluir' }],
    ] as const) {
      expectProblem(
        await admin.post(`/accounting/fixed-assets/${bem.id}/${rota}`, { ...dados, version: baixado.version }, chave()),
        409,
        'accounting.asset_invalid_transition',
      );
    }
    const devolvido = await agir(baixado, 'disposal/undo', { reason: 'A venda não aconteceu' });
    // Os dois motivos continuam na ficha.
    expect(devolvido).toMatchObject({
      disposal: null,
      bookValue: '11800.00',
      version: 3,
      undoneDisposals: [
        {
          kind: 'sold',
          disposedOn: hoje(),
          disposed: { reason: 'Troca por uma maior' },
          undone: { reason: 'A venda não aconteceu' },
        },
      ],
    });
    expect(await saldo('fixed_assets')).toBe('12000.00');
    expect(await saldo('asset_disposals')).toBe('-12500.00');
    expectProblem(
      await admin.post(
        `/accounting/fixed-assets/${bem.id}/disposal/undo`,
        { reason: 'Outra vez', version: devolvido.version },
        chave(),
      ),
      409,
      'accounting.asset_invalid_transition',
    );
  });

  it('o mês fechado não muda: a vida corrigida depois entra como diferença no primeiro mês aberto', async () => {
    const mes = mesAtual();
    const bem = await cadastrar({ cost: '12000.00', acquiredOn: `${mes}-01`, inServiceOn: `${mes}-01` });
    t.clock.advance(35 * DIA);
    await entrar();
    const pronto = await ler(AccountingClosingOverviewSchema, 'closings');
    expect(pronto).toMatchObject({ month: mes, state: 'ready' });
    expectStatus(
      await admin.post('/accounting/closings', { month: mes, acknowledged: pronto.issues.map((i) => i.key) }, chave()),
      200,
    );
    const seguinte = nextMonth(mes);
    expect(await saldo('accumulated_depreciation', mes)).toBe('-100.00');
    expect(await saldo('accumulated_depreciation', seguinte)).toBe('-200.00');

    const res = await admin.patch(`/accounting/fixed-assets/${bem.id}`, { ...detalhes(bem), lifeMonths: 60 });
    expectStatus(res, 200);
    expect(FixedAssetSchema.parse(res.body)).toMatchObject({ version: 2, lifeMonths: 60 });
    expect(await saldo('accumulated_depreciation', mes)).toBe('-100.00');
    expect(await saldo('accumulated_depreciation', seguinte)).toBe('-400.00');
    // A do mês fechado, refeita, e a do mês aberto.
    expect(
      (await diario(seguinte))
        .filter((l) => l.kind === 'depreciation')
        .map((l) => l.total)
        .sort(),
    ).toEqual(['100.00', '200.00']);
    // Sem mudança não há o que gravar.
    expectProblem(
      await admin.patch(`/accounting/fixed-assets/${bem.id}`, { ...detalhes(bem), version: 2, lifeMonths: 60 }),
      400,
      'validation_failed',
    );
  });

  it('exporta o mapa do mês com os baixados no mês, e a auditoria guarda o arquivo e cada mudança', async () => {
    const mes = mesAtual();
    const antes = previousMonth(mes);
    const base = { acquiredOn: `${antes}-01`, inServiceOn: `${antes}-01`, cost: '12000.00' };
    const bem = await cadastrar(base);
    await agir(bem, 'disposal', { kind: 'discarded', disposedOn: hoje(), reason: 'Queimou' });
    await cadastrar({ ...base, name: '=Nobreak', inServiceOn: null, note: 'Observação que não vai para a auditoria' });
    const baixar = (format: string) =>
      admin.get(`/accounting/fixed-assets/export?${daEmpresa()}&month=${mes}&format=${format}`, {
        headers: chave().headers,
        binary: true,
      });
    const bytes = (res: request.Response): Buffer =>
      Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.text, 'utf8');
    const csv = await baixar('csv');
    expectStatus(csv, 200);
    expect(csv.headers['content-disposition']).toBe(
      `attachment; filename="imobilizado_${matriz.cnpj.slice(0, 8)}_${mes}.csv"`,
    );
    const [cabecalho, primeira, segunda, ...resto] = bytes(csv).toString('utf8').slice(1).trimEnd().split('\r\n');
    expect(cabecalho).toBe(FIXED_ASSET_EXPORT_COLUMNS.join(';'));
    const brasileira = (iso: string) => iso.split('-').reverse().join('/');
    expect(primeira!.split(';').slice(6)).toEqual([
      brasileira(`${antes}-01`),
      brasileira(`${antes}-01`),
      '120',
      '12000,00',
      '100,00',
      '100,00',
      '200,00',
      '0,00',
      brasileira(hoje()),
    ]);
    // O nome que começa com "=" não vira fórmula na planilha.
    expect(segunda).not.toContain(';=Nobreak');
    expect(segunda).toContain('=Nobreak');
    expect(resto).toEqual([]);
    const xlsx = await baixar('xlsx');
    expectStatus(xlsx, 200);
    unzipTest(bytes(xlsx));
    expect(readZip(bytes(xlsx)).some((e) => e.content.toString('utf8').includes('Nobreak'))).toBe(true);

    const eventos = await db((tx) =>
      tx.auditEvent.findMany({
        where: { action: { startsWith: 'accounting.asset' } },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(eventos.map((e) => e.action)).toEqual([
      'accounting.asset_created',
      'accounting.asset_disposed',
      'accounting.asset_created',
      'accounting.assets_exported',
      'accounting.assets_exported',
    ]);
    expect(eventos[0]).toMatchObject({ entityLabel: '0001 · Câmara fria de 400 litros', unitId: matriz.unidade });
    expect(eventos[0]!.changes).toMatchObject({ source: 'prior', cost: '12000.00', lifeMonths: 120 });
    expect(JSON.stringify(eventos)).not.toContain('Observação que não vai');
    expect(JSON.stringify(eventos)).not.toContain('[oculto]');
    expect(eventos[3]!.changes).toMatchObject({
      rows: 2,
      sha256: createHash('sha256').update(bytes(csv)).digest('hex'),
    });
  });

  it('só quem tem o acesso de rede entra: a gerente não vê, e o auditor lê e não grava', async () => {
    const bem = await cadastrar();
    const mes = mesAtual();
    for (const rota of [
      `?${daEmpresa()}&month=${mes}`,
      '/options',
      `/${bem.id}`,
      `/export?${daEmpresa()}&month=${mes}&format=csv`,
    ]) {
      expectProblem(
        await gerente.get(`/accounting/fixed-assets${rota}`, { headers: chave().headers }),
        403,
        'access.forbidden',
      );
    }
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { browser: auditor } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.auditor, unitId: null }] },
      { login: true },
    );
    expectStatus(await auditor!.get(`/accounting/fixed-assets/${bem.id}`), 200);
    expectProblem(await auditor!.post('/accounting/fixed-assets', corpo(), chave()), 403, 'access.forbidden');
    expectProblem(await admin.get(`/accounting/fixed-assets/${net.tenantId}`), 404, 'resource.not_found');
    expectProblem(await admin.get(`/accounting/fixed-assets?month=${mes}`), 400, 'validation_failed');
  });

  it('o banco e o contrato fazem a mesma conta, e o banco recusa o que a tela não deixa', async () => {
    for (const [custo, vida] of [
      ['0.01', 7],
      ['100.00', 3],
      ['18000.00', 120],
      ['99999999999.99', 599],
      ['1234.56', 48],
    ] as const) {
      const rows = await db(
        (tx) => tx.$queryRaw<{ n: number; total: { toFixed: (d: number) => string } }[]>`
          SELECT n::int AS n, fixed_asset_accumulated(${custo}::numeric, ${vida}::int, n::int) AS total
            FROM generate_series(1, ${vida}::int) n ORDER BY n`,
      );
      let mes = '2027-01';
      for (const r of rows) {
        const { accumulated } = depreciationOf(
          { cost: custo, lifeMonths: vida, inServiceOn: '2027-01-31', disposedOn: null },
          mes,
        );
        expect(r.total.toFixed(2), `${custo} em ${vida}, mês ${r.n}`).toBe(centsToMoney(accumulated));
        mes = nextMonth(mes);
      }
      expect(rows.at(-1)!.total.toFixed(2)).toBe(custo);
    }

    const bem = await cadastrar();
    const tentar = (sql: string) => db((tx) => tx.$executeRawUnsafe(sql));
    await expect(
      tentar(`UPDATE fixed_assets SET unit_id = '${filial.unidade}', version = 2 WHERE id = '${bem.id}'`),
    ).rejects.toThrow('fixed_asset_identity');
    await expect(tentar(`UPDATE fixed_assets SET cost = 1 WHERE id = '${bem.id}'`)).rejects.toThrow(
      'fixed_asset_identity',
    );
    await expect(tentar(`DELETE FROM fixed_asset_moves`)).resolves.toBe(0);
    await expect(
      tentar(
        `INSERT INTO fixed_asset_moves (tenant_id, asset_id, from_unit_id, from_legal_entity_id, unit_id, legal_entity_id, moved_on,
           reason, recorded_by)
         VALUES ('${net.tenantId}', '${bem.id}', '${matriz.unidade}', '${matriz.cnpjId}', '${outra.unidade}', '${outra.cnpjId}',
           '${hoje()}', 'Outra empresa', '${net.admin.id}')`,
      ),
    ).rejects.toThrow('fixed_asset_unit');
    expect((await ficha(bem.id)).version).toBe(1);
  });
});
