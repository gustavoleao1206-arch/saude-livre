import { randomBytes, randomUUID } from 'node:crypto';
import {
  AccountingClosingOverviewSchema,
  BANK_STATEMENT_FILE_TYPE,
  BankLineOptionsSchema,
  BankPendingMovementPageSchema,
  type BankReconciliation,
  BankReconciliationAccountListSchema,
  BankReconciliationListSchema,
  BankReconciliationSchema,
  BankStatementImportPageSchema,
  type BankStatementLine,
  BankStatementLinePageSchema,
  BankStatementUploadedSchema,
  BankSuggestionListSchema,
  CardReceivablesReportSchema,
  FinanceTitleListSchema,
  FinanceTitleSchema,
  FinanceTransferSchema,
  MissingDocumentPageSchema,
  SaleSchema,
  SettlementBatchSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import {
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient, dbError } from '../support/db.js';
import { chave } from '../support/patients.js';

interface Lancamento {
  on: string;
  amount: string;
  memo: string;
  fitId?: string;
}

/** Etapa 7 do Lucro Real (contratos 0.78.0, ADR-0059): o extrato em OFX, o par de cada lançamento, conciliar e desfazer. */
describe('Conciliação bancária e de cartões (ADR-0059, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let finance: TestBrowser;
  let manager: TestBrowser;
  let reception: TestBrowser;
  let legalEntityId: string;
  let bankId: string;
  let secondBankId: string;
  let safeId: string;
  let registerId: string;
  let acquirerId: string;
  let incomeId: string;
  let expenseId: string;
  let vaccineId: string;
  let payerId: string;
  let childId: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const opts = () => ({ headers: { ...chave().headers, 'X-Unit-Id': MCZ() } });
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const today = () => todayIn('America/Maceio', t.clock.now());
  const day = (by: number) => new Date(Date.parse(`${today()}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
  const create = async (path: string, body: object, b: TestBrowser = admin) => {
    const res = await b.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const balance = async (accountId: string) =>
    (await inT((tx) => tx.financeBalance.findFirst({ where: { accountId } })))?.balance.toFixed(2) ?? '0.00';
  const divergences = () =>
    inT((tx) => tx.$queryRaw<{ check_name: string }[]>`SELECT * FROM finance_ledger_divergences()`);
  const person = (name: string) =>
    inT(async (tx) => {
      const id = randomUUID();
      await tx.patient.create({
        data: {
          tenantId: net.tenantId,
          id,
          fullName: name,
          nameKey: name.toLowerCase(),
          searchName: name.toLowerCase(),
          registeredUnitId: MCZ(),
          cpfIndex: randomBytes(32),
          cpfCiphertext: randomBytes(48),
          phone1: '+5582987654321',
        },
      });
      return id;
    });

  const ofx = (
    lines: Lancamento[],
    extra: { from?: string; to?: string; balance?: string; on?: string; account?: string; bank?: string } = {},
  ) => {
    const plain = (d: string) => d.replaceAll('-', '');
    const from = extra.from ?? day(-30);
    const to = extra.to ?? today();
    return Buffer.from(
      [
        'OFXHEADER:100',
        'DATA:OFXSGML',
        'VERSION:102',
        '',
        '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL',
        `<BANKACCTFROM><BANKID>${extra.bank ?? '0001'}<BRANCHID>1234-5<ACCTID>${extra.account ?? '12345-6'}<ACCTTYPE>CHECKING</BANKACCTFROM>`,
        `<BANKTRANLIST><DTSTART>${plain(from)}<DTEND>${plain(to)}`,
        ...lines.map(
          (l, i) =>
            `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${plain(l.on)}120000[-3:BRT]<TRNAMT>${l.amount}<FITID>${l.fitId ?? String(i + 1)}<MEMO>${l.memo}</STMTTRN>`,
        ),
        '</BANKTRANLIST>',
        ...(extra.balance ? [`<LEDGERBAL><BALAMT>${extra.balance}<DTASOF>${plain(extra.on ?? to)}</LEDGERBAL>`] : []),
        '</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
      ].join('\r\n'),
      'utf8',
    );
  };
  const upload = (file: Buffer, accountId = bankId, b: TestBrowser = admin) =>
    b.post(`/finance/bank-reconciliation/statements?accountId=${accountId}`, file, {
      headers: { 'Content-Type': BANK_STATEMENT_FILE_TYPE },
    });
  const imported = async (...args: Parameters<typeof upload>) => {
    const res = await upload(...args);
    expectStatus(res, 201);
    return BankStatementUploadedSchema.parse(res.body);
  };
  const lines = async (query = '', b: TestBrowser = admin, accountId = bankId): Promise<BankStatementLine[]> => {
    const res = await b.get(`/finance/bank-reconciliation/lines?accountId=${accountId}${query}`);
    expectStatus(res, 200);
    return BankStatementLinePageSchema.parse(res.body).items;
  };
  const line = async (memo: string) => {
    const found = (await lines('&limit=100')).find((l) => l.memo === memo);
    expect(found, memo).toBeDefined();
    return found!;
  };
  const reconcile = (items: object[], b: TestBrowser = admin, accountId = bankId, key = chave()) =>
    b.post('/finance/bank-reconciliation/reconciliations', { accountId, items }, key);
  const done = async (...args: Parameters<typeof reconcile>): Promise<BankReconciliation[]> => {
    const res = await reconcile(...args);
    expectStatus(res, 201);
    return BankReconciliationListSchema.parse(res.body).items;
  };
  const account = async (id = bankId, b: TestBrowser = admin) => {
    const res = await b.get('/finance/bank-reconciliation/accounts');
    expectStatus(res, 200);
    return BankReconciliationAccountListSchema.parse(res.body).items.find((a) => a.id === id);
  };
  const movements = async (query = '') =>
    BankPendingMovementPageSchema.parse(
      (await admin.get(`/finance/bank-reconciliation/movements?accountId=${bankId}${query}`)).body,
    ).items;
  const options = async (id: string) => {
    const res = await admin.get(`/finance/bank-reconciliation/lines/${id}/options`);
    expectStatus(res, 200);
    return BankLineOptionsSchema.parse(res.body);
  };
  const suggestions = async () => {
    const res = await admin.get(`/finance/bank-reconciliation/suggestions?accountId=${bankId}`);
    expectStatus(res, 200);
    return BankSuggestionListSchema.parse(res.body);
  };
  const undo = (id: string, b: TestBrowser = admin) =>
    b.post(`/finance/bank-reconciliation/reconciliations/${id}/undo`, { reason: 'Par errado' }, chave());
  const title = async (direction: 'receivable' | 'payable', amount: string, extra: object = {}) => {
    const res = await admin.post(
      '/finance/titles',
      {
        direction,
        unitId: MCZ(),
        counterparty: { kind: 'other', name: 'Parceiro Fictício' },
        categoryId: direction === 'receivable' ? incomeId : expenseId,
        description: direction === 'receivable' ? 'Aluguel da sala' : 'Conta de energia',
        dueOn: day(-3),
        amount,
        ...extra,
      },
      chave(),
    );
    expectStatus(res, 201);
    return FinanceTitleListSchema.parse(res.body).items[0]!;
  };
  const approve = async (id: string) =>
    expectStatus(await finance.post(`/finance/titles/${id}/approve`, { version: 1 }, chave()), 200);
  const readTitle = async (id: string) => FinanceTitleSchema.parse((await admin.get(`/finance/titles/${id}`)).body);
  const settle = async (accountId: string, titleId: string, principal: string, settledOn: string) => {
    const res = await admin.post(
      '/finance/settlement-batches',
      { accountId, settledOn, lines: [{ titleId, principal }] },
      chave(),
    );
    expectStatus(res, 201);
    return SettlementBatchSchema.parse(res.body);
  };
  const paths = (res: { body: unknown }) =>
    ((res.body as { errors?: { path: string }[] }).errors ?? []).map((e) => e.path);
  /** Venda do balcão com uma dose, paga como pedido. */
  const sell = async (payment: object) => {
    const draft = SaleSchema.parse(
      (
        await reception.post(
          '/sales',
          {
            unitId: MCZ(),
            payerPersonId: payerId,
            items: [
              {
                itemKind: 'vaccine',
                itemId: vaccineId,
                beneficiaryPersonId: childId,
                quantity: 1,
                intent: 'scheduled',
              },
            ],
          },
          opts(),
        )
      ).body,
    );
    const sale = SaleSchema.parse(
      (await reception.post(`/sales/${draft.id}/confirm`, { version: draft.version }, opts())).body,
    );
    expectStatus(await reception.post(`/sales/${sale.id}/payments`, { amount: '150.00', ...payment }, opts()), 201);
    return sale;
  };
  const openCash = async () =>
    expectStatus(
      await reception.post('/cash/sessions', { unitId: MCZ(), registerId, countedAmount: '0.00' }, opts()),
      201,
    );
  /** O repasse vence em dia útil: o teste traz o vencimento para hoje, para valer em qualquer dia da semana. */
  const cardDueToday = () =>
    inT(async (tx) => {
      await tx.$executeRaw`ALTER TABLE finance_titles DISABLE TRIGGER USER`;
      await tx.$executeRaw`UPDATE finance_titles SET due_on = ${today()}::date WHERE origin = 'card'`;
      await tx.$executeRaw`ALTER TABLE finance_titles ENABLE TRIGGER USER`;
    });
  /** O dia em que a conta começou no CRM é passado: o saldo inicial do teste volta no tempo. */
  const openingOn = async (accountId: string, amount: string, on: string) => {
    const opening = await create('/finance/openings', { accountId, amount });
    expectStatus(await finance.post(`/finance/openings/${opening.id}/approve`, {}, chave()), 200);
    await inT(async (tx) => {
      await tx.$executeRaw`ALTER TABLE finance_movements DISABLE TRIGGER USER`;
      await tx.$executeRaw`UPDATE finance_movements SET business_date = ${on}::date WHERE opening_id = ${opening.id}::uuid`;
      await tx.$executeRaw`ALTER TABLE finance_movements ENABLE TRIGGER USER`;
    });
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    ({ legalEntityId } = await inT((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: MCZ() }, select: { legalEntityId: true } }),
    ));
    const bank = { kind: 'bank', legalEntityId, bankCode: '001', branch: '1234-5' };
    bankId = (await create('/finance/accounts', { ...bank, name: 'Conta principal', accountNumber: '12345-6' })).id;
    secondBankId = (await create('/finance/accounts', { ...bank, name: 'Conta reserva', accountNumber: '99887-1' })).id;
    safeId = (await create('/finance/accounts', { kind: 'safe', name: 'Cofre', unitId: MCZ() })).id;
    registerId = (await create('/finance/accounts', { kind: 'cash_register', name: 'Caixa 1', unitId: MCZ() })).id;
    incomeId = (await create('/finance/categories', { direction: 'income', name: 'Receitas diversas' })).id;
    expenseId = (await create('/finance/categories', { direction: 'expense', name: 'Tarifas e ajustes' })).id;
    const roles = await systemRoleIds(owner, net.tenantId);
    finance = (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
      .browser!;
    manager = await signInWith(t, net.manager.email, net.manager.password);
    reception = await signInWith(t, net.reception.email, net.reception.password);
  });
  const counter = async () => {
    vaccineId = (await create('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' })).id;
    await create('/sale-prices', { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '150.00' });
    acquirerId = (await create('/finance/acquirers', { name: 'Maquininha Fictícia', settlementAccountId: bankId })).id;
    await create(`/finance/acquirers/${acquirerId}/fee-rules`, {
      mode: 'debit',
      installmentsFrom: 1,
      installmentsTo: 1,
      feePercent: '2.00',
      firstSettlementDays: 0,
      intervalDays: 0,
    });
    const settings = (await admin.get(`/finance/unit-settings/${MCZ()}`)).body as { version: number };
    expectStatus(
      await admin.put(`/finance/unit-settings/${MCZ()}`, {
        receivingAccountId: bankId,
        cashTolerance: '1.00',
        cashExpenseLimit: '100.00',
        version: settings.version,
      }),
      200,
    );
    payerId = await person('Mãe Sintética');
    childId = await person('Criança Sintética');
    await openCash();
  };
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('envio do extrato: lê, mascara o CPF, não duplica o mês reenviado e recusa o arquivo de outra conta', async () => {
    const tarifa = { on: day(-10), amount: '-12.90', memo: 'TARIFA PACOTE' };
    const pix = { on: day(-9), amount: '150.00', memo: 'PIX RECEBIDO MARIA FICTICIA 529.982.247-25' };
    const first = ofx([tarifa, pix, pix], { to: day(-8), balance: '287.10' });
    const stored = await imported(first);
    expect(stored).toMatchObject({
      created: true,
      accountId: bankId,
      lines: 3,
      added: 3,
      beforeOpening: 0,
      periodStart: day(-30),
      periodEnd: day(-8),
      balance: { amount: '287.10', on: day(-8) },
    });
    const all = await lines();
    expect(all.map((l) => [l.postedOn, l.amount, l.status])).toEqual([
      [day(-9), '150.00', 'pending'],
      [day(-9), '150.00', 'pending'],
      [day(-10), '-12.90', 'pending'],
    ]);
    expect(all[0]!.memo).toBe('PIX RECEBIDO MARIA FICTICIA •••.•••.•••-25');
    // O mesmo arquivo: a mesma resposta, sem gravar de novo.
    expect(await imported(first)).toMatchObject({ created: false, id: stored.id, added: 3 });
    // O mês inteiro, com os números recomeçados: só entra o que faltava.
    const full = await imported(
      ofx([{ on: day(-2), amount: '-50.00', memo: 'BOLETO' }, pix, tarifa, pix], { balance: '237.10' }),
    );
    expect(full).toMatchObject({ created: true, lines: 4, added: 1 });
    expect(await lines()).toHaveLength(4);
    expect(await lines('&amount=150.00')).toHaveLength(2);
    expect(await lines(`&from=${day(-3)}&status=pending`)).toHaveLength(1);
    const list = BankStatementImportPageSchema.parse(
      (await admin.get(`/finance/bank-reconciliation/statements?accountId=${bankId}&limit=1`)).body,
    );
    expect(list.items.map((i) => i.id)).toEqual([full.id]);
    const next = BankStatementImportPageSchema.parse(
      (
        await admin.get(
          `/finance/bank-reconciliation/statements?accountId=${bankId}&limit=1&cursor=${encodeURIComponent(list.nextCursor!)}`,
        )
      ).body,
    );
    expect(next.items.map((i) => i.id)).toEqual([stored.id]);

    // Recusas: outro banco, outra conta, arquivo que não é extrato, tipo errado e conta que não é bancária.
    expectProblem(await upload(ofx([tarifa], { bank: '237' })), 422, 'finance.bank_statement_other_account');
    expectProblem(await upload(ofx([tarifa], { account: '55555-5' })), 422, 'finance.bank_statement_other_account');
    expectProblem(await upload(ofx([tarifa]), secondBankId), 422, 'finance.bank_statement_other_account');
    expectProblem(await upload(Buffer.from('a;b;c')), 422, 'finance.bank_statement_invalid');
    expectProblem(
      await admin.post(`/finance/bank-reconciliation/statements?accountId=${bankId}`, {}, chave()),
      422,
      'finance.bank_statement_invalid',
    );
    // Dois extratos no arquivo com um buraco no meio: os dias sem extrato não podem parecer cobertos.
    const parts = [ofx([], { from: day(-90), to: day(-61) }), ofx([], { from: day(-30), to: day(-20) })].map(String);
    const second = /<STMTTRNRS>[^]*<\/STMTTRNRS>/.exec(parts[1]!)![0];
    expectProblem(
      await upload(Buffer.from(parts[0]!.replace('</BANKMSGSRSV1>', () => `${second}</BANKMSGSRSV1>`))),
      422,
      'finance.bank_statement_invalid',
    );
    expectProblem(await upload(ofx([tarifa]), safeId), 404, 'resource.not_found');
    expectProblem(await upload(ofx([tarifa]), randomUUID()), 404, 'resource.not_found');

    // LGPD: nem a auditoria leva o histórico do banco.
    const events = await inT((tx) => tx.auditEvent.findMany({ where: { action: 'finance.bank_statement_imported' } }));
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('FICTICIA');
    expect(events[0]!.changes).toMatchObject({ lines: 3, added: 3 });
  });

  it('o lançamento futuro não entra, e o extrato não cobre dia que não chegou', async () => {
    const stored = await imported(
      ofx(
        [
          { on: day(-1), amount: '10.00', memo: 'CREDITO' },
          { on: day(3), amount: '-99.00', memo: 'DEBITO AGENDADO' },
        ],
        { to: day(5), balance: '10.00', on: day(0) },
      ),
    );
    expect(stored).toMatchObject({ lines: 1, added: 1, periodEnd: today() });
  });

  it('liga o que já está no CRM, um para muitos e muitos para um, sempre ao centavo', async () => {
    const a = await title('receivable', '100.00');
    const b = await title('receivable', '50.00');
    await settle(bankId, a.id, '100.00', day(-3));
    await settle(bankId, b.id, '50.00', day(-3));
    await imported(
      ofx([
        { on: day(-3), amount: '150.00', memo: 'DEPOSITO UNICO' },
        { on: day(-2), amount: '30.00', memo: 'PARTE UM' },
        { on: day(-2), amount: '20.00', memo: 'PARTE DOIS' },
      ]),
    );
    const free = await movements();
    expect(free.map((m) => [m.amount, m.kind, m.description, m.covered])).toEqual([
      ['50.00', 'settlement', 'Aluguel da sala', true],
      ['100.00', 'settlement', 'Aluguel da sala', true],
    ]);
    const whole = await line('DEPOSITO UNICO');
    const opt = await options(whole.id);
    expect(opt.movements.map((m) => m.amount).sort()).toEqual(['100.00', '50.00']);
    // A soma não bate: recusado pelo banco de dados.
    const short = await reconcile([{ lineIds: [whole.id], resolution: { kind: 'match', movementIds: [free[1]!.id] } }]);
    expectProblem(short, 422, 'finance.reconciliation_mismatch');
    expect(paths(short)).toEqual(['items.0']);

    const key = chave();
    const body = [{ lineIds: [whole.id], resolution: { kind: 'match', movementIds: free.map((m) => m.id) } }];
    const [r] = await done(body, admin, bankId, key);
    expect(r).toMatchObject({ kind: 'match', accountId: bankId, undone: null });
    expect(r!.lines.map((l) => l.amount)).toEqual(['150.00']);
    expect(r!.movements).toHaveLength(2);
    // A repetição com a mesma chave devolve a mesma conciliação.
    expect((await done(body, admin, bankId, key)).map((x) => x.id)).toEqual([r!.id]);
    expect(await movements()).toEqual([]);
    expect((await line('DEPOSITO UNICO')).reconciliation).toMatchObject({ id: r!.id, kind: 'match' });
    // De novo, com outra chave: já conciliado.
    expectProblem(await reconcile(body), 409, 'finance.bank_line_reconciled');

    // Desfazer devolve os dois lados; quem só lê não desfaz.
    expectStatus(await undo(r!.id), 200);
    expectProblem(await undo(r!.id), 409, 'finance.reconciliation_undone');
    expect(
      BankReconciliationSchema.parse((await admin.get(`/finance/bank-reconciliation/reconciliations/${r!.id}`)).body),
    ).toMatchObject({ undone: { reason: 'Par errado' } });
    expect(await movements()).toHaveLength(2);

    // Dois créditos do banco para um lançamento do CRM.
    const parts = [await line('PARTE UM'), await line('PARTE DOIS')];
    const fifty = free.find((m) => m.amount === '50.00')!;
    await done([{ lineIds: parts.map((p) => p.id), resolution: { kind: 'match', movementIds: [fifty.id] } }]);
    // O movimento já usado não entra de novo.
    expectProblem(
      await reconcile([{ lineIds: [whole.id], resolution: { kind: 'match', movementIds: free.map((m) => m.id) } }]),
      409,
      'finance.movement_reconciled',
    );
    expect(await divergences()).toEqual([]);
  });

  it('o lançamento conciliado não se estorna; a baixa estornada sai da lista', async () => {
    const a = await title('receivable', '80.00');
    const batch = await settle(bankId, a.id, '80.00', day(-2));
    await imported(ofx([{ on: day(-2), amount: '80.00', memo: 'TED RECEBIDA' }]));
    const [movement] = await movements();
    const ted = await line('TED RECEBIDA');
    const [r] = await done([{ lineIds: [ted.id], resolution: { kind: 'match', movementIds: [movement!.id] } }]);
    const reverse = () =>
      finance.post(`/finance/settlements/${batch.lines[0]!.id}/reversal`, { reason: 'Baixa errada' }, chave());
    expectProblem(await reverse(), 409, 'finance.movement_reconciled');
    expectStatus(await undo(r!.id), 200);
    expectStatus(await reverse(), 200);
    expect(await movements()).toEqual([]);
    // Somou zero: não há o que conciliar com ele.
    expectProblem(
      await reconcile([{ lineIds: [ted.id], resolution: { kind: 'match', movementIds: [movement!.id] } }]),
      404,
      'resource.not_found',
    );
    expect(await divergences()).toEqual([]);
  });

  it('baixa contas, transfere, confirma depósito, lança a tarifa e ignora, com a data e a conta do banco', async () => {
    const rent = await title('receivable', '100.00');
    const bill = await title('payable', '80.00', { documentNumber: 'NF 10' });
    const waiting = await title('payable', '70.00');
    await approve(bill.id);
    // Dinheiro no cofre, e dele um depósito a caminho.
    const cash = await title('receivable', '40.00');
    await settle(safeId, cash.id, '40.00', day(-8));
    const deposit = FinanceTransferSchema.parse(
      (
        await admin.post(
          '/finance/transfers',
          { kind: 'deposit', fromAccountId: safeId, toAccountId: bankId, amount: '40.00', movedOn: day(-6) },
          chave(),
        )
      ).body,
    );
    expect(deposit).toMatchObject({ movedOn: day(-6), receivedOn: null, status: 'in_transit' });
    await imported(
      ofx([
        { on: day(-5), amount: '100.00', memo: 'PIX ALUGUEL' },
        { on: day(-4), amount: '-80.00', memo: 'PAGTO ENERGIA' },
        { on: day(-4), amount: '-70.00', memo: 'PAGTO SEM APROVACAO' },
        { on: day(-5), amount: '40.00', memo: 'DEPOSITO DINHEIRO' },
        { on: day(-3), amount: '-500.00', memo: 'TRANSF RESERVA' },
        { on: day(-2), amount: '-12.90', memo: 'TARIFA PACOTE' },
        { on: day(-2), amount: '-30.00', memo: 'COMPRA CANCELADA' },
        { on: day(-1), amount: '30.00', memo: 'ESTORNO COMPRA' },
        { on: day(-1), amount: '-1000.00', memo: 'APLICACAO AUTOMATICA' },
      ]),
    );
    const id = async (memo: string) => (await line(memo)).id;
    const pay = (titleId: string, principal: string) => ({ kind: 'settlement', titles: [{ titleId, principal }] });

    const bills = await options(await id('PAGTO ENERGIA'));
    // A conta sem aprovação não aparece, e o servidor também recusa.
    expect(bills.titles.map((x) => [x.id, x.open])).toEqual([[bill.id, '-80.00']]);
    const refused = await reconcile([
      { lineIds: [await id('PIX ALUGUEL')], resolution: pay(rent.id, '100.00') },
      { lineIds: [await id('PAGTO SEM APROVACAO')], resolution: pay(waiting.id, '70.00') },
    ]);
    expectProblem(refused, 409, 'finance.title_not_approved');
    expect(paths(refused)).toEqual(['items.1.resolution.titles.0.titleId']);
    // Tudo ou nada: a primeira também não ficou.
    expect((await readTitle(rent.id)).status).toBe('open');
    // Valor diferente do banco: recusado, e nada fica baixado.
    expectProblem(
      await reconcile([{ lineIds: [await id('PIX ALUGUEL')], resolution: pay(rent.id, '99.99') }]),
      422,
      'finance.reconciliation_mismatch',
    );
    expect((await readTitle(rent.id)).status).toBe('open');

    const incoming = await options(await id('DEPOSITO DINHEIRO'));
    expect(incoming.deposits).toEqual([{ id: deposit.id, from: 'Cofre', sentOn: day(-6), amount: '40.00' }]);
    expect(incoming.accounts).toEqual([{ id: secondBankId, name: 'Conta reserva' }]);
    expect((await options(await id('TRANSF RESERVA'))).accounts.map((a) => a.name)).toEqual(['Cofre', 'Conta reserva']);
    expect((await options(await id('COMPRA CANCELADA'))).opposites.map((o) => o.memo)).toEqual(['ESTORNO COMPRA']);

    const made = await done([
      { lineIds: [await id('PIX ALUGUEL')], resolution: pay(rent.id, '100.00') },
      { lineIds: [await id('PAGTO ENERGIA')], resolution: pay(bill.id, '80.00') },
      { lineIds: [await id('DEPOSITO DINHEIRO')], resolution: { kind: 'deposit', transferId: deposit.id } },
      {
        lineIds: [await id('TRANSF RESERVA')],
        resolution: { kind: 'transfer', accountId: secondBankId, note: 'Reserva do mês' },
      },
      {
        lineIds: [await id('TARIFA PACOTE')],
        resolution: {
          kind: 'entry',
          unitId: MCZ(),
          categoryId: expenseId,
          counterparty: { kind: 'other', name: 'Banco Fictício' },
          description: 'Tarifa bancária',
        },
      },
      {
        lineIds: [await id('COMPRA CANCELADA'), await id('ESTORNO COMPRA')],
        resolution: { kind: 'offset' },
      },
      {
        lineIds: [await id('APLICACAO AUTOMATICA')],
        resolution: { kind: 'ignored', reason: 'automatic_investment' },
      },
    ]);
    expect(made.map((r) => r.kind)).toEqual([
      'settlement',
      'settlement',
      'deposit',
      'transfer',
      'entry',
      'offset',
      'ignored',
    ]);
    expect(made[0]!.movements).toMatchObject([{ kind: 'settlement', businessDate: day(-5), amount: '100.00' }]);
    expect(made[3]!.movements).toMatchObject([
      { kind: 'transfer_out', businessDate: day(-3), description: 'Saída por transferência · Conta reserva' },
    ]);
    expect((await readTitle(rent.id)).settlements).toMatchObject([{ settledOn: day(-5) }]);
    // A tarifa nasceu paga, com a conferência posterior por fazer.
    const fee = await readTitle(
      (await inT((tx) => tx.financeTitle.findFirstOrThrow({ where: { description: 'Tarifa bancária' } }))).id,
    );
    expect(fee).toMatchObject({ status: 'settled', amount: '12.90' });
    expect(fee.flags).toEqual(expect.arrayContaining(['paid_upfront']));
    const confirmed = await inT((tx) => tx.financeTransfer.findUniqueOrThrow({ where: { id: deposit.id } }));
    expect(confirmed.status).toBe('done');
    expect(confirmed.receivedOn?.toISOString().slice(0, 10)).toBe(day(-5));
    expect([await balance(bankId), await balance(secondBankId), await balance(safeId)]).toEqual([
      '-452.90',
      '500.00',
      '0.00',
    ]);
    expect((await lines('&status=pending')).map((l) => l.memo)).toEqual(['PAGTO SEM APROVACAO']);
    expect((await lines('&status=ignored')).map((l) => l.reconciliation?.ignoreReason)).toEqual([
      'automatic_investment',
    ]);
    // O outro lado da transferência espera o extrato da conta reserva.
    const other = BankPendingMovementPageSchema.parse(
      (await admin.get(`/finance/bank-reconciliation/movements?accountId=${secondBankId}`)).body,
    ).items;
    expect(other).toMatchObject([{ kind: 'transfer_in', amount: '500.00', businessDate: day(-3), covered: false }]);
    // A transferência conciliada também não se estorna.
    expectProblem(
      await finance.post(
        `/finance/transfers/${made[3]!.movements[0]!.transferId!}/reversal`,
        { reason: 'Transferência errada' },
        chave(),
      ),
      409,
      'finance.movement_reconciled',
    );
    const audited = await inT((tx) => tx.auditEvent.findMany({ where: { action: 'finance.bank_reconciled' } }));
    expect(audited).toHaveLength(7);
    expect(JSON.stringify(audited)).not.toContain('ENERGIA');
    expect(await divergences()).toEqual([]);
  });

  it('sugere só o par sem dúvida: lançamento pronto, PIX do balcão, repasse do cartão e conta aprovada', async () => {
    await counter();
    const pixSale = await sell({ method: 'pix', pixE2eId: 'E1234567820261115000000000000001' });
    await sell({ method: 'debit_card', acquirerId, cardBrand: 'visa', nsu: 'A1B2C3' });
    await cardDueToday();
    const rent = await title('receivable', '100.00');
    await settle(bankId, rent.id, '100.00', day(-3));
    const bill = await title('payable', '80.00');
    await approve(bill.id);
    // Duas contas iguais para um pagamento só: dúvida, sem sugestão.
    for (const n of [1, 2]) await approve((await title('payable', '33.00', { description: `Conta ${n}` })).id);
    await imported(
      ofx([
        { on: day(-2), amount: '100.00', memo: 'TED ALUGUEL' },
        { on: today(), amount: '150.00', memo: 'PIX BALCAO' },
        { on: today(), amount: '147.00', memo: 'REPASSE CARTAO' },
        { on: day(-4), amount: '-80.00', memo: 'BOLETO ENERGIA' },
        { on: day(-3), amount: '-33.00', memo: 'BOLETO DUVIDOSO' },
        { on: day(-3), amount: '-7.77', memo: 'TARIFA' },
      ]),
    );
    const found = await suggestions();
    expect(found.total).toBe(4);
    const of = (memo: string) => found.items.find((i) => i.line.memo === memo);
    expect(of('TED ALUGUEL')).toMatchObject({ kind: 'movement', on: day(-3), label: 'Aluguel da sala' });
    expect(of('PIX BALCAO')).toMatchObject({ kind: 'title' });
    expect(of('REPASSE CARTAO')).toMatchObject({
      kind: 'card',
      on: today(),
      label: 'Repasse Maquininha Fictícia · 1 parcela',
      card: { gross: '150.00', fee: '3.00', net: '147.00' },
    });
    expect(of('PIX BALCAO')!.card).toBeNull();
    expect(of('BOLETO ENERGIA')).toMatchObject({ kind: 'title', resolution: { titles: [{ titleId: bill.id }] } });
    // O que a tela manda de volta é a própria sugestão.
    await done(found.items.map((i) => ({ lineIds: [i.line.id], resolution: i.resolution })));
    expect((await suggestions()).total).toBe(0);
    // A baixa do título do PIX confirma o pagamento na venda.
    const seen = SaleSchema.parse((await reception.get(`/sales/${pixSale.id}`, opts())).body);
    expect(seen.payments[0]!.bankConfirmation).toBe('confirmed');

    const cards = CardReceivablesReportSchema.parse(
      (await admin.get(`/finance/card-receivables?month=${today().slice(0, 7)}`)).body,
    );
    expect(cards.total.due).toMatchObject({
      titles: 1,
      gross: '150.00',
      fee: '3.00',
      net: '147.00',
      settled: '147.00',
      overdue: '0.00',
      upcoming: '0.00',
    });
    expect(cards.days).toMatchObject([{ dueOn: today(), status: 'received', open: '0.00' }]);
    expect(await divergences()).toEqual([]);
  });

  it('repasse com débito e ajuste: a taxa efetiva aparece no acompanhamento dos cartões', async () => {
    await counter();
    await sell({ method: 'debit_card', acquirerId, cardBrand: 'visa', nsu: 'A1B2C3' });
    await cardDueToday();
    const on = today();
    const { card, debit } = await inT(async (tx) => {
      const card = await tx.financeTitle.findFirstOrThrow({ where: { origin: 'card' } });
      const debit = await tx.financeTitle.create({
        data: {
          tenantId: net.tenantId,
          direction: 'payable',
          unitId: MCZ(),
          legalEntityId,
          origin: 'acquirer_debit',
          counterpartyKind: 'acquirer',
          acquirerId,
          counterpartyName: 'Maquininha Fictícia',
          description: 'Chargeback sintético',
          // Como a devolução no cartão grava: sem vencimento, e de antes do repasse em que é descontado.
          issuedOn: new Date(`${day(-2)}T00:00:00Z`),
          amount: '10.00',
          status: 'open',
        },
      });
      return { card, debit };
    });
    await imported(ofx([{ on: today(), amount: '135.50', memo: 'REPASSE' }]));
    const repasse = await line('REPASSE');
    const { cards, cardDebits, truncated } = await options(repasse.id);
    expect(cards).toMatchObject([
      { dueOn: on, open: '147.00', installments: 1, titles: [{ open: '147.00', counterpartyId: acquirerId }] },
    ]);
    expect(cardDebits).toMatchObject([{ id: debit.id, acquirerId, open: '-10.00', dueOn: null, issuedOn: day(-2) }]);
    expect(truncated).toEqual([]);
    const resolution = (adjustment: object | null) => ({
      kind: 'settlement',
      titles: [
        { titleId: card.id, principal: '147.00' },
        { titleId: debit.id, principal: '10.00' },
      ],
      adjustment,
    });
    const bare = await reconcile([
      { lineIds: [repasse.id], resolution: resolution({ amount: '-1.50', categoryId: expenseId }) },
    ]);
    expectProblem(bare, 400, 'validation_failed');
    expect(paths(bare)).toEqual(['items.0.resolution.adjustment.note']);
    const [made] = await done([
      {
        lineIds: [repasse.id],
        resolution: resolution({ amount: '-1.50', categoryId: expenseId, note: 'Tarifa de antecipação' }),
      },
    ]);
    const month = today().slice(0, 7);
    const report = CardReceivablesReportSchema.parse(
      (await admin.get(`/finance/card-receivables?month=${month}`)).body,
    );
    expect(report.total.received).toEqual({
      gross: '150.00',
      fee: '3.00',
      adjustments: '-1.50',
      debits: '10.00',
      amount: '135.50',
      contractedPercent: '2.00',
      effectivePercent: '3.00',
    });
    // O Gerente vê os cartões da unidade, sem o ajuste, que é do repasse inteiro.
    const seen = CardReceivablesReportSchema.parse(
      (await manager.get(`/finance/card-receivables?month=${month}`)).body,
    );
    expect(seen.total.received).toMatchObject({ adjustments: '0.00', amount: '137.00' });

    // Estornada linha a linha, a baixa soma zero no banco e no diário: o ajuste volta com a última.
    expectStatus(await undo(made!.id), 200);
    const batch = SettlementBatchSchema.parse(
      (await admin.get(`/finance/settlement-batches/${made!.movements[0]!.settlementBatchId!}`)).body,
    );
    const left: string[] = [];
    for (const l of batch.lines) {
      const res = await finance.post(`/finance/settlements/${l.id}/reversal`, { reason: 'Baixa errada' }, chave());
      expectStatus(res, 200);
      left.push((await movements()).map((m) => m.amount).join());
    }
    expect(left.at(-1)).toBe('');
    expect(left[0]).not.toBe('');
    expect(await balance(bankId)).toBe('0.00');
    const journal = await inT(
      (tx) => tx.$queryRaw<{ rule: string; total: { toFixed(d: number): string } }[]>`
        SELECT rule, sum(amount) AS total FROM accounting_settlement_facts GROUP BY rule`,
    );
    expect(journal.map((j) => j.rule)).toContain(`category:${expenseId}`);
    expect(journal.map((j) => j.total.toFixed(2)).filter((v) => v !== '0.00')).toEqual([]);
    expect(await divergences()).toEqual([]);
  });

  it('a última linha igual ao ajuste da adquirente se estorna junto com ele', async () => {
    await counter();
    for (const nsu of ['A1B2C3', 'D4E5F6']) {
      await sell({ method: 'debit_card', acquirerId, cardBrand: 'visa', nsu });
    }
    await cardDueToday();
    await imported(ofx([{ on: today(), amount: '147.00', memo: 'REPASSE SEM UMA PARCELA' }]));
    const repasse = await line('REPASSE SEM UMA PARCELA');
    const { cards } = await options(repasse.id);
    const [made] = await done([
      {
        lineIds: [repasse.id],
        resolution: {
          kind: 'settlement',
          titles: cards[0]!.titles.map((x) => ({ titleId: x.id, principal: '147.00' })),
          adjustment: { amount: '-147.00', categoryId: expenseId, note: 'Parcela contestada' },
        },
      },
    ]);
    expectStatus(await undo(made!.id), 200);
    const batch = SettlementBatchSchema.parse(
      (await admin.get(`/finance/settlement-batches/${made!.movements[0]!.settlementBatchId!}`)).body,
    );
    for (const l of batch.lines) {
      expectStatus(
        await finance.post(`/finance/settlements/${l.id}/reversal`, { reason: 'Baixa errada' }, chave()),
        200,
      );
    }
    expect(await movements()).toEqual([]);
    expect(await balance(bankId)).toBe('0.00');
    expect(await divergences()).toEqual([]);
  });

  it('compara os saldos, explica a diferença e trata o que veio antes do saldo inicial', async () => {
    await openingOn(bankId, '1000.00', day(-10));
    const a = await title('receivable', '100.00');
    await settle(bankId, a.id, '100.00', day(-5));
    const b = await title('receivable', '60.00');
    await settle(bankId, b.id, '60.00', day(-1));
    const stored = await imported(
      ofx(
        [
          { on: day(-12), amount: '999.00', memo: 'ANTES DO SALDO' },
          { on: day(-5), amount: '100.00', memo: 'TED' },
          { on: day(-4), amount: '-12.90', memo: 'TARIFA' },
          { on: day(-3), amount: '-200.00', memo: 'APLICACAO' },
        ],
        { from: day(-12), balance: '887.10' },
      ),
    );
    expect(stored.beforeOpening).toBe(1);
    const before = await line('ANTES DO SALDO');
    expect(before).toMatchObject({ status: 'ignored', reconciliation: null });
    const [free] = (await movements()).filter((m) => m.amount === '100.00');
    const ted = await line('TED');
    await done([
      { lineIds: [ted.id], resolution: { kind: 'match', movementIds: [free!.id] } },
      {
        lineIds: [(await line('APLICACAO')).id],
        resolution: { kind: 'ignored', reason: 'other', note: 'Aplicação feita à mão' },
      },
    ]);
    expect(await account()).toMatchObject({
      canWrite: true,
      openedOn: day(-10),
      branch: '1234-5',
      accountNumber: '12345-6',
      pending: { count: 1, inflow: '0.00', outflow: '12.90' },
      missingInBank: { count: 1, total: '60.00' },
      coverage: { from: day(-12), to: today(), gaps: [] },
      balance: {
        on: today(),
        bank: '887.10',
        crm: '1160.00',
        difference: '-272.90',
        pendingLines: '-12.90',
        ignoredLines: '-200.00',
        missingInBank: '-60.00',
        otherDates: '0.00',
        unexplained: '0.00',
      },
    });
    // O dinheiro de antes já está no saldo: não se registra de novo, mas pode ser ligado ou ignorado.
    expectProblem(
      await reconcile([
        {
          lineIds: [before.id],
          resolution: {
            kind: 'entry',
            unitId: MCZ(),
            categoryId: incomeId,
            counterparty: { kind: 'other', name: 'Alguém' },
            description: 'Receita antiga',
          },
        },
      ]),
      409,
      'finance.invalid_transition',
    );
    // Ignorado à mão, continua fora da comparação: o saldo inicial já o tem.
    await done([{ lineIds: [before.id], resolution: { kind: 'ignored', reason: 'duplicate' } }]);
    expect((await account())!.balance).toMatchObject({ ignoredLines: '-200.00', unexplained: '0.00' });
    // A transferência também não aceita data anterior ao saldo inicial, nem no futuro.
    for (const movedOn of [day(-11), day(1)]) {
      const res = await admin.post(
        '/finance/transfers',
        { kind: 'transfer', fromAccountId: bankId, toAccountId: secondBankId, amount: '1.00', movedOn },
        chave(),
      );
      expectProblem(res, 400, 'validation_failed');
      expect(paths(res)).toEqual(['movedOn']);
    }
  });

  it('acessos: a conta da rede só para a rede; a da unidade para quem é da unidade, sem o saldo', async () => {
    const unitBank = (
      await create('/finance/accounts', {
        kind: 'bank',
        name: 'Conta da unidade',
        legalEntityId,
        unitId: MCZ(),
        bankCode: '001',
        branch: '1234-5',
        accountNumber: '77777-7',
      })
    ).id;
    await imported(ofx([{ on: day(-1), amount: '10.00', memo: 'CREDITO' }], { balance: '10.00' }));
    await imported(
      ofx([{ on: day(-1), amount: '10.00', memo: 'CREDITO' }], { account: '77777-7', balance: '10.00' }),
      unitBank,
    );
    expect(await account(bankId, manager)).toBeUndefined();
    expect(await account(unitBank, manager)).toMatchObject({
      canWrite: false,
      balance: null,
      unit: { id: MCZ() },
      pending: { count: 1 },
    });
    expect((await account(unitBank))!.balance).toMatchObject({ bank: '10.00', pendingLines: '10.00' });
    const base = '/finance/bank-reconciliation';
    expectProblem(await manager.get(`${base}/lines?accountId=${bankId}`), 404, 'resource.not_found');
    expectProblem(await manager.get(`${base}/movements?accountId=${bankId}`), 404, 'resource.not_found');
    expectProblem(await manager.get(`${base}/statements?accountId=${bankId}`), 404, 'resource.not_found');
    const own = BankStatementImportPageSchema.parse(
      (await manager.get(`${base}/statements?accountId=${unitBank}`)).body,
    );
    expect(own.items).toMatchObject([{ balance: null }]);
    const [mine] = await lines('', manager, unitBank);
    expect(mine).toMatchObject({ memo: 'CREDITO' });
    // O Gerente lê e não lança; a Recepção não entra.
    expectProblem(await manager.get(`${base}/lines/${mine!.id}/options`), 403, 'access.forbidden');
    expectProblem(await manager.get(`${base}/suggestions?accountId=${unitBank}`), 403, 'access.forbidden');
    expectProblem(await upload(ofx([]), unitBank, manager), 403, 'access.forbidden');
    const ignore = [{ lineIds: [mine!.id], resolution: { kind: 'ignored', reason: 'duplicate' } }];
    expectProblem(await reconcile(ignore, manager, unitBank), 403, 'access.forbidden');
    const [r] = await done(ignore, admin, unitBank);
    expectProblem(await undo(r!.id, manager), 403, 'access.forbidden');
    expectStatus(await manager.get(`${base}/reconciliations/${r!.id}`), 200);
    expectProblem(await reception.get(`${base}/accounts`), 403, 'access.forbidden');
    expectProblem(
      await reception.get(`/finance/card-receivables?month=${today().slice(0, 7)}`),
      403,
      'access.forbidden',
    );
    expectProblem(
      await reception.get(`/finance/missing-documents?month=${today().slice(0, 7)}`),
      403,
      'access.forbidden',
    );
    // Lançamento de outra conta: inexistente nesta.
    expectProblem(await reconcile([{ ...ignore[0]!, lineIds: [mine!.id] }]), 404, 'resource.not_found');
  });

  it('despesas sem documento e os dois avisos do fechamento', async () => {
    const month = today().slice(0, 7);
    const dueOn = today();
    const bill = await title('payable', '80.00', { dueOn });
    await title('payable', '20.00', { dueOn, documentNumber: 'NF 99' });
    await approve(bill.id);
    const missing = async (b = admin) => {
      const res = await b.get(`/finance/missing-documents?month=${month}`);
      expectStatus(res, 200);
      return MissingDocumentPageSchema.parse(res.body);
    };
    expect(await missing()).toMatchObject({
      count: 1,
      total: '80.00',
      items: [{ titleId: bill.id, paid: false, amount: '80.00', category: 'Tarifas e ajustes' }],
    });
    expect((await missing(manager)).count).toBe(1);

    await settle(bankId, bill.id, '80.00', today());
    expect((await missing()).items).toMatchObject([{ paid: true }]);
    await imported(ofx([{ on: today(), amount: '-5.00', memo: 'TARIFA FULANO' }], { from: today() }));
    const closing = async () => {
      const res = await admin.get('/accounting/closings');
      expectStatus(res, 200);
      return AccountingClosingOverviewSchema.parse(res.body);
    };
    const overview = await closing();
    const issue = overview.issues.find((i) => i.key === 'bank_unreconciled');
    expect(issue).toMatchObject({
      severity: 'warning',
      count: 1,
      items: [{ target: 'bank_account', id: bankId, label: 'Conta principal · 1 lançamento', amount: '-5.00' }],
    });
    expect(JSON.stringify(overview)).not.toContain('FULANO');
  });

  it('o banco de dados garante as regras: só inclusão, só pelas funções e uma conciliação por lançamento', async () => {
    await imported(ofx([{ on: day(-1), amount: '10.00', memo: 'CREDITO' }]));
    const [only] = await lines();
    const asApp = <T>(work: Parameters<typeof inTenant<T>>[2]) =>
      inT(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE sl_app`;
        return work(tx);
      });
    const denied = await dbError(
      asApp((tx) => tx.$executeRaw`UPDATE bank_statement_lines SET memo = 'outro' WHERE id = ${only!.id}::uuid`),
    );
    expect(denied).toMatch(/permission denied|permissão negada/i);
    expect(
      await dbError(
        inT((tx) => tx.$executeRaw`UPDATE bank_statement_lines SET memo = 'outro' WHERE id = ${only!.id}::uuid`),
      ),
    ).not.toBe('');
    expect(
      await dbError(inT((tx) => tx.$executeRaw`DELETE FROM bank_statement_lines WHERE id = ${only!.id}::uuid`)),
    ).not.toBe('');
    expect(
      await dbError(
        asApp(
          (tx) =>
            tx.$executeRaw`INSERT INTO bank_reconciliations (tenant_id, account_id, kind, ignore_reason, created_by)
                           VALUES (${net.tenantId}::uuid, ${bankId}::uuid, 'ignored', 'duplicate', ${net.admin.id}::uuid)`,
        ),
      ),
    ).toMatch(/permission denied|permissão negada/i);
    // Dois envios ao mesmo tempo: um concilia, o outro encontra conciliado.
    const item = [{ lineIds: [only!.id], resolution: { kind: 'ignored', reason: 'duplicate' } }];
    const both = await Promise.all([reconcile(item), reconcile(item, finance)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});
