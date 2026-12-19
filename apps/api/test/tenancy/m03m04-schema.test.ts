import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';
import { postStock } from '../support/stock.js';

const M04_TABLES = [
  'vaccines',
  'vaccine_products',
  'suppliers',
  'purchase_approval_limits',
  'purchase_orders',
  'purchase_order_items',
  'stock_lots',
  'stock_recalls',
  'stock_receipts',
  'stock_receipt_items',
  'stock_receipt_item_lots',
  'stock_receipt_refusals',
  'stock_requests',
  'stock_blocks',
  'stock_balances',
  'stock_cost_positions',
  'stock_cost_adjustments',
  'stock_movements',
  'consumables',
  'consumable_receipt_items',
  'consumable_supplier_codes',
  'consumable_balances',
  'consumable_cost_positions',
  'consumable_movements',
  'stock_inventories',
  'stock_inventory_counts',
  'stock_minimums',
  'cold_equipments',
  'temperature_readings',
] as const;

/**
 * Esquema do M03/M04 no BANCO (ADR-0010): saldo e razão só pela stock_post, um invariante de
 * disponível, doses bloqueadas sempre num bloqueio, vencido não sai, controle duplo por CHECK,
 * travas de primeiro uso e privilégio mínimo. Conectado como sl_app; o dono só onde o teste precisa
 * provar o gatilho. A fixture já deixa no lote: 1 (entrada) + 10 (saldo inicial), 2 bloqueadas.
 */
describe('M03/M04: esquema de suprimentos e estoque (sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  let b: TenantFixture;

  const asTenant = <T>(t: TenantFixture, fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: t.tenantId, userId: t.userId }, fn);
  const ownerIn = <T>(t: TenantFixture, fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(owner, { tenantId: t.tenantId }, fn);
  const balance = (t: TenantFixture, lotId = t.lotId) =>
    asTenant(t, (tx) =>
      tx.stockBalance.findUniqueOrThrow({
        where: { tenantId_unitId_lotId: { tenantId: t.tenantId, unitId: t.unitId, lotId } },
      }),
    );
  const divergences = (t: TenantFixture) =>
    asTenant(t, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`);
  const newRequest = (t: TenantFixture, kind = 'opening') =>
    asTenant(t, (tx) =>
      tx.stockRequest.create({
        data: {
          tenantId: t.tenantId,
          kind,
          unitId: t.unitId,
          reason: 'Teste',
          requestedBy: t.userId,
          lossReason: kind === 'loss' ? 'broken' : null,
        },
      }),
    );

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
    b = await createTenantFixture(app, 'b');
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  describe('privilégios', () => {
    it('sl_readonly não tem acesso a nenhuma tabela do M03/M04 (nem por coluna)', async () => {
      const rows = await app.$queryRaw<{ t: string; any_table: boolean; any_column: boolean }[]>`
        SELECT t,
               has_table_privilege('sl_readonly', t, 'SELECT,INSERT,UPDATE,DELETE') AS any_table,
               has_any_column_privilege('sl_readonly', t, 'SELECT,INSERT,UPDATE') AS any_column
        FROM unnest(${[...M04_TABLES]}::text[]) AS t`;
      expect(rows).toHaveLength(M04_TABLES.length);
      for (const row of rows) expect(row, row.t).toMatchObject({ any_table: false, any_column: false });
    });

    it('sl_app: saldo e razão só leitura; sem exclusão nos cadastros; stock_post executável', async () => {
      const has = (table: string, privilege: string) =>
        app.$queryRaw<{ ok: boolean }[]>`SELECT has_table_privilege('sl_app', ${table}, ${privilege}) AS ok`.then(
          (r) => r[0]!.ok,
        );
      for (const t of [
        'stock_balances',
        'stock_movements',
        'stock_cost_positions',
        'stock_cost_adjustments',
        // ADR-0054 §11: só a consumable_post grava.
        'consumable_balances',
        'consumable_cost_positions',
        'consumable_movements',
      ]) {
        expect(await has(t, 'SELECT')).toBe(true);
        for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) expect(await has(t, p), `${t} ${p}`).toBe(false);
      }
      for (const t of [
        'vaccines',
        'vaccine_products',
        'suppliers',
        'purchase_orders',
        'stock_lots',
        'stock_receipts',
      ]) {
        expect(await has(t, 'DELETE'), t).toBe(false);
      }
      const [fn] = await app.$queryRaw<{ ok: boolean; definer: boolean }[]>`
        SELECT has_function_privilege('sl_app', p.oid, 'EXECUTE') AS ok, p.prosecdef AS definer
        FROM pg_proc p WHERE p.proname = 'stock_post'`;
      expect(fn).toEqual({ ok: true, definer: true });
    });

    it('o sl_app não altera o saldo nem as doses de um bloqueio por fora da stock_post', async () => {
      expect(
        await dbError(
          asTenant(a, (tx) => tx.$executeRaw`UPDATE stock_balances SET on_hand = 999 WHERE lot_id = ${a.lotId}::uuid`),
        ),
      ).toMatch(/permission denied/);
      expect(
        await dbError(
          asTenant(
            a,
            (tx) => tx.$executeRaw`UPDATE stock_blocks SET doses_remaining = 0 WHERE id = ${a.stockBlockId}::uuid`,
          ),
        ),
      ).toMatch(/permission denied/);
    });

    it('razão é só inclusão também para o dono (gatilho)', async () => {
      expect(
        await dbError(
          ownerIn(a, (tx) => tx.$executeRaw`UPDATE stock_movements SET note = 'x' WHERE lot_id = ${a.lotId}::uuid`),
        ),
      ).toMatch(/somente inclusão/);
      expect(
        await dbError(
          ownerIn(
            a,
            (tx) => tx.$executeRaw`DELETE FROM temperature_readings WHERE equipment_id = ${a.coldEquipmentId}::uuid`,
          ),
        ),
      ).toMatch(/não são excluídas/);
      // Decisão 18: a leitura só aceita a confirmação da correção; o resto não muda nem para o dono.
      expect(
        await dbError(
          ownerIn(
            a,
            (tx) =>
              tx.$executeRaw`UPDATE temperature_readings SET current_c = 4 WHERE equipment_id = ${a.coldEquipmentId}::uuid`,
          ),
        ),
      ).toMatch(/temperature_readings_immutable/);
    });
  });

  describe('stock_post', () => {
    it('a fixture deixa o saldo igual ao razão e aos bloqueios', async () => {
      expect(await balance(a)).toMatchObject({ onHand: 11, reserved: 0, blocked: 2 });
      expect(await divergences(a)).toEqual([]);
    });

    it('saída do físico só cabe no disponível (bloqueado não sai como perda comum)', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          postStock(tx, {
            unitId: a.unitId,
            lotId: a.lotId,
            kind: 'loss',
            onHand: -10,
            reason: 'broken',
            recordedBy: a.userId,
          }),
        ),
      );
      expect(error).toMatch(/stock_insufficient_available/);
      await asTenant(a, (tx) =>
        postStock(tx, {
          unitId: a.unitId,
          lotId: a.lotId,
          kind: 'loss',
          onHand: -1,
          reason: 'broken',
          recordedBy: a.userId,
        }),
      );
      expect(await balance(a)).toMatchObject({ onHand: 10, blocked: 2 });
    });

    it('descarte do bloqueio esvazia o bloqueio e o encerra no zero', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          postStock(tx, {
            unitId: a.unitId,
            lotId: a.lotId,
            kind: 'loss',
            onHand: -3,
            blocked: -3,
            blockId: a.stockBlockId,
            reason: 'broken',
          }),
        ),
      );
      expect(error).toMatch(/stock_block_mismatch|stock_insufficient_available/);
      await asTenant(a, (tx) =>
        postStock(tx, {
          unitId: a.unitId,
          lotId: a.lotId,
          kind: 'loss',
          onHand: -2,
          blocked: -2,
          blockId: a.stockBlockId,
          reason: 'temperature_excursion',
          recordedBy: a.userId,
        }),
      );
      const block = await asTenant(a, (tx) => tx.stockBlock.findUniqueOrThrow({ where: { id: a.stockBlockId } }));
      expect(block).toMatchObject({ dosesRemaining: 0, endedBy: a.userId });
      expect(block.endedAt).not.toBeNull();
      expect(await balance(a)).toMatchObject({ onHand: 8, blocked: 0 });
      // Bloqueio encerrado não recebe mais doses.
      expect(
        await dbError(
          asTenant(a, (tx) =>
            postStock(tx, { unitId: a.unitId, lotId: a.lotId, kind: 'block', blocked: 1, blockId: a.stockBlockId }),
          ),
        ),
      ).toMatch(/stock_block_mismatch/);
      expect(await divergences(a)).toEqual([]);
    });

    it('dose bloqueada sempre pertence a um bloqueio (CHECK do razão)', async () => {
      const error = await dbError(
        asTenant(a, (tx) => postStock(tx, { unitId: a.unitId, lotId: a.lotId, kind: 'block', blocked: 1 })),
      );
      expect(error).toMatch(/stock_block_mismatch/);
    });

    it('sinais por tipo: entrada negativa e perda sem motivo são recusadas', async () => {
      const request = await newRequest(a);
      expect(
        await dbError(
          asTenant(a, (tx) =>
            postStock(tx, { unitId: a.unitId, lotId: a.lotId, kind: 'opening', onHand: -1, requestId: request.id }),
          ),
        ),
      ).toMatch(/stock_movements_signs_check/);
      expect(
        await dbError(
          asTenant(a, (tx) => postStock(tx, { unitId: a.unitId, lotId: a.lotId, kind: 'loss', onHand: -1 })),
        ),
      ).toMatch(/stock_movements_refs_check/);
    });

    it('lote vencido não é reservado nem desbloqueado (no fuso da unidade)', async () => {
      const expired = await asTenant(a, (tx) =>
        tx.stockLot.create({
          data: {
            tenantId: a.tenantId,
            productId: a.productId,
            lotNumber: 'VENCIDO1',
            expiresOn: new Date('2020-01-31'),
            createdBy: a.userId,
          },
        }),
      );
      const request = await newRequest(a);
      await asTenant(a, (tx) =>
        postStock(tx, { unitId: a.unitId, lotId: expired.id, kind: 'opening', onHand: 5, requestId: request.id }),
      );
      expect(
        await dbError(
          asTenant(a, (tx) => postStock(tx, { unitId: a.unitId, lotId: expired.id, kind: 'reserve', reserved: 1 })),
        ),
      ).toMatch(/stock_lot_expired/);
      // A perda por vencimento continua possível.
      await asTenant(a, (tx) =>
        postStock(tx, {
          unitId: a.unitId,
          lotId: expired.id,
          kind: 'loss',
          onHand: -5,
          reason: 'expired',
          recordedBy: a.userId,
        }),
      );
      expect(await balance(a, expired.id)).toMatchObject({ onHand: 0 });
    });

    it('o lote de outro tenant não existe para a stock_post', async () => {
      const error = await dbError(
        asTenant(a, (tx) => postStock(tx, { unitId: a.unitId, lotId: b.lotId, kind: 'reserve', reserved: 1 })),
      );
      expect(error).toMatch(/stock_post_not_found/);
      expect(await balance(b)).toMatchObject({ onHand: 11, reserved: 0 });
    });

    it('sem app.tenant_id a stock_post recusa', async () => {
      const error = await dbError(
        app.$queryRaw`SELECT stock_post(${a.unitId}::uuid, ${a.lotId}::uuid, 'reserve', 0, 1, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`,
      );
      expect(error).toMatch(/app\.tenant_id/);
    });
  });

  describe('controle duplo e travas', () => {
    it('quem criou, editou ou submeteu o pedido não o aprova (CHECK)', async () => {
      const set = (fields: Record<string, unknown>) =>
        asTenant(a, (tx) =>
          tx.purchaseOrder.update({ where: { id: a.purchaseOrderId }, data: { ...fields, version: { increment: 1 } } }),
        );
      await set({ editorIds: [b.userId] });
      await set({ status: 'submitted', submittedAt: new Date(), submittedBy: a.user2Id });
      expect(await dbError(set({ status: 'approved', approvedAt: new Date(), approvedBy: a.userId }))).toMatch(
        /purchase_orders_approver_not_author/,
      );
      expect(await dbError(set({ status: 'approved', approvedAt: new Date(), approvedBy: a.user2Id }))).toMatch(
        /purchase_orders_approver_not_author/,
      );
    });

    it('transição fora da tabela e item alterado fora do rascunho são recusados', async () => {
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.purchaseOrder.update({
              where: { id: a.purchaseOrderId },
              data: { status: 'received', version: { increment: 1 } },
            }),
          ),
        ),
      ).toMatch(/purchase_orders_invalid_transition/);
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.purchaseOrderItem.updateMany({ where: { orderId: a.purchaseOrderId }, data: { packs: 2, doses: 20 } }),
          ),
        ),
      ).toMatch(/purchase_order_items_edit_only_draft/);
    });

    it('pedido do estoque não é decidido por quem pediu (CHECK), salvo o saldo inicial na implantação', async () => {
      const selfDecision = (id: string) =>
        asTenant(a, (tx) =>
          tx.stockRequest.update({
            where: { id },
            data: { status: 'rejected', decidedAt: new Date(), decidedBy: a.userId, decisionReason: 'Teste' },
          }),
        );
      const loss = await newRequest(a, 'loss');
      expect(await dbError(selfDecision(loss.id))).toMatch(/stock_requests_decision_check/);
      // ADR-0045, adendo de 15/12: o banco aceita a mesma pessoa só no saldo inicial (e no completar dele); quando, a
      // API decide (administrador da rede sem outra pessoa que aprove o estoque da unidade).
      const opening = await newRequest(a);
      await selfDecision(opening.id);
      await asTenant(a, (tx) =>
        tx.stockRequest.update({
          where: { id: a.stockRequestId },
          data: { status: 'approved', decidedAt: new Date(), decidedBy: a.user2Id },
        }),
      );
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.stockRequest.update({
              where: { id: a.stockRequestId },
              data: { status: 'rejected', decisionReason: 'mudou de ideia' },
            }),
          ),
        ),
      ).toMatch(/supplies_closed_immutable|supplies_close_once_columns/);
    });

    it('apresentação usada trava fatores e faixa; nome comercial continua editável', async () => {
      const product = await asTenant(a, (tx) => tx.vaccineProduct.findUniqueOrThrow({ where: { id: a.productId } }));
      expect(product.firstUsedAt).not.toBeNull();
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.vaccineProduct.update({
              where: { id: a.productId },
              data: { dosesPerVial: 10, openVialHours: 6, version: { increment: 1 } },
            }),
          ),
        ),
      ).toMatch(/vaccine_products_locked_after_use/);
      const renamed = await asTenant(a, (tx) =>
        tx.vaccineProduct.update({
          where: { id: a.productId },
          data: { tradeName: 'Nome novo', version: { increment: 1 } },
        }),
      );
      expect(renamed.version).toBe(product.version + 1);
    });

    it('leitura de temperatura: faixa e fora da faixa calculadas pelo banco; faixa do equipamento trava', async () => {
      const reading = await asTenant(a, (tx) =>
        tx.temperatureReading.create({
          data: {
            tenantId: a.tenantId,
            equipmentId: a.coldEquipmentId,
            unitId: b.unitId,
            currentC: 9.5,
            rangeMinC: -50,
            rangeMaxC: 50,
            outOfRange: false,
            measuredAt: new Date(Date.now() - 60_000),
            recordedBy: a.userId,
          },
        }),
      );
      expect(reading).toMatchObject({ unitId: a.unitId, outOfRange: true });
      expect(Number(reading.rangeMaxC)).toBe(8);
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.coldEquipment.update({ where: { id: a.coldEquipmentId }, data: { maxC: 9, version: { increment: 1 } } }),
          ),
        ),
      ).toMatch(/cold_equipments_range_locked/);
    });

    it('a mesma NF não entra duas vezes na rede (enquanto não estornada)', async () => {
      const receipt = await asTenant(a, (tx) => tx.stockReceipt.findUniqueOrThrow({ where: { id: a.receiptId } }));
      const { id: _id, receivedAt: _at, ...copy } = receipt;
      expect(await dbError(asTenant(a, (tx) => tx.stockReceipt.create({ data: copy })))).toMatch(
        /stock_receipts_tenant_invoice_key_key|Unique constraint/,
      );
    });
  });
});
