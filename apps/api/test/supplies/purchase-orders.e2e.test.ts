import {
  PurchaseApprovalLimitListSchema,
  PurchaseOrderPageSchema,
  PurchaseOrderSchema,
  type PurchaseOrder,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const DAY = 86_400_000;
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);

describe('M03: pedidos de compra, transições e alçadas (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unitId: string;
  let supplierId: string;
  let productId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    // Data base fixa do teste: cada login com MFA avança o relógio, e perto da meia-noite UTC a data
    // mudaria no meio do teste (o mesmo lote com duas validades).
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unitId = net.units[0]!.id;
    const supplier = await admin.post(
      '/suppliers',
      {
        cnpj: '11444777000161',
        corporateName: 'Distribuidora Fictícia Ltda',
      },
      chave(),
    );
    supplierId = (supplier.body as { id: string }).id;
    const vaccine = await admin.post('/vaccines', { name: 'Hepatite B', route: 'intramuscular' }, chave());
    const product = await admin.post(
      '/vaccine-products',
      {
        vaccineId: (vaccine.body as { id: string }).id,
        manufacturer: 'Fabricante Fictício',
        tradeName: 'Hepatite B 10 doses',
        anvisaRegistration: '1234567890123',
        dosesPerVial: 10,
        vialsPerPack: 1,
        openVialHours: 6,
      },
      chave(),
    );
    productId = (product.body as { id: string }).id;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const body = (extra: Record<string, unknown> = {}) => ({
    unitId,
    supplierId,
    items: [{ productId, packs: 3, packPrice: '89.9050' }],
    ...extra,
  });
  const create = async (extra: Record<string, unknown> = {}): Promise<PurchaseOrder> => {
    const res = await admin.post('/purchase-orders', body(extra), chave());
    expectStatus(res, 201);
    return PurchaseOrderSchema.parse(res.body);
  };
  const get = async (id: string) => PurchaseOrderSchema.parse((await admin.get(`/purchase-orders/${id}`)).body);
  const events = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));
  /** Pedido de OUTRA pessoa (a recepcionista), gravado direto no banco, como se ela tivesse criado e submetido. */
  const orderByReception = (packs = 3, submitted = true) =>
    inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } });
      const [next] = await tx.$queryRaw<
        { n: number }[]
      >`SELECT coalesce(max(number), 0)::int + 1 AS n FROM purchase_orders`;
      const line = ((packs * 899050 + 50) / 100 / 100).toFixed(2);
      const order = await tx.purchaseOrder.create({
        data: {
          tenantId: net.tenantId,
          number: next!.n,
          unitId,
          legalEntityId: unit.legalEntityId,
          supplierId,
          total: line,
          createdBy: net.reception.id,
        },
      });
      await tx.purchaseOrderItem.create({
        data: {
          tenantId: net.tenantId,
          orderId: order.id,
          productId,
          packs,
          packPrice: '89.9050',
          dosesPerPack: 10,
          doses: packs * 10,
          lineTotal: line,
        },
      });
      if (submitted) {
        await tx.purchaseOrder.update({
          where: { id: order.id },
          data: {
            status: 'submitted',
            submittedAt: new Date(),
            submittedBy: net.reception.id,
            version: { increment: 1 },
          },
        });
      }
      return order.id;
    });
  const limitsTable = async () =>
    PurchaseApprovalLimitListSchema.parse((await admin.get('/settings/purchase-approval-limits')).body);
  const setLimits = async (limits: { role: string; maxTotal: string | null }[]) => {
    const table = await limitsTable();
    const roleId = (name: string) => table.items.find((r) => r.roleName === name)!.roleId;
    const res = await admin.put('/settings/purchase-approval-limits', {
      limits: limits.map((l) => ({ roleId: roleId(l.role), maxTotal: l.maxTotal })),
    });
    expectStatus(res, 200);
  };

  describe('rascunho', () => {
    it('copia os fatores, calcula o total sem ponto flutuante, numera em sequência e repete pela chave', async () => {
      const key = chave();
      const first = await admin.post('/purchase-orders', body({ notes: 'Urgente', expectedOn: isoDay(start, 7) }), key);
      expectStatus(first, 201);
      const order = PurchaseOrderSchema.parse(first.body);
      expect(order).toMatchObject({
        number: 1,
        status: 'draft',
        total: '269.72',
        buyerCnpj: '11222333000181',
        allowedActions: ['submit', 'cancel'],
        approvalBlockedBy: null,
        editorIds: [],
      });
      expect(order.items[0]).toMatchObject({
        packs: 3,
        packPrice: '89.9050',
        dosesPerPack: 10,
        doses: 30,
        receivedDoses: 0,
        lineTotal: '269.72',
      });
      const again = await admin.post('/purchase-orders', body({ notes: 'Urgente', expectedOn: isoDay(start, 7) }), key);
      expect(PurchaseOrderSchema.parse(again.body).id).toBe(order.id);
      expect((await create()).number).toBe(2);
      expect(await events('purchase_order.created')).toHaveLength(2);
    });

    it('aceita fornecedor sem licença; recusa fornecedor inativo, apresentação desativada e unidade sem acesso', async () => {
      // 0.13.1: a licença sanitária saiu do cadastro e não recusa mais o pedido (decisão 5 revogada).
      const semLicenca = await admin.post(
        '/suppliers',
        { cnpj: '45723174000110', corporateName: 'Sem Licença Ltda' },
        chave(),
      );
      const outroId = (semLicenca.body as { id: string }).id;
      expectStatus(await admin.post('/purchase-orders', body({ supplierId: outroId }), chave()), 201);
      expectStatus(await admin.post(`/suppliers/${outroId}/deactivate`, { version: 1 }), 200);
      const res = await admin.post('/purchase-orders', body({ supplierId: outroId }), chave());
      expect(expectProblem(res, 409, 'supplier.inactive').errors?.[0]?.path).toBe('supplierId');

      await admin.post(`/vaccine-products/${productId}/deactivate`, { version: 1 });
      const inativa = await admin.post('/purchase-orders', body(), chave());
      expect(expectProblem(inativa, 409, 'catalog.product_inactive').errors?.[0]?.path).toBe('items.0.productId');

      const semUnidade = await admin.post(
        '/purchase-orders',
        body({ unitId: '01900000-0000-7000-8000-000000000999' }),
        chave(),
      );
      expect(expectProblem(semUnidade, 400, 'validation_failed').errors?.[0]?.path).toBe('unitId');
    });

    it('edita só o rascunho: itens substituem a lista, versão e alteração vazia; depois de submeter, recusa', async () => {
      const order = await create();
      let res = await admin.patch(`/purchase-orders/${order.id}`, {
        version: 1,
        items: [{ productId, packs: 1, packPrice: '10' }],
      });
      expectStatus(res, 200);
      expect(PurchaseOrderSchema.parse(res.body)).toMatchObject({ total: '10.00', version: 2 });
      expectProblem(
        await admin.patch(`/purchase-orders/${order.id}`, { version: 1, notes: 'x' }),
        409,
        'resource.version_conflict',
      );
      expectProblem(
        await admin.patch(`/purchase-orders/${order.id}`, { version: 2, notes: null }),
        400,
        'validation_failed',
      );
      res = await admin.post(`/purchase-orders/${order.id}/submit`, { version: 2 });
      expect(PurchaseOrderSchema.parse(res.body)).toMatchObject({ status: 'submitted', approvalBlockedBy: 'author' });
      expectProblem(
        await admin.patch(`/purchase-orders/${order.id}`, { version: 3, notes: 'y' }),
        409,
        'purchase.invalid_transition',
      );
    });
  });

  describe('aprovação', () => {
    it('autor não aprova; pedido de outra pessoa entra na fila e é aprovado dentro da alçada', async () => {
      const mine = await create();
      await admin.post(`/purchase-orders/${mine.id}/submit`, { version: 1 });
      expectProblem(
        await admin.post(`/purchase-orders/${mine.id}/approve`, { version: 2 }),
        403,
        'purchase.self_approval',
      );

      const theirs = await orderByReception();
      const queue = PurchaseOrderPageSchema.parse((await admin.get('/purchase-orders?awaitingMyApproval=true')).body);
      expect(queue.items.map((o) => o.id)).toEqual([theirs]);
      expect(queue.items[0]?.awaitingMyApproval).toBe(true);
      const detail = await get(theirs);
      expect(detail.allowedActions).toEqual(['approve', 'reject', 'cancel']);

      const res = await admin.post(`/purchase-orders/${theirs}/approve`, { version: 2 });
      expectStatus(res, 200);
      const approved = PurchaseOrderSchema.parse(res.body);
      expect(approved.status).toBe('approved');
      expect(approved.approved?.userId).toBe(net.admin.id);
      const [event] = await events('purchase_order.approved');
      expect(event?.changes).toMatchObject({ total: '269.72', approvalLimit: 'sem limite' });
    });

    it('alçada: acima do limite e sem alçada configurada não aprovam (e saem da fila)', async () => {
      const theirs = await orderByReception();
      await setLimits([
        { role: 'Administrador da rede', maxTotal: '100.00' },
        { role: 'Financeiro', maxTotal: null },
        { role: 'Gerente de unidade', maxTotal: '20000.00' },
      ]);
      expect((await get(theirs)).approvalBlockedBy).toBe('over_limit');
      expectProblem(await admin.post(`/purchase-orders/${theirs}/approve`, { version: 2 }), 403, 'purchase.over_limit');
      expect(
        PurchaseOrderPageSchema.parse((await admin.get('/purchase-orders?awaitingMyApproval=true')).body).items,
      ).toEqual([]);

      await setLimits([{ role: 'Gerente de unidade', maxTotal: '20000.00' }]);
      expect((await get(theirs)).approvalBlockedBy).toBe('no_limit_configured');
      expectProblem(
        await admin.post(`/purchase-orders/${theirs}/approve`, { version: 2 }),
        403,
        'purchase.no_limit_configured',
      );
      const table = await limitsTable();
      expect(table.items.find((r) => r.roleName === 'Administrador da rede')).toMatchObject({
        configured: false,
        maxTotal: null,
      });
      expect(await events('purchase_approval_limits.updated')).toHaveLength(2);
    });

    it('aviso de pedido fracionado: a soma do fornecedor na unidade em 30 dias passa da alçada', async () => {
      await setLimits([{ role: 'Administrador da rede', maxTotal: '300.00' }]);
      const first = await orderByReception();
      expect((await get(first)).splitOrderWarning).toBe(false);
      const second = await orderByReception();
      expect((await get(second)).splitOrderWarning).toBe(true);
    });

    it('papel que não aprova não entra na tabela de alçadas', async () => {
      const reception = await inTenant(owner, net.tenantId, (tx) =>
        tx.role.findFirstOrThrow({ where: { systemKey: 'reception' }, select: { id: true } }),
      );
      const res = await admin.put('/settings/purchase-approval-limits', {
        limits: [{ roleId: reception.id, maxTotal: null }],
      });
      expect(expectProblem(res, 400, 'validation_failed').errors?.[0]?.path).toBe('limits.0.roleId');
      const names = (await limitsTable()).items.map((r) => r.roleName).sort();
      expect(names).toEqual(['Administrador da rede', 'Financeiro', 'Gerente de unidade']);
    });
  });

  describe('outras transições', () => {
    it('rejeitar volta a rascunho com o motivo e quem submeteu continua autor; enviar, cancelar e encerrar', async () => {
      const theirs = await orderByReception();
      let order = PurchaseOrderSchema.parse(
        (await admin.post(`/purchase-orders/${theirs}/reject`, { version: 2, reason: 'Preço acima do combinado' }))
          .body,
      );
      expect(order).toMatchObject({ status: 'draft', lastRejection: { reason: 'Preço acima do combinado' } });
      // A recepcionista criou E submeteu: ela já é autora pelo criador, e a lista não a repete.
      expect(order.editorIds).toEqual([]);
      // Pedido criado por um e submetido por outro: a rejeição põe quem submeteu entre os autores.
      const other = await orderByReception(3, false);
      await inTenant(owner, net.tenantId, (tx) =>
        tx.purchaseOrder.update({
          where: { id: other },
          data: {
            status: 'submitted',
            submittedAt: new Date(),
            submittedBy: net.manager.id,
            version: { increment: 1 },
          },
        }),
      );
      const rejected = PurchaseOrderSchema.parse(
        (await admin.post(`/purchase-orders/${other}/reject`, { version: 2, reason: 'Conferir o preço' })).body,
      );
      expect(rejected.editorIds).toEqual([net.manager.id]);

      const second = await orderByReception();
      order = PurchaseOrderSchema.parse((await admin.post(`/purchase-orders/${second}/approve`, { version: 2 })).body);
      order = PurchaseOrderSchema.parse((await admin.post(`/purchase-orders/${second}/send`, { version: 3 })).body);
      expect(order).toMatchObject({ status: 'sent', allowedActions: ['cancel'] });
      expectProblem(
        await admin.post(`/purchase-orders/${second}/close`, { version: 4, reason: 'Fim do saldo' }),
        409,
        'purchase.invalid_transition',
      );
      order = PurchaseOrderSchema.parse(
        (await admin.post(`/purchase-orders/${second}/cancel`, { version: 4, reason: 'Fornecedor sem estoque' })).body,
      );
      expect(order).toMatchObject({
        status: 'cancelled',
        cancelled: { reason: 'Fornecedor sem estoque' },
        allowedActions: [],
      });

      // Recebido em parte (o recebimento entra na C-10): o encerramento termina o saldo pendente.
      const third = await orderByReception();
      await admin.post(`/purchase-orders/${third}/approve`, { version: 2 });
      await inTenant(owner, net.tenantId, (tx) =>
        tx.purchaseOrder.update({
          where: { id: third },
          data: { status: 'partially_received', version: { increment: 1 } },
        }),
      );
      order = PurchaseOrderSchema.parse(
        (await admin.post(`/purchase-orders/${third}/close`, { version: 4, reason: 'Fornecedor não entrega o resto' }))
          .body,
      );
      expect(order.status).toBe('closed');
      const [closed] = await events('purchase_order.closed');
      expect(closed?.changes).toMatchObject({ pendingDoses: 30 });
    });

    it('lista com filtros e cursor; quem não lê compras recebe 403', async () => {
      for (let i = 0; i < 3; i += 1) await create();
      const page1 = PurchaseOrderPageSchema.parse((await admin.get('/purchase-orders?limit=2')).body);
      expect(page1.items.map((o) => o.number)).toEqual([3, 2]);
      const page2 = PurchaseOrderPageSchema.parse(
        (await admin.get(`/purchase-orders?limit=2&cursor=${page1.nextCursor!}`)).body,
      );
      expect(page2.items.map((o) => o.number)).toEqual([1]);
      expect(PurchaseOrderPageSchema.parse((await admin.get('/purchase-orders?status=submitted')).body).items).toEqual(
        [],
      );

      const reception = await signInWith(t, net.reception.email, net.reception.password);
      expectProblem(await reception.get('/purchase-orders'), 403, 'access.forbidden');
    });
  });
});
