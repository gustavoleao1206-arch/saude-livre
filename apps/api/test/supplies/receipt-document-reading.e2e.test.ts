import {
  DocumentReadingStatusSchema,
  formatCnpj,
  nfeAccessKeyCheckDigit,
  StockReceiptDocumentDraftSchema,
  StockReceiptSchema,
  UNIT_HEADER,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { cnpjFrom, createUser, expectNoInternalFields, signInAdmin, systemRoleIds, unitId } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { syntheticPdf, syntheticPng } from '../support/documents.js';
import { chave } from '../support/patients.js';
import { gtinValido } from '../support/supplies.js';

const DAY = 86_400_000;
const SUPPLIER_CNPJ = '11444777000161';
const OTHER_CNPJ = cnpjFrom('667778880001');
const GTIN = gtinValido('789100031550');
const ANVISA = '1234567890123';

/**
 * ADR-0037, etapa 2: a leitura da DANFE pela foto ou pelo PDF no recebimento de estoque, com documentos SINTÉTICOS
 * (CNPJs e chaves inventados, só com os dígitos verificadores certos) e a IA simulada (sem chamada externa). A leitura
 * só devolve o rascunho do recebimento: nada é recebido; o custo da IA fica em `document_ai_reads` e a auditoria nunca
 * guarda o conteúdo.
 */
describe('ADR-0037 etapa 2: leitura da DANFE no recebimento (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let supplierId: string;
  let productId: string;
  let legalCnpj: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const read = (b: TestBrowser, file: Buffer, type: string, unit = MCZ()) =>
    b.post('/stock/receipts/read-document', file, { headers: { 'Content-Type': type, [UNIT_HEADER]: unit } });
  const draftOf = (res: { status: number; body: unknown }) => {
    expectStatus(res as never, 200);
    return StockReceiptDocumentDraftSchema.parse(res.body);
  };
  const aiReads = () => inT((tx) => tx.documentAiRead.findMany({ orderBy: { readAt: 'asc' } }));
  const audits = () =>
    inT((tx) => tx.auditEvent.findMany({ where: { action: 'document.read' }, orderBy: { occurredAt: 'asc' } }));

  /** A emissão (ontem) e a chave da nota no mesmo mês, como na nota de verdade. */
  const issued = () => new Date(start.getTime() - DAY).toISOString().slice(0, 10);
  const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  const keyOf = (number: number, cnpj = SUPPLIER_CNPJ) => {
    const day = issued();
    const first43 = `27${day.slice(2, 4)}${day.slice(5, 7)}${cnpj}55001${String(number).padStart(9, '0')}112345678`;
    return first43 + String(nfeAccessKeyCheckDigit(first43));
  };
  /** Como a chave sai impressa na DANFE: em grupos de 4. */
  const printed = (key: string) => key.replace(/(\d{4})(?=\d)/g, '$1 ');
  const expiryYear = () => String(start.getUTCFullYear() + 2);

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    legalCnpj = await inT(async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: MCZ() }, select: { legalEntityId: true } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });
    const supplier = await admin.post(
      '/suppliers',
      { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' },
      chave(),
    );
    expectStatus(supplier, 201);
    supplierId = (supplier.body as { id: string }).id;
    const vaccine = await admin.post('/vaccines', { name: 'Hepatite B', route: 'intramuscular' }, chave());
    expectStatus(vaccine, 201);
    const product = await admin.post(
      '/vaccine-products',
      {
        vaccineId: (vaccine.body as { id: string }).id,
        manufacturer: 'Fabricante Fictício',
        tradeName: 'Hepatite B 10 doses',
        anvisaRegistration: ANVISA,
        gtin: GTIN,
        dosesPerVial: 10,
        vialsPerPack: 1,
        openVialHours: 6,
      },
      chave(),
    );
    expectStatus(product, 201);
    productId = (product.body as { id: string }).id;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('PDF: a chave vem do texto, os itens e os lotes da IA (simulada); o rascunho vira o recebimento de sempre', async () => {
    const key = keyOf(1001);
    const pdf = syntheticPdf({
      lines: [
        'DANFE - Documento Auxiliar da Nota Fiscal Eletronica',
        'CHAVE DE ACESSO',
        printed(key),
        `Emitente: Distribuidora Ficticia - CNPJ ${formatCnpj(SUPPLIER_CNPJ)}`,
        `Destinatario: Saude Livre - CNPJ ${formatCnpj(legalCnpj)}`,
      ],
      ai: {
        kind: 'nfe',
        number: '000.001.001',
        series: '001',
        issuedOn: brDate(issued()),
        issuerName: 'Distribuidora Fictícia Ltda',
        issuerCnpj: formatCnpj(SUPPLIER_CNPJ),
        recipientCnpj: formatCnpj(legalCnpj),
        total: '200,00',
        items: [
          {
            description: 'VACINA HEPATITE B 10 DOSES FR - LOTE AB1 VAL 12/' + expiryYear(),
            gtin: GTIN,
            commercialUnit: 'fr',
            quantity: '2,0000',
            unitPrice: '100,0000000000',
            productValue: '200,00',
            lots: [
              { lotNumber: 'ab 1', quantity: '1,0000', manufacturedOn: '01/2026', expiresOn: `12/${expiryYear()}` },
              { lotNumber: 'AB2', quantity: '1', expiresOn: `${expiryYear()}-12-31` },
            ],
          },
        ],
        installments: [{ number: '001', dueOn: brDate(issued()).replace(/^\d\d/, '28'), amount: '200,00' }],
      },
    });
    const draft = draftOf(await read(admin, pdf, 'application/pdf'));
    const expires = `${expiryYear()}-12-31`;
    expect(draft).toEqual({
      reading: { source: 'ai', kind: 'nfe', warnings: [] },
      nfe: {
        accessKey: key,
        number: 1001,
        series: 1,
        issuedOn: issued(),
        issuerCnpj: SUPPLIER_CNPJ,
        issuerName: 'Distribuidora Fictícia Ltda',
        recipientCnpj: legalCnpj,
        total: '200.00',
        items: [
          {
            itemNumber: 1,
            gtin: GTIN,
            description: `VACINA HEPATITE B 10 DOSES FR - LOTE AB1 VAL 12/${expiryYear()}`,
            anvisaCode: null,
            commercialUnitText: 'FR',
            quantity: '2',
            unitPrice: '100',
            productValue: '200.00',
            discount: '0.00',
            freight: '0.00',
            insurance: '0.00',
            other: '0.00',
            ipi: '0.00',
            icmsSt: '0.00',
            lots: [
              { lotNumber: 'AB1', quantity: '1', manufacturedOn: '2026-01-01', expiresOn: expires },
              { lotNumber: 'AB2', quantity: '1', manufacturedOn: null, expiresOn: expires },
            ],
          },
        ],
        installments: [{ number: '001', dueOn: `${issued().slice(0, 8)}28`, amount: '200.00' }],
        warnings: [],
      },
      productSuggestions: [{ itemNumber: 1, productId }],
    });

    // O custo da IA fica registrado; a auditoria diz o que aconteceu, nunca o que foi lido.
    const reads = await aiReads();
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ screen: 'stock_receipt', model: 'simulated', unitId: MCZ() });
    const [audit] = await audits();
    expect(audit).toMatchObject({ outcome: 'success', entityType: 'document', unitId: MCZ() });
    expect(audit!.changes).toMatchObject({
      screen: 'stock_receipt',
      fileType: 'application/pdf',
      bytes: pdf.length,
      source: 'ai',
      kind: 'nfe',
      keyRead: true,
      items: 1,
      lots: 2,
      model: 'simulated',
      costMicroUsd: 40_000,
    });
    const stored = JSON.stringify(audit);
    for (const secret of [key, SUPPLIER_CNPJ, legalCnpj, 'AB1', 'HEPATITE', 'Fictícia']) {
      expect(stored).not.toContain(secret);
    }
    // Nada foi recebido pela leitura.
    expect(await inT((tx) => tx.stockReceipt.count())).toBe(0);

    // O rascunho, conferido, vira o recebimento pela rota de sempre.
    const item = draft.nfe.items[0]!;
    const received = await admin.post(
      '/stock/receipts',
      {
        unitId: MCZ(),
        supplierId,
        invoice: {
          accessKey: draft.nfe.accessKey,
          number: draft.nfe.number,
          series: draft.nfe.series,
          issuedOn: draft.nfe.issuedOn,
          issuerCnpj: draft.nfe.issuerCnpj,
          recipientCnpj: draft.nfe.recipientCnpj,
          total: draft.nfe.total,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Urgência sintética',
        items: [
          {
            productId: draft.productSuggestions[0]!.productId,
            commercialUnit: 'vial',
            quantity: Number(item.quantity),
            costs: { product: item.productValue },
            lots: item.lots.map((l) => ({
              lotNumber: l.lotNumber,
              expiresOn: l.expiresOn,
              doses: Number(l.quantity) * 10,
            })),
          },
        ],
      },
      chave(),
    );
    expectStatus(received, 201);
    expect(StockReceiptSchema.parse(received.body).items[0]!.lots.map((l) => l.lot.lotNumber)).toEqual(['AB1', 'AB2']);
  });

  it('foto: a chave da IA vale se passar nos dígitos; número, série e emitente da chave valem mais que os lidos', async () => {
    const key = keyOf(2002);
    const png = syntheticPng({
      kind: 'nfe',
      accessKey: printed(key),
      number: '999',
      series: '1',
      issuedOn: '2020-01-15',
      issuerCnpj: formatCnpj(OTHER_CNPJ),
      total: '1.234,50',
      items: [
        {
          description: 'Imunizante sem nome no cadastro',
          anvisaCode: ANVISA,
          commercialUnit: 'CX',
          quantity: '3',
          unitPrice: '411,50',
          lots: [{ lotNumber: 'XY9', expiresOn: null }],
        },
      ],
    });
    const draft = draftOf(await read(admin, png, 'image/png'));
    expect(draft.reading).toMatchObject({ source: 'ai', kind: 'nfe' });
    expect(draft.reading.warnings).toEqual(expect.arrayContaining(['nfe_fields_from_key', 'nfe_lots_incomplete']));
    expect(draft.reading.warnings).not.toContain('nfe_key_missing');
    expect(draft.nfe).toMatchObject({
      accessKey: key,
      number: 2002,
      series: 1,
      issuerCnpj: SUPPLIER_CNPJ,
      // Sem o nome lido, o do fornecedor cadastrado; a emissão fora do mês da chave volta vazia.
      issuerName: 'Distribuidora Fictícia Ltda',
      issuedOn: '',
      total: '1234.50',
      // O destinatário não lido: o da unidade que recebe.
      recipientCnpj: legalCnpj,
    });
    expect(draft.nfe.items[0]).toMatchObject({
      gtin: null,
      anvisaCode: ANVISA,
      quantity: '3',
      // Sem o valor do produto: a quantidade × o preço.
      productValue: '1234.50',
      lots: [{ lotNumber: 'XY9', quantity: '3', manufacturedOn: null, expiresOn: '' }],
    });
    expect(draft.nfe.warnings).toEqual(
      expect.arrayContaining([
        'A data de emissão lida não confere com a chave de acesso: digite-a.',
        'Item 1: confira o lote e a validade.',
      ]),
    );
    // Pelo registro na ANVISA.
    expect(draft.productSuggestions).toEqual([{ itemNumber: 1, productId }]);
  });

  it('o que a IA traz e não confere volta vazio, com o aviso; o produto pelo nome quando só um bate', async () => {
    const wrongKey = keyOf(3003).slice(0, 43) + String((Number(keyOf(3003)[43]) + 1) % 10);
    const draft = draftOf(
      await read(
        admin,
        syntheticPng({
          kind: 'nfe',
          accessKey: wrongKey,
          number: 'três',
          issuerCnpj: '11.111.111/1111-11',
          recipientCnpj: formatCnpj(OTHER_CNPJ),
          total: 'duzentos',
          items: [
            {
              description: 'Vacina Hepatite B 10 doses (fictícia)',
              // GTIN com o dígito verificador errado.
              gtin: GTIN.slice(0, 12) + String((Number(GTIN[12]) + 1) % 10),
              quantity: 'dois',
              lots: [
                { lotNumber: 'LOTE Ç', quantity: '1', expiresOn: '31/02/2027' },
                { lotNumber: 'OK1', quantity: null, expiresOn: '2027-06' },
              ],
            },
          ],
          installments: [{ number: '1', dueOn: 'amanhã', amount: '10,00' }],
        }),
        'image/png',
      ),
    );
    expect(draft.reading.warnings).toEqual(expect.arrayContaining(['nfe_key_missing', 'nfe_lots_incomplete']));
    expect(draft.nfe).toMatchObject({
      accessKey: '',
      number: 0,
      series: 0,
      issuerCnpj: '',
      issuerName: '',
      recipientCnpj: legalCnpj,
      total: '0.00',
      installments: [],
    });
    expect(draft.nfe.items[0]).toMatchObject({
      gtin: null,
      quantity: '0',
      productValue: '0.00',
      lots: [
        { lotNumber: '', quantity: '1', expiresOn: '' },
        { lotNumber: 'OK1', quantity: '0', expiresOn: '2027-06-30' },
      ],
    });
    expect(draft.nfe.warnings).toEqual(
      expect.arrayContaining([
        'Item 1: a quantidade não foi lida.',
        'O valor total da nota não foi lido.',
        'Alguma duplicata não foi lida por inteiro: confira as parcelas na nota.',
      ]),
    );
    expect(draft.productSuggestions).toEqual([{ itemNumber: 1, productId }]);
  });

  it('documento que não é nota, recusa e indisponibilidade: o rascunho volta com o aviso; a recusa cobra, a falha não', async () => {
    const boleto = draftOf(await read(admin, syntheticPng({ kind: 'boleto' }), 'image/png'));
    expect(boleto.reading).toMatchObject({ source: 'ai', kind: 'boleto' });
    expect(boleto.reading.warnings).toEqual(
      expect.arrayContaining(['not_an_invoice', 'nfe_key_missing', 'nfe_items_missing', 'nothing_found']),
    );
    expect(boleto.productSuggestions).toEqual([]);
    const refused = draftOf(await read(admin, syntheticPng({ simulate: 'refusal' }), 'image/png'));
    expect(refused.reading.source).toBe('local');
    expect(refused.reading.warnings).toContain('ai_refused');
    const down = draftOf(await read(admin, syntheticPng({ simulate: 'unavailable' }), 'image/png'));
    expect(down.reading.warnings).toContain('ai_unavailable');
    // Sem o marcador, a simulação não "lê" o arquivo (nunca um documento real fora de produção).
    const real = draftOf(await read(admin, syntheticPng(), 'image/png'));
    expect(real.reading.warnings).toContain('ai_unavailable');
    expect((await aiReads()).map((r) => r.screen)).toEqual(['stock_receipt', 'stock_receipt']);
  });

  it('limites: 0 desliga a IA e o do mês vale para as duas telas; a chave do PDF continua de graça', async () => {
    const key = keyOf(4004);
    const pdf = syntheticPdf({
      lines: ['CHAVE DE ACESSO', printed(key), `CNPJ ${formatCnpj(SUPPLIER_CNPJ)}`],
      ai: { kind: 'nfe', items: [] },
    });
    expectStatus(await admin.patch('/settings/security', { documentAiReadsPerMonth: 0 }), 200);
    const off = draftOf(await read(admin, pdf, 'application/pdf'));
    expect(off).toMatchObject({
      reading: { source: 'local', kind: 'nfe' },
      nfe: {
        accessKey: key,
        number: 4004,
        series: 1,
        issuerCnpj: SUPPLIER_CNPJ,
        issuerName: 'Distribuidora Fictícia Ltda',
      },
    });
    expect(off.reading.warnings).toEqual(expect.arrayContaining(['ai_disabled', 'nfe_items_missing']));
    expect(
      DocumentReadingStatusSchema.parse((await admin.get('/stock/receipts/read-document/status')).body),
    ).toMatchObject({ aiEnabled: false, monthlyLimit: 0 });

    // O limite do mês é da rede: a leitura de uma conta a pagar conta também.
    expectStatus(await admin.patch('/settings/security', { documentAiReadsPerMonth: 1 }), 200);
    const finance = await admin.post('/finance/titles/read-document', syntheticPng({ amount: '10.00' }), {
      headers: { 'Content-Type': 'image/png', [UNIT_HEADER]: MCZ() },
    });
    expectStatus(finance, 200);
    expect(draftOf(await read(admin, pdf, 'application/pdf')).reading.warnings).toContain('ai_network_limit');
    expect(DocumentReadingStatusSchema.parse((await admin.get('/stock/receipts/read-document/status')).body)).toEqual({
      aiEnabled: true,
      monthlyLimit: 1,
      usedThisMonth: 1,
      estimatedCostUsd: '0.04',
      ocrEnabled: false,
    });
  });

  it('servidor sem IA: só a leitura grátis', async () => {
    await t.close();
    t = await createTestApp({ env: { DOCUMENT_READER: 'disabled' } });
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const draft = draftOf(await read(admin, syntheticPng({ kind: 'nfe' }), 'image/png'));
    expect(draft.reading).toMatchObject({ source: 'local', kind: 'other' });
    expect(draft.reading.warnings).toEqual(expect.arrayContaining(['ai_disabled', 'nfe_key_missing']));
    expect(
      DocumentReadingStatusSchema.parse((await admin.get('/stock/receipts/read-document/status')).body).aiEnabled,
    ).toBe(false);
  });

  it('arquivo inválido, grande demais, sem a permissão ou fora da unidade', async () => {
    expectProblem(await read(admin, syntheticPng({}), 'application/pdf'), 422, 'document.file_invalid');
    expectProblem(await read(admin, Buffer.from('nada'), 'image/jpeg'), 422, 'document.file_invalid');
    expectProblem(await read(admin, Buffer.from('<nfeProc/>'), 'application/xml'), 422, 'document.file_invalid');
    const big = Buffer.concat([syntheticPdf(), Buffer.alloc(5 * 1024 * 1024)]);
    expect((await read(admin, big, 'application/pdf')).status).toBe(413);

    const roles = await systemRoleIds(owner, net.tenantId);
    const reception = (
      await createUser(t, admin, { memberships: [{ roleId: roles.reception, unitId: MCZ() }] }, { login: true })
    ).browser!;
    expectProblem(await read(reception, syntheticPdf(), 'application/pdf'), 403, 'access.forbidden');
    // O Aplicador recebe na própria unidade, não na de outra.
    const vaccinator = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: MCZ() }] }, { login: true })
    ).browser!;
    expectStatus(await read(vaccinator, syntheticPdf(), 'application/pdf'), 200);
    expectProblem(
      await read(vaccinator, syntheticPdf(), 'application/pdf', unitId(net, 'REC-01')),
      403,
      'access.unit_not_allowed',
    );
    expectStatus(await vaccinator.get('/stock/receipts/read-document/status'), 200);
    expectProblem(await reception.get('/stock/receipts/read-document/status'), 403, 'access.forbidden');
    expect(await audits()).toHaveLength(1);
  });
});
