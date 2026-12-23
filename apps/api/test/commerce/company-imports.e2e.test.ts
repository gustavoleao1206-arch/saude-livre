import {
  ClientCompanySchema,
  CompaniesSummarySchema,
  CompanyContractSchema,
  CompanyHistorySchema,
  CONTRACT_DOCUMENT_NAME_HEADER,
  CONTRACT_DOCUMENT_TYPE,
  type ContractImport,
  ContractDocumentListSchema,
  ContractImportPageSchema,
  ContractImportSchema,
  ContractImportUploadResultSchema,
  type ImportField,
  type ImportFieldKey,
  type ImportPriceRow,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { DocumentOcr } from '../../src/core/documents/document-ocr.js';
import { ContractImportQueueService } from '../../src/modules/companies/contract-import-queue.service.js';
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
import {
  type Block,
  type CorporateOptions,
  contractPdf,
  corporateContract,
  digitalContract,
  formatted,
  recognizedPages,
  SAMPLE_CLIENT,
} from '../support/contract-documents.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/** Os mesmos CNPJs da rede de demonstração: matriz e, criada aqui, a filial. */
const MATRIZ = '11222333000181';
const FILIAL = cnpjFrom('112223330002');
const CLINIC = { name: 'Rede Demo Vacinas Nordeste Ltda', cnpj: MATRIZ };

/** O reconhecimento de imagem de mentira: devolve as folhas combinadas, na ordem em que o PDF as traz. */
class FakeOcr {
  enabled = false;
  pages: ReturnType<typeof recognizedPages> = [];
  /** As folhas que não ficam prontas a tempo. */
  late = new Set<number>();
  /** O que acontece enquanto uma folha é lida. */
  during: (() => Promise<void>) | null = null;
  calls = 0;
  private next = 0;
  use(blocks: readonly Block[]): Buffer {
    this.pages = recognizedPages(blocks);
    this.enabled = true;
    this.next = 0;
    return contractPdf(this.pages.map(() => ({ jpeg: JPEG, width: 1240, height: 1754 })));
  }
  async read(): Promise<unknown> {
    const at = this.next++ % Math.max(this.pages.length, 1);
    this.calls += 1;
    await this.during?.();
    if (this.late.has(at)) return { ok: false, reason: 'timeout' };
    return this.pages[at] ? { ok: true, page: this.pages[at] } : { ok: false, reason: 'unavailable' };
  }
}
/** Um JPEG mínimo só para a folha escaneada existir: quem "lê" é o reconhecimento de mentira. */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z',
  'base64',
);

const TABLE = (rows: readonly (readonly string[])[], header = ['Vacina', 'Preço do convênio']): Block => ({
  table: { columns: [60, 400], header, rows },
});

describe('ADR-0067: importação do contrato em PDF (documentos fictícios)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let queue: ContractImportQueueService;
  const ocr = new FakeOcr();

  const SERRARIA = () => unitId(net, 'MCZ-01');
  const PONTA_VERDE = () => unitId(net, 'REC-01');
  const rows = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);

  const send = (who: TestBrowser, data: Buffer, name: string, query = '') =>
    who.post(`/company-contract-imports/files${query}`, data, {
      headers: {
        'Content-Type': CONTRACT_DOCUMENT_TYPE,
        [CONTRACT_DOCUMENT_NAME_HEADER]: encodeURIComponent(name),
      },
    });
  const upload = async (data: Buffer, name = 'Contrato fictício.pdf', query = '') => {
    const res = await send(admin, data, name, query);
    expectStatus(res, 200);
    return ContractImportUploadResultSchema.parse(res.body);
  };
  const get = async (id: string): Promise<ContractImport> => {
    const res = await admin.get(`/company-contract-imports/${id}`);
    expectStatus(res, 200);
    return ContractImportSchema.parse(res.body);
  };
  /** Envia, lê e devolve a revisão. */
  const read = async (data: Buffer, name?: string, query?: string): Promise<ContractImport> => {
    const { importId } = await upload(data, name, query);
    await queue.runOnce();
    return get(importId);
  };
  const patch = async (review: ContractImport, body: object): Promise<ContractImport> => {
    const res = await admin.patch(`/company-contract-imports/${review.id}`, { version: review.version, ...body });
    expectStatus(res, 200);
    return ContractImportSchema.parse(res.body);
  };
  const confirm = async (review: ContractImport, key = chave()): Promise<ContractImport> => {
    const res = await admin.post(`/company-contract-imports/${review.id}/confirm`, { version: review.version }, key);
    expectStatus(res, 200);
    return ContractImportSchema.parse(res.body);
  };
  const contract = async (id: string) =>
    CompanyContractSchema.parse((await admin.get(`/company-contracts/${id}`)).body);
  const field = (r: ContractImport, key: ImportFieldKey): ImportField => r.fields.find((f) => f.key === key)!;
  const value = (r: ContractImport, key: ImportFieldKey) => field(r, key).value;
  const line = (r: ContractImport, name: string): ImportPriceRow =>
    r.prices.find((p) => p.itemName === name || p.description === name)!;
  const priceInput = (row: ImportPriceRow, change: object = {}) => ({
    id: row.id,
    itemKind: row.itemKind,
    itemId: row.itemId,
    description: row.description,
    unitId: row.unitId,
    quantity: row.quantity,
    price: row.price,
    listPrice: row.listPrice,
    discountPercent: row.discountPercent,
    paymentMethod: row.paymentMethod,
    removed: row.removed,
    ...change,
  });
  const vaccines = (names: readonly string[], cardGroup: string | null = null) =>
    rows(async (tx) => {
      const made = [];
      for (const name of names)
        made.push(
          await tx.vaccine.create({
            data: { tenantId: net.tenantId, name, nameKey: name.toLowerCase(), route: 'intramuscular', cardGroup },
          }),
        );
      return new Map(made.map((v) => [v.name, v.id]));
    });
  const pdf = (options: CorporateOptions = {}, client = SAMPLE_CLIENT) =>
    digitalContract(corporateContract({ client, clinic: CLINIC }, options));
  /** Nada de caixa, estoque, contas nem nota: a importação só cadastra. */
  const movements = () =>
    rows(async (tx) => ({
      caixa: await tx.cashSession.count(),
      estoque: await tx.stockMovement.count(),
      financeiro: await tx.financeMovement.count(),
      contas: await tx.financeTitle.count(),
      notas: await tx.fiscalDocument.count(),
      vendas: await tx.sale.count(),
    }));

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    ocr.enabled = false;
    ocr.pages = [];
    ocr.late.clear();
    ocr.during = null;
    ocr.calls = 0;
    t = await createTestApp({ overrides: [{ provide: DocumentOcr, useValue: ocr }] });
    net = await seedNetwork(owner, t.clock.now());
    await rows(async (tx) => {
      const filial = await tx.legalEntity.create({
        data: { tenantId: net.tenantId, cnpj: FILIAL, corporateName: 'Rede Demo Vacinas Nordeste Ltda' },
      });
      await tx.unit.update({ where: { id: SERRARIA() }, data: { name: 'Demo Serraria', district: 'Serraria' } });
      await tx.unit.update({
        where: { id: PONTA_VERDE() },
        data: { name: 'Demo Ponta Verde', district: 'Ponta Verde', city: 'Maceió', uf: 'AL', legalEntityId: filial.id },
      });
    });
    admin = await signInAdmin(t, net);
    queue = t.app.get(ContractImportQueueService);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(() => owner.$disconnect());

  // ---------------------------------------------------------------- cenário 1

  it('1: empresa nova, contrato digital e tabela em duas folhas: um fluxo cria empresa, contrato e preços', async () => {
    const names = Array.from({ length: 40 }, (_, i) => `Vacina Exemplo ${String(i + 1).padStart(2, '0')}`);
    await vaccines(names);
    const before = await movements();
    const sent = await upload(pdf(), 'Convênio Horizonte.pdf');
    expect(sent).toMatchObject({ duplicate: false, status: 'reading' });
    // Antes da leitura, nada de campo inventado, e confirmar não passa.
    const waiting = await get(sent.importId);
    expect(waiting.documents[0]).toMatchObject({ fileName: 'Convênio Horizonte.pdf', status: 'queued', pagesRead: 0 });
    expect(waiting.fields.filter((f) => f.origin === 'document')).toEqual([]);
    expectProblem(
      await admin.post(`/company-contract-imports/${sent.importId}/confirm`, { version: waiting.version }, chave()),
      409,
      'contract_import.still_reading',
    );

    expect(await queue.runOnce()).toBe(1);
    const review = await get(sent.importId);
    expect(review.status).toBe('review');
    const doc = review.documents[0]!;
    expect(doc).toMatchObject({ kind: 'contract', status: 'read', problem: null, pagesFromImage: 0 });
    expect(doc.pagesRead).toBe(doc.pages);
    expect(value(review, 'cnpj')).toBe(SAMPLE_CLIENT.cnpj);
    expect(value(review, 'corporateName')).toBe(SAMPLE_CLIENT.name);
    expect(value(review, 'externalNumber')).toBe('045/2026');
    expect(value(review, 'startsOn')).toBe('2027-01-01');
    expect(value(review, 'endsOn')).toBe('2027-12-31');
    expect(value(review, 'payer')).toBe('company');
    expect(value(review, 'paymentTermDays')).toBe('28');
    expect(value(review, 'lateFinePercent')).toBe('2.00');
    expect(value(review, 'adjustmentIndex')).toBe('IPCA');
    expect(value(review, 'unitIds')?.split(',').sort()).toEqual([SERRARIA(), PONTA_VERDE()].sort());
    expect(value(review, 'receivingUnitId')).toBe(SERRARIA());
    expect(value(review, 'unitId')).toBe(SERRARIA());
    // Cada campo lido aponta o documento, a página, o trecho e o lugar na folha.
    for (const f of review.fields.filter((x) => x.origin === 'document')) {
      expect(f.source, f.key).toMatchObject({ documentId: doc.id });
      expect(f.source!.quote.length).toBeGreaterThan(0);
      expect(f.source!.boxes.length, f.key).toBeGreaterThan(0);
    }
    // O padrão do sistema não se passa por informação do contrato.
    expect(field(review, 'installments')).toMatchObject({ value: '1', origin: 'system', source: null });
    expect(review.prices).toHaveLength(40);
    expect(new Set(review.prices.map((p) => p.source?.page)).size).toBeGreaterThan(1);
    expect(review.prices.every((p) => p.change === 'added' && p.itemId !== null && !p.blocking)).toBe(true);
    expect(review.blockers).toEqual([]);
    expect(review.plan).toMatchObject({ company: 'create', contract: 'create', prices: { added: 40 } });
    expect(await rows((tx) => tx.clientCompany.count())).toBe(0);

    const key = chave();
    const done = await confirm(review, key);
    expect(done).toMatchObject({ status: 'confirmed', result: { amendmentId: null } });
    const made = await contract(done.result!.contractId);
    expect(made).toMatchObject({
      status: 'draft',
      externalNumber: '045/2026',
      payer: 'company',
      paymentTermDays: 28,
      startsOn: '2027-01-01',
      endsOn: '2027-12-31',
    });
    expect(made.units.map((u) => u.id).sort()).toEqual([SERRARIA(), PONTA_VERDE()].sort());
    expect(made.priceTables).toHaveLength(1);
    expect(made.priceTables[0]!.items).toHaveLength(40);
    expect(made.priceTables[0]!.items[0]).toMatchObject({ price: '90.00' });
    // Na tabela gravada, cada linha guarda a página do PDF de onde saiu.
    const stored = await rows((tx) =>
      tx.companyContractPriceItem.findMany({ select: { documentId: true, documentPage: true } }),
    );
    expect(stored.every((r) => r.documentId === doc.id && r.documentPage !== null)).toBe(true);
    const company = ClientCompanySchema.parse((await admin.get(`/client-companies/${done.result!.companyId}`)).body);
    expect(company).toMatchObject({
      cnpj: SAMPLE_CLIENT.cnpj,
      address: { street: 'Avenida das Indústrias', number: '1500', city: 'Maceió', uf: 'AL', postalCode: '57082000' },
    });

    // Cliques repetidos, com a mesma chave ou com outra: o mesmo contrato.
    expect((await confirm(review, key)).result).toEqual(done.result);
    expect((await confirm(done)).result).toEqual(done.result);
    expect(await rows((tx) => tx.companyContract.count())).toBe(1);
    expect(await movements()).toEqual(before);

    const documents = ContractDocumentListSchema.parse(
      (await admin.get(`/company-contracts/${made.id}/documents`)).body,
    );
    expect(documents.items).toMatchObject([
      { document: { id: doc.id, fileName: 'Convênio Horizonte.pdf' }, contractId: made.id },
    ]);
    const file = await admin.get(`/company-contracts/documents/${doc.id}/file`, { binary: true });
    expectStatus(file, 200);
    expect(Buffer.compare(file.body as Buffer, pdf())).toBe(0);
    expect(file.headers['cache-control']).toBe('no-store');
    const history = CompanyHistorySchema.parse((await admin.get(`/company-contracts/${made.id}/history`)).body);
    expect(history.items.length).toBeGreaterThan(0);
  });

  // ---------------------------------------------------------------- cenário 2

  it('2: empresa que já existe, PDF escaneado, CNPJ da clínica antes e endereço incompleto: vincula sem estragar', async () => {
    await vaccines(['Hepatite B']);
    const address = {
      postalCode: '57082000',
      street: 'Avenida das Indústrias',
      number: '1500',
      complement: 'Galpão 3',
      district: 'Distrito Industrial',
      city: 'Maceió',
      uf: 'AL',
    };
    const res = await admin.post(
      '/client-companies',
      { cnpj: SAMPLE_CLIENT.cnpj, corporateName: SAMPLE_CLIENT.name, tradeName: 'Horizonte', address },
      chave(),
    );
    expectStatus(res, 201);
    const company = ClientCompanySchema.parse(res.body);
    const blocks: Block[] = [
      { title: 'CONTRATO DE PRESTAÇÃO DE SERVIÇOS DE VACINAÇÃO Nº 12/2026' },
      `CONTRATADA: ${CLINIC.name}, inscrita no CNPJ sob o nº ${formatted(CLINIC.cnpj)}, com sede na Rua das Flores, nº 10, Bairro Serraria, Maceió/AL.`,
      `CONTRATANTE: ${SAMPLE_CLIENT.name}, inscrita no CNPJ sob o nº ${formatted(SAMPLE_CLIENT.cnpj)}, com sede em Maceió/AL.`,
      'O presente contrato vigorará de 01/01/2027 a 31/12/2027.',
      'Os serviços serão faturados mensalmente contra a CONTRATANTE, no prazo de 30 (trinta) dias.',
      { title: 'TABELA DE PREÇOS' },
      TABLE([['Hepatite B', 'R$ 95,00']]),
    ];
    const review = await read(ocr.use(blocks));
    expect(review.documents[0]).toMatchObject({ status: 'read', problem: null });
    expect(review.documents[0]!.pagesFromImage).toBe(review.documents[0]!.pages);
    expect(review.company).toMatchObject({ id: company.id, cnpj: SAMPLE_CLIENT.cnpj });
    expect(review.parties.find((p) => p.cnpj === MATRIZ)).toMatchObject({ ours: true, role: 'provider' });
    expect(field(review, 'street')).toMatchObject({ value: address.street, origin: 'registered' });
    expect(review.plan).toMatchObject({ company: 'link', companyChanges: [] });
    expect(review.blockers).toEqual([]);
    const done = await confirm(review);
    expect(done.result!.companyId).toBe(company.id);
    const after = ClientCompanySchema.parse((await admin.get(`/client-companies/${company.id}`)).body);
    expect(after).toMatchObject({ address, tradeName: 'Horizonte', version: company.version });
    expect(await rows((tx) => tx.clientCompany.count())).toBe(1);
  });

  it('2: o dado diferente do cadastro aparece ao lado, e só muda se a pessoa escolher', async () => {
    const made = await admin.post(
      '/client-companies',
      { cnpj: SAMPLE_CLIENT.cnpj, corporateName: 'Metalúrgica Horizonte Antiga Ltda.' },
      chave(),
    );
    const companyId = ClientCompanySchema.parse(made.body).id;
    let review = await read(pdf({ annex: false }));
    expect(field(review, 'corporateName')).toMatchObject({
      value: 'Metalúrgica Horizonte Antiga Ltda.',
      origin: 'registered',
      registered: 'Metalúrgica Horizonte Antiga Ltda.',
      extracted: SAMPLE_CLIENT.name,
      review: true,
      blocking: false,
    });
    // O que estava vazio no cadastro o PDF completa.
    expect(field(review, 'street')).toMatchObject({ value: 'Avenida das Indústrias', origin: 'document' });
    review = await patch(review, { fields: { corporateName: SAMPLE_CLIENT.name } });
    expect(field(review, 'corporateName')).toMatchObject({
      value: SAMPLE_CLIENT.name,
      origin: 'document',
      review: false,
    });
    expect(review.plan.company).toBe('update');
    expect(review.plan.companyChanges).toContainEqual({
      key: 'corporateName',
      before: 'Metalúrgica Horizonte Antiga Ltda.',
      after: SAMPLE_CLIENT.name,
    });
    await confirm(review);
    const after = ClientCompanySchema.parse((await admin.get(`/client-companies/${companyId}`)).body);
    expect(after).toMatchObject({ corporateName: SAMPLE_CLIENT.name, cnpj: SAMPLE_CLIENT.cnpj });
  });

  // ---------------------------------------------------------------- cenário 4

  it('4: dose avulsa de R$ 250 e pacote de 3 doses de R$ 690; o aditivo que muda o pacote preserva a avulsa', async () => {
    const ids = await vaccines(['HPV nonavalente'], 'hpv');
    const vaccineId = ids.get('HPV nonavalente')!;
    const made = await admin.post(
      '/vaccine-packages',
      { name: 'Pacote HPV 3 doses', items: [{ vaccineId, doses: 3, intervalDays: 60 }] },
      chave(),
    );
    expectStatus(made, 201);
    const packageId = (made.body as { id: string }).id;
    const prices = TABLE([
      ['HPV nonavalente (dose avulsa)', 'R$ 250,00'],
      ['HPV nonavalente - pacote com 3 doses', 'R$ 690,00'],
    ]);
    const review = await read(pdf({ prices, starts: '01/01/2020', ends: '31/12/2035' }));
    expect(review.prices).toHaveLength(2);
    expect(review.prices).toMatchObject([
      { itemKind: 'vaccine', itemId: vaccineId, quantity: 1, price: '250.00', blocking: false },
      // O total do pacote nunca vira preço por dose.
      { itemKind: 'package', itemId: packageId, quantity: 3, price: '690.00', blocking: false },
    ]);
    const done = await confirm(review);
    const contractId = done.result!.contractId;
    const draft = await contract(contractId);
    const active = await admin.post(`/company-contracts/${contractId}/activate`, { version: draft.version }, chave());
    expectStatus(active, 200);

    const amendment = digitalContract([
      { title: 'PRIMEIRO TERMO ADITIVO AO CONTRATO Nº 045/2026' },
      `CONTRATANTE: ${SAMPLE_CLIENT.name}, inscrita no CNPJ sob o nº ${formatted(SAMPLE_CLIENT.cnpj)}.`,
      `CONTRATADA: ${CLINIC.name}, inscrita no CNPJ sob o nº ${formatted(CLINIC.cnpj)}.`,
      'As partes resolvem alterar o preço abaixo a partir de 01/03/2027. As demais cláusulas permanecem inalteradas.',
      TABLE([['HPV nonavalente - pacote com 3 doses', 'R$ 720,00']]),
      'Maceió/AL, 10 de fevereiro de 2027.',
    ]);
    let change = await read(amendment, 'Aditivo 1.pdf');
    expect(change).toMatchObject({ kind: 'amendment', contract: { id: contractId }, linkConfirmed: false });
    expect(change.blockers).toMatchObject([{ target: 'link' }]);
    expect(value(change, 'effectiveOn')).toBe('2027-03-01');
    expect(line(change, 'Pacote HPV 3 doses')).toMatchObject({
      currentPrice: '690.00',
      price: '720.00',
      difference: '30.00',
      change: 'changed',
    });
    expect(line(change, 'HPV nonavalente')).toMatchObject({ price: '250.00', change: 'same', origin: 'registered' });
    expect(change.plan.termChanges).toEqual([]);
    change = await patch(change, { contractId, linkConfirmed: true });
    expect(change.blockers).toEqual([]);
    const amended = await confirm(change);
    expect(amended.result).toMatchObject({ contractId, amendmentId: expect.any(String) as string });

    // Até outra pessoa aprovar, o contrato segue igual; quem importou não aprova.
    const pending = await contract(contractId);
    expect(pending.amendments).toMatchObject([{ status: 'pending', effectiveOn: '2027-03-01' }]);
    expect(pending.priceTables.filter((x) => x.status === 'approved')).toHaveLength(1);
    const path = `/company-contracts/${contractId}/amendments/${amended.result!.amendmentId!}`;
    expectProblem(await admin.post(`${path}/approve`, { version: pending.version }), 403, 'contract.self_approval');
    const roles = await systemRoleIds(owner, net.tenantId);
    const { browser: finance } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: roles.finance, unitId: null }] },
      { login: true },
    );
    const approved = await finance!.post(`${path}/approve`, { version: pending.version });
    expectStatus(approved, 200);
    const after = CompanyContractSchema.parse(approved.body);
    const tables = after.priceTables.filter((x) => x.status === 'approved');
    expect(tables).toHaveLength(2);
    const byStart = new Map(tables.map((x) => [x.validFrom, x.items.map((i) => [i.itemKind, i.price]).sort()]));
    expect(byStart.get('2020-01-01')).toEqual([
      ['package', '690.00'],
      ['vaccine', '250.00'],
    ]);
    expect(byStart.get('2027-03-01')).toEqual([
      ['package', '720.00'],
      ['vaccine', '250.00'],
    ]);
  });

  // ---------------------------------------------------------------- cenário 5

  it('5: o mesmo PDF de novo devolve a importação que já existe, antes e depois de confirmar', async () => {
    await vaccines(['Hepatite B']);
    const file = pdf({ prices: TABLE([['Hepatite B', 'R$ 95,00']]) });
    const [a, b] = await Promise.all([upload(file), upload(file, 'Outro nome.pdf')]);
    expect(b.importId).toBe(a.importId);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    await queue.runOnce();
    const done = await confirm(await get(a.importId));
    const again = await upload(file);
    expect(again).toMatchObject({
      importId: a.importId,
      duplicate: true,
      status: 'confirmed',
      contractId: done.result!.contractId,
      contractNumber: done.result!.contractNumber,
    });
    expect(await rows((tx) => tx.companyContractImport.count())).toBe(1);
  });

  it('5: anexo citado e ausente fica pendente; a tabela anexada depois completa os preços', async () => {
    await vaccines(['Hepatite B', 'Influenza tetravalente']);
    let review = await read(pdf({ annex: false }));
    expect(review.missingAnnexes).toMatchObject([{ label: 'Anexo I', prices: true }]);
    expect(review.prices).toEqual([]);
    expect(review.summary.missingAnnexes).toBe(1);
    review = await patch(review, { fields: { notes: 'Combinado por telefone (fictício).' } });
    await upload(
      digitalContract([
        { title: 'ANEXO I – TABELA DE PREÇOS' },
        TABLE([
          ['Hepatite B', 'R$ 95,00'],
          ['Influenza tetravalente', 'R$ 80,00'],
        ]),
      ]),
      'Anexo I.pdf',
      `?importId=${review.id}&kind=price_table`,
    );
    expect((await get(review.id)).status).toBe('reading');
    await queue.runOnce();
    review = await get(review.id);
    expect(review.missingAnnexes).toEqual([]);
    expect(review.prices.map((p) => [p.itemName, p.price])).toEqual([
      ['Hepatite B', '95.00'],
      ['Influenza tetravalente', '80.00'],
    ]);
    // A correção da pessoa atravessa a leitura nova.
    expect(value(review, 'notes')).toBe('Combinado por telefone (fictício).');
    const reread = await admin.post(`/company-contract-imports/${review.id}/reread`, { version: review.version });
    expectStatus(reread, 200);
    expect(value(ContractImportSchema.parse(reread.body), 'notes')).toBe('Combinado por telefone (fictício).');
  });

  it('5: "Hepatite A" com duas opções no catálogo pede a escolha, sem adivinhar', async () => {
    const ids = await vaccines(['Hepatite A adulto', 'Hepatite A pediátrica']);
    let review = await read(pdf({ prices: TABLE([['Hepatite A', 'R$ 180,00']]) }));
    const row = review.prices[0]!;
    expect(row).toMatchObject({ itemId: null, price: '180.00', review: true, blocking: true });
    expect(row.candidates.map((c) => c.name).sort()).toEqual(['Hepatite A adulto', 'Hepatite A pediátrica']);
    expect(review.blockers).toMatchObject([{ target: `price:${row.id}` }]);
    expectProblem(
      await admin.post(`/company-contract-imports/${review.id}/confirm`, { version: review.version }, chave()),
      422,
      'contract_import.incomplete',
    );
    review = await patch(review, {
      prices: [priceInput(row, { itemKind: 'vaccine', itemId: ids.get('Hepatite A adulto') })],
    });
    expect(review.prices[0]).toMatchObject({ itemName: 'Hepatite A adulto', price: '180.00', blocking: false });
    expect(review.blockers).toEqual([]);
  });

  it('5: arquivo que não é PDF é recusado; o escaneado sem leitor de imagem pede o preenchimento manual', async () => {
    expectProblem(
      await send(admin, Buffer.from('GIF89a nada de PDF'), 'foto.pdf'),
      422,
      'contract_import.file_invalid',
    );
    const scanned = contractPdf([{ jpeg: JPEG, width: 1240, height: 1754 }]);
    let review = await read(scanned);
    expect(review.documents[0]).toMatchObject({ status: 'failed', problem: 'ocr_disabled', pagesRead: 0 });
    expect(review.status).toBe('review');
    expect(review.fields.filter((f) => f.origin === 'document')).toEqual([]);
    expect(review.prices).toEqual([]);
    // Completa à mão e confirma: o PDF fica guardado do mesmo jeito.
    review = await patch(review, {
      fields: {
        cnpj: SAMPLE_CLIENT.cnpj,
        corporateName: SAMPLE_CLIENT.name,
        startsOn: '2027-01-01',
        endsOn: '2027-12-31',
        payer: 'company',
      },
    });
    expect(review.blockers).toEqual([]);
    expect(field(review, 'startsOn')).toMatchObject({ origin: 'edited', source: null });
    const done = await confirm(review);
    expect((await contract(done.result!.contractId)).status).toBe('draft');
  });

  it('5: PDF corrompido e PDF com senha dizem o que houve, e o arquivo substituído assume o lugar', async () => {
    const broken = await read(Buffer.from('%PDF-1.7\nconteúdo quebrado, sem folhas'));
    expect(broken.documents[0]).toMatchObject({ status: 'failed', problem: 'damaged' });
    const good = await upload(
      pdf({ annex: false }),
      'Certo.pdf',
      `?importId=${broken.id}&replaces=${broken.documents[0]!.id}`,
    );
    expect(good.importId).toBe(broken.id);
    await queue.runOnce();
    const review = await get(broken.id);
    expect(review.documents).toMatchObject([{ fileName: 'Certo.pdf', status: 'read' }]);
    expect(value(review, 'cnpj')).toBe(SAMPLE_CLIENT.cnpj);
  });

  it('5: quem só lê empresas não importa, não vê documento nem confirma', async () => {
    const { importId, documentId } = await upload(pdf({ annex: false }));
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    const manager = await signInWith(t, net.manager.email, net.manager.password);
    for (const who of [reception, manager]) {
      expectProblem(await send(who, pdf(), 'x.pdf'), 403, 'access.forbidden');
      expectProblem(await who.get('/company-contract-imports'), 403, 'access.forbidden');
      expectProblem(await who.get(`/company-contract-imports/${importId}`), 403, 'access.forbidden');
      expectProblem(await who.get(`/company-contracts/documents/${documentId}/file`), 403, 'access.forbidden');
      expectProblem(
        await who.post(`/company-contract-imports/${importId}/confirm`, { version: 1 }, chave()),
        403,
        'access.forbidden',
      );
    }
  });

  // ---------------------------------------------------------------- regras da revisão

  it('datas que se contradizem ficam sem valor até a pessoa escolher, com os dois trechos', async () => {
    let review = await read(pdf({ annex: false, extra: ['5.1. A vigência deste contrato encerra-se em 30/06/2027.'] }));
    expect(field(review, 'endsOn')).toMatchObject({ value: null, review: true, blocking: true });
    const conflict = review.conflicts.find((c) => c.key === 'endsOn')!;
    expect(conflict.excerpts.map((e) => e.value).sort()).toEqual(['2027-06-30', '2027-12-31']);
    review = await patch(review, { fields: { endsOn: '2027-12-31' } });
    expect(field(review, 'endsOn')).toMatchObject({ value: '2027-12-31', origin: 'document', blocking: false });
  });

  it('prazo fora da faixa mantém o valor do PDF à vista, sem ajustar sozinho', async () => {
    const review = await read(
      pdf({
        annex: false,
        payment:
          '3.1. Os serviços serão faturados mensalmente contra a CONTRATANTE, com pagamento por boleto bancário no prazo de 240 (duzentos e quarenta) dias contados da emissão da nota fiscal.',
      }),
    );
    expect(field(review, 'paymentTermDays')).toMatchObject({ value: '240', review: true, blocking: true });
    expect(field(review, 'paymentTermDays').printed).toContain('240');
  });

  it('salvar com a versão antiga avisa o conflito, e campo inválido volta com o motivo', async () => {
    const review = await read(pdf({ annex: false }));
    await patch(review, { fields: { notes: 'primeira' } });
    expectProblem(
      await admin.patch(`/company-contract-imports/${review.id}`, {
        version: review.version,
        fields: { notes: 'segunda' },
      }),
      409,
      'resource.version_conflict',
    );
    const bad = expectProblem(
      await admin.patch(`/company-contract-imports/${review.id}`, {
        version: review.version + 1,
        fields: { postalCode: '123' },
      }),
      400,
      'validation_failed',
    );
    expect(bad.errors).toMatchObject([{ path: 'fields.postalCode' }]);
  });

  it('a lista mostra as pendentes; a descartada sai e libera o arquivo', async () => {
    const file = pdf({ annex: false });
    const review = await read(file);
    const list = async (status = 'open') =>
      ContractImportPageSchema.parse((await admin.get(`/company-contract-imports?status=${status}`)).body).items;
    expect(await list()).toMatchObject([{ id: review.id, title: SAMPLE_CLIENT.name, status: 'review' }]);
    const summary = async () =>
      CompaniesSummarySchema.parse((await admin.get('/company-contracts/summary')).body).importsToReview;
    expect(await summary()).toBe(1);
    const gone = await admin.post(`/company-contract-imports/${review.id}/discard`, { version: review.version });
    expectStatus(gone, 200);
    expect(await list()).toEqual([]);
    expect(await summary()).toBe(0);
    expect((await upload(file)).duplicate).toBe(false);
    expectProblem(
      await admin.patch(`/company-contract-imports/${review.id}`, {
        version: review.version + 1,
        fields: { notes: 'x' },
      }),
      409,
      'contract_import.closed',
    );
  });

  /** Um contrato escaneado com a tabela em duas folhas. */
  const scanned: Block[] = [
    { title: 'ANEXO I – TABELA DE PREÇOS' },
    TABLE([['BCG', 'R$ 80,00']]),
    { newPage: true },
    { title: 'ANEXO I – TABELA DE PREÇOS (continuação)' },
    TABLE([['Hepatite B', 'R$ 95,00']]),
  ];
  const reread = async (review: ContractImport) => {
    const res = await admin.post(`/company-contract-imports/${review.id}/reread`, { version: review.version });
    expectStatus(res, 200);
    await queue.runOnce();
    return get(review.id);
  };

  it('reler com mais páginas mantém a correção na linha certa, e reler com menos não apaga o que já foi lido', async () => {
    await vaccines(['BCG', 'Hepatite B']);
    const file = ocr.use(scanned);
    ocr.late.add(0);
    let review = await read(file);
    expect(review.documents[0]).toMatchObject({ status: 'read', problem: 'pages_not_read', pages: 2, pagesRead: 1 });
    expect(review.prices.map((p) => [p.itemName, p.price])).toEqual([['Hepatite B', '95.00']]);
    review = await patch(review, { prices: [priceInput(review.prices[0]!, { price: '99.00' })] });

    // O leitor de imagem caiu: a leitura boa fica, com o aviso do que houve.
    ocr.pages = [];
    review = await reread(review);
    expect(review.documents[0]).toMatchObject({ status: 'read', problem: 'ocr_unavailable', pages: 2, pagesRead: 1 });
    expect(review.prices.map((p) => [p.itemName, p.price, p.origin])).toEqual([['Hepatite B', '99.00', 'edited']]);

    // A página que faltava traz a BCG antes: a correção continua na Hepatite B.
    ocr.late.clear();
    ocr.use(scanned);
    review = await reread(review);
    expect(review.documents[0]).toMatchObject({ status: 'read', problem: null, pagesRead: 2 });
    expect(review.prices.map((p) => [p.itemName, p.price, p.origin])).toEqual([
      ['BCG', '80.00', 'document'],
      ['Hepatite B', '99.00', 'edited'],
    ]);
  });

  it('trocar o arquivo leva a correção para a mesma linha do arquivo novo e larga a que não existe mais', async () => {
    await vaccines(['BCG', 'Hepatite B', 'Influenza tetravalente']);
    let review = await read(
      pdf({
        prices: TABLE([
          ['Hepatite B', 'R$ 95,00'],
          ['BCG', 'R$ 80,00'],
        ]),
      }),
    );
    review = await patch(review, {
      prices: [
        priceInput(line(review, 'Hepatite B'), { price: '99.00' }),
        priceInput(line(review, 'BCG'), { price: '81.00' }),
      ],
    });
    await upload(
      pdf({
        prices: TABLE([
          ['Influenza tetravalente', 'R$ 70,00'],
          ['Hepatite B', 'R$ 95,00'],
        ]),
      }),
      'Corrigido.pdf',
      `?importId=${review.id}&replaces=${review.documents[0]!.id}`,
    );
    await queue.runOnce();
    review = await get(review.id);
    const shown = (r: ContractImport) => r.prices.map((p) => [p.itemName, p.price, p.origin]);
    expect(shown(review)).toEqual([
      ['Influenza tetravalente', '70.00', 'document'],
      ['Hepatite B', '99.00', 'edited'],
    ]);
    // Voltar ao que está no PDF desfaz também a correção que veio do arquivo antigo.
    review = await patch(review, { resetPrices: [line(review, 'Hepatite B').id] });
    expect(shown(review)).toContainEqual(['Hepatite B', '95.00', 'document']);
  });

  it('descartar no meio da leitura para a fila, sem ler o resto das páginas', async () => {
    const pages = Array.from({ length: 6 }, (): Block[] => [
      { title: 'CONTRATO DE VACINAÇÃO' },
      'Folha fictícia do contrato.',
      { newPage: true },
    ]).flat();
    const { importId } = await upload(ocr.use(pages.slice(0, -1)));
    ocr.during = async () => {
      ocr.during = null;
      expectStatus(await admin.post(`/company-contract-imports/${importId}/discard`, { version: 1 }), 200);
    };
    await queue.runOnce();
    expect(ocr.calls).toBe(1);
    expect((await get(importId)).status).toBe('discarded');
  });

  it('o aditivo não pode valer antes do último aprovado, e a unidade que ele tira sai mesmo', async () => {
    const ids = await vaccines(['Hepatite B', 'Influenza tetravalente']);
    const unitIds = [SERRARIA(), PONTA_VERDE()].join(',');
    let review = await read(
      pdf({
        prices: TABLE([
          ['Hepatite B', 'R$ 95,00'],
          ['Influenza tetravalente', 'R$ 80,00'],
        ]),
        starts: '01/01/2020',
        ends: '31/12/2035',
      }),
    );
    review = await patch(review, { fields: { unitId: SERRARIA(), unitIds } });
    const { contractId } = (await confirm(review)).result!;
    // Item que saiu do cadastro depois não impede de editar a observação do rascunho.
    const vaccine = { where: { tenantId_id: { tenantId: net.tenantId, id: ids.get('Influenza tetravalente')! } } };
    await rows((tx) => tx.vaccine.update({ ...vaccine, data: { status: 'inactive', version: { increment: 1 } } }));
    const noted = await admin.patch(`/company-contracts/${contractId}`, {
      version: (await contract(contractId)).version,
      notes: 'Observação fictícia',
    });
    expectStatus(noted, 200);
    await rows((tx) => tx.vaccine.update({ ...vaccine, data: { status: 'active', version: { increment: 1 } } }));
    const { version } = CompanyContractSchema.parse(noted.body);
    expectStatus(await admin.post(`/company-contracts/${contractId}/activate`, { version }, chave()), 200);

    const roles = await systemRoleIds(owner, net.tenantId);
    const { browser: finance } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: roles.finance, unitId: null }] },
      { login: true },
    );
    const amend = async (number: string, from: string, price: string) => {
      const change = await read(
        digitalContract([
          { title: `TERMO ADITIVO Nº ${number} AO CONTRATO Nº 045/2026` },
          `CONTRATANTE: ${SAMPLE_CLIENT.name}, inscrita no CNPJ sob o nº ${formatted(SAMPLE_CLIENT.cnpj)}.`,
          `CONTRATADA: ${CLINIC.name}, inscrita no CNPJ sob o nº ${formatted(CLINIC.cnpj)}.`,
          `As partes resolvem alterar o preço abaixo a partir de ${from}. As demais cláusulas permanecem inalteradas.`,
          TABLE([['Hepatite B', price]]),
        ]),
        `Aditivo ${number}.pdf`,
      );
      return patch(change, { contractId, linkConfirmed: true });
    };
    const approve = async (change: ContractImport) => {
      const { amendmentId } = (await confirm(change)).result!;
      const path = `/company-contracts/${contractId}/amendments/${amendmentId!}/approve`;
      expectStatus(await finance!.post(path, { version: (await contract(contractId)).version }), 200);
    };
    // O primeiro tira a Ponta Verde e muda o preço, daqui a alguns anos.
    let first = await amend('1', '01/06/2030', 'R$ 100,00');
    first = await patch(first, { fields: { unitIds: SERRARIA() } });
    expect(first.blockers).toEqual([]);
    await approve(first);
    const seesNow = await contract(contractId);
    expect(seesNow.units.map((u) => u.id).sort()).toEqual([SERRARIA(), PONTA_VERDE()].sort());

    // O segundo, com data de antes do primeiro: a conferência barra com o motivo.
    let second = await amend('2', '01/03/2029', 'R$ 97,00');
    expect(field(second, 'effectiveOn')).toMatchObject({ value: '2029-03-01', blocking: true });
    expect(field(second, 'effectiveOn').issue).toContain('01/06/2030');
    expectProblem(
      await admin.post(`/company-contract-imports/${second.id}/confirm`, { version: second.version }, chave()),
      422,
      'contract_import.incomplete',
    );
    second = await patch(second, { fields: { effectiveOn: '2030-08-01' } });
    expect(second.blockers).toEqual([]);
    // Parte das condições do primeiro: a unidade que saiu não volta, e o preço de comparação é o dele.
    expect(second.plan.termChanges).toEqual([]);
    expect(line(second, 'Hepatite B')).toMatchObject({ currentPrice: '100.00', price: '97.00' });
    await approve(second);
    const after = await contract(contractId);
    expect(after.priceTables.filter((x) => x.status === 'approved').map((x) => x.validFrom)).toEqual(
      expect.arrayContaining(['2020-01-01', '2030-06-01', '2030-08-01']),
    );
  });

  it('a leitura interrompida volta à fila e, depois de três tentativas, avisa a pessoa', async () => {
    const { importId, documentId } = await upload(pdf({ annex: false }));
    const stuck = (attempts: number) =>
      rows((tx) =>
        tx.companyContractDocument.update({
          where: { id: documentId },
          data: { status: 'reading', attempts, readingAt: new Date(t.clock.now().getTime() - 10 * 60_000) },
        }),
      );
    await stuck(3);
    expect(await queue.runOnce()).toBe(0);
    let review = await get(importId);
    expect(review.documents[0]).toMatchObject({ status: 'failed', problem: 'interrupted' });
    expect(review.status).toBe('review');
    expectStatus(await admin.post(`/company-contract-imports/${importId}/reread`, { version: review.version }), 200);
    await stuck(1);
    expect(await queue.runOnce()).toBe(1);
    review = await get(importId);
    expect(review.documents[0]).toMatchObject({ status: 'read' });
  });
});
