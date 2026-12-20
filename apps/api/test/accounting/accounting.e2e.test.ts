import { createHash } from 'node:crypto';
import {
  ACCOUNTING_EXPORT_COLUMNS,
  AccountingAccountListSchema,
  AccountingAccountSchema,
  type AccountingClosingIssueKey,
  type AccountingClosingOverview,
  AccountingClosingOverviewSchema,
  AccountingContextSchema,
  AccountingCostCenterSchema,
  type AccountingEntry,
  AccountingEntryPageSchema,
  AccountingLossPageSchema,
  AccountingLossReviewSchema,
  AccountingMappingsSchema,
  AccountingStatementSchema,
  AccountingTrialBalanceSchema,
  ApplicationOptionsSchema,
  centsToMoney,
  DoseEntitlementPageSchema,
  moneyToCents,
  SaleSchema,
} from '@sl/contracts';
import type request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { nextMonth } from '../../src/modules/accounting/accounting-scope.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import { createUser, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { nfeKey, nfeXml } from '../support/nfe.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { PDF_SINTETICO } from '../support/sanitary-api.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import { readZip, unzipTest } from '../support/zip.js';

const DIA = 86_400_000;
const cents = (v: string) => moneyToCents(v);

/** ADR-0056: o Contábil lê os fatos da venda, da aplicação, da compra, do estoque e do Financeiro (sl_test). */
describe('Contábil: DRE, diário, fechamento, perdas e exportação (ADR-0056, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let cnpjId: string;
  let cnpj: string;
  let fuso: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const db = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const segredos: { admin?: string; gerente?: string } = {};
  const entrar = async () => {
    admin = new TestBrowser(t);
    segredos.admin = (
      await signIn(
        admin,
        t.clock,
        segredos.admin
          ? { email: net.admin.email, password: PASSWORDS.adminNew, secret: segredos.admin }
          : { email: net.admin.email, password: net.admin.temporaryPassword, newPassword: PASSWORDS.adminNew },
      )
    ).secret;
    gerente = new TestBrowser(t);
    segredos.gerente = (
      await signIn(gerente, t.clock, {
        email: net.manager.email,
        password: net.manager.password,
        ...(segredos.gerente ? { secret: segredos.gerente } : {}),
      })
    ).secret;
  };
  const hoje = () => todayIn(fuso, t.clock.now());
  const ler = async <T>(schema: { parse: (v: unknown) => T }, rota: string, quem = admin): Promise<T> => {
    const res = await quem.get(`/accounting/${rota}`);
    expectStatus(res, 200);
    return schema.parse(res.body);
  };
  const doCnpj = () => `legalEntityId=${cnpjId}`;
  const contexto = () => ler(AccountingContextSchema, 'context');
  const dre = (mes: string, resto = '') =>
    ler(AccountingStatementSchema, `income-statement?${doCnpj()}&from=${mes}&to=${mes}${resto}`);
  const linha = (d: Awaited<ReturnType<typeof dre>>, key: string) => d.lines.find((l) => l.key === key)!;
  const diario = async (mes: string, resto = '', escopo = doCnpj()): Promise<AccountingEntry[]> => {
    const todos: AccountingEntry[] = [];
    let cursor: string | null = null;
    do {
      const pagina: { items: AccountingEntry[]; nextCursor: string | null } = await ler(
        AccountingEntryPageSchema,
        `entries?${escopo}&month=${mes}&limit=10${resto}${cursor ? `&cursor=${cursor}` : ''}`,
      );
      todos.push(...pagina.items);
      cursor = pagina.nextCursor;
    } while (cursor);
    return todos;
  };
  const balancete = (mes: string, escopo = doCnpj()) =>
    ler(AccountingTrialBalanceSchema, `trial-balance?${escopo}&month=${mes}`);
  const fechamento = () => ler(AccountingClosingOverviewSchema, 'closings');
  const pendencia = (f: AccountingClosingOverview, key: AccountingClosingIssueKey) =>
    f.issues.find((i) => i.key === key);
  const agir = async (rota: string, corpo: object, opcoes = chave()) => {
    const res = await admin.post(`/accounting/${rota}`, corpo, opcoes);
    expectStatus(res, 200);
    return AccountingClosingOverviewSchema.parse(res.body);
  };
  const aPagar = async (descricao: string, valor: string, resto: object = {}) => {
    const res = await admin.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: unidade,
        counterparty: { kind: 'other', name: 'Fornecedor fictício' },
        categoryId: com.categoriaId,
        description: descricao,
        dueOn: hoje(),
        amount: valor,
        ...resto,
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { items: { id: string }[] }).items[0]!.id;
  };
  const perder = async (dosesPerdidas = 1, reason = 'broken') => {
    const res = await admin.post(
      '/stock/losses',
      { unitId: unidade, lotId: sup.loteId, doses: dosesPerdidas, reason },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { movementId: string }).movementId;
  };
  const descartar = async (movementIds: string[]) => {
    const res = await admin.post(
      '/stock/disposals',
      { unitId: unidade, destination: 'health_authority', disposedOn: hoje(), movementIds },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const anexar = async (descarteId: string, document: string) =>
    expectStatus(
      await admin.send(
        'post',
        `/stock/attachments?ownerType=disposal&ownerId=${descarteId}&fileName=${document}.pdf&document=${document}`,
        PDF_SINTETICO,
        { headers: { 'Content-Type': 'application/pdf', ...chave().headers } },
      ),
      201,
    );
  const LAUDO = {
    decision: 'deductible',
    reportNumber: 'LAUDO-77',
    reportOn: '2026-12-01',
    authority: 'Vigilância Sanitária Municipal',
  };
  /** Outra pessoa do Financeiro: quem lança não aprova. */
  const outroFinanceiro = async () =>
    (
      await createUser(
        t,
        admin,
        { memberships: [{ roleId: (await systemRoleIds(owner, net.tenantId)).finance, unitId: null }] },
        { login: true },
      )
    ).browser!;
  const titulo = (id: string) => db((tx) => tx.financeTitle.findUniqueOrThrow({ where: { id } }));
  const conferirPerda = (descarteId: string, corpo: object) =>
    admin.post(`/accounting/losses/disposals/${descarteId}/review`, corpo, chave());
  /** Uma dose da venda semeada, aplicada pela gerente (registro no conselho). */
  const aplicar = async () => {
    const doses = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${com.vendaId}`, na())).body,
    ).items;
    const entitlementId = doses[0]!.id;
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${entitlementId}`)).body,
    );
    expectStatus(
      await gerente.post(
        '/applications',
        {
          unitId: unidade,
          entitlementId,
          lotId: o.lots[0]!.lotId,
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
      ),
      201,
    );
  };
  /** O pedido de cancelamento semeado prende a dose: sai antes de aplicar. */
  const retirarPedido = async () =>
    expectStatus(await admin.post(`/sale-requests/${com.pedidoId}/withdraw`, {}, na()), 200);
  const fecharCaixa = async (contado: string) => {
    const res = await admin.post(`/cash/sessions/${com.sessaoId}/submit`, { countedAmount: contado, version: 1 }, na());
    expectStatus(res, 200);
    expect((res.body as { status: string }).status).toBe('closed');
  };
  /** Resolve o que impede o fechamento: confere as contas, aponta as categorias e dispensa os documentos. */
  const resolver = async () => {
    for (const item of pendencia(await fechamento(), 'titles_to_review')?.items ?? []) {
      const titulo = await db((tx) => tx.financeTitle.findUniqueOrThrow({ where: { id: item.id! } }));
      const compras = await db((tx) =>
        tx.financeCategory.findFirstOrThrow({ where: { systemKey: 'vaccine_purchases' } }),
      );
      expectStatus(
        await admin.patch(`/finance/titles/${titulo.id}`, { version: titulo.version, categoryId: compras.id }),
        200,
      );
      expectStatus(
        await admin.post(`/finance/titles/${titulo.id}/review`, { version: titulo.version + 1 }, chave()),
        200,
      );
    }
    const { items: contas } = await ler(AccountingAccountListSchema, 'accounts');
    const conta = (codigo: string) => contas.find((c) => c.code === codigo)!.id;
    const vinculos = await ler(AccountingMappingsSchema, 'mappings');
    expectStatus(
      await admin.put('/accounting/mappings', {
        items: vinculos.categories
          .filter((c) => c.unclassified)
          .map((c) => ({
            target: 'category',
            id: c.id,
            accountId: conta(c.direction === 'income' ? CONTA_OUTRAS_RECEITAS : CONTA_ENERGIA),
          })),
      }),
      200,
    );
    for (const item of pendencia(await fechamento(), 'missing_documents')?.items ?? []) {
      await agir('document-waivers', { titleId: item.id!, reason: 'Concessionária sem nota' });
    }
  };
  let CONTA_ENERGIA = '';
  let CONTA_OUTRAS_RECEITAS = '';
  const porChave = async (key: string) =>
    (await db((tx) => tx.accountingAccount.findFirstOrThrow({ where: { systemKey: key } }))).code;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    delete segredos.admin;
    delete segredos.gerente;
    await entrar();
    unidade = net.manager.unitIds[0]!;
    const unit = await db((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: unidade }, include: { legalEntity: true } }),
    );
    fuso = unit.timezone;
    cnpjId = unit.legalEntityId;
    cnpj = unit.legalEntity.cnpj;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, cnpjId, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    CONTA_ENERGIA = await porChave('utilities_power');
    CONTA_OUTRAS_RECEITAS = await porChave('other_income');
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('a venda é adiantamento, a dose aplicada vira receita e custo, e o diário, a DRE e o balancete fecham', async () => {
    const mes = hoje().slice(0, 7);
    const inicio = await contexto();
    expect(inicio).toMatchObject({ startMonth: mes, startLocked: false, firstOpenMonth: mes, currentMonth: mes });
    expect(inicio.companies.flatMap((c) => c.legalEntities.map((e) => e.id))).toContain(cnpjId);
    expect(inicio.costCenters.find((c) => c.id === unidade)).toMatchObject({ unitId: unidade, status: 'active' });

    const antes = await dre(mes);
    expect(antes.provisional).toBe(true);
    expect(linha(antes, 'revenue').total).toBe('0.00');
    // Os R$ 300 pagos no caixa ainda são adiantamento.
    const saldoDe = async (key: string) => {
      const codigo = await porChave(key);
      return (await balancete(mes)).rows.find((r) => r.code === codigo)?.closing ?? '0.00';
    };
    expect(await saldoDe('customer_advances')).toBe('-300.00');

    await retirarPedido();
    await aplicar();
    const depois = await dre(mes);
    expect(linha(depois, 'revenue').total).toBe('150.00');
    // 20 doses compradas por R$ 20: cada uma custa R$ 1.
    expect(linha(depois, 'cost').total).toBe('-1.00');
    expect(await saldoDe('customer_advances')).toBe('-150.00');
    expect(await saldoDe('stock_vaccines')).toBe('19.00');
    // O centro de custo padrão é a unidade; outra unidade não tem nada.
    expect(linha(await dre(mes, `&costCenterId=${unidade}`), 'revenue').total).toBe('150.00');
    expect(linha(await dre(mes, `&costCenterId=${net.manager.unitIds[1]!}`), 'revenue').total).toBe('0.00');

    const lancamentos = await diario(mes);
    expect(new Set(lancamentos.map((l) => l.key)).size).toBe(lancamentos.length);
    for (const l of lancamentos) {
      const soma = (lado: 'debit' | 'credit') => l.lines.reduce((s, x) => s + cents(x[lado] ?? '0.00'), 0n);
      expect(soma('debit'), l.description).toBe(soma('credit'));
      expect(centsToMoney(soma('debit'))).toBe(l.total);
      expect(l.number).toBeNull();
    }
    const receita = lancamentos.filter((l) => l.kind === 'sale_revenue');
    expect(receita).toHaveLength(1);
    expect(receita[0]).toMatchObject({ total: '150.00', legalEntity: { id: cnpjId }, document: null });
    expect(receita[0]!.lines.map((l) => l.costCenter?.id ?? null).sort()).toEqual([unidade, null].sort());

    // O razão de uma conta, o tipo e a busca no histórico.
    const conta = receita[0]!.lines.find((l) => l.credit)!.account.id;
    expect((await diario(mes, `&accountId=${conta}`)).map((l) => l.key)).toEqual([receita[0]!.key]);
    expect((await diario(mes, '&kind=sale_revenue')).map((l) => l.key)).toEqual([receita[0]!.key]);
    expect((await diario(mes, '&search=dose%20aplicada')).map((l) => l.kind).sort()).toEqual(
      ['sale_revenue', 'stock_movement'].sort(),
    );
    expect(await diario(mes, '&search=100%25')).toEqual([]);

    // O balancete fecha e o resultado dele é o da DRE.
    const b = await balancete(mes);
    expect(b.totals.debit).toBe(b.totals.credit);
    const folhas = b.rows.filter((r) => r.postable);
    expect(folhas.reduce((s, r) => s + cents(r.closing), 0n)).toBe(0n);
    const resultado = folhas
      .filter((r) => !['asset', 'liability', 'equity'].includes(r.section))
      .reduce((s, r) => s - cents(r.closing), 0n);
    expect(centsToMoney(resultado)).toBe(linha(depois, 'result').total);
    for (const grupo of b.rows.filter((r) => !r.postable && r.level === 2)) {
      const dentro = folhas.filter((r) => r.code.startsWith(`${grupo.code}.`));
      expect(centsToMoney(dentro.reduce((s, r) => s + cents(r.closing), 0n)), grupo.code).toBe(grupo.closing);
    }

    // Nenhum paciente ou comprador no Contábil.
    const json = JSON.stringify(
      admin.responses.filter((r) => r.route.includes('/accounting/')).map((r) => r.res.body as unknown),
    );
    expect(json).not.toContain(familia.nomeMae);
  });

  it('só quem tem o acesso de rede entra: a gerente não vê, o auditor lê e não grava', async () => {
    const mes = hoje().slice(0, 7);
    for (const rota of [
      'context',
      'accounts',
      'mappings',
      'cost-centers',
      'closings',
      `losses?${doCnpj()}`,
      `income-statement?${doCnpj()}&from=${mes}&to=${mes}`,
      `entries?${doCnpj()}&month=${mes}`,
      `trial-balance?${doCnpj()}&month=${mes}`,
      `journal-export?${doCnpj()}&month=${mes}&format=csv`,
    ]) {
      expectProblem(await gerente.get(`/accounting/${rota}`, { headers: chave().headers }), 403, 'access.forbidden');
    }
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { browser: auditor } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.auditor, unitId: null }] },
      { login: true },
    );
    expectStatus(await auditor!.get('/accounting/closings'), 200);
    expectProblem(await auditor!.put('/accounting/settings', { startMonth: nextMonth(mes) }), 403, 'access.forbidden');
    expectProblem(
      await auditor!.post('/accounting/closings', { month: mes, acknowledged: [] }, chave()),
      403,
      'access.forbidden',
    );
    // CNPJ de fora e escopo vazio.
    expectProblem(
      await admin.get(`/accounting/trial-balance?legalEntityId=${net.tenantId}&month=${mes}`),
      404,
      'resource.not_found',
    );
    expectProblem(await admin.get(`/accounting/trial-balance?month=${mes}`), 400, 'validation_failed');
  });

  it('plano de contas, centros de custo e vínculos: cada regra do cadastro', async () => {
    const { items: contas } = await ler(AccountingAccountListSchema, 'accounts');
    const energia = contas.find((c) => c.code === CONTA_ENERGIA)!;
    const grupo = contas.find((c) => c.id === energia.parentId)!;
    const caixa = contas.find((c) => c.automatic && c.name === 'Caixa')!;
    expect(contas.findIndex((c) => c.id === grupo.id)).toBeLessThan(contas.findIndex((c) => c.id === energia.id));

    const nova = { parentId: grupo.id, code: `${grupo.code}.90`, name: 'Uniformes', deductible: false };
    const criada = await admin.post('/accounting/accounts', nova);
    expectStatus(criada, 201);
    const conta = AccountingAccountSchema.parse(criada.body);
    expect(conta).toMatchObject({ section: grupo.section, postable: true, deductible: false, automatic: false });
    expectProblem(await admin.post('/accounting/accounts', nova), 409, 'accounting.code_taken');
    expectProblem(
      await admin.post('/accounting/accounts', { ...nova, code: '9.9.99', parentId: energia.id }),
      400,
      'validation_failed',
    );
    expectProblem(
      await admin.patch(`/accounting/accounts/${caixa.id}`, { version: caixa.version, status: 'inactive' }),
      409,
      'accounting.account_in_use',
    );
    expectProblem(
      await admin.patch(`/accounting/accounts/${conta.id}`, { version: 9, name: 'Fardas' }),
      409,
      'resource.version_conflict',
    );
    const renomeada = await admin.patch(`/accounting/accounts/${conta.id}`, { version: 1, name: 'Fardas' });
    expect(AccountingAccountSchema.parse(renomeada.body)).toMatchObject({ name: 'Fardas', version: 2 });

    const centro = await admin.post('/accounting/cost-centers', { name: 'Marketing' });
    expectStatus(centro, 201);
    const { id: centroId } = AccountingCostCenterSchema.parse(centro.body);
    expectProblem(await admin.post('/accounting/cost-centers', { name: 'marketing' }), 409, 'accounting.name_taken');
    const nomeUnidade = (await contexto()).costCenters.find((c) => c.id === unidade)!.name;
    expectProblem(await admin.post('/accounting/cost-centers', { name: nomeUnidade }), 409, 'accounting.name_taken');
    expectProblem(
      await admin.patch(`/accounting/cost-centers/${unidade}`, { version: 1, name: 'Outro nome' }),
      409,
      'accounting.cost_center_in_use',
    );

    // A categoria sem conta cai em "a classificar"; o vínculo com centro de custo muda o mês aberto inteiro.
    await aPagar('Fardas da equipe', '80.00');
    const mes = hoje().slice(0, 7);
    const antes = await ler(AccountingMappingsSchema, 'mappings');
    expect(antes.categories.find((c) => c.id === com.categoriaId)).toMatchObject({
      account: null,
      unclassified: true,
      costCenter: null,
    });
    const vincular = (item: object) => admin.put('/accounting/mappings', { items: [item] });
    expectProblem(
      await vincular({ target: 'category', id: com.categoriaId, accountId: caixa.id }),
      400,
      'validation_failed',
    );
    expectProblem(
      await vincular({ target: 'finance_account', id: com.contaBancoId, accountId: energia.id }),
      400,
      'validation_failed',
    );
    expectStatus(
      await vincular({
        target: 'category',
        id: com.categoriaId,
        accountId: conta.id,
        costCenterId: centroId,
      }),
      200,
    );
    const naDre = linha(await dre(mes, `&costCenterId=${centroId}`), 'expense').accounts.find(
      (a) => a.id === conta.id,
    )!;
    expect(cents(naDre.total)).toBeLessThanOrEqual(-8_000n);
    expect(cents((await dre(mes)).nondeductible.total)).toBeGreaterThanOrEqual(8_000n);
    expectProblem(
      await admin.patch(`/accounting/accounts/${conta.id}`, { version: 2, status: 'inactive' }),
      409,
      'accounting.account_in_use',
    );
    expectProblem(
      await admin.patch(`/accounting/cost-centers/${centroId}`, { version: 1, status: 'inactive' }),
      409,
      'accounting.cost_center_in_use',
    );
    const volta = await vincular({ target: 'category', id: com.categoriaId, accountId: null });
    expect(AccountingMappingsSchema.parse(volta.body).categories.find((c) => c.id === com.categoriaId)).toMatchObject({
      account: null,
      unclassified: true,
    });
    expectStatus(await admin.patch(`/accounting/accounts/${conta.id}`, { version: 2, status: 'inactive' }), 200);

    // O início muda até o primeiro fechamento; o que veio antes dele vira saldo de implantação.
    const seguinte = nextMonth(mes);
    const res = await admin.put('/accounting/settings', { startMonth: seguinte });
    expectStatus(res, 200);
    expect(AccountingContextSchema.parse(res.body)).toMatchObject({ startMonth: seguinte, firstOpenMonth: seguinte });
    expect(linha(await dre(seguinte), 'result').total).toBe('0.00');
    expect((await diario(seguinte)).map((l) => l.kind)).toEqual(['opening']);
    expectProblem(await admin.put('/accounting/settings', { startMonth: '2025-12' }), 400, 'validation_failed');
  });

  it('fechamento: as pendências, a dispensa, fechar, lançar depois, conferir a perda e reabrir', async () => {
    await retirarPedido();
    await aplicar();
    const semNota = await aPagar('Dedetização', '70.00');
    const comNota = await aPagar('Contabilidade', '90.00', { documentNumber: 'NF-12' });
    const perda = await perder();
    const descarte = await descartar([perda]);
    const mes = hoje().slice(0, 7);

    const aberto = await fechamento();
    expect(aberto).toMatchObject({ month: mes, state: 'running', closings: [] });
    const ids = (key: AccountingClosingIssueKey, f = aberto) => pendencia(f, key)?.items.map((i) => i.id) ?? [];
    expect(ids('missing_documents')).toContain(semNota);
    expect(ids('missing_documents')).not.toContain(comNota);
    expect(ids('unclassified')).toContain(com.categoriaId);
    expect(ids('open_cash_sessions')).toEqual([com.sessaoId]);
    expect(ids('sales_without_note')).toEqual([com.vendaId]);
    expect(ids('losses_without_report')).toEqual([descarte]);
    expect(ids('cash_mismatch')).toEqual([]);
    expect(pendencia(aberto, 'cash_in_transit')).toMatchObject({ amount: '10.00' });
    // A compra entrou no estoque e a conta dela ainda espera a conferência.
    expect(pendencia(aberto, 'titles_to_review')).toMatchObject({ count: 1, amount: '20.00' });
    expect(pendencia(aberto, 'purchases_to_match')?.items).toMatchObject([
      { target: 'receipt', id: sup.recebimentoId, amount: '-20.00' },
    ]);

    // A dispensa exige motivo, vale uma vez e se desfaz.
    const dispensada = await agir('document-waivers', { titleId: semNota, reason: 'Autônomo sem nota' });
    expect(ids('missing_documents', dispensada)).not.toContain(semNota);
    const dispensa = dispensada.waivers.find((w) => w.titleId === semNota)!;
    expect(dispensa).toMatchObject({ amount: '70.00', waived: { reason: 'Autônomo sem nota' } });
    for (const titleId of [semNota, comNota]) {
      expectProblem(
        await admin.post('/accounting/document-waivers', { titleId, reason: 'De novo' }, chave()),
        409,
        'accounting.document_present',
      );
    }
    expect(ids('missing_documents', await agir(`document-waivers/${dispensa.id}/revoke`, {}))).toContain(semNota);

    await resolver();
    await fecharCaixa('290.00');
    expect(pendencia(await fechamento(), 'purchases_to_match')).toBeUndefined();
    const fechar = (acknowledged: string[], opcoes = chave(), month = mes) =>
      admin.post('/accounting/closings', { month, acknowledged }, opcoes);
    // ADR-0059: a conta do banco sem o extrato do mês inteiro também avisa.
    const AVISOS = ['sales_without_note', 'losses_without_report', 'cash_in_transit', 'bank_statement_missing'];
    // O mês ainda não terminou.
    expectProblem(await fechar(AVISOS), 409, 'accounting.closing_blocked');

    t.clock.advance(35 * DIA);
    await entrar();
    const pronto = await fechamento();
    expect(pronto).toMatchObject({ month: mes, state: 'ready' });
    expect(pronto.issues.map((i) => i.key)).toEqual(AVISOS);
    const provisoria = await dre(mes);
    const rascunho = await diario(mes);
    expectProblem(await fechar(AVISOS, chave(), nextMonth(mes)), 409, 'accounting.closing_blocked');
    expectProblem(await fechar(['cash_in_transit']), 409, 'accounting.closing_changed');
    const mesma = chave();
    const fechado = await fechar(AVISOS, mesma);
    expectStatus(fechado, 200);
    const seguinte = nextMonth(mes);
    expect(AccountingClosingOverviewSchema.parse(fechado.body)).toMatchObject({
      month: seguinte,
      closings: [{ month: mes, reopened: null, canReopen: true, entries: expect.any(Number) as number }],
    });
    // A repetição da mesma requisição não fecha outro mês.
    expectStatus(await fechar(AVISOS, mesma), 200);
    expect((await fechamento()).closings).toHaveLength(1);

    // O mês fechado é o mesmo que o provisório mostrava, agora numerado sem buraco.
    const definitiva = await dre(mes);
    expect(definitiva).toEqual({ ...provisoria, provisional: false });
    const gravado = await diario(mes);
    const semNumero = (l: AccountingEntry) => ({ ...l, number: null });
    expect(gravado.map(semNumero)).toEqual(rascunho);
    expect(gravado.map((l) => l.number!).sort((a, b) => a - b)).toEqual(gravado.map((_, i) => i + 1));
    expect((await contexto()).startLocked).toBe(true);
    expectProblem(await admin.put('/accounting/settings', { startMonth: seguinte }), 409, 'accounting.month_closed');
    expectProblem(
      await admin.post(
        `/accounting/document-waivers/${(await db((tx) => tx.accountingDocumentWaiver.findFirstOrThrow({ where: { titleId: semNota, revokedAt: null } }))).id}/revoke`,
        {},
        chave(),
      ),
      404,
      'resource.not_found',
    );

    // Trocar o vínculo e a marca da conta não muda o mês fechado.
    const { items: contas } = await ler(AccountingAccountListSchema, 'accounts');
    const energia = contas.find((c) => c.code === CONTA_ENERGIA)!;
    expectStatus(
      await admin.patch(`/accounting/accounts/${energia.id}`, { version: energia.version, deductible: false }),
      200,
    );
    expect(await dre(mes)).toEqual(definitiva);

    // A competência da conta já gravada não muda: o lançamento ficaria num mês e o painel noutro.
    const mudar = async (id: string, competence: string) =>
      admin.patch(`/finance/titles/${id}`, { version: (await titulo(id)).version, competence });
    expectProblem(await mudar(comNota, seguinte), 409, 'accounting.month_closed');

    // Uma despesa do mês fechado, lançada depois, entra no primeiro mês aberto com a data do fato; a competência dela, que
    // ainda não foi gravada, muda.
    const atrasada = await aPagar('Frete do mês fechado', '33.00', { documentNumber: 'CT-1', competence: seguinte });
    expect((await diario(seguinte)).find((l) => l.kind === 'title')!.factOn).toBeNull();
    expectStatus(await mudar(atrasada, mes), 200);
    const tarde = (await diario(seguinte)).find((l) => l.kind === 'title');
    expect(tarde).toMatchObject({ postedOn: `${seguinte}-01`, total: '33.00', number: null });
    expect(tarde!.factOn!.slice(0, 7)).toBe(mes);
    expect(await dre(mes)).toEqual(definitiva);

    // Cancelar a despesa fechada estorna no mês aberto, sem tocar no mês fechado e na conta em que ela foi gravada, mesmo
    // com o vínculo trocado.
    const aluguel = contas.find((c) => c.name.startsWith('Aluguel'))!;
    expectStatus(
      await admin.put('/accounting/mappings', {
        items: [{ target: 'category', id: com.categoriaId, accountId: aluguel.id }],
      }),
      200,
    );
    const financeiro = await outroFinanceiro();
    const cancelar = async (id: string) =>
      expectStatus(
        await financeiro.post(
          `/finance/titles/${id}/cancel`,
          { version: (await titulo(id)).version, reason: 'Nota cancelada' },
          chave(),
        ),
        200,
      );
    await cancelar(comNota);
    const estorno = (await diario(seguinte)).find((l) => l.description === 'Estorno: Contabilidade')!;
    expect(estorno).toMatchObject({ kind: 'title', total: '90.00', postedOn: `${seguinte}-01`, document: 'NF-12' });
    expect(estorno.lines.map((l) => l.account.code)).toContain(CONTA_ENERGIA);
    expect(estorno.lines.map((l) => l.account.code)).not.toContain(aluguel.code);
    // A cancelada antes do fechamento nunca entrou no resultado.
    const desistiu = await aPagar('Serviço que não aconteceu', '15.00', { documentNumber: 'NF-13' });
    expect((await diario(seguinte)).map((l) => l.description)).toContain('Serviço que não aconteceu');
    await cancelar(desistiu);
    expect((await diario(seguinte)).filter((l) => l.description.includes('Serviço que não aconteceu'))).toEqual([]);

    // Só o último fechado se reabre; reaberto, o mês volta a ser calculado, com o que mudou.
    const { closings } = await fechamento();
    const reaberto = await agir(`closings/${closings[0]!.id}/reopen`, { reason: 'Nota esquecida' });
    expect(reaberto).toMatchObject({
      month: mes,
      closings: [{ canReopen: false, reopened: { reason: 'Nota esquecida' } }],
    });
    expectProblem(
      await admin.post(`/accounting/closings/${closings[0]!.id}/reopen`, { reason: 'Outra vez' }, chave()),
      409,
      'accounting.closing_not_last',
    );
    const recalculada = await dre(mes);
    expect(recalculada.provisional).toBe(true);
    const doTitulo = (await diario(mes)).filter((l) => l.kind === 'title').map((l) => l.description);
    expect(doTitulo).toContain('Frete do mês fechado');
    // Reaberto o mês, a competência volta a mudar.
    expectStatus(await mudar(atrasada, seguinte), 200);
    expectStatus(await mudar(atrasada, mes), 200);
    // Duas pessoas fecham ao mesmo tempo: só um fechamento vale.
    const acknowledged = (await fechamento()).issues.map((i) => i.key);
    const juntas = await Promise.all([fechar(acknowledged), fechar(acknowledged)]);
    expect(juntas.map((r) => r.status).sort()).toEqual([200, 409]);
    const numeros = await fechamento();
    expect(numeros.closings.map((c) => [c.month, c.reopened !== null, c.canReopen])).toEqual([
      [mes, false, true],
      [mes, true, false],
    ]);
    expect((await diario(mes)).map((l) => l.number!).sort((a, b) => a - b)[0]).toBe(1);
    expect(atrasada).toBeTruthy();

    const auditoria = await db((tx) =>
      tx.auditEvent.findMany({ where: { action: { startsWith: 'accounting.month' } }, orderBy: { occurredAt: 'asc' } }),
    );
    expect(auditoria.map((a) => a.action).sort()).toEqual([
      'accounting.month_closed',
      'accounting.month_closed',
      'accounting.month_reopened',
    ]);
  });

  it('a perda só é dedutível com o laudo, a prova e a conferência; desfazer a conferência estorna', async () => {
    const mes = hoje().slice(0, 7);
    const quebrada = await perder(2);
    const sumida = await perder(1, 'missing');
    const perdas = async (resto = '') => ler(AccountingLossPageSchema, `losses?${doCnpj()}${resto}`);
    const situacao = async (id: string) => (await perdas()).items.find((p) => p.movementId === id)!.situation;

    expect((await perdas()).summary).toEqual({ deductible: '0.00', nondeductible: '3.00' });
    expect(await situacao(quebrada)).toBe('no_disposal');
    expect(await situacao(sumida)).toBe('not_applicable');
    const descarte = await descartar([quebrada]);
    expect(await situacao(quebrada)).toBe('missing_documents');
    expectProblem(await conferirPerda(descarte, LAUDO), 409, 'accounting.loss_documents_missing');
    // O descarte antigo, com cinco arquivos sem tipo, ainda recebe o laudo e a prova.
    const semTipo = (n: number) =>
      admin.send(
        'post',
        `/stock/attachments?ownerType=disposal&ownerId=${descarte}&fileName=antigo${String(n)}.pdf`,
        PDF_SINTETICO,
        { headers: { 'Content-Type': 'application/pdf', ...chave().headers } },
      );
    for (let n = 1; n <= 5; n += 1) expectStatus(await semTipo(n), 201);
    expectProblem(await semTipo(6), 409, 'stock.attachment_limit');
    await anexar(descarte, 'sanitary_report');
    expect(await situacao(quebrada)).toBe('missing_documents');
    await anexar(descarte, 'destruction_proof');
    expect(await situacao(quebrada)).toBe('to_review');
    expect((await perdas('&pending=true')).items.map((p) => p.movementId)).toEqual([quebrada]);

    const decidir = async (corpo: object) => {
      const res = await conferirPerda(descarte, corpo);
      expectStatus(res, 200);
      return AccountingLossReviewSchema.parse(res.body);
    };
    const indedutivel = async () => (await dre(mes)).nondeductible.total;
    // A despesa semeada sem conta definida também conta como indedutível até alguém classificar.
    const comAsPerdas = cents(await indedutivel());
    expect(comAsPerdas).toBeGreaterThanOrEqual(300n);
    expect(await decidir(LAUDO)).toMatchObject({ decision: 'deductible', reportNumber: 'LAUDO-77' });
    expect(await situacao(quebrada)).toBe('deductible');
    expect((await perdas()).summary).toEqual({ deductible: '2.00', nondeductible: '1.00' });
    expect(cents(await indedutivel())).toBe(comAsPerdas - 200n);
    expect((await diario(mes, '&kind=stock_loss_deductible'))[0]).toMatchObject({ total: '2.00' });

    expectProblem(await conferirPerda(descarte, { decision: 'nondeductible' }), 400, 'validation_failed');
    await decidir({ decision: 'nondeductible', note: 'Laudo de outro lote' });
    expect(await situacao(quebrada)).toBe('kept_nondeductible');
    expect(cents(await indedutivel())).toBe(comAsPerdas);
    expect(await diario(mes, '&kind=stock_loss_deductible')).toEqual([]);

    expectProblem(await conferirPerda(com.vendaId, LAUDO), 404, 'resource.not_found');
    const cancelado = await perder(1);
    const outro = await descartar([cancelado]);
    expectStatus(await admin.post(`/stock/disposals/${outro}/cancel`, { reason: 'Errado' }, chave()), 200);
    expectProblem(await conferirPerda(outro, LAUDO), 409, 'stock.disposal_cancelled');

    const paginas = await perdas('&limit=1');
    expect(paginas.nextCursor).not.toBeNull();
    const resto = await perdas(`&limit=10&cursor=${paginas.nextCursor!}`);
    expect([...paginas.items, ...resto.items].map((p) => p.movementId).sort()).toEqual(
      [quebrada, sumida, cancelado].sort(),
    );
  });

  it('a nota de compra lançada antes da entrada no estoque não dobra o custo, e a conferência casa as duas', async () => {
    const mes = hoje().slice(0, 7);
    const numero = 777;
    const chaveNota = nfeKey(sup.fornecedorCnpj, numero);
    const guardada = await admin.post(
      `/fiscal/nfe-documents?unitId=${unidade}`,
      Buffer.from(
        nfeXml({ issuer: sup.fornecedorCnpj, recipient: cnpj, number: numero, issuedOn: hoje(), total: '100.00' }),
        'utf8',
      ),
      { headers: { 'Content-Type': 'application/xml' } },
    );
    expectStatus(guardada, 201);
    const { id: notaId } = guardada.body as { id: string };
    expectStatus(await admin.post(`/fiscal/nfe-documents/${notaId}/payable`, {}, chave()), 201);
    const conta = await db((tx) => tx.financeTitle.findFirstOrThrow({ where: { nfeDocumentId: notaId } }));
    // O Financeiro classifica como despesa comum: sem a entrada no estoque, é o que a nota é.
    expectStatus(
      await admin.patch(`/finance/titles/${conta.id}`, {
        version: conta.version,
        categoryId: com.categoriaId,
        dueOn: hoje(),
      }),
      200,
    );
    expectStatus(await admin.post(`/finance/titles/${conta.id}/review`, { version: conta.version + 1 }, chave()), 200);
    const debito = async () =>
      (await diario(mes, '&kind=title'))
        .find((l) => l.document === chaveNota)!
        .lines.find((l) => l.debit !== null && l.debit !== '0.00')!.account;
    expect((await debito()).code).not.toBe(await porChave('goods_received'));

    expectStatus(
      await admin.post(
        '/stock/receipts',
        {
          unitId: unidade,
          supplierId: sup.fornecedorId,
          invoice: {
            accessKey: chaveNota,
            number: numero,
            series: 1,
            issuedOn: hoje(),
            issuerCnpj: sup.fornecedorCnpj,
            recipientCnpj: cnpj,
            total: '100.00',
          },
          arrivalTemperatureC: 5,
          withoutOrderReason: 'Urgência sintética',
          items: [
            {
              productId: sup.apresentacaoId,
              commercialUnit: 'dose',
              quantity: 10,
              costs: { product: '100.00' },
              lots: [{ lotNumber: 'N777', expiresOn: '2027-12-31', doses: 10 }],
            },
          ],
        },
        chave(),
      ),
      201,
    );
    // Agora o custo vem das doses: a conta só fecha a compra, e a nota não aparece como compra a conciliar.
    expect((await debito()).code).toBe(await porChave('goods_received'));
    expect(
      pendencia(await fechamento(), 'purchases_to_match')?.items.filter((i) => i.label.includes('777')) ?? [],
    ).toEqual([]);
  });

  it('devolução ao fornecedor: o reembolso entra por uma receita, e o crédito na conta, pelo desconto', async () => {
    const mes = hoje().slice(0, 7);
    const devolucoes = await porChave('supplier_returns');
    const { items: contas } = await ler(AccountingAccountListSchema, 'accounts');
    const receita = await admin.post(
      '/finance/categories',
      { direction: 'income', name: 'Reembolso de fornecedor' },
      chave(),
    );
    expectStatus(receita, 201);
    const vincular = (codigo: string) =>
      admin.put('/accounting/mappings', {
        items: [
          {
            target: 'category',
            id: (receita.body as { id: string }).id,
            accountId: contas.find((c) => c.code === codigo)!.id,
          },
        ],
      });
    expectProblem(await vincular(await porChave('suppliers')), 400, 'validation_failed');
    expectStatus(await vincular(devolucoes), 200);

    const conta = await aPagar('Vacina com devolução', '20.00', { documentNumber: 'NF-55' });
    await db((tx) =>
      tx.financeTitle.update({ where: { id: conta }, data: { flags: ['supplier_return'], version: { increment: 1 } } }),
    );
    const financeiro = await outroFinanceiro();
    expectStatus(
      await financeiro.post(`/finance/titles/${conta}/approve`, { version: (await titulo(conta)).version }, chave()),
      200,
    );
    const baixa = await admin.post(
      '/finance/settlement-batches',
      {
        accountId: com.contaBancoId,
        settledOn: hoje(),
        lines: [{ titleId: conta, principal: '20.00', discount: '1.00' }],
      },
      chave(),
    );
    expectStatus(baixa, 201);
    const pagamento = (await diario(mes, '&kind=settlement')).find((l) => l.description.endsWith('com devolução'))!;
    expect(pagamento.lines.find((l) => l.account.code === devolucoes)).toMatchObject({ credit: '1.00' });
  });

  it('exporta o diário em CSV e em Excel, um débito e um crédito por linha, com o registro da auditoria', async () => {
    await retirarPedido();
    await aplicar();
    const mes = hoje().slice(0, 7);
    const baixar = (format: string, escopo = doCnpj()) =>
      admin.get(`/accounting/journal-export?${escopo}&month=${mes}&format=${format}`, {
        headers: chave().headers,
        binary: true,
      });
    const bytes = (res: request.Response): Buffer =>
      Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.text, 'utf8');

    const csv = await baixar('csv');
    expectStatus(csv, 200);
    expect(csv.headers['content-disposition']).toBe(
      `attachment; filename="diario-contabil_${cnpj}_${mes}_provisorio.csv"`,
    );
    expect(csv.headers['cache-control']).toBe('no-store');
    const texto = bytes(csv).toString('utf8');
    expect(texto.startsWith('\uFEFF')).toBe(true);
    const [cabecalho, ...linhas] = texto.slice(1).trimEnd().split('\r\n');
    expect(cabecalho).toBe(ACCOUNTING_EXPORT_COLUMNS.join(';'));
    const receita = linhas.find((l) => l.includes('dose aplicada'))!.split(';');
    expect(receita[0]).toBe(hoje().split('-').reverse().join('/'));
    expect(receita[3]).toBe('150,00');
    expect(receita[6]).not.toBe('');

    const xlsx = await baixar('xlsx', `company=${cnpj.slice(0, 8)}`);
    expectStatus(xlsx, 200);
    const arquivo = bytes(xlsx);
    unzipTest(arquivo);
    const folha = readZip(arquivo)
      .find((e) => e.name === 'xl/worksheets/sheet1.xml')!
      .content.toString('utf8');
    expect(folha).toContain('dose aplicada');
    expect(folha).not.toContain('<f>');

    const eventos = await db((tx) => tx.auditEvent.findMany({ where: { action: 'accounting.journal_exported' } }));
    expect(eventos).toHaveLength(2);
    const changes = eventos.map((e) => e.changes as Record<string, unknown>).find((c) => c.format === 'csv')!;
    expect(changes).toMatchObject({
      month: mes,
      provisional: true,
      consolidated: false,
      rows: linhas.length,
      sha256: createHash('sha256').update(bytes(csv)).digest('hex'),
    });
  });

  it('a venda da Filial e a da Matriz somam na consolidada, sem misturar os CNPJs', async () => {
    const mes = hoje().slice(0, 7);
    await retirarPedido();
    await aplicar();
    const raiz = cnpj.slice(0, 8);
    const empresa = (await contexto()).companies.find((c) => c.root === raiz)!;
    const porCnpj = await Promise.all(
      empresa.legalEntities.map((e) =>
        ler(AccountingStatementSchema, `income-statement?legalEntityId=${e.id}&from=${mes}&to=${mes}`),
      ),
    );
    const todos = await ler(AccountingStatementSchema, `income-statement?company=${raiz}&from=${mes}&to=${mes}`);
    for (const l of todos.lines) {
      expect(
        centsToMoney(porCnpj.reduce((s, d) => s + cents(d.lines.find((x) => x.key === l.key)!.total), 0n)),
        l.key,
      ).toBe(l.total);
    }
    const b = await balancete(mes, `company=${raiz}`);
    expect(b.totals.debit).toBe(b.totals.credit);
    expect(SaleSchema.parse((await admin.get(`/sales/${com.vendaId}`, na())).body).total).toBe('300.00');
  });
});
