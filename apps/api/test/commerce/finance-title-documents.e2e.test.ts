import { createHash } from 'node:crypto';
import {
  addDays,
  FINANCE_TITLE_FILE_NAME_HEADER,
  FinanceDocumentMatchListSchema,
  FinanceTitleAttachmentListSchema,
  FinanceTitleAttachmentSchema,
  FinanceTitleDocumentDraftSchema,
  type FinanceTitleDocumentDraft,
  FinanceTitleListSchema,
  FinanceTitlePageSchema,
  FinanceTitleSchema,
  formatCnpj,
  formatDigitableLine,
  nfeAccessKeyCheckDigit,
  parsePaymentCode,
  UNIT_HEADER,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { documentNumberKey } from '../../src/modules/finance/finance-title-documents.service.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import {
  cnpjFrom,
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { boletoBarcode, boletoPage, type PlacedText, placedPdf, syntheticPdf } from '../support/documents.js';
import { chave } from '../support/patients.js';

/**
 * ADR-0064: o documento da conta a pagar, com arquivos SINTÉTICOS. A nota que entrou pelo Estoque sem vencimento recebe o
 * boleto dias depois: a conta é completada ou dividida em parcelas, nunca lançada de novo.
 */
describe('ADR-0064: o documento e a conta que já existe (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let expenseId: string;
  let supplierId: string;
  let ownCnpj: string;
  let productId: string;

  const SUPPLIER_CNPJ = '11444777000161';
  const MCZ = () => unitId(net, 'MCZ-01');
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const TODAY = todayIn('America/Maceio', new Date());
  const DUE = addDays(TODAY, 24);
  const DUE_2 = addDays(TODAY, 54);
  const br = (iso: string) => iso.split('-').reverse().join('/');
  const reais = (cents: number) =>
    (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const lineOf = (dueOn: string, cents: number, free = '1'.repeat(25)): string => {
    const parsed = parsePaymentCode(boletoBarcode(dueOn, cents, free), TODAY);
    if (!parsed.ok) throw new Error('boleto sintético inválido');
    return parsed.digitableLine;
  };
  const boleto = (dueOn: string, cents: number, free?: string, number = '4521'): PlacedText[] =>
    boletoPage({
      line: formatDigitableLine(lineOf(dueOn, cents, free)),
      beneficiary: 'Distribuidora Ficticia Ltda',
      cnpj: formatCnpj(SUPPLIER_CNPJ),
      payer: 'Clinica de Teste Ltda',
      payerCnpj: formatCnpj(ownCnpj),
      number,
      dueOn: br(dueOn),
      issuedOn: br(addDays(TODAY, -2)),
      amount: reais(cents),
    });
  const sha256 = (file: Buffer) => createHash('sha256').update(file).digest('hex');
  const read = async (file: Buffer, b: TestBrowser = admin): Promise<FinanceTitleDocumentDraft> => {
    const res = await b.post('/finance/titles/read-document', file, {
      headers: { 'Content-Type': 'application/pdf', [UNIT_HEADER]: MCZ() },
    });
    expectStatus(res, 200);
    return FinanceTitleDocumentDraftSchema.parse(res.body);
  };
  /** O pedido que a tela monta com o rascunho. */
  const matchesOf = async (draft: FinanceTitleDocumentDraft, file: Buffer | null, b: TestBrowser = admin) => {
    const res = await b.post('/finance/titles/document-matches', {
      unitId: MCZ(),
      supplierId: draft.supplier?.supplierId ?? null,
      cnpj: draft.supplier?.cnpj ?? null,
      documentNumber: draft.documentNumber,
      amount: draft.amount,
      documentTotal: draft.documentTotal,
      parcels: draft.parcels.length
        ? draft.parcels
        : [{ dueOn: draft.dueOn, amount: draft.amount, paymentCode: draft.paymentCode }],
      sha256: file ? sha256(file) : null,
    });
    expectStatus(res, 200);
    return FinanceDocumentMatchListSchema.parse(res.body).items;
  };
  const link = (body: object, key = chave(), b: TestBrowser = admin) =>
    b.post('/finance/titles/link-document', body, key);
  const payables = async () =>
    FinanceTitlePageSchema.parse((await admin.get('/finance/titles?direction=payable&limit=100')).body).items;
  const total = async () => (await payables()).reduce((sum, x) => sum + Number(x.amount), 0);
  const detail = async (id: string) => FinanceTitleSchema.parse((await admin.get(`/finance/titles/${id}`)).body);
  const upload = (id: string, file: Buffer, type = 'application/pdf', name = 'boleto.pdf', key = chave(), b = admin) =>
    b.post(`/finance/titles/${id}/attachments`, file, {
      headers: { 'Content-Type': type, [FINANCE_TITLE_FILE_NAME_HEADER]: encodeURIComponent(name), ...key.headers },
    });

  /** Entrada da nota pelo Estoque, sem duplicatas: a conta nasce "a conferir" e sem vencimento. */
  const receive = async (number: number, amount: string) => {
    const first43 = `272611${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}112345678`;
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId: MCZ(),
        supplierId,
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number,
          series: 1,
          issuedOn: addDays(TODAY, -2),
          issuerCnpj: SUPPLIER_CNPJ,
          recipientCnpj: ownCnpj,
          total: amount,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Urgência sintética',
        items: [
          {
            productId,
            commercialUnit: 'vial',
            quantity: 1,
            costs: { product: amount },
            lots: [{ lotNumber: `L${String(number)}`, expiresOn: addDays(TODAY, 365), doses: 10 }],
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
    const row = await inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { origin: 'stock_receipt', documentNumber: String(number) } }),
    );
    return detail(row.id);
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ env: { DOCUMENT_READER: 'disabled' } });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const created = async (path: string, body: object) => {
      const res = await admin.post(path, body, chave());
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    expenseId = await created('/finance/categories', { direction: 'expense', name: 'Vacinas de teste' });
    supplierId = await created('/suppliers', { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' });
    const vaccineId = await created('/vaccines', { name: 'Hepatite B', route: 'intramuscular' });
    productId = await created('/vaccine-products', {
      vaccineId,
      manufacturer: 'Fabricante Fictício',
      tradeName: 'Hepatite B 10 doses',
      anvisaRegistration: '1234567890123',
      dosesPerVial: 10,
      vialsPerPack: 1,
      openVialHours: 6,
    });
    ownCnpj = await inT(async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: MCZ() }, select: { legalEntityId: true } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('a foto só com o código de barras: a conta de mesmo valor sem vencimento entra como dúvida, nunca como certa', async () => {
    const receipt = await receive(7301, '731.17');
    const line = lineOf(addDays(TODAY, 25), 73_117, '7'.repeat(25));
    const base = {
      unitId: MCZ(),
      supplierId: null,
      cnpj: null,
      documentNumber: null,
      amount: '731.17',
      documentTotal: null,
      parcels: [{ dueOn: addDays(TODAY, 25), amount: '731.17', paymentCode: line }],
      sha256: null,
    };
    const matches = async (body: object) => {
      const res = await admin.post('/finance/titles/document-matches', { ...base, ...body });
      expectStatus(res, 200);
      return FinanceDocumentMatchListSchema.parse(res.body).items;
    };
    expect(await matches({})).toMatchObject([
      { title: { id: receipt.id }, level: 'possible', action: 'link', reasons: ['same_amount', 'no_due_date'] },
    ]);
    // Com outro valor, ou com o CNPJ de outra empresa no documento, o valor sozinho não aponta nenhuma conta.
    const other = [{ dueOn: null, amount: '731.18', paymentCode: null }];
    expect(await matches({ amount: '731.18', parcels: other })).toEqual([]);
    expect(await matches({ cnpj: '55666777000181' })).toEqual([]);
  });

  it('nota de R$ 1.200,00 sem vencimento recebe o boleto: a mesma conta, completa, e o mesmo total', async () => {
    const title = await receive(4521, '1200.00');
    expect(title).toMatchObject({ status: 'to_review', dueOn: null, amount: '1200.00', paymentCode: null });

    // A leitura sem IA (como em produção) preenche tudo e não grava nada.
    const file = placedPdf([boleto(DUE, 120_000)]);
    const draft = await read(file);
    expect(draft).toMatchObject({
      reading: { source: 'local', kind: 'boleto', warnings: [] },
      supplier: { supplierId, cnpj: SUPPLIER_CNPJ },
      dueOn: DUE,
      amount: '1200.00',
      issuedOn: addDays(TODAY, -2),
      paymentCode: lineOf(DUE, 120_000),
      payer: { cnpj: ownCnpj, owner: 'active_unit', unitId: MCZ() },
      parcels: [],
      conflicts: [],
      method: 'text',
      pages: { total: 1, read: 1 },
    });
    expect(await payables()).toHaveLength(1);

    const [match, ...others] = await matchesOf(draft, file);
    expect(others).toEqual([]);
    expect(match).toMatchObject({
      level: 'exact',
      action: 'link',
      replacesPaymentCode: false,
      parcel: 0,
      title: { id: title.id, dueOn: null, openAmount: '1200.00' },
    });
    expect(match!.reasons).toEqual(
      expect.arrayContaining(['same_supplier', 'same_document_number', 'same_amount', 'no_due_date']),
    );

    const body = {
      documentNumber: draft.documentNumber,
      titles: [
        {
          titleId: title.id,
          version: title.version,
          parcels: [{ dueOn: draft.dueOn, amount: draft.amount, paymentCode: draft.paymentCode }],
        },
      ],
    };
    const key = chave();
    const linked = await link(body, key);
    expectStatus(linked, 200);
    const [done] = FinanceTitleListSchema.parse(linked.body).items;
    expect(done).toMatchObject({
      id: title.id,
      origin: 'stock_receipt',
      status: 'to_review',
      dueOn: DUE,
      amount: '1200.00',
      documentNumber: '4521',
      paymentCode: lineOf(DUE, 120_000),
      version: title.version + 1,
    });

    // O mesmo envio (clique duplo) e o mesmo documento de novo não mudam nada.
    const replay = await link(body, key);
    expectStatus(replay, 200);
    expect(FinanceTitleListSchema.parse(replay.body).items.map((x) => x.version)).toEqual([done!.version]);
    const again = await link({ ...body, titles: [{ ...body.titles[0], version: done!.version }] });
    expectStatus(again, 200);
    expect(FinanceTitleListSchema.parse(again.body).items[0]!.version).toBe(done!.version);
    expect(await payables()).toHaveLength(1);
    expect(await total()).toBe(1200);

    // Lido outra vez, o boleto aponta a conta que já o tem.
    const repeated = await matchesOf(draft, file);
    expect(repeated.map((m) => [m.title.id, m.level])).toEqual([[title.id, 'duplicate']]);
    // E ninguém lança outra conta com o mesmo código.
    const duplicate = {
      direction: 'payable',
      unitId: MCZ(),
      counterparty: { kind: 'supplier', supplierId },
      categoryId: expenseId,
      description: 'A mesma conta de novo',
      dueOn: DUE,
      amount: '1200.00',
      paymentCode: draft.paymentCode,
    };
    expectProblem(await admin.post('/finance/titles', duplicate, chave()), 409, 'finance.payment_code_in_use');

    const audit = await inT((tx) => tx.auditEvent.findMany({ where: { action: 'finance.title_document_linked' } }));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.changes).toMatchObject({ before: { dueOn: null }, after: { dueOn: DUE }, paymentCode: 'set' });
    expect(JSON.stringify(audit)).not.toContain(draft.paymentCode);
  });

  it('dois boletos de R$ 600,00: a conta vira duas parcelas da mesma nota, e o total continua R$ 1.200,00', async () => {
    const title = await receive(4522, '1200.00');
    const file = placedPdf([
      boleto(DUE_2, 60_000, '2'.repeat(25), '4522/2'),
      boleto(DUE, 60_000, '1'.repeat(25), '4522/1'),
    ]);
    const draft = await read(file);
    expect(draft).toMatchObject({ amount: '1200.00', installments: 2, paymentCode: null });
    expect(draft.reading.warnings).toContain('several_payment_codes');
    expect(draft.parcels).toEqual([
      { dueOn: DUE, amount: '600.00', paymentCode: lineOf(DUE, 60_000) },
      { dueOn: DUE_2, amount: '600.00', paymentCode: lineOf(DUE_2, 60_000, '2'.repeat(25)) },
    ]);
    const [match] = await matchesOf(draft, file);
    expect(match).toMatchObject({ level: 'exact', action: 'split', title: { id: title.id } });
    expect(match!.reasons).toContain('amount_is_total');

    const body = (parcels: object[], version = title.version) => ({
      documentNumber: draft.documentNumber,
      titles: [{ titleId: title.id, version, parcels }],
    });
    // Soma diferente do valor da conta: nada muda.
    expectProblem(
      await link(body([draft.parcels[0]!, { ...draft.parcels[1]!, amount: '599.00' }])),
      422,
      'finance.installments_mismatch',
    );
    const key = chave();
    const res = await link(body(draft.parcels), key);
    expectStatus(res, 200);
    const parts = FinanceTitleListSchema.parse(res.body).items;
    expect(parts.map((x) => [x.amount, x.dueOn, x.installment, x.installments, x.status, x.origin])).toEqual([
      ['600.00', DUE, 1, 2, 'to_review', 'stock_receipt'],
      ['600.00', DUE_2, 2, 2, 'to_review', 'stock_receipt'],
    ]);
    expect(parts[0]!.id).toBe(title.id);
    expect(new Set(parts.map((x) => x.groupId)).size).toBe(1);
    expect(parts.map((x) => x.documentNumber)).toEqual(['4522', '4522']);
    // As duas apontam o mesmo recebimento: o estorno da nota alcança as duas.
    const rows = await inT((tx) => tx.financeTitle.findMany({ where: { groupId: parts[0]!.groupId } }));
    expect(new Set(rows.map((r) => r.stockReceiptId)).size).toBe(1);
    expect(rows[0]!.stockReceiptId).not.toBeNull();

    // Repetir o envio devolve as mesmas duas; dividir de novo não vale.
    const replay = await link(body(draft.parcels), key);
    expectStatus(replay, 200);
    expect(FinanceTitleListSchema.parse(replay.body).items.map((x) => x.id)).toEqual(parts.map((x) => x.id));
    expectProblem(await link(body(draft.parcels, parts[0]!.version)), 409, 'finance.payment_code_in_use');
    const halves = [DUE, DUE_2].map((dueOn) => ({ dueOn, amount: '300.00', paymentCode: null }));
    expectProblem(await link(body(halves, parts[0]!.version)), 409, 'finance.invalid_transition');
    expect(await payables()).toHaveLength(2);
    expect(await total()).toBe(1200);
    expect((await matchesOf(draft, file)).map((m) => m.level)).toEqual(['duplicate', 'duplicate']);

    // Quem dividiu não aprova nenhuma das duas.
    for (const [i, part] of parts.entries()) {
      const withCategory = FinanceTitleSchema.parse(
        (await admin.patch(`/finance/titles/${part.id}`, { version: part.version, categoryId: expenseId })).body,
      );
      const reviewed = await admin.post(
        `/finance/titles/${part.id}/review`,
        { version: withCategory.version },
        chave(),
      );
      expectStatus(reviewed, 200);
      expect((reviewed.body as { status: string }).status, `parcela ${String(i + 1)}`).toBe('open');
      expectProblem(
        await admin.post(`/finance/titles/${part.id}/approve`, { version: withCategory.version + 1 }, chave()),
        403,
        'finance.self_approval',
      );
    }
  });

  it('dividir não abre brecha: quem lançou, quem mudou o valor e quem dividiu não aprovam parcela nenhuma', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const other = async () =>
      (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
        .browser!;
    // Quem recebeu a nota é a pessoa administradora; uma segunda mexe no valor, e uma terceira divide.
    const [changer, splitter, outsider] = [await other(), await other(), await other()];
    const title = await receive(4530, '1200.00');
    const meOf = async (b: TestBrowser) => ((await b.get('/me')).body as { user: { id: string } }).user.id;
    const [authorId, changerId, splitterId] = [await meOf(admin), await meOf(changer), await meOf(splitter)];
    await inT((tx) =>
      tx.financeTitle.update({
        where: { id: title.id },
        data: { amountChangedBy: changerId, version: { increment: 1 } },
      }),
    );
    const parcels = [DUE, DUE_2].map((dueOn) => ({ dueOn, amount: '600.00', paymentCode: null }));
    const res = await link({ titles: [{ titleId: title.id, version: title.version + 1, parcels }] }, chave(), splitter);
    expectStatus(res, 200);
    const parts = FinanceTitleListSchema.parse(res.body).items;
    const rows = await inT((tx) =>
      tx.financeTitle.findMany({ where: { groupId: parts[0]!.groupId }, orderBy: { installmentNumber: 'asc' } }),
    );
    expect(rows.map((r) => [r.createdBy, r.amountChangedBy])).toEqual([
      [authorId, splitterId],
      [authorId, changerId],
    ]);
    // A lista e o detalhe avisam cada pessoa com a mesma regra que recusa a aprovação.
    const warned = async (b: TestBrowser) => {
      const res = await b.post('/finance/titles/search', { direction: 'payable' });
      expectStatus(res, 200);
      const listed = FinanceTitlePageSchema.parse(res.body).items.filter((x) => x.groupId === parts[0]!.groupId);
      const one = async (id: string) =>
        FinanceTitleSchema.parse((await b.get(`/finance/titles/${id}`)).body).approvalNeedsOther;
      expect(await Promise.all(listed.map((x) => one(x.id)))).toEqual(listed.map((x) => x.approvalNeedsOther));
      return listed.map((x) => x.approvalNeedsOther);
    };
    for (const b of [admin, changer, splitter]) expect(await warned(b)).toEqual([true, true]);
    expect(await warned(outsider)).toEqual([false, false]);
    for (const part of parts) {
      const ready = FinanceTitleSchema.parse(
        (await outsider.patch(`/finance/titles/${part.id}`, { version: part.version, categoryId: expenseId })).body,
      );
      const checked = await outsider.post(`/finance/titles/${part.id}/review`, { version: ready.version }, chave());
      expectStatus(checked, 200);
      // Quem conferiu também não aprova: a resposta já diz.
      expect(FinanceTitleSchema.parse(checked.body).approvalNeedsOther).toBe(true);
      for (const b of [admin, changer, splitter]) {
        expectProblem(
          await b.post(`/finance/titles/${part.id}/approve`, { version: ready.version + 1 }, chave()),
          403,
          'finance.self_approval',
        );
      }
      // Uma quinta pessoa, de fora, aprova.
      expectStatus(
        await (await other()).post(`/finance/titles/${part.id}/approve`, { version: ready.version + 1 }, chave()),
        200,
      );
    }
  });

  it('o código de pagamento do valor inteiro não fica na parcela menor, e não vale em duas contas', async () => {
    const whole = lineOf(DUE, 120_000);
    const title = await receive(4531, '1200.00');
    const first = await link({
      titles: [
        {
          titleId: title.id,
          version: title.version,
          parcels: [{ dueOn: DUE, amount: '1200.00', paymentCode: whole }],
        },
      ],
    });
    expectStatus(first, 200);
    const [linked] = FinanceTitleListSchema.parse(first.body).items;
    expect(linked).toMatchObject({ paymentCode: whole });
    const other = await receive(4532, '1200.00');
    // No mesmo pedido, a primeira fica com o código dela: a segunda não pode recebê-lo.
    expectProblem(
      await link({
        titles: [
          {
            titleId: linked!.id,
            version: linked!.version,
            parcels: [{ dueOn: DUE, amount: '1200.00', paymentCode: null }],
          },
          {
            titleId: other.id,
            version: other.version,
            parcels: [{ dueOn: DUE, amount: '1200.00', paymentCode: whole }],
          },
        ],
      }),
      409,
      'finance.payment_code_in_use',
    );
    // Dividida sem código novo: o do valor inteiro sai.
    const parcels = [DUE, DUE_2].map((dueOn) => ({ dueOn, amount: '600.00', paymentCode: null }));
    const split = await link({ titles: [{ titleId: linked!.id, version: linked!.version, parcels }] });
    expectStatus(split, 200);
    expect(FinanceTitleListSchema.parse(split.body).items.map((x) => x.paymentCode)).toEqual([null, null]);
  });

  it('só um dos boletos chegou: a outra parcela fica esperando, sem vencimento, e recebe o dela depois', async () => {
    const title = await receive(4523, '1200.00');
    const file = placedPdf([boleto(DUE, 60_000, undefined, '4523')]);
    const draft = await read(file);
    const [match] = await matchesOf(draft, file);
    expect(match).toMatchObject({ level: 'possible', action: 'split', title: { id: title.id } });
    expect(match!.reasons).toContain('amount_is_part');
    const res = await link({
      documentNumber: draft.documentNumber,
      titles: [
        {
          titleId: title.id,
          version: title.version,
          parcels: [
            { dueOn: DUE, amount: '600.00', paymentCode: draft.paymentCode },
            { dueOn: null, amount: '600.00', paymentCode: null },
          ],
        },
      ],
    });
    expectStatus(res, 200);
    const [, waiting] = FinanceTitleListSchema.parse(res.body).items;
    expect(waiting).toMatchObject({ dueOn: null, amount: '600.00', paymentCode: null });

    const second = placedPdf([boleto(DUE_2, 60_000, '2'.repeat(25), '4523')]);
    const next = await read(second);
    const [best] = await matchesOf(next, second);
    expect(best).toMatchObject({ level: 'exact', action: 'link', title: { id: waiting!.id } });
    const done = await link({
      titles: [
        {
          titleId: waiting!.id,
          version: waiting!.version,
          parcels: [{ dueOn: DUE_2, amount: '600.00', paymentCode: next.paymentCode }],
        },
      ],
    });
    expectStatus(done, 200);
    expect(await total()).toBe(1200);
    expect((await payables()).map((x) => x.dueOn)).toEqual([DUE, DUE_2]);
  });

  it('mesmo fornecedor e mesmo valor não provam nada: a conta vem como possível, e a do outro número nem aparece', async () => {
    const manual = async (patch: object) => {
      const res = await admin.post(
        '/finance/titles',
        {
          direction: 'payable',
          unitId: MCZ(),
          counterparty: { kind: 'supplier', supplierId },
          categoryId: expenseId,
          description: 'Compra de teste',
          dueOn: addDays(DUE, 3),
          amount: '1200.00',
          ...patch,
        },
        chave(),
      );
      expectStatus(res, 201);
      return FinanceTitleListSchema.parse(res.body).items[0]!;
    };
    const semNumero = await manual({});
    await manual({ documentNumber: '9999' });
    const file = placedPdf([boleto(DUE, 120_000)]);
    const matches = await matchesOf(await read(file), file);
    expect(matches.map((m) => [m.title.id, m.level])).toEqual([[semNumero.id, 'possible']]);
    expect(matches[0]!.reasons).toEqual(expect.arrayContaining(['same_supplier', 'same_amount']));
    // Com outro valor, a parcela não entra na conta: nem completa, nem muda o valor.
    expectProblem(
      await link({
        titles: [
          { titleId: semNumero.id, version: 1, parcels: [{ dueOn: DUE, amount: '1200.01', paymentCode: null }] },
        ],
      }),
      422,
      'finance.installments_mismatch',
    );
  });

  it('lançamento novo com as parcelas dos boletos: cada uma com o vencimento, o valor e o código; a emissão vem do documento', async () => {
    const parcels = [
      { dueOn: DUE, amount: '600.00', paymentCode: lineOf(DUE, 60_000) },
      { dueOn: DUE_2, amount: '600.10', paymentCode: lineOf(DUE_2, 60_010, '2'.repeat(25)) },
    ];
    const body = {
      direction: 'payable',
      unitId: MCZ(),
      counterparty: { kind: 'supplier', supplierId },
      categoryId: expenseId,
      description: 'Vacinas em duas vezes',
      dueOn: DUE,
      amount: '1200.10',
      installments: 2,
      issuedOn: addDays(TODAY, -40),
      parcels,
    };
    const create = (patch: object = {}) => admin.post('/finance/titles', { ...body, ...patch }, chave());
    expectProblem(await create({ amount: '1200.00' }), 400, 'validation_failed');
    expectProblem(await create({ installments: 3 }), 400, 'validation_failed');
    expectProblem(await create({ dueOn: DUE_2 }), 400, 'validation_failed');
    expectProblem(await create({ issuedOn: addDays(TODAY, 2) }), 400, 'validation_failed');
    const res = await create();
    expectStatus(res, 201);
    const items = FinanceTitleListSchema.parse(res.body).items;
    expect(items.map((x) => [x.dueOn, x.amount, x.paymentCode, x.issuedOn, x.competence])).toEqual(
      parcels.map((p) => [p.dueOn, p.amount, p.paymentCode, addDays(TODAY, -40), addDays(TODAY, -40).slice(0, 7)]),
    );
  });

  it('o arquivo que chegou pela metade diz o motivo, sem inventar nada', async () => {
    const draft = await read(Buffer.from('%PDF-1.4\n1 0 obj\n<</Producer (Gerador ficticio)>>\nendobj\n2 0 obj\n<<'));
    expect(draft.reading.warnings).toContain('file_damaged');
    expect(draft).toMatchObject({ filled: [], parcels: [], supplier: null, amount: null, dueOn: null });
  });

  it('dois vínculos ao mesmo tempo do mesmo boleto em contas diferentes: só um entra', async () => {
    const [a, b] = [await receive(4524, '1200.00'), await receive(4525, '1200.00')];
    const parcels = [{ dueOn: DUE, amount: '1200.00', paymentCode: lineOf(DUE, 120_000) }];
    const results = await Promise.all(
      [a, b].map((x) => link({ titles: [{ titleId: x.id, version: x.version, parcels }] })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expectProblem(
      results.find((r) => r.status === 409)!,
      409,
      'finance.payment_code_in_use',
    );
  });

  it('o arquivo original fica na conta: uma vez só, até 10, conferido pelo conteúdo e só para quem vê a unidade', async () => {
    const title = await receive(4526, '300.00');
    const file = placedPdf([boleto(DUE, 30_000)]);
    const first = await upload(title.id, file, 'application/pdf', 'Boleto João & Cia.pdf');
    expectStatus(first, 201);
    const saved = FinanceTitleAttachmentSchema.parse(first.body);
    expect(saved).toMatchObject({ titleId: title.id, fileName: 'Boleto João & Cia.pdf', sizeBytes: file.length });
    const again = await upload(title.id, file, 'application/pdf', 'copia.pdf');
    expectStatus(again, 201);
    expect((again.body as { id: string }).id).toBe(saved.id);
    // Lido de novo, o arquivo já guardado aponta a conta.
    const [match] = await matchesOf(await read(file), file);
    expect(match).toMatchObject({ level: 'duplicate', action: 'link', title: { id: title.id } });
    expect(match!.reasons).toContain('same_file');

    const list = async (b = admin) => b.get(`/finance/titles/${title.id}/attachments`);
    expect(FinanceTitleAttachmentListSchema.parse((await list()).body).items.map((x) => x.id)).toEqual([saved.id]);
    const download = await admin.get(`/finance/titles/attachments/${saved.id}/file`);
    expectStatus(download, 200);
    expect(download.headers['content-type']).toBe('application/pdf');
    expect(download.headers['content-disposition']).toMatch(/^attachment; /);
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(download.headers['cache-control']).toBe('no-store');

    // O tipo vem do conteúdo; o XML da nota entra, e uma página HTML não.
    expectProblem(await upload(title.id, file, 'image/png'), 422, 'finance.attachment_invalid');
    const html = Buffer.from('<!DOCTYPE html><script>alert(1)</script>');
    expectProblem(await upload(title.id, html, 'application/xml'), 422, 'finance.attachment_invalid');
    expectStatus(
      await upload(title.id, Buffer.from('<?xml version="1.0"?><nfeProc/>'), 'application/xml', 'nota.xml'),
      201,
    );
    expectProblem(await upload(title.id, file, 'application/pdf', '../../etc/passwd'), 400, 'validation_failed');
    expect((await upload(title.id, Buffer.concat([file, Buffer.alloc(5 * 1024 * 1024)]))).status).toBe(413);
    for (let i = 0; i < 8; i++) {
      expectStatus(await upload(title.id, syntheticPdf({ lines: [`arquivo ${String(i)}`] })), 201);
    }
    expectProblem(await upload(title.id, syntheticPdf({ lines: ['o 11º'] })), 409, 'finance.attachment_limit');

    // Quem não vê o financeiro não vê o arquivo; o gerente de outra unidade, como se não existisse.
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(await list(reception), 403, 'access.forbidden');
    const roles = await systemRoleIds(owner, net.tenantId);
    const other = (
      await createUser(
        t,
        admin,
        { memberships: [{ roleId: roles.unit_manager, unitId: net.units.find((u) => u.id !== MCZ())!.id }] },
        { login: true },
      )
    ).browser!;
    expectProblem(await list(other), 404, 'resource.not_found');
    expectProblem(await other.get(`/finance/titles/attachments/${saved.id}/file`), 404, 'resource.not_found');
    expectProblem(await upload(title.id, file, 'application/pdf', 'x.pdf', chave(), other), 403, 'access.forbidden');

    const audit = await inT((tx) => tx.auditEvent.findMany({ where: { action: 'finance.title_attachment_added' } }));
    expect(audit).toHaveLength(10);
    expect(JSON.stringify(audit)).not.toContain('João');
  });

  it('a conta de outra unidade da rede: o aviso diz de quem é, sem mudar a unidade sozinho', async () => {
    const other = await inT((tx) =>
      tx.legalEntity.create({
        data: { tenantId: net.tenantId, cnpj: cnpjFrom('998887770001'), corporateName: 'Filial de Teste Ltda' },
      }),
    );
    const file = placedPdf([
      boletoPage({
        line: formatDigitableLine(lineOf(DUE, 5_000)),
        beneficiary: 'Fornecedor Novo Ltda',
        cnpj: formatCnpj(cnpjFrom('445556660001')),
        payer: 'Filial de Teste Ltda',
        payerCnpj: formatCnpj(other.cnpj),
        number: '77',
        dueOn: br(DUE),
        issuedOn: br(TODAY),
        amount: '50,00',
      }),
    ]);
    const draft = await read(file);
    expect(draft.payer).toMatchObject({ cnpj: other.cnpj, owner: 'other_unit' });
    expect(draft.reading.warnings).toEqual(expect.arrayContaining(['payer_other_unit', 'supplier_not_registered']));
    expect(draft.supplier).toMatchObject({ supplierId: null, name: 'Fornecedor Novo Ltda' });
  });

  it('o número da nota sem pontos, zeros nem parcela', () => {
    expect(['NF 4521', '000.004.521', '4521/1', '4521-02', 'nº 4521'].map(documentNumberKey)).toEqual(
      Array(5).fill('4521'),
    );
    expect([documentNumberKey(null), documentNumberKey('s/n'), documentNumberKey('000')]).toEqual([null, null, null]);
  });
});
