import { ItemNoteHintSchema, SupplierNoteHintSchema, SupplierSchema, VaccineProductSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { FULL_TAXES, nfeKey, nfeXml } from '../support/nfe.js';
import { chave } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/** Catálogo fiscal (ADR-0054 §10, contratos 0.69.0): classificação da apresentação e dados fiscais do fornecedor (sl_test). */
describe('catálogo fiscal (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let sup: Suprimentos;
  let matriz: string;
  let cnpj: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    matriz = net.units.find((u) => u.code === 'MCZ-01')!.id;
    admin = await signInAdmin(t, net);
    sup = await semearSuprimentos(admin, 'A', matriz, t.clock.now());
    cnpj = await inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: matriz }, select: { legalEntity: true } });
      return unit.legalEntity.cnpj;
    });
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const guardar = async (xml: string) => {
    const res = await admin.post(`/fiscal/nfe-documents?unitId=${matriz}`, Buffer.from(xml, 'utf8'), {
      headers: { 'Content-Type': 'application/xml' },
    });
    expectStatus(res, 201);
  };
  const sugestao = async (id = sup.apresentacaoId) =>
    ItemNoteHintSchema.parse((await admin.get(`/vaccine-products/${id}/note-hint`)).body).hint;

  it('a apresentação guarda NCM, CEST e classificação, com ou sem pontos; recusa o tamanho errado; audita', async () => {
    const url = `/vaccine-products/${sup.apresentacaoId}`;
    const antes = VaccineProductSchema.parse((await admin.get(url)).body);
    expect(antes).toMatchObject({ ncm: null, cest: null, taxClassCode: null });
    for (const campo of [{ ncm: '3002412' }, { cest: '123' }, { taxClassCode: '20' }, { ncm: 'abcdefgh' }])
      expectProblem(await admin.patch(url, { version: antes.version, ...campo }), 400, 'validation_failed');

    const res = await admin.patch(url, {
      version: antes.version,
      ncm: '3002.41.20',
      cest: '13.004.00',
      taxClassCode: '200009',
    });
    expectStatus(res, 200);
    const fiscal = { ncm: '30024120', cest: '1300400', taxClassCode: '200009' };
    expect(VaccineProductSchema.parse(res.body)).toMatchObject(fiscal);
    const evento = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { action: 'vaccine_product.updated' } }),
    );
    expect(evento.changes).toEqual({ before: { ncm: null, cest: null, taxClassCode: null }, after: fiscal });
  });

  it('o fornecedor guarda UF, inscrição estadual e regime', async () => {
    const url = `/suppliers/${sup.fornecedorId}`;
    const antes = SupplierSchema.parse((await admin.get(url)).body);
    expect(antes).toMatchObject({ uf: null, stateRegistration: null, taxRegime: null });
    expectProblem(await admin.patch(url, { version: antes.version, uf: 'XX' }), 400, 'validation_failed');
    expectProblem(await admin.patch(url, { version: antes.version, taxRegime: '9' }), 400, 'validation_failed');
    const fiscal = { uf: 'PE', stateRegistration: 'ISENTO', taxRegime: '1' } as const;
    const res = await admin.patch(url, { version: antes.version, ...fiscal });
    expectStatus(res, 200);
    expect(SupplierSchema.parse(res.body)).toMatchObject(fiscal);
  });

  it('a última nota em XML sugere os dados, pelo GTIN ou pelo recebimento, e nada é gravado sozinho', async () => {
    expect(await sugestao()).toBeNull();
    const doFornecedor = async () =>
      SupplierNoteHintSchema.parse((await admin.get(`/suppliers/${sup.fornecedorId}/note-hint`)).body).hint;
    expect(await doFornecedor()).toBeNull();

    const nota = { issuer: sup.fornecedorCnpj, recipient: cnpj };
    await guardar(
      nfeXml({ ...nota, number: 501, issuedOn: '2026-11-01', items: [{ gtin: sup.gtin, ncm: '30024110' }] }),
    );
    await guardar(
      nfeXml({
        ...nota,
        number: 500,
        issuedOn: '2026-12-01',
        items: [{ ncm: '90183119' }, { gtin: sup.gtin, taxes: FULL_TAXES }],
      }),
    );
    // Vale a nota emitida por último, não a de maior número; e o item do GTIN, não o primeiro.
    expect(await sugestao()).toEqual({
      noteNumber: 500,
      issuedOn: '2026-12-01',
      issuerName: 'Emitente Sintético Ltda',
      ncm: '30024120',
      cest: null,
      taxClassCode: '000001',
    });
    expect(await doFornecedor()).toMatchObject({
      noteNumber: 500,
      uf: 'AL',
      stateRegistration: '240000000',
      taxRegime: '3',
    });
    expect(
      VaccineProductSchema.parse((await admin.get(`/vaccine-products/${sup.apresentacaoId}`)).body).ncm,
    ).toBeNull();

    // Sem GTIN na nota: vale o item ligado ao recebimento.
    const dia = new Date(t.clock.now().getTime() - 86_400_000).toISOString().slice(0, 10);
    await guardar(nfeXml({ ...nota, number: 502, issuedOn: dia, items: [{ ncm: '11111111' }, { ncm: '30024190' }] }));
    expect((await sugestao())?.noteNumber).toBe(500);
    const entrada = await admin.post(
      '/stock/receipts',
      {
        unitId: matriz,
        supplierId: sup.fornecedorId,
        invoice: {
          accessKey: nfeKey(sup.fornecedorCnpj, 502),
          number: 502,
          series: 1,
          issuedOn: dia,
          issuerCnpj: sup.fornecedorCnpj,
          recipientCnpj: cnpj,
          total: '200.00',
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Compra sintética',
        items: [2, null].map((invoiceItemNumber, index) => ({
          productId: sup.apresentacaoId,
          commercialUnit: 'dose',
          quantity: 10,
          invoiceItemNumber,
          costs: { product: '100.00' },
          lots: [{ lotNumber: `NF${String(index)}`, expiresOn: '2028-01-31', doses: 10 }],
        })),
      },
      chave(),
    );
    expectStatus(entrada, 201);
    expect(await sugestao()).toMatchObject({ noteNumber: 502, ncm: '30024190' });
  });

  it('só quem gere o cadastro vê a sugestão', async () => {
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    for (const url of [`/vaccine-products/${sup.apresentacaoId}/note-hint`, `/suppliers/${sup.fornecedorId}/note-hint`])
      expectProblem(await gerente.get(url), 403, 'access.forbidden');
  });
});
