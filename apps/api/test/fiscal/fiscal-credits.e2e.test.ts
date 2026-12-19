import {
  type FiscalCredit,
  FiscalCreditBatchResultSchema,
  type FiscalCreditDetail,
  FiscalCreditDetailSchema,
  FiscalCreditLossListSchema,
  FiscalCreditPageSchema,
  FiscalCreditSummarySchema,
  StockReceiptSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalDistributionSyncService } from '../../src/modules/fiscal/fiscal-distribution-sync.service.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { cnpjFrom, createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { eventXml, type FakeNote, noteXml } from '../support/distribution-fixture.js';
import { type FakeSefin, startFakeSefin } from '../support/fake-sefin.js';
import { creditTaxes, type FakeNfe, type FakeNfeItem, FULL_TAXES, nfeKey, nfeXml } from '../support/nfe.js';
import { chave } from '../support/patients.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SENHA = 'senha do A1 de teste';
const FORNECEDOR = cnpjFrom('998887770001');
const SERINGA: FakeNfeItem = {
  code: 'SER-1',
  description: 'SERINGA 1 ML',
  ncm: '90183119',
  quantity: '2.0000',
  unitPrice: '50.0000000000',
  value: '100.00',
  taxes: creditTaxes('9.00', '1.00'),
};

/** ADR-0054 §14 (contratos 0.73.0): créditos de CBS e IBS das compras. Tudo sintético, em sl_test. */
describe('créditos de CBS e IBS (sl_test)', () => {
  let owner: PrismaClient;
  let sefin: FakeSefin;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let financeiro: TestBrowser;
  let unitId: string;
  let empresa: { id: string; cnpj: string };
  let nsu: number;

  beforeAll(async () => {
    owner = createOwnerClient();
    sefin = await startFakeSefin();
  });
  afterAll(async () => {
    await sefin.close();
    await owner.$disconnect();
  });
  beforeEach(async () => {
    const fila = sefin.distribution;
    fila.queue.length = 0;
    fila.requests.length = 0;
    fila.plan.length = 0;
    fila.environment = 'HOMOLOGACAO';
    fila.batchSize = 50;
    fila.before = null;
    nsu = 0;
    t = await createTestApp({
      env: {
        FISCAL_PROVIDER: 'disabled',
        NFSE_ADN_URL_HOMOLOGATION: sefin.adnUrl,
        NFSE_SEFIN_CA_FILE: sefin.caFile,
      },
    });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unitId = net.manager.unitIds[0]!;
    const unit = await inT((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: unitId }, include: { legalEntity: true } }),
    );
    empresa = { id: unit.legalEntityId, cnpj: unit.legalEntity.cnpj };
    const roles = await systemRoleIds(owner, net.tenantId);
    financeiro = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    expectNoInternalFields(financeiro.responses);
    await t.close();
  });

  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const guardar = async (over: Partial<FakeNfe> & { number: number }): Promise<string> => {
    const xml = nfeXml({ issuer: FORNECEDOR, recipient: empresa.cnpj, issuedOn: '2027-01-05', ...over });
    const res = await admin.post(`/fiscal/nfe-documents?unitId=${unitId}`, Buffer.from(xml, 'utf8'), {
      headers: { 'Content-Type': 'application/xml' },
    });
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const pagina = async (filtro = '', nav = financeiro) =>
    FiscalCreditPageSchema.parse((await nav.get(`/fiscal/credits?limit=50${filtro}`)).body);
  const lista = async (filtro = '', nav = financeiro): Promise<FiscalCredit[]> => (await pagina(filtro, nav)).items;
  const resumo = async (filtro = '') =>
    FiscalCreditSummarySchema.parse((await financeiro.get(`/fiscal/credits/summary?${filtro}`)).body);
  const detalhe = (res: Parameters<typeof expectStatus>[0], status = 200): FiscalCreditDetail => {
    expectStatus(res, status);
    return FiscalCreditDetailSchema.parse(res.body);
  };
  const decidir = (id: string, rota: 'confirm' | 'refuse' | 'reverse', corpo: object, nav = financeiro) =>
    nav.post(`/fiscal/credits/${id}/${rota}`, corpo, chave());
  const doNumero = async (number: number): Promise<FiscalCredit[]> =>
    (await lista())
      .filter((c) => c.note.number === String(number))
      .sort((a, b) => (a.note.itemNumber ?? 0) - (b.note.itemNumber ?? 0));
  const erros = (res: { body: unknown }) =>
    (res.body as { errors: { path: string; message: string }[] }).errors.map((e) => e.path);
  const gerente = async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    return (await createUser(t, admin, { memberships: [{ roleId: roles.unit_manager, unitId }] }, { login: true }))
      .browser!;
  };

  // ------------------------------------------------------------------ sugestão

  it('cada item da nota de compra nasce com a sugestão, a regra e o valor destacado', async () => {
    await guardar({ number: 700, issuedOn: '2026-12-20', items: [{ taxes: FULL_TAXES, ncm: '90183119' }] });
    await guardar({
      number: 701,
      items: [
        SERINGA,
        { description: 'VACINA SINTÉTICA' },
        { description: 'VACINA COBRADA', taxes: creditTaxes('1.00', '0.10') },
        { description: 'VINHO', ncm: '22042100', taxes: creditTaxes('1.00', '0.10') },
        { description: 'LUVA', ncm: '40151200' },
        { description: 'ALGODAO', ncm: '30059090', taxes: creditTaxes('0.00', '0.00') },
      ],
    });
    await guardar({ number: 702, taxRegime: '1', items: [SERINGA] });
    expect((await doNumero(700)).map((c) => [c.rule, c.status, c.highlighted])).toEqual([
      ['test_year', 'ineligible', { cbs: '0.90', ibs: '0.10' }],
    ]);
    const itens = await doNumero(701);
    expect(itens.map((c) => [c.rule, c.status])).toEqual([
      ['taxed', 'suggested'],
      ['vaccine_zero_rate', 'ineligible'],
      ['vaccine_taxed', 'review'],
      ['personal_use', 'review'],
      ['amount_missing', 'review'],
      ['zero_amount', 'ineligible'],
    ]);
    expect(itens[0]).toMatchObject({
      legalEntity: { id: empresa.id, cnpj: empresa.cnpj },
      note: { type: 'goods', number: '701', itemNumber: 1 },
      referenceOn: '2027-01-05',
      issuer: { cnpj: FORNECEDOR, name: 'Emitente Sintético Ltda' },
      description: 'SERINGA 1 ML',
      ncm: '90183119',
      highlighted: { cbs: '9.00', ibs: '1.00' },
      suggestion: 'eligible',
      balance: { cbs: '0.00', ibs: '0.00' },
      noteCancelled: false,
      version: 1,
    });
    expect(itens[4]!.highlighted).toEqual({ cbs: null, ibs: null });
    expect((await doNumero(702)).map((c) => [c.rule, c.status])).toEqual([['simples_supplier', 'review']]);

    // A mesma nota de novo não duplica.
    await guardar({ number: 702, taxRegime: '1', items: [SERINGA] });
    expect(await doNumero(702)).toHaveLength(1);

    expect(await resumo()).toEqual({
      confirmed: { cbs: '0.00', ibs: '0.00' },
      suggested: { cbs: '9.00', ibs: '1.00', count: 1 },
      review: 4,
      cancelledToReverse: 0,
      losses: 0,
    });
    expect((await lista('&status=pending')).map((c) => c.status).sort()).toEqual([
      'review',
      'review',
      'review',
      'review',
      'suggested',
    ]);
    expect(await lista('&status=suggested&from=2027-01-06')).toEqual([]);
    expect(await lista('&to=2026-12-31')).toHaveLength(1);

    // Página por página, na mesma ordem.
    const todos = (await lista()).map((c) => c.id);
    const vistos: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/fiscal/credits?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const parte = FiscalCreditPageSchema.parse((await financeiro.get(url)).body);
      vistos.push(...parte.items.map((c) => c.id));
      cursor = parte.nextCursor;
    } while (cursor);
    expect(vistos).toEqual(todos);
  });

  it('o gerente vê os créditos do CNPJ da unidade e não decide; a transferência não gera crédito', async () => {
    await guardar({ number: 705, items: [SERINGA] });
    const [credito] = await doNumero(705);
    const boss = await gerente();
    expect(await lista('', boss)).toHaveLength(1);
    expectProblem(
      await decidir(credito!.id, 'confirm', { cbs: '9.00', ibs: '1.00', version: 1 }, boss),
      403,
      'access.forbidden',
    );
    const outra = await inT((tx) =>
      tx.legalEntity.create({
        data: { tenantId: net.tenantId, cnpj: cnpjFrom(`${empresa.cnpj.slice(0, 8)}0099`), corporateName: 'Filial' },
      }),
    );
    await guardar({ number: 706, issuer: outra.cnpj, items: [{ ...SERINGA, cfop: '5152' }] });
    expect(await doNumero(706)).toEqual([]);
  });

  // ------------------------------------------------------------------ decisões

  it('confirma até o destacado, recusa, estorna em parte e corrige; tudo fica no histórico', async () => {
    await guardar({ number: 710, items: [SERINGA, { ...SERINGA, description: 'AGULHA' }] });
    const [um, dois] = await doNumero(710);
    const confirmar = (corpo: object, id = um!.id) => decidir(id, 'confirm', corpo);

    const acima = await confirmar({ cbs: '9.01', ibs: '1.00', version: 1 });
    expectProblem(acima, 400, 'validation_failed');
    expect(erros(acima)).toEqual(['cbs']);
    const menor = await confirmar({ cbs: '8.00', ibs: '1.00', version: 1 });
    expectProblem(menor, 400, 'validation_failed');
    expect(erros(menor)).toEqual(['note']);
    expectProblem(await confirmar({ cbs: '0.00', ibs: '0.00', version: 1 }), 400, 'validation_failed');
    expectProblem(await confirmar({ cbs: '9.00', ibs: '1.00', version: 2 }), 409, 'resource.version_conflict');
    expectProblem(
      await decidir(um!.id, 'reverse', { cbs: '1.00', ibs: '0.00', reason: 'lost', note: 'Perdeu', version: 1 }),
      409,
      'fiscal.credit_state',
    );

    const confirmado = detalhe(await confirmar({ cbs: '9.00', ibs: '1.00', version: 1 }));
    expect(confirmado).toMatchObject({
      status: 'confirmed',
      balance: { cbs: '9.00', ibs: '1.00' },
      version: 2,
      entries: [{ kind: 'confirmation', amounts: { cbs: '9.00', ibs: '1.00' }, reason: null, note: null }],
    });
    expectProblem(await confirmar({ cbs: '9.00', ibs: '1.00', version: 2 }), 409, 'fiscal.credit_state');
    expectProblem(await decidir(um!.id, 'refuse', { note: 'Não quero', version: 2 }), 409, 'fiscal.credit_state');

    const estornar = (corpo: object) => decidir(um!.id, 'reverse', { note: 'Conferido na nota', ...corpo });
    expect(erros(await estornar({ cbs: '9.01', ibs: '0.00', reason: 'returned', version: 2 }))).toEqual(['cbs']);
    expect(erros(await estornar({ cbs: '1.00', ibs: '0.00', reason: 'correction', version: 2 }))).toEqual(['cbs']);
    const parcial = detalhe(await estornar({ cbs: '4.50', ibs: '0.50', reason: 'returned', version: 2 }));
    expect(parcial).toMatchObject({ status: 'confirmed', balance: { cbs: '4.50', ibs: '0.50' }, version: 3 });
    const corrigido = detalhe(await estornar({ cbs: '4.50', ibs: '0.50', reason: 'correction', version: 3 }));
    expect(corrigido).toMatchObject({ status: 'suggested', balance: { cbs: '0.00', ibs: '0.00' }, version: 4 });
    const menorComMotivo = detalhe(await confirmar({ cbs: '4.50', ibs: '0.50', note: 'Metade devolvida', version: 4 }));
    expect(menorComMotivo.entries.map((e) => [e.kind, e.reason, e.note])).toEqual([
      ['confirmation', null, 'Metade devolvida'],
      ['reversal', 'correction', 'Conferido na nota'],
      ['reversal', 'returned', 'Conferido na nota'],
      ['confirmation', null, null],
    ]);

    const recusado = detalhe(await decidir(dois!.id, 'refuse', { note: 'Uso da diretoria', version: 1 }));
    expect(recusado).toMatchObject({ status: 'refused', entries: [{ kind: 'refusal', note: 'Uso da diretoria' }] });
    expect(erros(await confirmar({ cbs: '9.00', ibs: '1.00', version: 2 }, dois!.id))).toEqual(['note']);
    expect(
      detalhe(await confirmar({ cbs: '9.00', ibs: '1.00', note: 'Recusa por engano', version: 2 }, dois!.id)).status,
    ).toBe('confirmed');
    expect((await resumo()).confirmed).toEqual({ cbs: '13.50', ibs: '1.50' });

    const eventos = await inT((tx) =>
      tx.auditEvent.findMany({ where: { entityType: 'fiscal_credit' }, orderBy: { id: 'asc' } }),
    );
    expect(eventos.map((e) => e.action)).toEqual([
      'fiscal.credit_confirmed',
      'fiscal.credit_reversed',
      'fiscal.credit_reversed',
      'fiscal.credit_confirmed',
      'fiscal.credit_refused',
      'fiscal.credit_confirmed',
    ]);
    expect(eventos[1]!.changes).toMatchObject({
      number: '710',
      itemNumber: 1,
      cbs: '4.50',
      reversalReason: 'returned',
    });
  });

  it('confirma vários sugeridos de uma vez, ou nenhum; o que a lei nega não se confirma', async () => {
    await guardar({ number: 720, items: [SERINGA, SERINGA, { description: 'VACINA SINTÉTICA' }] });
    const [um, dois, vacina] = await doNumero(720);
    const lote = (ids: { id: string; version: number }[]) =>
      financeiro.post('/fiscal/credits/confirm', { credits: ids }, chave());
    expectProblem(
      await lote([
        { id: um!.id, version: 1 },
        { id: dois!.id, version: 9 },
      ]),
      409,
      'resource.version_conflict',
    );
    expectProblem(await lote([{ id: vacina!.id, version: 1 }]), 409, 'resource.version_conflict');
    expect((await resumo()).suggested.count).toBe(2);
    const res = await lote([
      { id: um!.id, version: 1 },
      { id: dois!.id, version: 1 },
    ]);
    expectStatus(res, 200);
    expect(FiscalCreditBatchResultSchema.parse(res.body)).toEqual({ count: 2, cbs: '18.00', ibs: '2.00' });
    expect((await resumo()).confirmed).toEqual({ cbs: '18.00', ibs: '2.00' });

    const negado = await decidir(vacina!.id, 'confirm', { cbs: '1.00', ibs: '0.00', note: 'Tentativa', version: 1 });
    expectProblem(negado, 400, 'validation_failed');
    expectProblem(await decidir(vacina!.id, 'refuse', { note: 'Tentativa', version: 1 }), 409, 'fiscal.credit_state');
  });

  // ------------------------------------------------------------------ NFS-e

  it('a NFS-e recebida gera uma sugestão, e a cancelada depois de confirmada pede o estorno', async () => {
    const agora = t.clock.now().getTime();
    const pfxBase64 = syntheticA1({
      cnpj: empresa.cnpj,
      password: SENHA,
      notBefore: new Date(agora - DAY),
      notAfter: new Date(agora + 30 * DAY),
    }).toString('base64');
    expectStatus(
      await admin.post(`/fiscal/settings/${empresa.id}/certificate`, { pfxBase64, password: SENHA }, chave()),
      201,
    );
    expectStatus(await admin.put(`/fiscal/distribution/${empresa.id}`, { enabled: true, version: 0 }), 200);
    const ibsCbs = { cbs: '9.00', ibs: '1.00', total: '110.00' };
    const chega = (over: Partial<FakeNote> & { number: number }) => {
      const nota = noteXml({
        provider: { cnpj: FORNECEDOR, name: 'Limpeza de Teste' },
        taker: { cnpj: empresa.cnpj },
        amount: '100.00',
        competence: '2027-01-04',
        ibsCbs,
        ...over,
      });
      nsu += 1;
      sefin.distribution.queue.push({ nsu, type: 'NFSE', ...nota });
      return nota.accessKey;
    };
    const cancela = (accessKey: string) => {
      nsu += 1;
      sefin.distribution.queue.push({ nsu, type: 'EVENTO', accessKey, xml: eventXml('101101', accessKey, FORNECEDOR) });
    };
    const buscar = async () => {
      expect(await t.app.get(FiscalDistributionSyncService).runOnce()).toMatchObject({ failed: 0 });
    };
    const primeira = chega({ number: 1, serviceCode: '071001' });
    chega({ number: 2, simples: 3 });
    chega({ number: 3, serviceCode: '090101' });
    chega({ number: 4, competence: '2026-12-10' });
    chega({ number: 5, ibsCbs: undefined });
    chega({ number: 6, serviceCode: '120501' });
    chega({ number: 7, serviceCode: '042201' });
    chega({ number: 8, provider: { cnpj: cnpjFrom(`${empresa.cnpj.slice(0, 8)}0088`), name: 'Mesma empresa' } });
    chega({ number: 9, provider: { cnpj: empresa.cnpj }, taker: { cnpj: FORNECEDOR } });
    cancela(chega({ number: 10 }));
    await buscar();
    const porNumero = async () =>
      (await lista()).sort((a, b) => Number(a.note.number) - Number(b.note.number)).map((c) => [c.note.number, c.rule]);
    expect(await porNumero()).toEqual([
      ['1', 'taxed'],
      ['2', 'simples_supplier'],
      ['3', 'lodging_leisure'],
      ['4', 'test_year'],
      ['5', 'amount_missing'],
      ['6', 'lodging_leisure'],
      ['7', 'health_plan'],
    ]);
    const [credito] = await doNumero(1);
    expect(credito).toMatchObject({
      note: { type: 'service', itemNumber: null },
      referenceOn: '2027-01-04',
      issuer: { cnpj: FORNECEDOR, name: 'Limpeza de Teste' },
      description: 'Serviço tomado',
      serviceCode: '071001',
      highlighted: { cbs: '9.00', ibs: '1.00' },
      status: 'suggested',
    });
    detalhe(await decidir(credito!.id, 'confirm', { cbs: '9.00', ibs: '1.00', version: 1 }));

    cancela(primeira);
    await inT((tx) => tx.fiscalDistributionSync.updateMany({ data: { nextRunAt: t.clock.now() } }));
    await buscar();
    expect(await porNumero()).toHaveLength(7);
    expect(await resumo()).toMatchObject({ cancelledToReverse: 1 });
    const pendente = (await lista('&status=pending')).find((c) => c.id === credito!.id);
    expect(pendente).toMatchObject({ status: 'confirmed', noteCancelled: true, version: 2 });
    const estornado = detalhe(
      await decidir(credito!.id, 'reverse', {
        cbs: '9.00',
        ibs: '1.00',
        reason: 'cancelled',
        note: 'Nota cancelada pelo prestador',
        version: 2,
      }),
    );
    expect(estornado).toMatchObject({ status: 'reversed', balance: { cbs: '0.00', ibs: '0.00' } });
    expectProblem(
      await decidir(credito!.id, 'confirm', { cbs: '9.00', ibs: '1.00', note: 'De novo', version: 3 }),
      409,
      'fiscal.credit_state',
    );
    expect(await resumo()).toMatchObject({ cancelledToReverse: 0, confirmed: { cbs: '0.00', ibs: '0.00' } });
  });

  // ------------------------------------------------------------------ perda

  describe('perda de insumo com crédito', () => {
    let insumoId: string;
    let fornecedorId: string;
    beforeEach(async () => {
      const criado = async (res: Promise<{ status: number; body: unknown }>) => {
        const r = await res;
        expect(r.status).toBe(201);
        return (r.body as { id: string }).id;
      };
      insumoId = await criado(
        admin.post('/consumables', { name: 'Seringa 1 ml', category: 'application', unit: 'unit' }, chave()),
      );
      fornecedorId = await criado(
        admin.post('/suppliers', { corporateName: 'Fornecedor de Insumos Ltda', cnpj: FORNECEDOR }, chave()),
      );
      // O crédito é de 2027: o relógio do teste vai para lá, com as sessões.
      t.clock.advance(new Date('2027-01-10T12:00:00Z').getTime() - t.clock.now().getTime());
      const until = new Date(t.clock.now().getTime() + HOUR);
      await inT((tx) => tx.session.updateMany({ data: { idleExpiresAt: until, expiresAt: until } }));
    });
    /** 2 caixas com 100 seringas, CBS 9,00 e IBS 1,00, com o XML guardado, recebidas no estoque e com o crédito confirmado. */
    const comprar = async (number: number, confirmar = true): Promise<FiscalCredit> => {
      await guardar({ number, items: [SERINGA] });
      const res = await admin.post(
        '/stock/receipts',
        {
          unitId,
          supplierId: fornecedorId,
          invoice: {
            accessKey: nfeKey(FORNECEDOR, number),
            number,
            series: 1,
            issuedOn: '2027-01-05',
            issuerCnpj: FORNECEDOR,
            recipientCnpj: empresa.cnpj,
            total: '100.00',
          },
          arrivalTemperatureC: null,
          withoutOrderReason: null,
          items: [],
          consumables: [
            {
              consumableId: insumoId,
              quantity: 2,
              unitsPerPackage: 100,
              costs: { product: '100.00' },
              invoiceItemNumber: 1,
            },
          ],
        },
        chave(),
      );
      expectStatus(res, 201);
      StockReceiptSchema.parse(res.body);
      const [credito] = await doNumero(number);
      if (confirmar) detalhe(await decidir(credito!.id, 'confirm', { cbs: '9.00', ibs: '1.00', version: 1 }));
      return credito!;
    };
    const perder = async (quantity: number, kind = 'loss'): Promise<string> => {
      const res = await admin.post(
        '/stock/consumables/outputs',
        { unitId, kind, reason: 'Caixa molhada', lines: [{ consumableId: insumoId, quantity }] },
        chave(),
      );
      expectStatus(res, 201);
      return (res.body as { items: { id: string }[] }).items[0]!.id;
    };
    const perdas = async (nav = financeiro) =>
      FiscalCreditLossListSchema.parse((await nav.get('/fiscal/credits/losses')).body).items;
    const decidirPerda = (id: string, corpo: object, nav = financeiro) =>
      nav.post(`/fiscal/credits/losses/stock/${id}/review`, corpo, chave());

    it('propõe o estorno pela compra mais recente, estorna uma vez e deixa no histórico', async () => {
      const antiga = await comprar(801);
      const recente = await comprar(802);
      await perder(10, 'consumption');
      expect(await perdas()).toEqual([]);
      const perda = await perder(250);
      const [pendente] = await perdas();
      expect(pendente).toMatchObject({
        source: 'stock',
        id: perda,
        consumable: { name: 'Seringa 1 ml', unit: 'unit' },
        quantity: 250,
        reason: 'Caixa molhada',
        proposal: {
          cbs: '11.25',
          ibs: '1.25',
          credits: [
            { creditId: recente.id, noteNumber: '802', quantity: 200, cbs: '9.00', ibs: '1.00' },
            { creditId: antiga.id, noteNumber: '801', quantity: 50, cbs: '2.25', ibs: '0.25' },
          ],
        },
      });
      expect((await resumo()).losses).toBe(1);

      expectProblem(
        await decidirPerda(perda, { outcome: 'reversed', expected: { cbs: '11.00', ibs: '1.25' } }),
        409,
        'fiscal.credit_loss_changed',
      );
      expectProblem(
        await decidirPerda(perda, { outcome: 'kept', note: 'Não' }, await gerente()),
        403,
        'access.forbidden',
      );
      const res = await decidirPerda(perda, { outcome: 'reversed', expected: { cbs: '11.25', ibs: '1.25' } });
      expectStatus(res, 200);
      expect(FiscalCreditLossListSchema.parse(res.body).items).toEqual([]);
      expectProblem(
        await decidirPerda(perda, { outcome: 'reversed', expected: { cbs: '11.25', ibs: '1.25' } }),
        409,
        'fiscal.credit_loss_changed',
      );
      const depois = detalhe(await financeiro.get(`/fiscal/credits/${recente.id}`));
      expect(depois).toMatchObject({
        status: 'reversed',
        entries: [
          { kind: 'reversal', reason: 'lost', amounts: { cbs: '9.00', ibs: '1.00' } },
          { kind: 'confirmation' },
        ],
      });
      expect((await resumo()).confirmed).toEqual({ cbs: '6.75', ibs: '0.75' });
    });

    it('o crédito pode ficar, com o motivo; sem crédito confirmado ou com a perda desfeita, não há pendência', async () => {
      await comprar(811, false);
      const semCredito = await perder(5);
      expect(await perdas()).toEqual([]);
      const [credito] = await doNumero(811);
      detalhe(await decidir(credito!.id, 'confirm', { cbs: '9.00', ibs: '1.00', version: 1 }));
      expect((await perdas()).map((p) => p.id)).toEqual([semCredito]);
      expectStatus(await decidirPerda(semCredito, { outcome: 'kept', note: 'Já estornado pelo contador' }), 200);
      expect(await perdas()).toEqual([]);

      const desfeita = await perder(5);
      expect(await perdas()).toHaveLength(1);
      expectStatus(
        await admin.post(`/stock/consumables/movements/${desfeita}/reverse`, { reason: 'Engano' }, chave()),
        201,
      );
      expect(await perdas()).toEqual([]);
      expect((await resumo()).confirmed).toEqual({ cbs: '9.00', ibs: '1.00' });
      const eventos = await inT((tx) => tx.auditEvent.findMany({ where: { action: 'fiscal.credit_loss_reviewed' } }));
      expect(eventos.map((e) => e.changes)).toEqual([{ outcome: 'kept', quantity: 5 }]);
    });
  });

  // ------------------------------------------------------------------ banco

  it('banco: a sugestão confere com a nota, o razão só cresce e o saldo só muda pela função', async () => {
    await guardar({ number: 730, items: [SERINGA, { ...SERINGA, number: 2 }] });
    const [credito] = await doNumero(730);
    detalhe(await decidir(credito!.id, 'confirm', { cbs: '9.00', ibs: '1.00', version: 1 }));
    const sql = (texto: string) => inT((tx) => tx.$executeRawUnsafe(texto));
    await expect(sql(`UPDATE fiscal_credits SET cbs_highlighted = 99, version = version + 1`)).rejects.toThrow(
      /fiscal_credit_immutable/,
    );
    await expect(sql(`DELETE FROM fiscal_credits`)).rejects.toThrow(/não é excluído/);
    await expect(sql(`UPDATE fiscal_credit_entries SET cbs_amount = 0`)).rejects.toThrow(/só de inclusão/);
    await expect(sql(`DELETE FROM fiscal_credit_entries`)).rejects.toThrow(/só de inclusão/);
    await expect(
      sql(`UPDATE fiscal_credits SET cbs_balance = 10, version = version + 1 WHERE status = 'confirmed'`),
    ).rejects.toThrow(/fiscal_credits_values_check/);
  });
});
