import {
  addDays,
  DocumentReadingStatusSchema,
  FinanceRecurringPayableSchema,
  FinanceTitleDocumentDraftSchema,
  FinanceTitleListSchema,
  FinanceTitleSchema,
  formatCnpj,
  formatDigitableLine,
  parsePaymentCode,
  UNIT_HEADER,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { hourWindowOf } from '../../src/core/usage/usage.service.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import { cnpjFrom, createUser, expectNoInternalFields, signInAdmin, systemRoleIds, unitId } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { boletoBarcode, syntheticPdf, syntheticPng } from '../support/documents.js';
import { chave } from '../support/patients.js';

/**
 * ADR-0037: a leitura da conta a pagar pelo PDF ou pela foto, com documentos SINTÉTICOS (CNPJs inventados, só com o
 * dígito verificador certo) e a leitura por IA simulada (sem chamada externa). A leitura só devolve um rascunho: nada é
 * cadastrado; o custo da IA fica em `document_ai_reads` e a auditoria nunca guarda o conteúdo.
 */
describe('ADR-0037: leitura de conta a pagar (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let expenseId: string;
  let supplierId: string;
  let ownCnpj: string;

  const SUPPLIER_CNPJ = cnpjFrom('556667770001');
  const OTHER_CNPJ = cnpjFrom('667778880001');
  const MCZ = () => unitId(net, 'MCZ-01');
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const read = (b: TestBrowser, file: Buffer, type: string, unit = MCZ()) =>
    b.post('/finance/titles/read-document', file, { headers: { 'Content-Type': type, [UNIT_HEADER]: unit } });
  const draftOf = (res: { status: number; body: unknown }) => {
    expectStatus(res as never, 200);
    return FinanceTitleDocumentDraftSchema.parse(res.body);
  };
  const aiReads = () => inT((tx) => tx.documentAiRead.findMany({ orderBy: { readAt: 'asc' } }));
  const audits = () =>
    inT((tx) => tx.auditEvent.findMany({ where: { action: 'document.read' }, orderBy: { occurredAt: 'asc' } }));

  // Alguns dias à frente de hoje: a despesa fixa só gera o título do vencimento que ainda não passou.
  const TODAY = todayIn('America/Maceio', new Date());
  const DUE = addDays(TODAY, 10);
  const BARCODE = boletoBarcode(DUE, 15990);
  const LINE = (() => {
    const parsed = parsePaymentCode(BARCODE, TODAY);
    if (!parsed.ok) throw new Error('boleto sintético inválido');
    return parsed.digitableLine;
  })();

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const category = await admin.post('/finance/categories', { direction: 'expense', name: 'Insumos' }, chave());
    expectStatus(category, 201);
    expenseId = (category.body as { id: string }).id;
    const supplier = await admin.post(
      '/suppliers',
      { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia de Vacinas Ltda', tradeName: 'Fictícia Vacinas' },
      chave(),
    );
    expectStatus(supplier, 201);
    supplierId = (supplier.body as { id: string }).id;
    ownCnpj = (await inT((tx) => tx.legalEntity.findFirstOrThrow({ select: { cnpj: true } }))).cnpj;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('PDF com a linha digitável e o CNPJ: a leitura grátis preenche tudo, sem IA, e a auditoria não guarda o conteúdo', async () => {
    // A conta anterior do fornecedor dá a categoria sugerida.
    const previous = await admin.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: MCZ(),
        counterparty: { kind: 'supplier', supplierId },
        categoryId: expenseId,
        description: 'Compra anterior',
        dueOn: '2026-12-10',
        amount: '10.00',
      },
      chave(),
    );
    expectStatus(previous, 201);
    const pdf = syntheticPdf({
      lines: [
        'Recibo do pagador',
        `Beneficiario: Distribuidora Ficticia - CNPJ ${formatCnpj(SUPPLIER_CNPJ)}`,
        `Pagador: Saude Livre - CNPJ ${formatCnpj(ownCnpj)}`,
        formatDigitableLine(LINE),
      ],
    });
    const draft = draftOf(await read(admin, pdf, 'application/pdf'));
    expect(draft).toMatchObject({
      reading: { source: 'local', kind: 'boleto', warnings: [] },
      supplier: { supplierId, cnpj: SUPPLIER_CNPJ, name: 'Fictícia Vacinas' },
      dueOn: DUE,
      amount: '159.90',
      paymentCode: LINE,
      categoryId: expenseId,
      recurringMatch: null,
    });
    expect(draft.filled).toEqual(expect.arrayContaining(['supplier', 'dueOn', 'amount', 'paymentCode', 'categoryId']));
    expect(await aiReads()).toEqual([]);
    const [audit] = await audits();
    expect(audit).toMatchObject({ outcome: 'success', entityType: 'document', unitId: MCZ() });
    expect(audit!.changes).toMatchObject({
      screen: 'finance_title',
      source: 'local',
      kind: 'boleto',
      bytes: pdf.length,
    });
    const stored = JSON.stringify(audit);
    for (const secret of [LINE, SUPPLIER_CNPJ, ownCnpj, '159.90', 'Fictícia']) expect(stored).not.toContain(secret);

    // O rascunho vira o lançamento de sempre, com o código; a auditoria do título diz só que veio o código.
    const created = await admin.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: MCZ(),
        counterparty: { kind: 'supplier', supplierId: draft.supplier!.supplierId },
        categoryId: draft.categoryId,
        description: 'Vacinas de dezembro',
        dueOn: draft.dueOn,
        amount: draft.amount,
        paymentCode: formatDigitableLine(draft.paymentCode!),
      },
      chave(),
    );
    expectStatus(created, 201);
    const titleId = FinanceTitleListSchema.parse(created.body).items[0]!.id;
    const detail = FinanceTitleSchema.parse((await admin.get(`/finance/titles/${titleId}`)).body);
    expect(detail.paymentCode).toBe(LINE);
    const createdAudit = await inT((tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { action: 'finance.title_created', entityId: titleId } }),
    );
    expect(createdAudit.changes).toMatchObject({ paymentCode: true });
    expect(JSON.stringify(createdAudit)).not.toContain(LINE);

    // Edição: apaga o código; o título a receber não aceita código.
    const cleared = await admin.patch(`/finance/titles/${titleId}`, { version: detail.version, paymentCode: null });
    expectStatus(cleared, 200);
    expect(FinanceTitleSchema.parse(cleared.body).paymentCode).toBeNull();
    const receivable = await admin.post(
      '/finance/titles',
      {
        direction: 'receivable',
        unitId: MCZ(),
        counterparty: { kind: 'other', name: 'Cliente Fictício' },
        categoryId: (
          await inT((tx) =>
            tx.financeCategory.findFirstOrThrow({ where: { direction: 'income' }, select: { id: true } }),
          )
        ).id,
        description: 'Recebimento de teste',
        dueOn: DUE,
        amount: '20.00',
      },
      chave(),
    );
    expectStatus(receivable, 201);
    const rec = FinanceTitleListSchema.parse(receivable.body).items[0]!;
    expectProblem(
      await admin.patch(`/finance/titles/${rec.id}`, { version: rec.version, paymentCode: LINE }),
      400,
      'validation_failed',
    );
  });

  it('foto: a IA (simulada) preenche, o valor e o vencimento do código valem mais, e o custo fica registrado', async () => {
    const png = syntheticPng({
      kind: 'boleto',
      issuerName: 'Fornecedor Que Não Está Cadastrado',
      issuerCnpj: formatCnpj(OTHER_CNPJ),
      documentNumber: 'NF 123',
      description: 'Material de escritório',
      dueOn: addDays(DUE, 1),
      amount: '1.234,56',
      paymentCode: LINE,
    });
    const draft = draftOf(await read(admin, png, 'image/png'));
    expect(draft).toMatchObject({
      reading: { source: 'ai', kind: 'boleto' },
      supplier: { supplierId: null, cnpj: OTHER_CNPJ, name: 'Fornecedor Que Não Está Cadastrado' },
      documentNumber: 'NF 123',
      description: 'Material de escritório',
      dueOn: DUE,
      amount: '159.90',
      paymentCode: LINE,
      categoryId: null,
    });
    expect(draft.reading.warnings).toEqual(
      expect.arrayContaining(['amount_from_code', 'due_date_from_code', 'supplier_not_registered']),
    );
    const reads = await aiReads();
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ screen: 'finance_title', model: 'simulated', inputTokens: 6000, unitId: MCZ() });
    expect(reads[0]!.costMicroUsd).toBe(40_000n);
    const [audit] = await audits();
    expect(audit!.changes).toMatchObject({ source: 'ai', model: 'simulated', costMicroUsd: 40_000 });
    for (const secret of [LINE, OTHER_CNPJ, 'Escritório', 'escritório', 'NF 123']) {
      expect(JSON.stringify(audit)).not.toContain(secret);
    }
    const status = DocumentReadingStatusSchema.parse((await admin.get('/finance/titles/read-document/status')).body);
    expect(status).toEqual({
      aiEnabled: true,
      ocrEnabled: false,
      monthlyLimit: 300,
      usedThisMonth: 1,
      estimatedCostUsd: '0.04',
    });
  });

  it('o que a IA traz e não confere volta vazio, com o aviso', async () => {
    const wrongLine = `${LINE.slice(0, 46)}${String((Number(LINE[46]) + 1) % 10)}`;
    const draft = draftOf(
      await read(
        admin,
        syntheticPng({
          paymentCode: wrongLine,
          amount: 'cento e dez',
          dueOn: '2026-02-30',
          issuerCnpj: '11.111.111/1111-11',
        }),
        'image/png',
      ),
    );
    expect(draft).toMatchObject({ paymentCode: null, amount: null, dueOn: null, supplier: null, filled: [] });
    expect(draft.reading.warnings).toEqual(expect.arrayContaining(['code_invalid', 'nothing_found']));
  });

  it('recusa e indisponibilidade da IA: o rascunho volta com o aviso; a recusa cobra, a falha não', async () => {
    const refused = draftOf(await read(admin, syntheticPng({ simulate: 'refusal' }), 'image/png'));
    expect(refused.reading.source).toBe('local');
    expect(refused.reading.warnings).toContain('ai_refused');
    const down = draftOf(await read(admin, syntheticPng({ simulate: 'unavailable' }), 'image/png'));
    expect(down.reading.warnings).toContain('ai_unavailable');
    // Sem o marcador, a simulação não "lê" o arquivo (nunca um documento real fora de produção).
    const real = draftOf(await read(admin, syntheticPng(), 'image/png'));
    expect(real.reading.warnings).toContain('ai_unavailable');
    expect(await aiReads()).toHaveLength(1);
  });

  it('limites: 0 desliga a IA na rede, o do mês e o de 30 por hora por pessoa; a leitura grátis continua', async () => {
    const png = syntheticPng({ amount: '10.00' });
    const off = await admin.patch('/settings/security', { documentAiReadsPerMonth: 0 });
    expectStatus(off, 200);
    expect(draftOf(await read(admin, png, 'image/png')).reading.warnings).toContain('ai_disabled');
    expect(
      DocumentReadingStatusSchema.parse((await admin.get('/finance/titles/read-document/status')).body),
    ).toMatchObject({ aiEnabled: false, monthlyLimit: 0 });

    expectStatus(await admin.patch('/settings/security', { documentAiReadsPerMonth: 1 }), 200);
    expect(draftOf(await read(admin, png, 'image/png')).reading.source).toBe('ai');
    expect(draftOf(await read(admin, png, 'image/png')).reading.warnings).toContain('ai_network_limit');

    expectStatus(await admin.patch('/settings/security', { documentAiReadsPerMonth: 300 }), 200);
    const adminUserId = (
      await inT((tx) => tx.user.findFirstOrThrow({ where: { email: net.admin.email }, select: { id: true } }))
    ).id;
    await inT((tx) =>
      tx.usageCounter.upsert({
        where: {
          tenantId_userId_bucket_windowStart: {
            tenantId: net.tenantId,
            userId: adminUserId,
            bucket: 'document_ai_read',
            windowStart: hourWindowOf(t.clock.now()),
          },
        },
        update: { count: 30 },
        create: {
          tenantId: net.tenantId,
          userId: adminUserId,
          bucket: 'document_ai_read',
          windowStart: hourWindowOf(t.clock.now()),
          count: 30,
        },
      }),
    );
    expect(draftOf(await read(admin, png, 'image/png')).reading.warnings).toContain('ai_user_limit');
    // A leitura grátis do PDF não depende da IA.
    const local = draftOf(
      await read(admin, syntheticPdf({ lines: [`CNPJ ${formatCnpj(SUPPLIER_CNPJ)}`, LINE] }), 'application/pdf'),
    );
    expect(local).toMatchObject({ reading: { source: 'local', warnings: [] }, amount: '159.90', paymentCode: LINE });
    expect(await aiReads()).toHaveLength(1);
  });

  it('servidor sem IA: só a leitura grátis', async () => {
    await t.close();
    t = await createTestApp({ env: { DOCUMENT_READER: 'disabled' } });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const draft = draftOf(await read(admin, syntheticPng({ amount: '10.00' }), 'image/png'));
    expect(draft.reading.source).toBe('local');
    expect(draft.reading.warnings).toContain('ai_disabled');
    expect(
      DocumentReadingStatusSchema.parse((await admin.get('/finance/titles/read-document/status')).body).aiEnabled,
    ).toBe(false);
  });

  it('arquivo inválido, grande demais, sem a permissão ou fora da unidade', async () => {
    expectProblem(await read(admin, syntheticPng({}), 'application/pdf'), 422, 'document.file_invalid');
    expectProblem(await read(admin, Buffer.from('nada'), 'image/jpeg'), 422, 'document.file_invalid');
    expectProblem(await read(admin, Buffer.from('a;b\n1;2'), 'text/csv'), 422, 'document.file_invalid');
    const big = Buffer.concat([syntheticPdf(), Buffer.alloc(5 * 1024 * 1024)]);
    expect((await read(admin, big, 'application/pdf')).status).toBe(413);

    const roles = await systemRoleIds(owner, net.tenantId);
    const reception = (
      await createUser(t, admin, { memberships: [{ roleId: roles.reception, unitId: MCZ() }] }, { login: true })
    ).browser!;
    expectProblem(await read(reception, syntheticPdf(), 'application/pdf'), 403, 'access.forbidden');
    expect(await audits()).toEqual([]);
  });

  it('despesa fixa do fornecedor: o rascunho aponta o modelo e o título do mês para atualizar', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const finance = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
    const model = FinanceRecurringPayableSchema.parse(
      (
        await admin.post(
          '/finance/recurring-payables',
          {
            unitId: MCZ(),
            counterparty: { kind: 'supplier', supplierId },
            categoryId: expenseId,
            description: 'Manutenção mensal da câmara fria',
            amount: '150.00',
            firstDueOn: DUE,
          },
          chave(),
        )
      ).body,
    );
    const submitted = FinanceRecurringPayableSchema.parse(
      (await admin.post(`/finance/recurring-payables/${model.id}/submit`, { version: model.version }, chave())).body,
    );
    expectStatus(
      await finance.post(`/finance/recurring-payables/${model.id}/approve`, { version: submitted.version }, chave()),
      200,
    );
    const generated = await inT((tx) => tx.financeTitle.findFirstOrThrow({ where: { recurringId: model.id } }));
    const draft = draftOf(
      await read(admin, syntheticPdf({ lines: [`CNPJ ${formatCnpj(SUPPLIER_CNPJ)}`, LINE] }), 'application/pdf'),
    );
    expect(draft.recurringMatch).toEqual({
      recurringPayableId: model.id,
      description: 'Manutenção mensal da câmara fria',
      title: { id: generated.id, dueOn: DUE, amount: '150.00', version: generated.version },
    });
  });
});
