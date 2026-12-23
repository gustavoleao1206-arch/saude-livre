import { Injectable, Logger } from '@nestjs/common';
import {
  acceptedCostParts,
  acquisitionCostCents,
  type ActiveStatus,
  centsToMoney,
  cnpjCompanyRoot,
  type CommercialUnit,
  costPerDoseTicks,
  dosesPerCommercialUnit,
  gtin14,
  INVOICE_TOTAL_TOLERANCE_CENTS,
  moneyToCents,
  priceVariancePercent,
  type PurchaseOrderStatus,
  PRICE_VARIANCE_ALERT_PERCENT,
  RECEIVABLE_PURCHASE_ORDER_STATUSES,
  STOCK_SHORT_EXPIRY_DAYS,
  type StockBlockOrigin,
  type StockReceipt,
  type StockReceiptCreateRequestParsed,
  type StockReceiptListQueryParsed,
  type StockReceiptOptions,
  type StockReceiptOptionsQueryParsed,
  type StockReceiptPage,
  type StockRefusalReason,
  ticksToUnitPrice,
  unitPriceToTicks,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { issueReceiptPayables } from '../finance/receipt-payables.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { reserveDueItems } from '../appointments/reservations.js';
import {
  planReceiptConsumables,
  RECEIPT_CONSUMABLE_SELECT,
  receiptConsumableView,
  recordReceiptConsumables,
} from './receipt-consumables.js';
import { byLotThenUnit, lockLotNumber, lockStockCosts, postStock } from './stock-ledger.js';
import { requireUnit } from './stock-reads.service.js';
import {
  dateColumn,
  dateOf,
  dateOrNull,
  daysBetween,
  LOT_SELECT,
  stampOf,
  todayIn,
  toLotRef,
  unitOf,
  userNames,
} from './stock-views.js';

const fieldError = (code: 'validation_failed', path: string, message: string) =>
  new ProblemException(code, { errors: [{ path, message }] });

const RECEIPT_SELECT = {
  id: true,
  unitId: true,
  invoiceKey: true,
  invoiceNumber: true,
  invoiceSeries: true,
  issuedOn: true,
  issuerCnpj: true,
  recipientCnpj: true,
  invoiceTotal: true,
  arrivalTemperatureC: true,
  arrivalOutOfRange: true,
  quarantine: true,
  withoutOrder: true,
  withoutOrderReason: true,
  branchReason: true,
  receivedAt: true,
  receivedBy: true,
  reversedAt: true,
  reversedBy: true,
  reversalReason: true,
  supplier: { select: { id: true, corporateName: true, tradeName: true, cnpj: true } },
  items: {
    select: {
      id: true,
      productId: true,
      orderItemId: true,
      commercialUnit: true,
      quantity: true,
      dosesPerUnit: true,
      doses: true,
      isBonus: true,
      acquisitionCost: true,
      unitCostPerDose: true,
      priceVariancePct: true,
      supplierCode: true,
      gtin: true,
      ncm: true,
      cfop: true,
      product: { select: { tradeName: true, vaccine: { select: { name: true } } } },
      orderItem: { select: { order: { select: { number: true } } } },
      lots: { select: { doses: true, lotId: true, lot: { select: LOT_SELECT } }, orderBy: { id: 'asc' } },
    },
    orderBy: { id: 'asc' },
  },
  refusals: {
    select: {
      productId: true,
      commercialUnit: true,
      quantity: true,
      doses: true,
      invoiceItemNumber: true,
      reason: true,
      note: true,
      product: { select: { tradeName: true } },
    },
    orderBy: { id: 'asc' },
  },
  consumables: { select: RECEIPT_CONSUMABLE_SELECT, orderBy: { id: 'asc' } },
} as const satisfies Prisma.StockReceiptSelect;
type ReceiptRow = Prisma.StockReceiptGetPayload<{ select: typeof RECEIPT_SELECT }>;

/**
 * Origem do bloqueio de uma entrada (precedência: recolhimento, chegada fora da faixa, retenção na conferência). A
 * quarentena pela licença do fornecedor saiu na 0.13.1 (decisão 5 revogada em 23/11/2026). A retenção (ADR-0045 etapa
 * 2) é um bloqueio manual com o motivo de quem conferiu.
 */
function entryBlockOrigin(recall: boolean, outOfRange: boolean, held: boolean): StockBlockOrigin | null {
  if (recall) return 'recall';
  if (outOfRange) return 'arrival_temperature';
  if (held) return 'manual';
  return null;
}

const BLOCK_REASON: Record<string, string> = {
  recall: 'Lote em recolhimento na rede',
  arrival_temperature: 'Chegou fora da faixa de conservação',
};
/** (ADR-0045 etapa 2) Motivo do bloqueio da retenção na conferência. */
const heldReason = (reason: string) => `Retido na conferência: ${reason}`;

/**
 * Recebimento pela NF-e (M04 2.4.5, C-10). Uma transação: confere unidade, fornecedor, chave única,
 * destinatário e emitente, itens de pedido (saldo a receber), conversão em doses, lotes (validade e
 * validade curta), custos e total; cria ou reaproveita os lotes; grava as entradas (bloqueadas por
 * recolhimento, temperatura de chegada ou quarentena) e as recusas; atualiza a situação dos pedidos.
 */
@Injectable()
export class ReceiptsService {
  private readonly logger = new Logger(ReceiptsService.name);
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, query: StockReceiptListQueryParsed): Promise<StockReceiptPage> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_receipts', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.StockReceiptWhereInput[] = [{ unitId: { in: readable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.supplierId) filters.push({ supplierId: query.supplierId });
      if (query.withoutOrder) filters.push({ withoutOrder: query.withoutOrder === 'true' });
      if (query.from) filters.push({ receivedAt: { gte: dateColumn(query.from) } });
      if (query.to) filters.push({ receivedAt: { lt: new Date(dateColumn(query.to).getTime() + 86_400_000) } });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.stockReceipt.findMany({
        where: { AND: filters },
        select: {
          id: true,
          unitId: true,
          invoiceNumber: true,
          invoiceTotal: true,
          arrivalOutOfRange: true,
          quarantine: true,
          withoutOrder: true,
          receivedAt: true,
          receivedBy: true,
          reversedAt: true,
          reversedBy: true,
          reversalReason: true,
          supplier: { select: { id: true, corporateName: true, tradeName: true, cnpj: true } },
          items: { select: { doses: true } },
          _count: { select: { consumables: true } },
        },
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_receipts', owner, { name: '', id: last.id }),
      );
      const names = await userNames(
        tx,
        page.items.flatMap((r) => [r.receivedBy, r.reversedBy]),
      );
      return {
        items: page.items.map((r) => ({
          id: r.id,
          unitId: r.unitId,
          unitName: unitOf(auth, r.unitId)?.name ?? '',
          supplier: {
            id: r.supplier.id,
            name: r.supplier.tradeName ?? r.supplier.corporateName,
            cnpj: r.supplier.cnpj,
          },
          arrivalOutOfRange: r.arrivalOutOfRange,
          quarantine: r.quarantine,
          withoutOrder: r.withoutOrder,
          received: stampOf(names, r.receivedAt, r.receivedBy)!,
          reversed: r.reversedAt
            ? { ...stampOf(names, r.reversedAt, r.reversedBy)!, reason: r.reversalReason ?? '' }
            : null,
          invoiceNumber: r.invoiceNumber,
          invoiceTotal: hasAt(auth.grants, r.unitId, 'stock.costs.read') ? r.invoiceTotal.toFixed(2) : null,
          doses: r.items.reduce((s, i) => s + i.doses, 0),
          itemCount: r.items.length,
          consumableCount: r._count.consumables,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  /**
   * Opções do formulário (0.4.3): o fornecedor pelo CNPJ do emitente e os itens com saldo a receber
   * dos pedidos dele na unidade. Só `stock.receive` na unidade: o Aplicador não lê fornecedores nem
   * compras (2.3), então a resposta traz só o necessário para receber (sem o contato do fornecedor).
   */
  async options(auth: RequestAuth, query: StockReceiptOptionsQueryParsed): Promise<StockReceiptOptions> {
    const unit = requireUnit(auth, query.unitId, 'stock.receive', 'receber vacinas');
    return this.db.run(async (tx) => {
      const headOfficeUnit = await this.headOfficeUnitOf(tx, unit);
      const origin = {
        branchPurchase: headOfficeUnit === null ? null : { headOfficeUnit },
        ownNote: await this.isOwnCnpj(tx, query.issuerCnpj),
      };
      const supplier = await tx.supplier.findFirst({
        where: { cnpj: query.issuerCnpj },
        select: { id: true, corporateName: true, tradeName: true, cnpj: true, status: true },
      });
      if (!supplier) return { supplier: null, orderItems: [], ...origin };
      const view = {
        id: supplier.id,
        name: supplier.tradeName ?? supplier.corporateName,
        cnpj: supplier.cnpj,
        status: supplier.status as ActiveStatus,
      };
      if (supplier.status !== 'active') return { supplier: view, orderItems: [], ...origin };
      const orders = await tx.purchaseOrder.findMany({
        where: { unitId: unit.id, supplierId: supplier.id, status: { in: [...RECEIVABLE_PURCHASE_ORDER_STATUSES] } },
        select: {
          id: true,
          number: true,
          status: true,
          expectedOn: true,
          items: {
            select: {
              id: true,
              productId: true,
              packPrice: true,
              dosesPerPack: true,
              doses: true,
              product: { select: { tradeName: true, manufacturer: true, vaccine: { select: { name: true } } } },
            },
            orderBy: { id: 'asc' },
          },
        },
        orderBy: { number: 'asc' },
      });
      const received = await this.receivedByOrderItem(
        tx,
        orders.flatMap((o) => o.items.map((i) => i.id)),
      );
      const orderItems = orders.flatMap((o) =>
        o.items
          .map((i) => {
            const receivedDoses = received.get(i.id) ?? 0;
            return {
              orderId: o.id,
              orderNumber: o.number,
              orderStatus: o.status as PurchaseOrderStatus,
              expectedOn: dateOrNull(o.expectedOn),
              itemId: i.id,
              productId: i.productId,
              vaccineName: i.product.vaccine.name,
              productName: i.product.tradeName,
              manufacturer: i.product.manufacturer,
              packPrice: hasAt(auth.grants, unit.id, 'stock.costs.read') ? i.packPrice.toFixed(4) : null,
              dosesPerPack: i.dosesPerPack,
              doses: i.doses,
              receivedDoses,
              pendingDoses: i.doses - receivedDoses,
            };
          })
          .filter((i) => i.pendingDoses > 0),
      );
      return { supplier: view, orderItems, ...origin };
    });
  }

  /**
   * ADR-0054: as compras entram pela Matriz. Para a unidade de uma Filial (CNPJ que não é o 0001) com a Matriz da mesma
   * empresa ativa na rede, o nome da unidade da Matriz; senão, nulo.
   */
  private async headOfficeUnitOf(tx: TenantTransactionClient, unit: AccessibleUnit): Promise<string | null> {
    const headOffice = `${cnpjCompanyRoot(unit.legalEntityCnpj)}0001`;
    if (unit.legalEntityCnpj.startsWith(headOffice)) return null;
    const found = await tx.unit.findFirst({
      where: { status: 'active', legalEntity: { cnpj: { startsWith: headOffice } } },
      select: { name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return found?.name ?? null;
  }

  /** O emitente é um CNPJ da própria rede: a mercadoria chega por transferência, não por compra. */
  private async isOwnCnpj(tx: TenantTransactionClient, cnpj: string): Promise<boolean> {
    return (await tx.legalEntity.findFirst({ where: { cnpj }, select: { id: true } })) !== null;
  }

  /**
   * (ADR-0070 §2.7) A entrada é a da conferência que a pessoa viu. A trava faz a gravação da outra tela esperar; se ela
   * gravou antes, ou se a conferência foi descartada, nada entra e a tela oferece abrir a versão atual.
   */
  private async assertSameConference(
    tx: TenantTransactionClient,
    unitId: string,
    input: StockReceiptCreateRequestParsed,
  ): Promise<void> {
    if (!input.draft) return;
    const [row] = await tx.$queryRaw<{ version: number; unit_id: string }[]>`
      SELECT version, unit_id::text AS unit_id FROM stock_receipt_drafts WHERE id = ${input.draft.id}::uuid FOR UPDATE`;
    if (!row || row.unit_id !== unitId || row.version !== input.draft.version)
      throw new ProblemException('resource.version_conflict');
  }

  /**
   * ADR-0054: com o XML guardado, a entrada é a da nota: a mesma data, o mesmo total e, em cada item ligado a ela, o mesmo
   * custo. Com recusa, ou com entrada sem o número do item (parte de um item dividido), o custo é no máximo o da nota. O
   * insumo traz sempre o valor da linha inteira, mesmo com parte recusada. Sem o XML, nada a conferir aqui.
   */
  private async checkStoredNote(tx: TenantTransactionClient, input: StockReceiptCreateRequestParsed): Promise<void> {
    const note = await tx.nfeDocument.findFirst({
      where: { accessKey: input.invoice.accessKey },
      select: {
        issuedOn: true,
        total: true,
        items: {
          select: {
            itemNumber: true,
            productValue: true,
            discount: true,
            freight: true,
            insurance: true,
            otherExpenses: true,
            ipiAmount: true,
            icmsStAmount: true,
          },
        },
      },
    });
    if (!note) return;
    const errors: { path: string; message: string }[] = [];
    if (dateOf(note.issuedOn) !== input.invoice.issuedOn)
      errors.push({ path: 'invoice.issuedOn', message: 'A data de emissão não é a do XML da nota' });
    if (moneyToCents(note.total.toFixed(2)) !== moneyToCents(input.invoice.total))
      errors.push({ path: 'invoice.total', message: 'O total não é o do XML da nota' });
    const lines = [
      ...input.items.map((item, i) => ({ item, path: `items.${String(i)}.costs.product` })),
      ...input.consumables.map((item, i) => ({ item, path: `consumables.${String(i)}.costs.product` })),
    ];
    const complete = input.refusals.length === 0 && lines.every(({ item }) => item.invoiceItemNumber !== null);
    const received = new Map<number, { path: string; cents: bigint }>();
    for (const { item, path } of lines) {
      if (item.invoiceItemNumber === null) continue;
      const before = received.get(item.invoiceItemNumber);
      const cents = (before?.cents ?? 0n) + acquisitionCostCents(item.costs);
      received.set(item.invoiceItemNumber, { path: before?.path ?? path, cents });
    }
    for (const [number, { path, cents }] of received) {
      const item = note.items.find((i) => i.itemNumber === number);
      if (!item) {
        errors.push({ path, message: `A nota não tem o item ${String(number)}` });
        continue;
      }
      const noted = acquisitionCostCents({
        product: item.productValue.toFixed(2),
        discount: item.discount.toFixed(2),
        freight: item.freight.toFixed(2),
        insurance: item.insurance.toFixed(2),
        other: item.otherExpenses.toFixed(2),
        ipi: item.ipiAmount?.toFixed(2) ?? '0.00',
        icmsSt: item.icmsStAmount?.toFixed(2) ?? '0.00',
      });
      const diff = cents - noted;
      if (diff > INVOICE_TOTAL_TOLERANCE_CENTS || (complete && diff < -INVOICE_TOTAL_TOLERANCE_CENTS))
        errors.push({ path, message: `O custo não é o do item ${String(number)} do XML da nota` });
    }
    if (errors.length > 0) throw new ProblemException('stock.receipt_xml_mismatch', { errors });
  }

  async get(auth: RequestAuth, id: string): Promise<StockReceipt> {
    return this.db.run(async (tx) => this.view(tx, auth, id));
  }

  async create(auth: RequestAuth, client: ClientInfo, input: StockReceiptCreateRequestParsed): Promise<StockReceipt> {
    const unit = requireUnit(auth, input.unitId, 'stock.receive', 'receber vacinas');
    const now = this.clock.now();
    const today = todayIn(unit.timezone, now);
    const tenantId = auth.session.tenantId;
    const created = await this.db.run(async (tx) => {
      await lockStockCosts(tx, [unit.id]);
      // ---- fornecedor, CNPJs e chave
      const supplier = await tx.supplier.findUnique({
        where: { id: input.supplierId },
        select: { id: true, cnpj: true, status: true, corporateName: true },
      });
      if (!supplier) throw fieldError('validation_failed', 'supplierId', 'Selecione um fornecedor cadastrado');
      if (supplier.status !== 'active') throw new ProblemException('supplier.inactive');
      if (input.invoice.recipientCnpj !== unit.legalEntityCnpj)
        throw new ProblemException('stock.receipt_recipient_mismatch');
      if (input.invoice.issuerCnpj !== supplier.cnpj) throw new ProblemException('stock.receipt_issuer_mismatch');
      await this.assertNotDuplicate(tx, auth, input.invoice.accessKey);
      if (await this.isOwnCnpj(tx, input.invoice.issuerCnpj)) throw new ProblemException('stock.receipt_own_note');
      const branchPurchase = (await this.headOfficeUnitOf(tx, unit)) !== null;
      if (branchPurchase && input.branchReason === null)
        throw new ProblemException('stock.receipt_branch_reason_required');
      await this.assertSameConference(tx, unit.id, input);
      await this.checkStoredNote(tx, input);

      // ---- apresentações e equipamento
      const productIds = [...new Set([...input.items, ...input.refusals].map((i) => i.productId))];
      const products = await tx.vaccineProduct.findMany({
        where: { id: { in: productIds } },
        select: {
          id: true,
          status: true,
          dosesPerVial: true,
          vialsPerPack: true,
          storageMinC: true,
          storageMaxC: true,
          manufacturer: true,
          vaccineId: true,
          vaccine: { select: { status: true } },
        },
      });
      const productOf = new Map(products.map((p) => [p.id, p]));
      input.items.forEach((item, i) => {
        const p = productOf.get(item.productId);
        if (!p)
          throw fieldError(
            'validation_failed',
            `items.${String(i)}.productId`,
            'Selecione uma apresentação cadastrada',
          );
        if (p.status !== 'active' || p.vaccine.status !== 'active') {
          throw new ProblemException('catalog.product_inactive', {
            errors: [
              {
                path: `items.${String(i)}.productId`,
                message: 'Esta apresentação (ou a vacina dela) está desativada.',
              },
            ],
          });
        }
      });
      input.refusals.forEach((r, i) => {
        if (!productOf.has(r.productId)) {
          throw fieldError(
            'validation_failed',
            `refusals.${String(i)}.productId`,
            'Selecione uma apresentação cadastrada',
          );
        }
      });
      if (input.storageEquipmentId) {
        const eq = await tx.coldEquipment.findUnique({
          where: { id: input.storageEquipmentId },
          select: { unitId: true, status: true },
        });
        if (!eq || eq.unitId !== unit.id || eq.status !== 'active') {
          throw fieldError('validation_failed', 'storageEquipmentId', 'Selecione um equipamento ativo desta unidade');
        }
      }

      // ---- itens de pedido (trava: pedido → itens, ADR-0010)
      const orderItemIds = [...new Set(input.items.map((i) => i.orderItemId).filter((v): v is string => v !== null))];
      const orderItems = orderItemIds.length
        ? await tx.purchaseOrderItem.findMany({
            where: { id: { in: orderItemIds } },
            select: { id: true, productId: true, doses: true, packPrice: true, dosesPerPack: true, orderId: true },
          })
        : [];
      const orderIds = [...new Set(orderItems.map((o) => o.orderId))].sort();
      for (const orderId of orderIds) {
        await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      }
      const orders = orderIds.length
        ? await tx.purchaseOrder.findMany({
            where: { id: { in: orderIds } },
            select: { id: true, unitId: true, supplierId: true, status: true, version: true },
          })
        : [];
      const orderOf = new Map(orders.map((o) => [o.id, o]));
      const orderItemOf = new Map(orderItems.map((o) => [o.id, o]));
      const alreadyReceived = await this.receivedByOrderItem(tx, orderItemIds);
      const incoming = new Map<string, number>();

      // ---- itens: conversão, lotes, custos
      const planned = input.items.map((item, i) => {
        const p = productOf.get(item.productId)!;
        const dosesPerUnit = dosesPerCommercialUnit(item.commercialUnit, p);
        const lineDoses = item.quantity * dosesPerUnit;
        const refused = item.refusal?.doses ?? 0;
        if (refused > lineDoses) {
          throw new ProblemException('stock.conversion_invalid', {
            errors: [
              {
                path: `items.${String(i)}.refusal.doses`,
                message: `A nota traz ${String(lineDoses)} doses deste item: a recusa não pode passar disso.`,
              },
            ],
          });
        }
        // (ADR-0070 §2.6) Os lotes somam só o que foi aceito; o recusado por inteiro não tem lote.
        const doses = lineDoses - refused;
        const lotDoses = item.lots.reduce((s, l) => s + l.doses, 0);
        if (lotDoses !== doses) {
          throw new ProblemException('stock.conversion_invalid', {
            errors: [
              {
                path: `items.${String(i)}.lots.0.doses`,
                message: `Os lotes somam ${String(lotDoses)} doses; o item tem ${String(doses)} (${String(item.quantity)} × ${String(dosesPerUnit)}${refused > 0 ? ` − ${String(refused)} recusadas` : ''}).`,
              },
            ],
          });
        }
        item.lots.forEach((lot, j) => {
          if (lot.expiresOn < today) {
            throw fieldError(
              'validation_failed',
              `items.${String(i)}.lots.${String(j)}.expiresOn`,
              'Lote vencido não entra no estoque',
            );
          }
          if (daysBetween(today, lot.expiresOn) < STOCK_SHORT_EXPIRY_DAYS && !item.confirmShortExpiry) {
            throw new ProblemException('stock.short_expiry_unconfirmed', {
              errors: [
                { path: `items.${String(i)}.confirmShortExpiry`, message: 'Confirme o recebimento com validade curta' },
              ],
            });
          }
        });
        let approvedPackPrice: string | null = null;
        let variance: number | null = null;
        if (item.orderItemId) {
          const oi = orderItemOf.get(item.orderItemId);
          const order = oi ? orderOf.get(oi.orderId) : undefined;
          if (!oi || !order || order.unitId !== unit.id || order.supplierId !== supplier.id) {
            throw fieldError(
              'validation_failed',
              `items.${String(i)}.orderItemId`,
              'Escolha um item de pedido deste fornecedor e desta unidade',
            );
          }
          if (!RECEIVABLE_PURCHASE_ORDER_STATUSES.includes(order.status as never)) {
            throw fieldError(
              'validation_failed',
              `items.${String(i)}.orderItemId`,
              'Este pedido não está aprovado para receber',
            );
          }
          if (oi.productId !== item.productId) {
            throw fieldError(
              'validation_failed',
              `items.${String(i)}.orderItemId`,
              'O item do pedido é de outra apresentação',
            );
          }
          const total = (incoming.get(oi.id) ?? 0) + doses;
          if (total > oi.doses - (alreadyReceived.get(oi.id) ?? 0)) {
            throw new ProblemException('purchase.over_received', {
              errors: [{ path: `items.${String(i)}.quantity`, message: 'Passa do saldo a receber do item do pedido' }],
            });
          }
          incoming.set(oi.id, total);
          approvedPackPrice = oi.packPrice.toFixed(4);
        }
        const invoiceCents = acquisitionCostCents(item.costs);
        if (invoiceCents < 0n) {
          throw fieldError(
            'validation_failed',
            `items.${String(i)}.costs.discount`,
            'O desconto passa do valor do item',
          );
        }
        const costs = acceptedCostParts(item.costs, doses, lineDoses);
        const costCents = item.isBonus ? 0n : acquisitionCostCents(costs);
        const perDose = doses > 0 ? costPerDoseTicks(costCents, doses) : 0n;
        if (approvedPackPrice !== null && !item.isBonus && doses > 0) {
          const dosesPerPack = orderItemOf.get(item.orderItemId!)!.dosesPerPack;
          variance = priceVariancePercent(perDose * BigInt(dosesPerPack), unitPriceToTicks(approvedPackPrice));
        }
        return {
          item,
          p,
          dosesPerUnit,
          doses,
          refused,
          costs,
          invoiceCents,
          costCents,
          perDose,
          approvedPackPrice,
          variance,
        };
      });
      const entering = planned.filter((x) => x.doses > 0);
      // ---- (ADR-0054 §11) os insumos da mesma nota
      const consumables = await planReceiptConsumables(tx, input.consumables);
      // Sem recusas, a soma dos itens bate com o total da nota (tolerância de R$ 0,05). Com recusas
      // (o valor do que foi recusado não é informado), a soma do que entrou não passa do total.
      const sum = [...planned, ...consumables].reduce((s, x) => s + x.invoiceCents, 0n);
      const diff = sum - moneyToCents(input.invoice.total);
      if (
        diff > INVOICE_TOTAL_TOLERANCE_CENTS ||
        (input.refusals.length === 0 && diff < -INVOICE_TOTAL_TOLERANCE_CENTS)
      ) {
        throw new ProblemException('stock.invoice_total_mismatch', {
          detail: `A soma dos itens é R$ ${centsToMoney(sum)}.`,
        });
      }

      // ---- lotes (trava por número; validade igual à do lote existente)
      // O contrato exige a temperatura quando há vacina; a nota só de insumos não tem.
      const arrival = input.arrivalTemperatureC;
      const outOfRange = (p: { storageMinC: Prisma.Decimal; storageMaxC: Prisma.Decimal }) =>
        arrival !== null && (arrival < Number(p.storageMinC) || arrival > Number(p.storageMaxC));
      const arrivalOutOfRange = planned.some((x) => outOfRange(x.p));
      const bonus = entering.some((x) => x.item.isBonus) || input.consumables.some((c) => c.isBonus);
      const withoutOrder = entering.some((x) => !x.item.isBonus && x.item.orderItemId === null);
      const lotNumbers = [...new Set(planned.flatMap((x) => x.item.lots.map((l) => l.lotNumber)))].sort();
      for (const n of lotNumbers) await lockLotNumber(tx, tenantId, n);
      const activeRecalls = await tx.stockRecall.findMany({
        where: { active: true, lotNumber: { in: lotNumbers } },
        select: { id: true, lotNumber: true, vaccineId: true, manufacturer: true },
      });

      let receipt: { id: string };
      try {
        receipt = await tx.stockReceipt.create({
          data: {
            tenantId,
            unitId: unit.id,
            supplierId: supplier.id,
            invoiceKey: input.invoice.accessKey,
            invoiceNumber: input.invoice.number,
            invoiceSeries: input.invoice.series,
            issuedOn: dateColumn(input.invoice.issuedOn),
            issuerCnpj: input.invoice.issuerCnpj,
            recipientCnpj: input.invoice.recipientCnpj,
            invoiceTotal: input.invoice.total,
            arrivalTemperatureC: input.arrivalTemperatureC,
            arrivalOutOfRange,
            // Histórico: a quarentena pela licença saiu na 0.13.1.
            quarantine: false,
            storageEquipmentId: input.storageEquipmentId,
            withoutOrder,
            // O motivo também vale para a bonificação, que o contrato exige justificar.
            withoutOrderReason: withoutOrder || bonus ? input.withoutOrderReason : null,
            branchReason: branchPurchase ? input.branchReason : null,
            receivedAt: now,
            receivedBy: auth.user.id,
          },
          select: { id: true },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('stock.receipt_duplicate');
        throw error;
      }

      const entries: {
        lotId: string;
        unitId: string;
        doses: number;
        itemLotId: string;
        origin: StockBlockOrigin | null;
        recallId: string | null;
        holdReason: string | null;
      }[] = [];
      for (const [i, x] of planned.entries()) {
        if (x.doses === 0) continue;
        // O aceito que não fecha em embalagens inteiras fica em doses: o livro nunca guarda meia caixa.
        const whole = x.doses % x.dosesPerUnit === 0;
        const created = await tx.stockReceiptItem.create({
          data: {
            tenantId,
            receiptId: receipt.id,
            productId: x.item.productId,
            orderItemId: x.item.orderItemId,
            commercialUnit: whole ? x.item.commercialUnit : 'dose',
            quantity: whole ? x.doses / x.dosesPerUnit : x.doses,
            dosesPerUnit: whole ? x.dosesPerUnit : 1,
            doses: x.doses,
            isBonus: x.item.isBonus,
            productValue: x.costs.product,
            discount: x.costs.discount,
            freight: x.costs.freight,
            insurance: x.costs.insurance,
            otherExpenses: x.costs.other,
            ipi: x.costs.ipi,
            icmsSt: x.costs.icmsSt,
            acquisitionCost: centsToMoney(x.costCents),
            unitCostPerDose: ticksToUnitPrice(x.perDose),
            approvedPackPrice: x.approvedPackPrice,
            priceVariancePct: x.variance,
            supplierCode: x.item.supplierCode,
            gtin: gtin14(x.item.gtin),
            ncm: x.item.ncm,
            cfop: x.item.cfop,
            invoiceItemNumber: x.item.invoiceItemNumber,
          },
          select: { id: true },
        });
        for (const [j, lotInput] of x.item.lots.entries()) {
          const lotId = await this.upsertLot(
            tx,
            auth,
            x.item.productId,
            lotInput,
            `items.${String(i)}.lots.${String(j)}.expiresOn`,
          );
          const itemLot = await tx.stockReceiptItemLot.create({
            data: { tenantId, receiptItemId: created.id, lotId, doses: lotInput.doses },
            select: { id: true },
          });
          const recall = activeRecalls.find(
            (r) =>
              r.lotNumber === lotInput.lotNumber &&
              (r.vaccineId === x.p.vaccineId ||
                (r.manufacturer !== null && r.manufacturer.toUpperCase() === x.p.manufacturer.toUpperCase())),
          );
          entries.push({
            lotId,
            unitId: unit.id,
            doses: lotInput.doses,
            itemLotId: itemLot.id,
            origin: entryBlockOrigin(recall !== undefined, outOfRange(x.p), lotInput.holdReason !== null),
            recallId: recall?.id ?? null,
            holdReason: lotInput.holdReason,
          });
        }
      }
      const refusals = [
        ...planned.flatMap(({ item, refused, dosesPerUnit }) => {
          if (!item.refusal) return [];
          const whole = refused % dosesPerUnit === 0;
          return [
            {
              tenantId,
              receiptId: receipt.id,
              productId: item.productId,
              commercialUnit: whole ? item.commercialUnit : 'dose',
              quantity: whole ? refused / dosesPerUnit : refused,
              doses: refused,
              invoiceItemNumber: item.invoiceItemNumber,
              reason: item.refusal.reason,
              note: item.refusal.note,
            },
          ];
        }),
        ...input.refusals.map((r) => ({
          tenantId,
          receiptId: receipt.id,
          productId: r.productId,
          commercialUnit: r.commercialUnit,
          quantity: r.quantity,
          reason: r.reason,
          note: r.note,
        })),
      ];
      if (refusals.length > 0) await tx.stockReceiptRefusal.createMany({ data: refusals });

      // ---- entradas no razão (ordem global: lote, unidade)
      for (const e of [...entries].sort(byLotThenUnit)) {
        let blockId: string | null = null;
        if (e.origin) {
          const recallId = e.origin === 'recall' ? e.recallId : null;
          const block = await tx.stockBlock.create({
            data: {
              tenantId,
              scope: e.origin === 'recall' ? 'network' : 'unit',
              unitId: e.unitId,
              lotId: e.lotId,
              origin: e.origin,
              reason:
                e.origin === 'manual' && e.holdReason
                  ? heldReason(e.holdReason)
                  : (BLOCK_REASON[e.origin] ?? 'Bloqueio na entrada'),
              dosesInitial: e.doses,
              recallId,
              receiptId: receipt.id,
              createdBy: auth.user.id,
            },
            select: { id: true },
          });
          blockId = block.id;
        }
        await postStock(tx, {
          unitId: e.unitId,
          lotId: e.lotId,
          kind: 'entry',
          onHand: e.doses,
          blocked: blockId ? e.doses : 0,
          blockId,
          receiptId: receipt.id,
          receiptItemLotId: e.itemLotId,
          recordedBy: auth.user.id,
        });
      }

      // ---- (ADR-0045 etapa 2) o código do produto no fornecedor → apresentação, vinculado por quem recebeu
      await this.learnSupplierCodes(tx, auth, client, unit, supplier.id, receipt.id, entering);

      // ---- (ADR-0054 §11) os insumos: linhas da nota, entrada no saldo e o código do fornecedor
      await recordReceiptConsumables(tx, {
        tenantId,
        unitId: unit.id,
        supplierId: supplier.id,
        receiptId: receipt.id,
        planned: consumables,
        by: auth.user.id,
        now,
      });

      // ---- situação dos pedidos (recebido em parte / recebido)
      await this.refreshOrders(tx, orderIds);

      // ---- (4b) contas a pagar da nota, "a conferir" pelo Financeiro (a resposta não as traz; S20)
      const paid = entering.filter((x) => !x.item.isBonus);
      // O insumo não tem pedido de compra: a nota com insumo pago passa pela aprovação do Financeiro.
      const paidConsumables = consumables.some((x) => x.costCents > 0n);
      const approvedCents =
        !paidConsumables && paid.every((x) => x.item.orderItemId !== null)
          ? paid.reduce((sum, x) => {
              const oi = orderItemOf.get(x.item.orderItemId!)!;
              const ticks = (unitPriceToTicks(oi.packPrice.toFixed(4)) * BigInt(x.doses)) / BigInt(oi.dosesPerPack);
              return sum + (ticks + 50n) / 100n;
            }, 0n)
          : null;
      await issueReceiptPayables(tx, {
        tenantId,
        unitId: unit.id,
        legalEntityId: unit.legalEntityId,
        supplierId: supplier.id,
        supplierName: supplier.corporateName,
        receiptId: receipt.id,
        invoiceKey: input.invoice.accessKey,
        invoiceNumber: input.invoice.number,
        invoiceSeries: input.invoice.series,
        invoiceTotal: input.invoice.total,
        issuedOn: dateColumn(input.invoice.issuedOn),
        installments: input.installments,
        acceptedCents: [...paid, ...consumables].reduce((sum, x) => sum + x.costCents, 0n),
        approvedCents: paid.length ? approvedCents : null,
        flags: [
          ...(refusals.length || input.consumables.some((c) => c.refusedQuantity > 0)
            ? (['door_refusal'] as const)
            : []),
          ...(entries.some((e) => e.origin !== null) ? (['quarantine'] as const) : []),
        ],
        by: auth.user.id,
      });

      // ADR-0061: a nota entrou; a conferência dela sai junto, na mesma transação, em qualquer unidade da rede: a mesma
      // nota não entra duas vezes.
      await tx.stockReceiptDraft.deleteMany({ where: { invoiceKey: input.invoice.accessKey } });

      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'stock.received',
          entityType: 'stock_receipt',
          entityId: receipt.id,
          entityLabel: `NF ${String(input.invoice.number)}`,
          changes: {
            invoiceNumber: input.invoice.number,
            supplierId: supplier.id,
            doses: planned.reduce((s, x) => s + x.doses, 0),
            itemCount: entering.length,
            refusedDoses: planned.reduce((s, x) => s + x.refused, 0),
            consumableCount: consumables.length,
            withoutOrder,
            branchPurchase,
            arrivalOutOfRange,
            priceAboveOrder: planned.some((x) => x.variance !== null && x.variance > PRICE_VARIANCE_ALERT_PERCENT),
          },
        },
        tx,
      );
      return this.view(tx, auth, receipt.id);
    });
    // M07a (AG3): a entrada de estoque dá a reserva às doses agendadas para os próximos 7 dias que estavam sem. Fora da
    // transação do recebimento: uma falha aqui não desfaz a entrada (o job da agenda tenta de novo).
    try {
      await this.db.run((tx) =>
        reserveDueItems(tx, {
          tenantId,
          unitId: unit.id,
          timezone: unit.timezone,
          now: this.clock.now(),
          recordedBy: auth.user.id,
        }),
      );
    } catch {
      // A NF-e e os títulos já estão confirmados. Não repetir a entrada por falha da agenda.
      this.logger.warn(
        { unitId: unit.id, receiptId: created.id },
        'Reserva pós-recebimento pendente para a rotina da agenda',
      );
      return { ...created, reservationSyncPending: true };
    }
    return created;
  }

  // ---------------------------------------------------------------- apoio

  /** Também cobre respostas históricas já gravadas para uma chave de idempotência. */
  protect(auth: RequestAuth, receipt: StockReceipt): StockReceipt {
    if (!hasAt(auth.grants, receipt.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
    if (hasAt(auth.grants, receipt.unitId, 'stock.costs.read')) return receipt;
    return {
      ...receipt,
      invoice: { ...receipt.invoice, total: null },
      items: receipt.items.map((i) => ({
        ...i,
        acquisitionCost: null,
        unitCostPerDose: null,
        priceVariancePercent: null,
      })),
      consumables: receipt.consumables.map((c) => ({ ...c, acquisitionCost: null, unitCost: null })),
    };
  }

  /** Recebimento visível (unidade com `stock.read`); senão, 404. */
  async view(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<StockReceipt> {
    const r: ReceiptRow | null = await tx.stockReceipt.findUnique({ where: { id }, select: RECEIPT_SELECT });
    if (!r || !hasAt(auth.grants, r.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
    const names = await userNames(tx, [r.receivedBy, r.reversedBy]);
    const blocks = await tx.stockBlock.findMany({
      where: { receiptId: r.id },
      select: { lotId: true, dosesInitial: true },
    });
    const pending = await tx.stockRequest.findFirst({
      where: { receiptId: r.id, status: 'pending' },
      select: { id: true },
    });
    const xml = await tx.nfeDocument.findFirst({ where: { accessKey: r.invoiceKey }, select: { id: true } });
    return this.protect(auth, {
      id: r.id,
      unitId: r.unitId,
      unitName: unitOf(auth, r.unitId)?.name ?? '',
      supplier: { id: r.supplier.id, name: r.supplier.tradeName ?? r.supplier.corporateName, cnpj: r.supplier.cnpj },
      invoice: {
        accessKey: r.invoiceKey,
        number: r.invoiceNumber,
        series: r.invoiceSeries,
        issuedOn: dateOf(r.issuedOn),
        issuerCnpj: r.issuerCnpj,
        recipientCnpj: r.recipientCnpj,
        total: r.invoiceTotal.toFixed(2),
      },
      arrivalTemperatureC: r.arrivalTemperatureC === null ? null : Number(r.arrivalTemperatureC),
      arrivalOutOfRange: r.arrivalOutOfRange,
      quarantine: r.quarantine,
      withoutOrder: r.withoutOrder,
      withoutOrderReason: r.withoutOrderReason,
      branchReason: r.branchReason,
      xmlStored: xml !== null,
      items: r.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        productName: item.product.tradeName,
        vaccineName: item.product.vaccine.name,
        orderItemId: item.orderItemId,
        orderNumber: item.orderItem?.order.number ?? null,
        supplierCode: item.supplierCode,
        gtin: item.gtin,
        ncm: item.ncm,
        cfop: item.cfop,
        commercialUnit: item.commercialUnit as CommercialUnit,
        quantity: item.quantity,
        dosesPerUnit: item.dosesPerUnit,
        doses: item.doses,
        isBonus: item.isBonus,
        acquisitionCost: item.acquisitionCost.toFixed(2),
        unitCostPerDose: item.unitCostPerDose.toFixed(4),
        priceVariancePercent: item.priceVariancePct === null ? null : Number(item.priceVariancePct),
        lots: item.lots.map((l) => ({
          lot: toLotRef(l.lot),
          doses: l.doses,
          blockedDoses: blocks.filter((b) => b.lotId === l.lotId).reduce((s, b) => s + b.dosesInitial, 0),
        })),
      })),
      refusals: r.refusals.map((f) => ({
        productId: f.productId,
        productName: f.product.tradeName,
        commercialUnit: f.commercialUnit as CommercialUnit,
        quantity: f.quantity,
        reason: f.reason as StockRefusalReason,
        note: f.note,
        invoiceItemNumber: f.invoiceItemNumber,
        doses: f.doses,
      })),
      consumables: r.consumables.map(receiptConsumableView),
      received: stampOf(names, r.receivedAt, r.receivedBy)!,
      reversed: r.reversedAt
        ? { ...stampOf(names, r.reversedAt, r.reversedBy)!, reason: r.reversalReason ?? '' }
        : null,
      pendingRequestId: pending?.id ?? null,
    });
  }

  /**
   * (ADR-0045 etapa 2, decisão 3) Cada item com o código do produto no fornecedor vincula o código à apresentação e à
   * unidade comercial escolhidas por quem recebeu (`stock.receive`). Vínculo novo → `stock.supplier_code_learned`;
   * apresentação ou unidade diferente da memorizada → `stock.supplier_code_changed` (a tela avisa antes). O mesmo
   * código duas vezes na nota com apresentações diferentes não ensina nada (a pessoa resolve depois).
   */
  private async learnSupplierCodes(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unit: { id: string; name: string },
    supplierId: string,
    receiptId: string,
    planned: readonly { item: StockReceiptCreateRequestParsed['items'][number] }[],
  ): Promise<void> {
    const byCode = new Map<
      string,
      {
        productId: string;
        commercialUnit: string;
        /** (ADR-0070 §2.5) Como a nota veio agora; o que ela não traz não apaga o que já se sabia. */
        note: { invoiceDescription?: string; invoiceGtin?: string; invoiceUnit?: string };
      } | null
    >();
    for (const { item } of planned) {
      // Correção só desta entrada: o vínculo guardado fica como está.
      if (!item.supplierCode || !item.rememberSupplierCode) continue;
      const seen = byCode.get(item.supplierCode);
      const gtin = gtin14(item.gtin);
      const next = {
        productId: item.productId,
        commercialUnit: item.commercialUnit,
        note: {
          ...(item.invoiceDescription ? { invoiceDescription: item.invoiceDescription } : {}),
          ...(gtin ? { invoiceGtin: gtin } : {}),
          ...(item.invoiceUnit ? { invoiceUnit: item.invoiceUnit } : {}),
        },
      };
      if (seen === undefined) byCode.set(item.supplierCode, next);
      else if (seen && (seen.productId !== next.productId || seen.commercialUnit !== next.commercialUnit))
        byCode.set(item.supplierCode, null);
    }
    const now = this.clock.now();
    for (const [code, link] of [...byCode].sort(([a], [b]) => a.localeCompare(b))) {
      if (!link) continue;
      const existing = await tx.stockSupplierCode.findUnique({
        where: { tenantId_supplierId_code: { tenantId: auth.session.tenantId, supplierId, code } },
        select: { id: true, productId: true, commercialUnit: true },
      });
      if (existing && existing.productId === link.productId && existing.commercialUnit === link.commercialUnit) {
        await tx.stockSupplierCode.update({
          where: { id: existing.id },
          data: { lastReceiptId: receiptId, lastUsedAt: now, ...link.note },
        });
        continue;
      }
      const saved = existing
        ? await tx.stockSupplierCode.update({
            where: { id: existing.id },
            data: {
              productId: link.productId,
              commercialUnit: link.commercialUnit,
              confirmedBy: auth.user.id,
              confirmedAt: now,
              lastReceiptId: receiptId,
              lastUsedAt: now,
              // Outra apresentação: o que a nota não traz agora não pode ficar do produto anterior.
              invoiceDescription: null,
              invoiceGtin: null,
              invoiceUnit: null,
              ...link.note,
            },
            select: { id: true },
          })
        : await tx.stockSupplierCode.create({
            data: {
              tenantId: auth.session.tenantId,
              supplierId,
              code,
              productId: link.productId,
              commercialUnit: link.commercialUnit,
              confirmedBy: auth.user.id,
              confirmedAt: now,
              lastReceiptId: receiptId,
              lastUsedAt: now,
              ...link.note,
            },
            select: { id: true },
          });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: existing ? 'stock.supplier_code_changed' : 'stock.supplier_code_learned',
          entityType: 'stock_supplier_code',
          entityId: saved.id,
          entityLabel: code,
          changes: {
            supplierId,
            code,
            receiptId,
            productId: link.productId,
            commercialUnit: link.commercialUnit,
            ...(existing ? { productIdBefore: existing.productId, commercialUnitBefore: existing.commercialUnit } : {}),
          },
        },
        tx,
      );
    }
  }

  /** A mesma NF não entra duas vezes (enquanto não estornada); `existingId` só se o usuário a vê. */
  private async assertNotDuplicate(tx: TenantTransactionClient, auth: RequestAuth, key: string): Promise<void> {
    const existing = await tx.stockReceipt.findFirst({
      where: { invoiceKey: key, reversedAt: null },
      select: { id: true, unitId: true },
    });
    if (!existing) return;
    throw new ProblemException('stock.receipt_duplicate', {
      ...(hasAt(auth.grants, existing.unitId, 'stock.read') ? { existingId: existing.id } : {}),
    });
  }

  /** Lote da apresentação pelo número normalizado; existente com outra validade → `stock.lot_mismatch`. */
  private async upsertLot(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    productId: string,
    lot: { lotNumber: string; expiresOn: string; manufacturedOn: string | null },
    path: string,
  ): Promise<string> {
    const found = await tx.stockLot.findUnique({
      where: { tenantId_productId_lotNumber: { tenantId: auth.session.tenantId, productId, lotNumber: lot.lotNumber } },
      select: { id: true, expiresOn: true },
    });
    if (found) {
      if (dateOf(found.expiresOn) !== lot.expiresOn) {
        throw new ProblemException('stock.lot_mismatch', {
          errors: [{ path, message: `Este lote já existe com validade ${dateOf(found.expiresOn)}.` }],
        });
      }
      return found.id;
    }
    const created = await tx.stockLot.create({
      data: {
        tenantId: auth.session.tenantId,
        productId,
        lotNumber: lot.lotNumber,
        expiresOn: dateColumn(lot.expiresOn),
        manufacturedOn: lot.manufacturedOn ? dateColumn(lot.manufacturedOn) : null,
        createdBy: auth.user.id,
      },
      select: { id: true },
    });
    return created.id;
  }

  /** Doses recebidas por item de pedido (recebimentos não estornados). */
  async receivedByOrderItem(tx: TenantTransactionClient, ids: readonly string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.$queryRaw<{ id: string; doses: number }[]>`
      SELECT ri.order_item_id::text AS id, sum(ri.doses)::int AS doses
        FROM stock_receipt_items ri
        JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
       WHERE ri.order_item_id = ANY(${[...ids]}::uuid[]) AND r.reversed_at IS NULL
       GROUP BY ri.order_item_id`;
    return new Map(rows.map((r) => [r.id, r.doses]));
  }

  /** Recalcula a situação dos pedidos tocados por um recebimento (ou estorno). */
  async refreshOrders(tx: TenantTransactionClient, orderIds: readonly string[]): Promise<void> {
    for (const orderId of orderIds) {
      const order = await tx.purchaseOrder.findUnique({
        where: { id: orderId },
        select: { status: true, sentAt: true, items: { select: { id: true, doses: true } } },
      });
      if (!order) continue;
      const received = await this.receivedByOrderItem(
        tx,
        order.items.map((i) => i.id),
      );
      const any = order.items.some((i) => (received.get(i.id) ?? 0) > 0);
      const all = order.items.every((i) => (received.get(i.id) ?? 0) >= i.doses);
      // Sem nada recebido (depois de um estorno), volta para enviado ou aprovado.
      const next = all ? 'received' : any ? 'partially_received' : order.sentAt ? 'sent' : 'approved';
      if (next !== order.status && order.status !== 'closed' && order.status !== 'cancelled') {
        await tx.purchaseOrder.update({ where: { id: orderId }, data: { status: next, version: { increment: 1 } } });
      }
    }
  }
}
