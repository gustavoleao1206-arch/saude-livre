import {
  type Consumable,
  ConsumableMovementPageSchema,
  ConsumableMovementsSchema,
  ConsumablePageSchema,
  ConsumableSchema,
  ConsumableStockSchema,
  ItemNoteHintSchema,
  StockAlertListSchema,
  StockReceiptMatchSchema,
  StockReceiptPageSchema,
  StockReceiptSchema,
  StockRequestSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { FULL_TAXES, nfeKey, nfeXml } from '../support/nfe.js';
import { chave } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DAY = 86_400_000;
const SERINGA = { name: 'Seringa 1 ml', category: 'application', unit: 'unit' } as const;

/** ADR-0054 §11 (contratos 0.70.0): insumos no catálogo, na nota recebida e no saldo da unidade (sl_test). */
describe('insumos no estoque (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let sup: Suprimentos;
  let unitId: string;
  let outraUnidade: string;
  let cnpj: string;
  let numero = 2000;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    [unitId, outraUnidade] = [net.manager.unitIds[0]!, net.manager.unitIds[1]!];
    admin = await signInAdmin(t, net);
    sup = await semearSuprimentos(admin, 'A', unitId, t.clock.now());
    cnpj = await inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntity: true } });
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

  const dia = (n: number) => new Date(t.clock.now().getTime() + n * DAY).toISOString().slice(0, 10);
  const manager = () => signInWith(t, net.manager.email, net.manager.password);
  const aplicador = async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    return (await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId }] }, { login: true }))
      .browser!;
  };
  const cadastrar = async (body: object = SERINGA): Promise<Consumable> => {
    const res = await admin.post('/consumables', body, chave());
    expectStatus(res, 201);
    return ConsumableSchema.parse(res.body);
  };
  const saldos = async (nav = admin, id = unitId) =>
    ConsumableStockSchema.parse((await nav.get(`/stock/consumables?unitId=${id}`)).body);
  const saldoDe = async (consumableId: string, nav = admin, id = unitId) =>
    (await saldos(nav, id)).items.find((i) => i.consumable.id === consumableId)!;
  const operar = async (rota: string, body: object, nav = admin) => {
    const res = await nav.post(`/stock/consumables/${rota}`, { unitId, ...body }, chave());
    expectStatus(res, 201);
    return ConsumableMovementsSchema.parse(res.body).items;
  };
  const abrir = (consumableId: string, quantity: number, unitCost: string, nav = admin) =>
    operar('openings', { reason: 'Saldo da implantação', lines: [{ consumableId, quantity, unitCost }] }, nav);
  const usar = (consumableId: string, quantity: number, nav = admin) =>
    operar('outputs', { kind: 'consumption', lines: [{ consumableId, quantity }] }, nav);

  /** A nota: um total, as vacinas e os insumos. */
  const nota = (over: { total: string; items?: object[]; consumables?: object[] } & Record<string, unknown>) => {
    numero += 1;
    const { total, items = [], consumables = [], ...rest } = over;
    return {
      unitId,
      supplierId: sup.fornecedorId,
      invoice: {
        accessKey: nfeKey(sup.fornecedorCnpj, numero),
        number: numero,
        series: 1,
        issuedOn: dia(-1),
        issuerCnpj: sup.fornecedorCnpj,
        recipientCnpj: cnpj,
        total,
      },
      arrivalTemperatureC: items.length ? 5 : null,
      withoutOrderReason: items.length ? 'Urgência sintética' : null,
      items,
      consumables,
      ...rest,
    };
  };
  const vacina = (doses: number, product: string) => ({
    productId: sup.apresentacaoId,
    commercialUnit: 'dose',
    quantity: doses,
    costs: { product },
    lots: [{ lotNumber: `N${String(numero)}`, expiresOn: dia(400), doses }],
  });
  const caixa = (consumableId: string, over: object = {}) => ({
    consumableId,
    quantity: 2,
    unitsPerPackage: 100,
    costs: { product: '100.00' },
    ...over,
  });
  const receber = async (body: object, nav = admin) => {
    const res = await nav.post('/stock/receipts', body, chave());
    expectStatus(res, 201);
    return StockReceiptSchema.parse(res.body);
  };
  const titulos = (receiptId: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.financeTitle.findMany({ where: { stockReceiptId: receiptId }, orderBy: { installmentNumber: 'asc' } }),
    );
  const divergencias = () =>
    inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM consumable_divergences()`);
  /** A recusa e o campo apontado. */
  const recusaNo = (res: Parameters<typeof expectProblem>[0], campo: string) => {
    expectProblem(res, 400, 'validation_failed');
    expect((res.body as { errors: { path: string }[] }).errors.map((e) => e.path)).toContain(campo);
  };
  const eventos = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));

  // ------------------------------------------------------------------ cadastro

  describe('cadastro', () => {
    it('cadastra, procura, altera, desativa e reativa; nome e GTIN não se repetem', async () => {
      const seringa = await cadastrar({ ...SERINGA, gtin: '7894900011517', ncm: '9018.31.19' });
      expect(seringa).toMatchObject({ ...SERINGA, ncm: '90183119', status: 'active', locked: false, version: 1 });
      const luva = await cadastrar({ name: 'Luva de procedimento M', category: 'ppe', unit: 'pair' });
      expectProblem(
        await admin.post('/consumables', { ...SERINGA, name: ' seringa  1 ML ' }, chave()),
        409,
        'consumable.name_duplicate',
      );
      expectProblem(
        await admin.post('/consumables', { ...SERINGA, name: 'Outra', gtin: '7894900011517' }, chave()),
        409,
        'consumable.gtin_duplicate',
      );

      const nomes = async (query: string) =>
        ConsumablePageSchema.parse((await admin.get(`/consumables?${query}`)).body).items.map((c) => c.name);
      expect(await nomes('')).toEqual(['Luva de procedimento M', 'Seringa 1 ml']);
      expect(await nomes('q=SERINGA')).toEqual(['Seringa 1 ml']);
      expect(await nomes('q=789490')).toEqual(['Seringa 1 ml']);
      expect(await nomes('category=ppe')).toEqual(['Luva de procedimento M']);
      const primeira = ConsumablePageSchema.parse((await admin.get('/consumables?limit=1')).body);
      expect(await nomes(`limit=1&cursor=${encodeURIComponent(primeira.nextCursor!)}`)).toEqual(['Seringa 1 ml']);

      const url = `/consumables/${luva.id}`;
      expectProblem(await admin.patch(url, { version: 9, name: 'X luva' }), 409, 'resource.version_conflict');
      expectProblem(await admin.patch(url, { version: 1, name: 'Seringa 1 ml' }), 409, 'consumable.name_duplicate');
      const alterada = ConsumableSchema.parse((await admin.patch(url, { version: 1, unit: 'box' })).body);
      expect(alterada).toMatchObject({ unit: 'box', version: 2 });
      const inativa = ConsumableSchema.parse((await admin.post(`${url}/deactivate`, { version: 2 })).body);
      expect(inativa).toMatchObject({ status: 'inactive', version: 3 });
      expect(await nomes('status=active')).toEqual(['Seringa 1 ml']);
      expect(ConsumableSchema.parse((await admin.post(`${url}/reactivate`, { version: 3 })).body).status).toBe(
        'active',
      );
      expect((await eventos('consumable.updated')).map((e) => e.changes)).toEqual([
        { before: { unit: 'pair' }, after: { unit: 'box' } },
      ]);
    });

    it('só quem gere o catálogo da rede cadastra; o gerente lê', async () => {
      await cadastrar();
      const boss = await manager();
      expectStatus(await boss.get('/consumables'), 200);
      expectProblem(await boss.post('/consumables', { ...SERINGA, name: 'Outra' }, chave()), 403, 'access.forbidden');
    });

    it('a unidade de controle trava no primeiro movimento', async () => {
      const seringa = await cadastrar();
      await abrir(seringa.id, 10, '0.50');
      const url = `/consumables/${seringa.id}`;
      const atual = ConsumableSchema.parse((await admin.get(url)).body);
      expect(atual).toMatchObject({ locked: true, version: 1 });
      expectProblem(await admin.patch(url, { version: 1, unit: 'box' }), 409, 'consumable.unit_locked');
      expectStatus(await admin.patch(url, { version: 1, name: 'Seringa de 1 ml' }), 200);
    });
  });

  // ------------------------------------------------------------------ nota recebida

  describe('recebimento', () => {
    it('vacina e seringa na mesma nota: as duas entram, e o total da nota fecha com as duas', async () => {
      const seringa = await cadastrar();
      const corpo = nota({ total: '350.00', items: [vacina(10, '250.00')], consumables: [caixa(seringa.id)] });
      const recibo = await receber(corpo);
      expect(recibo.items).toHaveLength(1);
      expect(recibo.consumables).toMatchObject([
        {
          consumable: { id: seringa.id, name: 'Seringa 1 ml', unit: 'unit' },
          quantity: 2,
          unitsPerPackage: 100,
          accepted: 200,
          refused: 0,
          acquisitionCost: '100.00',
          unitCost: '0.5000',
        },
      ]);
      expect(await saldoDe(seringa.id)).toMatchObject({
        onHand: 200,
        averageCost: '0.5000',
        value: '100.00',
        canOpen: false,
      });
      // Uma conta só, com a nota inteira; o insumo pago não tem pedido, então o Financeiro aprova.
      const [titulo, ...resto] = await titulos(recibo.id);
      expect(resto).toEqual([]);
      expect(titulo!.amount.toFixed(2)).toBe('350.00');
      expect(titulo!.flags).not.toContain('approval_waived');

      const lista = StockReceiptPageSchema.parse((await admin.get(`/stock/receipts?unitId=${unitId}`)).body).items;
      expect(lista.find((r) => r.id === recibo.id)).toMatchObject({ itemCount: 1, doses: 10, consumableCount: 1 });
      const [evento] = (await eventos('stock.received')).filter((e) => e.entityId === recibo.id);
      expect(evento!.changes).toMatchObject({ itemCount: 1, consumableCount: 1 });

      // O total que não soma os insumos é recusado.
      expectProblem(
        await admin.post(
          '/stock/receipts',
          nota({ total: '250.00', items: [vacina(10, '250.00')], consumables: [caixa(seringa.id)] }),
          chave(),
        ),
        422,
        'stock.invoice_total_mismatch',
      );
      expect(await divergencias()).toEqual([]);
    });

    it('a nota só de insumos entra sem temperatura; com vacina, a temperatura é obrigatória', async () => {
      const seringa = await cadastrar();
      const recibo = await receber(nota({ total: '100.00', consumables: [caixa(seringa.id)] }));
      expect(recibo).toMatchObject({ items: [], arrivalTemperatureC: null, arrivalOutOfRange: false });
      recusaNo(
        await admin.post(
          '/stock/receipts',
          nota({ total: '250.00', items: [vacina(10, '250.00')], arrivalTemperatureC: null }),
          chave(),
        ),
        'arrivalTemperatureC',
      );
      recusaNo(await admin.post('/stock/receipts', nota({ total: '0.00' }), chave()), 'items');
    });

    it('a parte recusada na porta não entra e sai do custo e da conta a pagar, com o aviso ao Financeiro', async () => {
      const seringa = await cadastrar();
      recusaNo(
        await admin.post(
          '/stock/receipts',
          nota({ total: '100.00', consumables: [caixa(seringa.id, { refusedQuantity: 50 })] }),
          chave(),
        ),
        'consumables.0.refusalReason',
      );
      const recibo = await receber(
        nota({
          total: '100.00',
          consumables: [caixa(seringa.id, { refusedQuantity: 50, refusalReason: 'damaged', refusalNote: 'Molhada' })],
        }),
      );
      expect(recibo.consumables[0]).toMatchObject({
        accepted: 150,
        refused: 50,
        refusalReason: 'damaged',
        refusalNote: 'Molhada',
        acquisitionCost: '75.00',
        unitCost: '0.5000',
      });
      const [titulo] = await titulos(recibo.id);
      expect(titulo!.amount.toFixed(2)).toBe('75.00');
      expect(titulo!.flags).toContain('door_refusal');
      expect((await saldoDe(seringa.id)).onHand).toBe(150);
    });

    it('a bonificação entra sem custo, com o motivo guardado', async () => {
      const seringa = await cadastrar();
      const bonus = { isBonus: true };
      recusaNo(
        await admin.post(
          '/stock/receipts',
          nota({ total: '100.00', consumables: [caixa(seringa.id, bonus)] }),
          chave(),
        ),
        'withoutOrderReason',
      );
      const recibo = await receber(
        nota({ total: '100.00', withoutOrderReason: 'Amostra', consumables: [caixa(seringa.id, bonus)] }),
      );
      expect(recibo).toMatchObject({ withoutOrderReason: 'Amostra', consumables: [{ acquisitionCost: '0.00' }] });
      expect(await saldoDe(seringa.id)).toMatchObject({ onHand: 200, averageCost: '0.0000' });
      expect(await titulos(recibo.id)).toEqual([]);
      const avisos = await admin.get('/stock/alerts');
      expectStatus(avisos, 200);
      expect(StockAlertListSchema.parse(avisos.body).items.find((a) => a.entityId === recibo.id)).toMatchObject({
        kind: 'receipt_without_order',
        message: expect.stringContaining('recebida com bonificação ou doação') as unknown,
      });
    });

    it('insumo desativado não entra; o de outra rede não existe', async () => {
      const seringa = await cadastrar();
      expectStatus(await admin.post(`/consumables/${seringa.id}/deactivate`, { version: 1 }), 200);
      expectProblem(
        await admin.post('/stock/receipts', nota({ total: '100.00', consumables: [caixa(seringa.id)] }), chave()),
        409,
        'consumable.inactive',
      );
      recusaNo(
        await admin.post(
          '/stock/receipts',
          nota({ total: '100.00', consumables: [caixa(crypto.randomUUID())] }),
          chave(),
        ),
        'consumables.0.consumableId',
      );
    });

    it('o código do fornecedor é lembrado na próxima nota; sem código, vale o GTIN do cadastro', async () => {
      const seringa = await cadastrar({ ...SERINGA, gtin: '7894900011517' });
      const conhecer = async (items: object[]) =>
        StockReceiptMatchSchema.parse(
          (await admin.post('/stock/receipts/match', { unitId, supplierId: sup.fornecedorId, items })).body,
        ).items;
      const item = { description: 'SERINGA DESC 1ML C/100' };
      expect(await conhecer([{ ...item, supplierCode: 'SER-9' }])).toMatchObject([{ consumable: null }]);
      expect(await conhecer([{ ...item, gtin: '7894900011517' }])).toMatchObject([
        { productId: null, consumable: { id: seringa.id, unitsPerPackage: null } },
      ]);

      await receber(nota({ total: '100.00', consumables: [caixa(seringa.id, { supplierCode: 'SER-9' })] }));
      expect(
        await conhecer([
          { ...item, supplierCode: 'SER-9' },
          { description: 'Vacina', gtin: sup.gtin },
        ]),
      ).toMatchObject([
        { productId: null, consumable: { id: seringa.id, unitsPerPackage: 100 } },
        { productId: sup.apresentacaoId, consumable: null },
      ]);
    });

    it('com o XML guardado, o custo do insumo é o da linha da nota, e o NCM dela vira sugestão', async () => {
      const seringa = await cadastrar();
      // IPI e ICMS-ST da nota entram no custo.
      const costs = { product: '100.00', ipi: '5.00', icmsSt: '9.50' };
      const corpo = nota({ total: '114.50', consumables: [caixa(seringa.id, { invoiceItemNumber: 1, costs })] });
      const xml = nfeXml({
        issuer: sup.fornecedorCnpj,
        recipient: cnpj,
        number: numero,
        issuedOn: dia(-1),
        total: '114.50',
        items: [{ ncm: '90183119', taxes: FULL_TAXES, value: '100.00' }],
      });
      expectStatus(
        await admin.post(`/fiscal/nfe-documents?unitId=${unitId}`, Buffer.from(xml, 'utf8'), {
          headers: { 'Content-Type': 'application/xml' },
        }),
        201,
      );
      const outroCusto = {
        ...corpo,
        consumables: [{ ...corpo.consumables[0], costs: { ...costs, product: '99.00' } }],
      };
      const recusa = await admin.post('/stock/receipts', outroCusto, chave());
      expectProblem(recusa, 422, 'stock.receipt_xml_mismatch');
      expect(JSON.stringify(recusa.body)).toContain('consumables.0.costs.product');

      // Com parte recusada, o valor informado continua o da linha inteira.
      const parcial = { refusedQuantity: 100, refusalReason: 'damaged' };
      await receber({ ...corpo, consumables: [{ ...corpo.consumables[0], ...parcial }] });
      const sugestao = await admin.get(`/consumables/${seringa.id}/note-hint`);
      expect(ItemNoteHintSchema.parse(sugestao.body).hint).toMatchObject({
        noteNumber: numero,
        ncm: '90183119',
        taxClassCode: '000001',
      });
    });

    it('o estorno aprovado do recebimento tira os insumos; com o saldo já gasto, não estorna', async () => {
      const seringa = await cadastrar();
      const recibo = await receber(
        nota({ total: '350.00', items: [vacina(10, '250.00')], consumables: [caixa(seringa.id)] }),
      );
      const [entrada] = ConsumableMovementPageSchema.parse(
        (await admin.get(`/stock/consumables/movements?unitId=${unitId}`)).body,
      ).items;
      expect(entrada).toMatchObject({
        kind: 'entry',
        quantity: 200,
        receipt: { id: recibo.id, invoiceNumber: numero },
        canReverse: false,
      });
      expectProblem(
        await admin.post(`/stock/consumables/movements/${entrada!.id}/reverse`, { reason: 'Engano' }, chave()),
        409,
        'consumable.not_reversible',
      );

      const [uso] = await usar(seringa.id, 1);
      const pedirEstorno = () =>
        admin.post(`/stock/receipts/${recibo.id}/reversal`, { reason: 'Nota lançada por engano' }, chave());
      expectProblem(await pedirEstorno(), 409, 'stock.receipt_not_reversible');
      expectStatus(
        await admin.post(`/stock/consumables/movements/${uso!.id}/reverse`, { reason: 'Uso errado' }, chave()),
        201,
      );
      const pedido = StockRequestSchema.parse((await pedirEstorno()).body);
      expect(pedido.consumables).toEqual([{ consumable: { id: seringa.id, ...SERINGA }, quantity: 200 }]);
      const boss = await manager();
      // Gasto entre o pedido e a aprovação: a aprovação recusa, e nada sai.
      const [outroUso] = await usar(seringa.id, 1);
      expectProblem(
        await boss.post(`/stock/requests/${pedido.id}/approve`, { reason: 'Conferido' }),
        409,
        'stock.receipt_not_reversible',
      );
      expect((await saldoDe(seringa.id)).onHand).toBe(199);
      expectStatus(
        await admin.post(`/stock/consumables/movements/${outroUso!.id}/reverse`, { reason: 'Uso errado' }, chave()),
        201,
      );
      expectStatus(await boss.post(`/stock/requests/${pedido.id}/approve`, { reason: 'Conferido' }), 200);
      expect(await saldoDe(seringa.id)).toMatchObject({ onHand: 0, value: '0.00' });
      expect(await divergencias()).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ saldo da unidade

  describe('uso, perda, contagem e saldo inicial', () => {
    it('o saldo inicial pede o custo e só entra uma vez; o uso e a perda saem pela média', async () => {
      const seringa = await cadastrar();
      const luva = await cadastrar({ name: 'Luva M', category: 'ppe', unit: 'pair' });
      expect(await saldoDe(seringa.id)).toMatchObject({ onHand: 0, canOpen: true, lastMovementAt: null });
      const lancados = await operar('openings', {
        reason: 'Saldo da implantação',
        lines: [
          { consumableId: seringa.id, quantity: 100, unitCost: '0.50' },
          { consumableId: luva.id, quantity: 40, unitCost: '1.2345' },
        ],
      });
      expect(lancados).toHaveLength(2);
      expect((await saldos()).totalValue).toBe('99.38');
      expectProblem(
        await admin.post(
          '/stock/consumables/openings',
          { unitId, reason: 'De novo', lines: [{ consumableId: seringa.id, quantity: 1, unitCost: '1.00' }] },
          chave(),
        ),
        409,
        'consumable.opening_exists',
      );

      const [uso] = await usar(seringa.id, 30);
      expect(uso).toMatchObject({ kind: 'consumption', quantity: -30, unitCost: '0.5000', totalCost: '15.00' });
      recusaNo(
        await admin.post(
          '/stock/consumables/outputs',
          { unitId, kind: 'loss', lines: [{ consumableId: seringa.id, quantity: 1 }] },
          chave(),
        ),
        'reason',
      );
      const [perda] = await operar('outputs', {
        kind: 'loss',
        reason: 'Caixa molhada',
        lines: [{ consumableId: seringa.id, quantity: 20 }],
      });
      expect(perda).toMatchObject({ kind: 'loss', quantity: -20, reason: 'Caixa molhada', canReverse: true });
      const recusa = await admin.post(
        '/stock/consumables/outputs',
        {
          unitId,
          kind: 'consumption',
          lines: [
            { consumableId: luva.id, quantity: 1 },
            { consumableId: seringa.id, quantity: 51 },
          ],
        },
        chave(),
      );
      expectProblem(recusa, 409, 'consumable.insufficient');
      expect(JSON.stringify(recusa.body)).toContain('lines.1.quantity');
      expect((await saldoDe(luva.id)).onHand).toBe(40);

      const [evento] = await eventos('stock.consumable_lost');
      expect(evento).toMatchObject({
        entityType: 'consumable_movement',
        entityId: perda!.id,
        entityLabel: 'Seringa 1 ml',
      });
      expect(evento!.changes).toEqual({
        lines: [{ consumableId: seringa.id, quantity: -20, kind: 'loss' }],
        reason: 'Caixa molhada',
      });
    });

    it('a contagem lança só a diferença: a falta é uso, a sobra entra pela média; saldo mudado é recusado', async () => {
      const seringa = await cadastrar();
      const luva = await cadastrar({ name: 'Luva M', category: 'ppe', unit: 'pair' });
      await abrir(seringa.id, 100, '0.50');
      await abrir(luva.id, 10, '2.00');
      const contar = (a: [number, number], b: [number, number]) => ({
        unitId,
        lines: [
          { consumableId: seringa.id, counted: a[0], expected: a[1] },
          { consumableId: luva.id, counted: b[0], expected: b[1] },
        ],
      });
      const recusa = await admin.post('/stock/consumables/counts', contar([80, 90], [10, 10]), chave());
      expectProblem(recusa, 409, 'consumable.count_changed');
      expect(JSON.stringify(recusa.body)).toContain('O saldo agora é 100');
      const feitos = await operar('counts', contar([80, 100], [12, 10]));
      expect(feitos.map((m) => [m.consumable.name, m.kind, m.quantity, m.totalCost]).sort()).toEqual([
        ['Luva M', 'count_in', 2, '4.00'],
        ['Seringa 1 ml', 'count_out', -20, '10.00'],
      ]);
      expect(await operar('counts', contar([80, 80], [12, 12]))).toEqual([]);
      expect(
        (await eventos('stock.consumable_counted')).map((e) => (e.changes as { countedLines: number }).countedLines),
      ).toEqual([2, 2]);
      expect(await divergencias()).toEqual([]);
    });

    it('o estorno devolve o custo que saiu, uma vez, e aparece no histórico', async () => {
      const seringa = await cadastrar();
      await abrir(seringa.id, 10, '1.00');
      const [uso] = await usar(seringa.id, 4);
      const estornar = (id: string) =>
        admin.post(`/stock/consumables/movements/${id}/reverse`, { reason: 'Lançado em dobro' }, chave());
      const res = await estornar(uso!.id);
      expectStatus(res, 201);
      const [estorno] = ConsumableMovementsSchema.parse(res.body).items;
      expect(estorno).toMatchObject({ kind: 'reversal', quantity: 4, totalCost: '4.00', canReverse: false });
      expectProblem(await estornar(uso!.id), 409, 'consumable.not_reversible');
      expectProblem(await estornar(estorno!.id), 409, 'consumable.not_reversible');
      expectProblem(await estornar(crypto.randomUUID()), 404, 'resource.not_found');

      const pagina = async (query = '') =>
        ConsumableMovementPageSchema.parse(
          (await admin.get(`/stock/consumables/movements?unitId=${unitId}${query}`)).body,
        );
      const todos = (await pagina()).items;
      expect(todos.map((m) => [m.kind, m.reversed])).toEqual([
        ['reversal', false],
        ['consumption', true],
        ['opening', false],
      ]);
      const primeira = await pagina('&limit=2');
      expect((await pagina(`&limit=2&cursor=${encodeURIComponent(primeira.nextCursor!)}`)).items).toEqual([todos[2]]);
      expect((await pagina('&kind=consumption')).items).toHaveLength(1);
    });

    it('a repetição com a mesma chave não lança de novo', async () => {
      const seringa = await cadastrar();
      await abrir(seringa.id, 10, '1.00');
      const repetida = chave();
      const corpo = { unitId, kind: 'consumption', lines: [{ consumableId: seringa.id, quantity: 3 }] };
      const a = await admin.post('/stock/consumables/outputs', corpo, repetida);
      const b = await admin.post('/stock/consumables/outputs', corpo, repetida);
      expect(b.body).toEqual(a.body);
      expect((await saldoDe(seringa.id)).onHand).toBe(7);
    });

    it('o insumo desativado ainda pode ser gasto e some da tela quando o saldo acaba', async () => {
      const seringa = await cadastrar();
      await abrir(seringa.id, 2, '1.00');
      expectStatus(await admin.post(`/consumables/${seringa.id}/deactivate`, { version: 1 }), 200);
      expect((await saldoDe(seringa.id)).consumable.status).toBe('inactive');
      await usar(seringa.id, 2);
      expect((await saldos()).items).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ permissões

  it('o Aplicador recebe, usa e conta sem ver custo nem estornar; a outra unidade fica fora', async () => {
    const seringa = await cadastrar();
    const enfermagem = await aplicador();
    const [aberto] = await abrir(seringa.id, 100, '0.50', enfermagem);
    expect(aberto).toMatchObject({ quantity: 100, unitCost: null, totalCost: null, canReverse: false });
    const recibo = await receber(nota({ total: '100.00', consumables: [caixa(seringa.id)] }), enfermagem);
    expect(recibo.consumables[0]).toMatchObject({ accepted: 200, acquisitionCost: null, unitCost: null });
    const [uso] = await usar(seringa.id, 5, enfermagem);
    expect(await saldos(enfermagem)).toMatchObject({
      totalValue: null,
      items: [{ onHand: 295, averageCost: null, value: null }],
    });
    await operar('counts', { lines: [{ consumableId: seringa.id, counted: 290, expected: 295 }] }, enfermagem);
    expectProblem(
      await enfermagem.post(`/stock/consumables/movements/${uso!.id}/reverse`, { reason: 'Engano' }, chave()),
      403,
      'access.forbidden',
    );
    recusaNo(await enfermagem.get(`/stock/consumables?unitId=${outraUnidade}`), 'unitId');
    expectProblem(
      await enfermagem.post('/consumables', { ...SERINGA, name: 'Outra' }, chave()),
      403,
      'access.forbidden',
    );
    expect(JSON.stringify(enfermagem.responses.map((r) => r.res.body as unknown))).not.toMatch(/"0\.5000"|"100\.00"/);
    const sugestao = await admin.get(`/consumables/${seringa.id}/note-hint`);
    expect(ItemNoteHintSchema.parse(sugestao.body).hint).toBeNull();
  });
});
