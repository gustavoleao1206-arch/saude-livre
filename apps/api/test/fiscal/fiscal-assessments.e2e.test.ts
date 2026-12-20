import {
  AccountingClosingOverviewSchema,
  AccountingEntryPageSchema,
  ApplicationOptionsSchema,
  assessmentBalance,
  AssessmentSplitSchema,
  DashboardManagementSchema,
  DoseEntitlementPageSchema,
  FinanceAlertListSchema,
  FinanceTitleSchema,
  type FiscalAssessment,
  FiscalAssessmentSchema,
  type FiscalCredit,
  FiscalCreditDetailSchema,
  FiscalCreditPageSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { cnpjFrom, createUser, expectNoInternalFields, systemRoleIds } from '../support/admin.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  FakeClock,
  signIn,
  type TestApp,
  TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import { createOwnerClient, dbError } from '../support/db.js';
import { creditTaxes, nfeXml } from '../support/nfe.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const FORNECEDOR = cnpjFrom('998887770001');

/**
 * ADR-0057 (contratos 0.76.0): a apuração mensal de CBS e IBS da empresa, em janeiro e fevereiro de 2027 (sl_test). As
 * alíquotas são fictícias e fáceis de conferir: CBS 10% e IBS 5%, com redução de 60%.
 */
describe('Apuração de CBS e IBS (ADR-0057, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let cnpjId: string;
  let cnpj: string;
  let empresa: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;
  const segredos: { admin?: string; gerente?: string } = {};
  let outro: TestBrowser | undefined;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const db = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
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
  /** Avança o relógio até o meio-dia (Maceió) do dia e entra de novo. */
  const irPara = async (dia: string) => {
    t.clock.advance(new Date(`${dia}T15:00:00Z`).getTime() - t.clock.now().getTime());
    await entrar();
  };
  const lida = (res: Parameters<typeof expectStatus>[0], status = 200): FiscalAssessment => {
    expectStatus(res, status);
    return FiscalAssessmentSchema.parse(res.body);
  };
  const apuracao = async (month?: string, quem = admin) =>
    lida(await quem.get(`/fiscal/assessments?company=${empresa}${month ? `&month=${month}` : ''}`));
  const pedidoDe = (a: FiscalAssessment, resto: object = {}) => ({
    company: a.company.root,
    month: a.month,
    expected: { cbs: assessmentBalance(a.cbs), ibs: assessmentBalance(a.ibs) },
    acknowledged: a.issues.map((i) => i.key),
    ...resto,
  });
  const fechar = async (month: string, resto: object = {}) =>
    admin.post('/fiscal/assessments/closings', pedidoDe(await apuracao(month), resto), chave());
  const reabrir = (id: string, reason = 'Nota de janeiro chegou depois') =>
    admin.post(`/fiscal/assessments/closings/${id}/reopen`, { reason }, chave());
  const ajustar = (month: string, tax: string, amount: string, reason = 'Arredondamento da Receita') =>
    admin.post('/fiscal/assessments/adjustments', { company: empresa, month, tax, amount, reason }, chave());
  const avisos = (a: FiscalAssessment) => a.issues.map((i) => i.key);
  const titulo = async (id: string) => {
    const res = await admin.get(`/finance/titles/${id}`);
    expectStatus(res, 200);
    return FinanceTitleSchema.parse(res.body);
  };
  const pagar = async (id: string, principal: string) => {
    // O banco não aceita baixa depois do dia de hoje de verdade.
    const settledOn = todayIn('America/Maceio', new Date());
    const atual = await titulo(id);
    // Quem fechou não aprova a conta: é de outra pessoa do Financeiro.
    if (!atual.approved) {
      outro ??= (
        await createUser(
          t,
          admin,
          { memberships: [{ roleId: (await systemRoleIds(owner, net.tenantId)).finance, unitId: null }] },
          { login: true },
        )
      ).browser!;
      expectStatus(await outro.post(`/finance/titles/${id}/approve`, { version: atual.version }, chave()), 200);
    }
    const res = await admin.post(
      '/finance/settlement-batches',
      { accountId: com.contaBancoId, settledOn, lines: [{ titleId: id, principal }] },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { lines: { id: string }[] }).lines[0]!.id;
  };
  const estornar = (linha: string) =>
    outro!.post(`/finance/settlements/${linha}/reversal`, { reason: 'Paguei a conta errada' }, chave());

  const ALIQUOTA = {
    validFrom: '2026-01-01',
    validTo: null,
    cbsRate: '10.00',
    ibsStateRate: '3.00',
    ibsMunicipalRate: '2.00',
    legalBasis: 'Alíquota fictícia de teste',
  };
  const cadastrarRegras = async () => {
    expectStatus(
      await admin.put(`/fiscal/settings/${cnpjId}`, {
        version: 0,
        enabled: false,
        municipalRegistration: '123456',
        municipalityCode: '2704302',
        taxRegime: 'lucro_real',
        serviceCode: '040303',
        serviceDescription: 'Serviços de vacinação e imunização humana',
        issRate: '3.00',
        national: {
          environment: 'disabled',
          productionChannelConfirmed: false,
          nbsCode: '123019900',
          dpsSeries: '10001',
          dpsNextNumber: 1,
          approximateTaxes: null,
          ibsCbs: { cst: '200', classCode: '200029', operationIndicator: '030101' },
        },
      }),
      200,
    );
    expectStatus(await admin.post('/fiscal/tax-rates', ALIQUOTA, chave()), 201);
    expectStatus(
      await admin.post(
        '/fiscal/tax-classifications',
        {
          cst: '200',
          classCode: '200029',
          description: 'Serviços de saúde humana, redução de 60%',
          cbsReduction: '60.00',
          ibsStateReduction: '60.00',
          ibsMunicipalReduction: '60.00',
          nbsCodes: ['123019900'],
          validFrom: '2026-01-01',
          legalBasis: 'LC 214/2025, art. 130 (teste)',
        },
        chave(),
      ),
      201,
    );
  };
  /** Um item de compra tributado, de janeiro. */
  const notaDeCompra = async (number: number, cbs: string, ibs: string, issuedOn = '2027-01-05') => {
    const xml = nfeXml({
      number,
      issuer: FORNECEDOR,
      recipient: cnpj,
      issuedOn,
      items: [
        {
          code: 'SER-1',
          description: 'SERINGA 1 ML',
          ncm: '90183119',
          quantity: '2.0000',
          unitPrice: '50.0000000000',
          value: '100.00',
          taxes: creditTaxes(cbs, ibs),
        },
      ],
    });
    expectStatus(
      await admin.post(`/fiscal/nfe-documents?unitId=${unidade}`, Buffer.from(xml, 'utf8'), {
        headers: { 'Content-Type': 'application/xml' },
      }),
      201,
    );
    return credito(number);
  };
  const credito = async (number: number): Promise<FiscalCredit> => {
    const { items } = FiscalCreditPageSchema.parse((await admin.get('/fiscal/credits?limit=50')).body);
    return items.find((c) => c.note.number === String(number))!;
  };
  const decidir = (c: FiscalCredit, rota: 'confirm' | 'reverse', corpo: object) =>
    admin.post(`/fiscal/credits/${c.id}/${rota}`, { version: c.version, ...corpo }, chave());
  const detalhe = (res: Parameters<typeof expectStatus>[0]) => {
    expectStatus(res, 200);
    return FiscalCreditDetailSchema.parse(res.body);
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  const montar = async (inicio: Date) => {
    t = await createTestApp({ clock: new FakeClock(inicio) });
    net = await seedNetwork(owner, t.clock.now());
    delete segredos.admin;
    delete segredos.gerente;
    outro = undefined;
    await entrar();
    unidade = net.manager.unitIds[0]!;
    const unit = await db((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: unidade }, include: { legalEntity: true } }),
    );
    cnpjId = unit.legalEntityId;
    cnpj = unit.legalEntity.cnpj;
    empresa = cnpj.slice(0, 8);
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    // Uma venda de R$ 300,00 (2 doses), paga em dinheiro no dia do começo.
    com = await semearComercial(admin, 'A', unidade, cnpjId, sup.vacinaId, familia);
  };
  beforeEach(() => montar(new Date('2027-01-15T15:00:00Z')));
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('o mês aberto junta os débitos da antecipação e os créditos do mês; sem alíquota, não fecha', async () => {
    const semRegra = await apuracao();
    expect(semRegra).toMatchObject({ month: '2027-01', openMonth: '2027-01', state: 'running' });
    expect(semRegra.cbs.debits).toBe('0.00');
    expect(semRegra.issues).toMatchObject([{ key: 'without_rule', severity: 'blocking', amount: '300.00' }]);
    await irPara('2027-02-03');
    expect((await apuracao('2027-01')).state).toBe('blocked');
    expectProblem(await fechar('2027-01'), 409, 'fiscal.assessment_blocked');

    await cadastrarRegras();
    // Base: 300,00 − ISS 9,00 = 291,00. CBS 4% = 11,64; IBS 1,2% + 0,8% = 3,49 + 2,33 = 5,82.
    const conta = await notaDeCompra(801, '9.00', '1.00');
    const pendente = await apuracao('2027-01');
    expect(pendente).toMatchObject({
      state: 'ready',
      cbs: { carriedIn: '0.00', debits: '11.64', credits: '0.00', payable: '11.64', carriedOut: '0.00' },
      ibs: { debits: '5.82', payable: '5.82' },
    });
    expect(pendente.issues).toMatchObject([
      { key: 'credits_pending', count: 1, amount: '10.00' },
      { key: 'official_missing', count: null },
    ]);
    // Janeiro de 2027: CBS até o último dia útil de março, com estimativa em fevereiro; IBS até 30/04 (Ato Conjunto 15/2026).
    expect([pendente.cbs.dueOn, pendente.cbs.estimateDueOn]).toEqual(['2027-03-31', '2027-02-26']);
    expect([pendente.ibs.dueOn, pendente.ibs.estimateDueOn]).toEqual(['2027-04-30', null]);

    const confirmado = detalhe(await decidir(conta, 'confirm', { cbs: '9.00', ibs: '1.00' }));
    expect(confirmado.entries).toMatchObject([{ kind: 'confirmation', month: '2027-01' }]);
    const comCredito = await apuracao('2027-01');
    expect(comCredito).toMatchObject({
      cbs: { debits: '11.64', credits: '9.00', payable: '2.64' },
      ibs: { debits: '5.82', credits: '1.00', payable: '4.82' },
    });
    const doCnpj = comCredito.entities.find((e) => e.legalEntity.id === cnpjId)!;
    expect(doCnpj).toMatchObject({
      cbs: { debits: '11.64', credits: '9.00' },
      ibs: { debits: '5.82', credits: '1.00' },
    });
    expect(avisos(comCredito)).toEqual(['official_missing']);
    // Fevereiro ainda corre, e janeiro está aberto.
    expect((await apuracao('2027-02')).state).toBe('running');
    const futuro = await admin.get(`/fiscal/assessments?company=${empresa}&month=2027-03`);
    expectProblem(futuro, 400, 'validation_failed');
    expect((await apuracao('2026-12')).state).toBe('test');
  });

  it('fechar grava os valores, cria uma conta por imposto, passa pelo Contábil e prende o mês', async () => {
    await cadastrarRegras();
    const conta = await notaDeCompra(802, '2.00', '1.00');
    detalhe(await decidir(conta, 'confirm', { cbs: '2.00', ibs: '1.00' }));
    expectProblem(await fechar('2027-01'), 409, 'fiscal.assessment_blocked');
    await irPara('2027-02-03');

    // O saldo e os avisos precisam ser os que a pessoa viu.
    expectProblem(
      await fechar('2027-01', { expected: { cbs: '9.65', ibs: '4.82' } }),
      409,
      'fiscal.assessment_changed',
    );
    expectProblem(await fechar('2027-01', { acknowledged: [] }), 409, 'fiscal.assessment_changed');

    const corpo = pedidoDe(await apuracao('2027-01'), { note: 'Conferida com a contabilidade' });
    const mesmaChave = chave();
    const fechada = lida(await admin.post('/fiscal/assessments/closings', corpo, mesmaChave));
    expect(fechada).toMatchObject({
      month: '2027-01',
      openMonth: '2027-02',
      state: 'closed',
      cbs: { debits: '11.64', credits: '2.00', payable: '9.64', dueOn: '2027-03-31' },
      ibs: { debits: '5.82', credits: '1.00', payable: '4.82', dueOn: '2027-04-30' },
      closings: [
        {
          month: '2027-01',
          note: 'Conferida com a contabilidade',
          cbs: { payable: '9.64' },
          warnings: ['official_missing'],
          reopened: null,
          canReopen: true,
        },
      ],
    });
    expect(fechada.titles.map((x) => [x.tax, x.status, x.amount, x.dueOn])).toEqual([
      ['cbs', 'open', '9.64', '2027-02-26'],
      ['ibs', 'open', '4.82', '2027-04-30'],
    ]);
    // A mesma chave devolve o mesmo fechamento; outra chave não fecha de novo.
    expect(lida(await admin.post('/fiscal/assessments/closings', corpo, mesmaChave)).closings).toHaveLength(1);
    expectProblem(await admin.post('/fiscal/assessments/closings', corpo, chave()), 409, 'fiscal.assessment_blocked');

    // A conta só se paga: o valor e o cancelamento são da apuração.
    const cbs = fechada.titles[0]!;
    const conta1 = await titulo(cbs.id);
    expect(conta1).toMatchObject({
      origin: 'tax_assessment',
      direction: 'payable',
      legalEntityId: cnpjId,
      description: 'CBS de 01/2027',
      competence: '2027-01',
      status: 'open',
    });
    expectProblem(
      await admin.patch(`/finance/titles/${cbs.id}`, { version: conta1.version, amount: '1.00' }),
      409,
      'finance.invalid_transition',
    );
    expectProblem(
      await admin.post(`/finance/titles/${cbs.id}/cancel`, { version: conta1.version, reason: 'Não quero' }, chave()),
      409,
      'finance.invalid_transition',
    );
    expect((await titulo(cbs.id)).amount).toBe('9.64');

    // O mês fechado não recebe crédito, estorno nem ajuste; o estorno sem mês cai no aberto.
    const atual = await credito(802);
    const estorno = { cbs: '1.00', ibs: '0.00', reason: 'returned', note: 'Devolvida em parte' };
    expectProblem(
      await decidir(atual, 'reverse', { ...estorno, month: '2027-01' }),
      409,
      'fiscal.assessment_month_closed',
    );
    expectProblem(await ajustar('2027-01', 'cbs', '1.00'), 409, 'fiscal.assessment_month_closed');
    const estornado = detalhe(await decidir(atual, 'reverse', estorno));
    expect(estornado.entries[0]).toMatchObject({ kind: 'reversal', month: '2027-02' });
    expect((await apuracao('2027-01')).cbs.credits).toBe('2.00');
    expect((await apuracao('2027-02')).cbs).toMatchObject({ credits: '-1.00', payable: '1.00' });

    // Contábil: os débitos viram dedução da receita, e o saldo, tributo a recolher. A conta não vira despesa de novo.
    const diario = await admin.get(`/accounting/entries?legalEntityId=${cnpjId}&month=2027-01&limit=100`);
    expectStatus(diario, 200);
    const lancamentos = AccountingEntryPageSchema.parse(diario.body).items;
    const doMes = lancamentos.filter((l) => l.kind === 'tax_assessment');
    expect(doMes).toHaveLength(1);
    expect(doMes[0]).toMatchObject({ postedOn: '2027-01-31', description: 'Apuração de CBS e IBS de 01/2027' });
    const conta2 = new Map(
      (await db((tx) => tx.accountingAccount.findMany({ where: { systemKey: { not: null } } }))).map((a) => [
        a.id,
        a.systemKey,
      ]),
    );
    expect(
      doMes[0]!.lines
        .map((l) => [conta2.get(l.account.id), l.debit, l.credit])
        .sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    ).toEqual([
      ['tax_cbs_ibs', '17.46', null],
      ['tax_credits_recovered', null, '3.00'],
      ['taxes_payable', null, '14.46'],
    ]);
    expect(lancamentos.filter((l) => l.description.includes('CBS de 01/2027'))).toEqual([]);

    const eventos = await db((tx) =>
      tx.auditEvent.findMany({ where: { entityType: 'fiscal_assessment' }, orderBy: { id: 'asc' } }),
    );
    expect(eventos.map((e) => e.action)).toEqual(['fiscal.assessment_closed']);
  });

  it('reabrir cancela o que não foi pago; o pago desconta da conta nova, e o pago a mais aparece', async () => {
    await cadastrarRegras();
    await irPara('2027-02-03');
    const primeira = lida(await fechar('2027-01'));
    const [cbs, ibs] = primeira.titles;
    const fechamento = primeira.closings[0]!;

    // Paga em parte, trava a reabertura; paga inteira, fica.
    await pagar(cbs!.id, '5.00');
    expectProblem(await reabrir(fechamento.id), 409, 'fiscal.assessment_title_partial');
    await pagar(cbs!.id, '6.64');
    const aberta = lida(await reabrir(fechamento.id));
    expect(aberta).toMatchObject({ state: 'ready', openMonth: '2027-01' });
    expect(aberta.closings[0]).toMatchObject({
      canReopen: false,
      reopened: { reason: 'Nota de janeiro chegou depois' },
    });
    expect((await titulo(ibs!.id)).status).toBe('cancelled');
    expect((await titulo(cbs!.id)).status).toBe('settled');
    expectProblem(await reabrir(fechamento.id), 409, 'fiscal.assessment_not_last');

    // Mais R$ 2,00 de CBS: a conta nova é só da diferença; a do IBS volta inteira.
    lida(await ajustar('2027-01', 'cbs', '2.00'));
    const segunda = lida(await fechar('2027-01'));
    expect(segunda.cbs).toMatchObject({ adjustments: '2.00', payable: '13.64' });
    expect(segunda.titles.map((x) => [x.tax, x.status, x.amount])).toEqual([
      ['cbs', 'settled', '11.64'],
      ['cbs', 'open', '2.00'],
      ['ibs', 'open', '5.82'],
    ]);

    // O ajuste vira a favor: já foi pago mais do que o saldo.
    const denovo = segunda.closings.find((c) => c.canReopen)!;
    lida(await reabrir(denovo.id));
    const menos = lida(await ajustar('2027-01', 'cbs', '-5.00'));
    expect(menos.cbs).toMatchObject({ adjustments: '-3.00', payable: '8.64' });
    expect(menos.issues.find((i) => i.key === 'overpaid')).toMatchObject({ amount: '3.00' });

    // Anular um ajuste tira só ele; anular de novo não existe.
    const mais = menos.adjustments.find((a) => a.amount === '2.00')!;
    const anular = () =>
      admin.post(`/fiscal/assessments/adjustments/${mais.id}/revoke`, { reason: 'Lançado em dobro' }, chave());
    expect(lida(await anular()).cbs).toMatchObject({ adjustments: '-5.00', payable: '6.64' });
    expectProblem(await anular(), 404, 'resource.not_found');
    expectProblem(await ajustar('2026-12', 'cbs', '1.00'), 400, 'validation_failed');
    expectProblem(
      await admin.post(
        '/fiscal/assessments/adjustments',
        { company: '00000000', month: '2027-01', tax: 'cbs', amount: '1.00', reason: 'Outra empresa' },
        chave(),
      ),
      404,
      'resource.not_found',
    );
  });

  it('(revisão) a conta paga de um fechamento reaberto, se for estornada, não sobra ao lado da nova', async () => {
    await cadastrarRegras();
    await irPara('2027-02-03');
    const primeira = lida(await fechar('2027-01'));
    const [cbs] = primeira.titles;
    const linha = await pagar(cbs!.id, '11.64');
    lida(await reabrir(primeira.closings[0]!.id));
    // Com a baixa estornada, a conta antiga volta a ficar em aberto num fechamento que não vale mais.
    expectStatus(await estornar(linha), 200);
    expect((await titulo(cbs!.id)).status).toBe('approved');

    const segunda = lida(await fechar('2027-01'));
    expect((await titulo(cbs!.id)).status).toBe('cancelled');
    expect(segunda.titles.map((x) => [x.tax, x.status, x.amount])).toEqual([
      ['cbs', 'open', '11.64'],
      ['ibs', 'open', '5.82'],
    ]);

    // Paga em parte e já fora do fechamento que valia: o novo espera a baixa terminar ou ser estornada.
    const nova = segunda.titles[0]!;
    const inteira = await pagar(nova.id, '11.64');
    lida(await reabrir(segunda.closings.find((c) => c.canReopen)!.id));
    expectStatus(await estornar(inteira), 200);
    const parte = await pagar(nova.id, '5.00');
    expectProblem(await fechar('2027-01'), 409, 'fiscal.assessment_title_partial');
    expectStatus(await estornar(parte), 200);
    const terceira = lida(await fechar('2027-01'));
    expect(terceira.titles.map((x) => [x.tax, x.status, x.amount])).toEqual([
      ['cbs', 'open', '11.64'],
      ['ibs', 'open', '5.82'],
    ]);
  });

  it('(revisão) fechada depois da data da estimativa, a conta vence no prazo do saldo; a guia entra depois de paga', async () => {
    await cadastrarRegras();
    await irPara('2027-03-10');
    const fechada = lida(await fechar('2027-01'));
    expect(fechada.titles.map((x) => [x.tax, x.dueOn])).toEqual([
      ['cbs', '2027-03-31'],
      ['ibs', '2027-04-30'],
    ]);
    // Enquanto ninguém aprova, o Financeiro vê o aviso, como nas outras contas.
    const avisosDe = async () =>
      FinanceAlertListSchema.parse((await admin.get('/finance/alerts')).body)
        .items.filter((a) => a.kind === 'payable_to_approve')
        .map((a) => a.refId);
    const cbs = fechada.titles[0]!;
    expect(await avisosDe()).toContain(cbs.id);
    await pagar(cbs.id, '11.64');
    expect(await avisosDe()).not.toContain(cbs.id);

    const guia = async (documentNumber: string | null) =>
      admin.patch(`/finance/titles/${cbs.id}`, { version: (await titulo(cbs.id)).version, documentNumber });
    expectStatus(await guia('07.01.27001.0000001-2'), 200);
    expect((await titulo(cbs.id)).documentNumber).toBe('07.01.27001.0000001-2');
    expectProblem(await guia('outro'), 409, 'finance.invalid_transition');
    expect(
      await dbError(
        db((tx) => tx.$executeRaw`UPDATE finance_titles SET document_number = 'outro' WHERE id = ${cbs.id}::uuid`),
      ),
    ).toContain('finance_title_locked');
  });

  it('(revisão) a conta de CBS e IBS não se lança à mão, e o painel soma a da apuração sem a guia dos retidos', async () => {
    await cadastrarRegras();
    await irPara('2027-02-03');
    const categoria = async (systemKey: string) =>
      (await db((tx) => tx.financeCategory.findFirstOrThrow({ where: { systemKey } }))).id;
    const lancar = async (systemKey: string, amount: string) =>
      admin.post(
        '/finance/titles',
        {
          direction: 'payable',
          unitId: unidade,
          counterparty: { kind: 'other', name: 'Receita Federal' },
          categoryId: await categoria(systemKey),
          description: 'Guia do mês',
          documentNumber: 'DARF 1',
          dueOn: '2027-02-20',
          competence: '2027-01',
          amount,
        },
        chave(),
      );
    const recusada = expectProblem(await lancar('consumption_taxes', '11.64'), 400, 'validation_failed');
    expect(recusada.errors?.map((e) => e.path)).toEqual(['categoryId']);

    const despesas = async () => {
      const res = await admin.get('/dashboard/management?from=2027-01-01&to=2027-01-31');
      expectStatus(res, 200);
      return Number(
        DashboardManagementSchema.parse(res.body).indicators.find((i) => i.key === 'expenses')!.current ?? '0',
      );
    };
    const antes = await despesas();
    expectStatus(await lancar('withheld_taxes', '40.00'), 201);
    expect(await despesas()).toBe(antes);
    lida(await fechar('2027-01'));
    expect((await despesas()) - antes).toBeCloseTo(17.46, 2);
  });

  it('o saldo a recuperar passa para o mês seguinte, e só o último fechamento se reabre', async () => {
    await cadastrarRegras();
    const conta = await notaDeCompra(803, '30.00', '1.00');
    detalhe(await decidir(conta, 'confirm', { cbs: '30.00', ibs: '1.00' }));
    await irPara('2027-02-03');
    expect((await apuracao('2027-02')).cbs).toMatchObject({ carriedIn: '18.36', payable: '0.00', carriedOut: '18.36' });
    const janeiro = lida(await fechar('2027-01'));
    expect(janeiro.cbs).toMatchObject({ payable: '0.00', carriedOut: '18.36' });
    expect(janeiro.titles.map((x) => x.tax)).toEqual(['ibs']);

    lida(await ajustar('2027-02', 'cbs', '20.00'));
    await irPara('2027-03-02');
    const fevereiro = lida(await fechar('2027-02'));
    expect(fevereiro.cbs).toMatchObject({ carriedIn: '18.36', adjustments: '20.00', payable: '1.64' });
    expect(fevereiro.titles.map((x) => [x.tax, x.amount])).toEqual([['cbs', '1.64']]);
    const doJaneiro = fevereiro.closings.find((c) => c.month === '2027-01')!;
    expect(doJaneiro.canReopen).toBe(false);
    expectProblem(await reabrir(doJaneiro.id), 409, 'fiscal.assessment_not_last');
    // Março vem depois de fevereiro, que está fechado: o mês corrente é o aberto.
    expect(await apuracao()).toMatchObject({ month: '2027-03', state: 'running', cbs: { carriedIn: '0.00' } });
  });

  it('o crédito entra no mês escolhido, do mês da nota em diante, e a correção volta ao mês dele', async () => {
    await cadastrarRegras();
    const [um, dois] = [await notaDeCompra(804, '5.00', '1.00'), await notaDeCompra(805, '3.00', '1.00')];
    await irPara('2027-02-03');
    const valores = { cbs: '5.00', ibs: '1.00' };
    for (const month of ['2026-12', '2027-03']) {
      const recusado = await decidir(um, 'confirm', { ...valores, month });
      expectProblem(recusado, 400, 'validation_failed');
      expect((recusado.body as { errors: { path: string }[] }).errors.map((e) => e.path)).toEqual(['month']);
    }
    const confirmado = detalhe(await decidir(um, 'confirm', { ...valores, month: '2027-02' }));
    expect(confirmado.openMonth).toBe('2027-01');
    expect(confirmado.entries[0]).toMatchObject({ kind: 'confirmation', month: '2027-02' });
    expect((await apuracao('2027-01')).cbs.credits).toBe('0.00');
    expect((await apuracao('2027-02')).cbs.credits).toBe('5.00');
    const engano = { ...valores, reason: 'correction', note: 'Mês errado' };
    const desfeito = detalhe(await decidir(confirmado, 'reverse', engano));
    expect(desfeito.entries[0]).toMatchObject({ kind: 'reversal', month: '2027-02' });
    expect((await apuracao('2027-02')).cbs.credits).toBe('0.00');

    const lote = (month?: string) =>
      admin.post(
        '/fiscal/credits/confirm',
        { credits: [{ id: dois.id, version: dois.version }], ...(month ? { month } : {}) },
        chave(),
      );
    expectProblem(await lote('2026-12'), 400, 'validation_failed');
    expectStatus(await lote(), 200);
    expect((await apuracao('2027-01')).cbs.credits).toBe('3.00');
  });

  it('a comparação com a Receita, e o mês fechado que mudou depois', async () => {
    await cadastrarRegras();
    await irPara('2027-02-03');
    const informar = async (debits: string, balance: string) =>
      lida(
        await admin.put('/fiscal/assessments/official', {
          company: empresa,
          month: '2027-01',
          cbs: { debits, credits: '0.00', balance },
          ibs: { debits: '5.82', credits: '0.00', balance: '5.82' },
        }),
      );
    expect((await informar('12.00', '12.00')).issues).toMatchObject([{ key: 'official_mismatch', amount: '0.36' }]);
    const igual = await informar('11.64', '11.64');
    expect(igual.issues).toEqual([]);
    expect(igual.official).toMatchObject({ cbs: { debits: '11.64', balance: '11.64' } });
    const fechada = lida(await fechar('2027-01'));
    expect(fechada.issues).toEqual([]);

    // A alíquota de janeiro muda depois do fechamento: os valores gravados ficam, e a tela avisa.
    await db((tx) => tx.$executeRaw`ALTER TABLE fiscal_tax_rates DISABLE TRIGGER USER`);
    await db((tx) => tx.fiscalTaxRate.updateMany({ data: { cbsRate: '20.00' } }));
    await db((tx) => tx.$executeRaw`ALTER TABLE fiscal_tax_rates ENABLE TRIGGER USER`);
    const mudou = await apuracao('2027-01');
    expect(mudou.cbs.payable).toBe('11.64');
    expect(mudou.issues).toMatchObject([{ key: 'closed_changed', month: '2027-01', amount: '11.64' }]);
    expect(avisos(await apuracao('2027-02'))).toContain('closed_changed');
    expectProblem(
      await admin.put('/fiscal/assessments/official', {
        company: '00000000',
        month: '2027-01',
        cbs: { debits: '0.00', credits: '0.00', balance: '0.00' },
        ibs: { debits: '0.00', credits: '0.00', balance: '0.00' },
      }),
      404,
      'resource.not_found',
    );
  });

  it('a Matriz e a filial apuram juntas, cada CNPJ com a sua parte', async () => {
    const filial = await db((tx) =>
      tx.legalEntity.create({
        data: { tenantId: net.tenantId, cnpj: cnpjFrom(`${empresa}0099`), corporateName: 'Filial Fictícia' },
      }),
    );
    await cadastrarRegras();
    const a = await apuracao();
    expect(a.entities.map((e) => e.legalEntity.id)).toContain(filial.id);
    expect(a.entities.find((e) => e.legalEntity.id === filial.id)).toMatchObject({ cbs: { debits: '0.00' } });
    const total = a.entities.reduce((s, e) => s + Math.round(Number(e.cbs.debits) * 100), 0);
    expect(total).toBe(Math.round(Number(a.cbs.debits) * 100));
    // Cada empresa (raiz de CNPJ) aparece uma vez.
    expect(new Set(a.companies.map((c) => c.root)).size).toBe(a.companies.length);
    expect(a.companies.filter((c) => c.root === empresa)).toHaveLength(1);
  });

  it('separar a vacina da aplicação é só comparação, sobre as doses do mês', async () => {
    // A hora da aplicação é a do servidor: este caso usa a data de hoje.
    await t.close();
    await montar(new Date());
    const mes = todayIn('America/Maceio', t.clock.now()).slice(0, 7);
    await cadastrarRegras();
    expectStatus(await admin.post(`/sale-requests/${com.pedidoId}/withdraw`, {}, na()), 200);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const separar = async (applicationFee: string) => {
      const res = await admin.get(
        `/fiscal/assessments/split?company=${empresa}&month=${mes}&applicationFee=${applicationFee}`,
      );
      expectStatus(res, 200);
      return AssessmentSplitSchema.parse(res.body);
    };
    expect(await separar('30.00')).toMatchObject({ doses: 0, together: { base: '0.00' }, separate: { base: '0.00' } });
    const [dose] = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${com.vendaId}`, na())).body,
    ).items;
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${dose!.id}`)).body,
    );
    expectStatus(
      await gerente.post(
        '/applications',
        {
          unitId: unidade,
          entitlementId: dose!.id,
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
    // Junto: 150,00 − ISS 4,50 = 145,50 → CBS 5,82 e IBS 1,75 + 1,16 = 2,91. Só a aplicação: 30,00 − 0,90 = 29,10 → 1,16 e 0,58.
    expect(await separar('30.00')).toEqual({
      month: mes,
      applicationFee: '30.00',
      doses: 1,
      together: { base: '150.00', cbs: '5.82', ibs: '2.91' },
      separate: { base: '30.00', cbs: '1.16', ibs: '0.58' },
      withoutRule: '0.00',
    });
    // Aplicação mais cara que o preço: fica no preço.
    expect((await separar('500.00')).separate).toEqual({ base: '150.00', cbs: '5.82', ibs: '2.91' });
    expectProblem(
      await admin.get(`/fiscal/assessments/split?company=${empresa}&month=${mes}&applicationFee=0.00`),
      400,
      'validation_failed',
    );
  });

  it('só o acesso de rede entra: a gerente não vê, o auditor lê e o Financeiro fecha', async () => {
    await cadastrarRegras();
    await irPara('2027-02-03');
    const papeis = await systemRoleIds(owner, net.tenantId);
    const com2 = async (roleId: string) =>
      (await createUser(t, admin, { memberships: [{ roleId, unitId: null }] }, { login: true })).browser!;
    const auditor = await com2(papeis.auditor);
    const financeiro = await com2(papeis.finance);

    for (const rota of ['assessments', `assessments/split?company=${empresa}&month=2027-01&applicationFee=10.00`]) {
      expectProblem(await gerente.get(`/fiscal/${rota}`), 403, 'access.forbidden');
    }
    const vista = await apuracao('2027-01', auditor);
    expect(vista.cbs.payable).toBe('11.64');
    const corpo = pedidoDe(vista);
    const ajuste = { company: empresa, month: '2027-01', tax: 'cbs', amount: '1.00', reason: 'Tentativa' };
    for (const quem of [auditor, gerente]) {
      expectProblem(await quem.post('/fiscal/assessments/closings', corpo, chave()), 403, 'access.forbidden');
      expectProblem(await quem.post('/fiscal/assessments/adjustments', ajuste, chave()), 403, 'access.forbidden');
    }
    expect(lida(await financeiro.post('/fiscal/assessments/closings', corpo, chave())).state).toBe('closed');

    // A aplicação não grava a apuração fora da função, nem apaga.
    expect(
      await dbError(db((tx) => tx.$executeRaw`UPDATE fiscal_assessment_lines SET payable = 0 WHERE tax = 'cbs'`)),
    ).toContain('fiscal_assessment');
  });

  it('o fechamento do Contábil avisa que a apuração do mês está aberta', async () => {
    await cadastrarRegras();
    expectStatus(await admin.put('/accounting/settings', { startMonth: '2027-01' }), 200);
    await irPara('2027-02-03');
    const ver = async () => {
      const res = await admin.get('/accounting/closings');
      expectStatus(res, 200);
      return AccountingClosingOverviewSchema.parse(res.body).issues.find((i) => i.key === 'tax_assessment_open');
    };
    expect((await ver())?.items.map((i) => i.id)).toContain(empresa);
    for (const { root } of (await apuracao('2027-01')).companies) {
      const a = lida(await admin.get(`/fiscal/assessments?company=${root}&month=2027-01`));
      lida(await admin.post('/fiscal/assessments/closings', pedidoDe(a), chave()));
    }
    expect(await ver()).toBeUndefined();
  });
});
