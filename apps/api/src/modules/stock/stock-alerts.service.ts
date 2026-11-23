import { Injectable } from '@nestjs/common';
import {
  APPOINTMENT_RESERVATION_DAYS,
  addDays,
  instantOf,
  localDateTimeOf,
  PRICE_VARIANCE_ALERT_PERCENT,
  STOCK_EXPIRY_ALERT_DAYS,
  type StockAlert,
  type StockAlertList,
  SUPPLIER_LICENSE_EXPIRING_DAYS,
  supplierLicenseStatus,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { READING_LATE_HOURS } from './cold-chain.service.js';
import { dateColumn, dateOf, dateOrNull, daysBetween, todayIn, unitOf } from './stock-views.js';

const DAY_MS = 86_400_000;

/**
 * Alertas do estoque (M04 2.1.13), calculados na hora para as unidades em que o usuário lê o estoque e
 * filtrados pelas permissões (licença de fornecedor só com `suppliers.read`; fila de compras só com
 * `purchases.approve`; pedidos do estoque e recebimentos fora do comum só com `stock.adjust`). Sem dado pessoal nas mensagens.
 */
@Injectable()
export class StockAlertsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, unitId?: string): Promise<StockAlertList> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read').filter((id) => !unitId || id === unitId);
    const now = this.clock.now();
    const items: StockAlert[] = [];
    await this.db.run(async (tx) => {
      for (const uid of readable) {
        const unit = unitOf(auth, uid)!;
        const today = todayIn(unit.timezone, now);
        const at = (
          kind: StockAlert['kind'],
          severity: StockAlert['severity'],
          message: string,
          entityType: StockAlert['entityType'],
          entityId: string,
          dueOn: string | null = null,
        ) => items.push({ kind, severity, unitId: uid, unitName: unit.name, message, entityType, entityId, dueOn });

        // Validade (30/60/90 dias) e vencidos com saldo.
        const horizon = new Date(dateColumn(today).getTime() + Math.max(...STOCK_EXPIRY_ALERT_DAYS) * DAY_MS);
        const lots = await tx.stockBalance.findMany({
          where: { unitId: uid, onHand: { gt: 0 }, lot: { expiresOn: { lte: horizon } } },
          select: {
            onHand: true,
            lot: { select: { id: true, lotNumber: true, expiresOn: true, product: { select: { tradeName: true } } } },
          },
        });
        for (const b of lots) {
          const expires = dateOf(b.lot.expiresOn);
          const days = daysBetween(today, expires);
          const label = `${b.lot.product.tradeName}, lote ${b.lot.lotNumber}`;
          if (days < 0)
            at(
              'lot_expired_with_balance',
              'critical',
              `${label}: vencido com ${String(b.onHand)} doses (registre a perda)`,
              'lot',
              b.lot.id,
              expires,
            );
          else
            at(
              'lot_expiring',
              days <= 30 ? 'warning' : 'info',
              `${label}: vence em ${String(days)} dias (${String(b.onHand)} doses)`,
              'lot',
              b.lot.id,
              expires,
            );
        }

        // Abaixo do mínimo (por vacina).
        const minimums = await tx.stockMinimum.findMany({
          where: { unitId: uid },
          select: { vaccineId: true, minDoses: true, vaccine: { select: { name: true } } },
        });
        for (const m of minimums) {
          const balances = await tx.stockBalance.findMany({
            where: { unitId: uid, lot: { product: { vaccineId: m.vaccineId }, expiresOn: { gte: dateColumn(today) } } },
            select: { onHand: true, reserved: true, blocked: true },
          });
          const available = balances.reduce((s, b) => s + Math.max(0, b.onHand - b.reserved - b.blocked), 0);
          if (available < m.minDoses) {
            at(
              'below_minimum',
              'warning',
              `${m.vaccine.name}: ${String(available)} doses disponíveis (mínimo ${String(m.minDoses)})`,
              'vaccine',
              m.vaccineId,
            );
          }
        }

        // Recolhimentos com saldo bloqueado nesta unidade.
        const recalls = await tx.stockBlock.findMany({
          where: { unitId: uid, origin: 'recall', endedAt: null, recallId: { not: null } },
          select: { recallId: true, dosesRemaining: true, lot: { select: { lotNumber: true } } },
        });
        for (const r of recalls) {
          at(
            'recall_active',
            'critical',
            `Lote ${r.lot.lotNumber} em recolhimento: ${String(r.dosesRemaining)} doses bloqueadas`,
            'recall',
            r.recallId!,
          );
        }

        // Cadeia de frio: última leitura fora da faixa e registro atrasado.
        const equipments = await tx.coldEquipment.findMany({
          where: { unitId: uid, status: 'active' },
          select: { id: true, name: true },
        });
        for (const eq of equipments) {
          const last = await tx.temperatureReading.findFirst({
            where: { equipmentId: eq.id },
            select: { id: true, outOfRange: true, measuredAt: true },
            orderBy: [{ measuredAt: 'desc' }, { id: 'desc' }],
          });
          const corrected = last ? await tx.temperatureReading.count({ where: { correctsId: last.id } }) : 0;
          // Decisão 18: correção de leitura fora da faixa sem a confirmação de outra pessoa mantém o alerta.
          const [pending] = await tx.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM temperature_readings c
              JOIN temperature_readings o ON o.tenant_id = c.tenant_id AND o.id = c.corrects_id
             WHERE c.equipment_id = ${eq.id}::uuid AND c.confirmed_at IS NULL AND o.out_of_range`;
          if (last?.outOfRange && corrected === 0)
            at(
              'temperature_out_of_range',
              'critical',
              `${eq.name}: última leitura fora da faixa`,
              'cold_equipment',
              eq.id,
            );
          else if ((pending?.n ?? 0) > 0)
            at(
              'temperature_out_of_range',
              'critical',
              `${eq.name}: correção de leitura fora da faixa aguardando a confirmação de outra pessoa`,
              'cold_equipment',
              eq.id,
            );
          if (!last || now.getTime() - last.measuredAt.getTime() > READING_LATE_HOURS * 3_600_000) {
            at(
              'temperature_reading_late',
              'warning',
              `${eq.name}: sem registro de temperatura há mais de ${String(READING_LATE_HOURS)} horas`,
              'cold_equipment',
              eq.id,
            );
          }
        }

        // Recebimentos sem pedido ou com bonificação (7 dias) e com preço acima do pedido (30 dias): para
        // quem aprova ajustes na unidade (o Gerente, decisão 9), não para todo leitor do estoque.
        if (hasAt(auth.grants, uid, 'stock.adjust')) {
          const since7 = new Date(now.getTime() - 7 * DAY_MS);
          const unusual = await tx.stockReceipt.findMany({
            where: {
              unitId: uid,
              reversedAt: null,
              receivedAt: { gte: since7 },
              OR: [{ withoutOrder: true }, { items: { some: { isBonus: true } } }],
            },
            select: { id: true, invoiceNumber: true, withoutOrder: true },
          });
          for (const r of unusual) {
            const what = r.withoutOrder ? 'recebida sem pedido' : 'recebida com bonificação ou doação';
            at('receipt_without_order', 'info', `NF ${String(r.invoiceNumber)} ${what}`, 'receipt', r.id);
          }
          const priced = await tx.stockReceiptItem.findMany({
            where: {
              priceVariancePct: { gt: PRICE_VARIANCE_ALERT_PERCENT },
              receipt: { unitId: uid, reversedAt: null, receivedAt: { gte: new Date(now.getTime() - 30 * DAY_MS) } },
            },
            select: { receiptId: true, priceVariancePct: true, receipt: { select: { invoiceNumber: true } } },
          });
          for (const p of priced) {
            at(
              'receipt_price_above_order',
              'warning',
              `NF ${String(p.receipt.invoiceNumber)}: preço ${String(p.priceVariancePct)}% acima do pedido`,
              'receipt',
              p.receiptId,
            );
          }
        }

        // Pendências de decisão.
        if (hasAt(auth.grants, uid, 'stock.adjust')) {
          const pending = await tx.stockRequest.findMany({
            where: { unitId: uid, status: 'pending', requestedBy: { not: auth.user.id } },
            select: { id: true },
          });
          for (const p of pending)
            at('stock_request_pending', 'warning', 'Pedido do estoque aguardando sua aprovação', 'stock_request', p.id);
        }
        if (hasAt(auth.grants, uid, 'purchases.approve')) {
          const orders = await tx.purchaseOrder.findMany({
            where: {
              unitId: uid,
              status: 'submitted',
              createdBy: { not: auth.user.id },
              NOT: [{ submittedBy: auth.user.id }, { editorIds: { has: auth.user.id } }],
            },
            select: { id: true, number: true },
          });
          for (const o of orders)
            at(
              'purchase_awaiting_approval',
              'info',
              `Pedido de compra ${String(o.number)} aguardando aprovação`,
              'purchase_order',
              o.id,
            );
        }

        // Saldo divergente do razão (conferência, ADR-0010).
        const divergent = await tx.$queryRaw<{ lot_id: string }[]>`
          SELECT lot_id::text FROM stock_ledger_divergences() WHERE unit_id = ${uid}::uuid`;
        for (const d of divergent)
          at('ledger_divergence', 'critical', 'Saldo divergente do livro-razão: avise o suporte', 'balance', d.lot_id);

        // M07a (AG3): doses agendadas de hoje a 7 dias ainda sem estoque para reservar (sem dado de pessoa).
        const horizon7 = instantOf(addDays(today, APPOINTMENT_RESERVATION_DAYS + 1), '00:00', unit.timezone);
        const unreserved = await tx.$queryRaw<{ vaccine_id: string; name: string; n: number; first: Date }[]>`
          SELECT i.vaccine_id::text, v.name, count(*)::int AS n, min(a.starts_at) AS first
            FROM appointment_items i
            JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
            JOIN vaccines v ON v.tenant_id = i.tenant_id AND v.id = i.vaccine_id
           WHERE a.unit_id = ${uid}::uuid AND a.status IN ('scheduled', 'confirmed', 'arrived') AND i.status = 'open'
             AND a.starts_at >= ${instantOf(today, '00:00', unit.timezone)} AND a.starts_at < ${horizon7}
             AND NOT EXISTS (SELECT 1 FROM appointment_reservations r
                              WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id AND r.ended_at IS NULL)
           GROUP BY i.vaccine_id, v.name
           ORDER BY v.name`;
        for (const u of unreserved) {
          at(
            'appointment_doses_unreserved',
            'warning',
            `${u.name}: ${String(u.n)} ${u.n === 1 ? 'dose agendada' : 'doses agendadas'} nos próximos 7 dias sem estoque para reservar`,
            'vaccine',
            u.vaccine_id,
            localDateTimeOf(u.first, unit.timezone).date,
          );
        }
      }

      // Licenças de fornecedores (da rede), só para quem lê fornecedores.
      if (auth.units.some((u) => hasAt(auth.grants, u.id, 'suppliers.read'))) {
        const tz = unitOf(auth, auth.requestUnitId ?? auth.activeUnitId ?? '')?.timezone ?? 'America/Sao_Paulo';
        const today = todayIn(tz, now);
        const limit = new Date(dateColumn(today).getTime() + SUPPLIER_LICENSE_EXPIRING_DAYS * DAY_MS);
        const suppliers = await tx.supplier.findMany({
          where: { status: 'active', OR: [{ licenseValidUntil: null }, { licenseValidUntil: { lte: limit } }] },
          select: { id: true, corporateName: true, tradeName: true, licenseValidUntil: true },
        });
        for (const s of suppliers) {
          const status = supplierLicenseStatus(dateOrNull(s.licenseValidUntil), today);
          const name = s.tradeName ?? s.corporateName;
          if (status === 'expiring') {
            items.push({
              kind: 'supplier_license_expiring',
              severity: 'warning',
              unitId: null,
              unitName: null,
              message: `${name}: licença sanitária vence em breve`,
              entityType: 'supplier',
              entityId: s.id,
              dueOn: dateOrNull(s.licenseValidUntil),
            });
          } else if (status !== 'valid') {
            items.push({
              kind: 'supplier_license_expired',
              severity: 'critical',
              unitId: null,
              unitName: null,
              message: `${name}: licença sanitária vencida ou sem validade (quarentena)`,
              entityType: 'supplier',
              entityId: s.id,
              dueOn: dateOrNull(s.licenseValidUntil),
            });
          }
        }
      }
    });
    const rank = { critical: 0, warning: 1, info: 2 } as const;
    items.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.dueOn ?? '9').localeCompare(b.dueOn ?? '9'));
    return { items };
  }
}
