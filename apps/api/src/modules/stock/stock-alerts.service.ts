import { Injectable } from '@nestjs/common';
import {
  APPOINTMENT_RESERVATION_DAYS,
  addDays,
  instantOf,
  localDateTimeOf,
  NOTIFICATION_ROUTINE_CATALOG,
  PRICE_VARIANCE_ALERT_PERCENT,
  STOCK_ALERT_RULE_CATALOG,
  STOCK_EVALUATED_BLOCK_ORIGINS,
  STOCK_EXPIRY_ALERT_DAYS,
  stockAlertKeyOf,
  stockAlertSeverityOf,
  stockAlertThresholdOf,
  type StockAlert,
  type StockAlertKind,
  type StockAlertList,
  type StockAlertPriority,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { hasAt, startOfDayIn, unitsWith } from '../purchases/purchase-rules.js';
import { READING_LATE_HOURS } from './cold-chain.service.js';
import { unitDayAlertId } from './open-vials.js';
import { StockIntelligenceService } from './stock-intelligence.service.js';
import {
  costIncreases,
  loadPlans,
  noMovementRows,
  overduePurchases,
  reservationDivergences,
  stockLevelOf,
} from './stock-signals.js';
import { dateColumn, dateOf, daysBetween, todayIn, unitOf } from './stock-views.js';
import { pendingDosesByVaccine, pendingLedgerDivergences } from './stock-pending-rules.js';

const DAY_MS = 86_400_000;
/** ADR-0038: a conferência do dia anterior só cobra até 7 dias para trás. */
const DAILY_CHECK_LOOKBACK_DAYS = 7;
const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;
const PRIORITY_RANK: Record<StockAlertPriority, number> = { critical: 0, high: 1, medium: 2, info: 3 };

/** A regra da rede para um tipo (ADR-0045 etapa 5); sem linha, o catálogo. */
export interface AlertRuleRow {
  kind: string;
  enabled: boolean;
  priority: string | null;
  threshold: number | null;
}

/**
 * A prioridade em vigor: a regra da rede substitui a do nível normal do tipo (a padrão do catálogo); o aviso antecipado
 * (informativo, abaixo da padrão) e o agravado (crítico, acima dela) ficam como calculados. Tipo travado não muda.
 */
export function alertPriorityOf(
  kind: StockAlertKind,
  computed: StockAlertPriority,
  rule: AlertRuleRow | undefined,
): StockAlertPriority {
  const def = STOCK_ALERT_RULE_CATALOG[kind];
  if (def.locked || !rule?.priority || computed !== def.defaultPriority) return computed;
  return rule.priority as StockAlertPriority;
}

/** Ligado pela regra (travado e da central de avisos sempre ligados aqui; o interruptor deles é outro). */
export function alertEnabled(kind: StockAlertKind, rule: AlertRuleRow | undefined): boolean {
  const def = STOCK_ALERT_RULE_CATALOG[kind];
  return def.locked || def.notificationRoutine !== null || (rule?.enabled ?? true);
}

/**
 * Alertas do estoque (M04 2.1.13), calculados na hora para as unidades em que o usuário lê o estoque e
 * filtrados pelas permissões (fila de compras só com `purchases.approve`; pedidos do estoque e recebimentos fora do comum só com `stock.adjust`). Sem dado pessoal nas mensagens.
 * (ADR-0045 etapa 5) Com prioridade e chave, uma só por chave, pelas regras da rede (`stock_alert_rules`), mais os
 * tipos da inteligência gerencial. Só avisa: nenhum alerta movimenta, compra ou muda preço.
 */
@Injectable()
export class StockAlertsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly intelligence: StockIntelligenceService,
  ) {}

  async list(auth: RequestAuth, unitId?: string): Promise<StockAlertList> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read').filter((id) => !unitId || id === unitId);
    const now = this.clock.now();
    const byKey = new Map<string, StockAlert>();
    const discrepancies = new Set<string>();
    await this.db.run(async (tx) => {
      const rules = new Map(
        (
          await tx.stockAlertRule.findMany({ select: { kind: true, enabled: true, priority: true, threshold: true } })
        ).map((r) => [r.kind, r]),
      );
      const on = (kind: StockAlertKind) => alertEnabled(kind, rules.get(kind));
      const limit = (kind: StockAlertKind) => stockAlertThresholdOf(kind, rules.get(kind)?.threshold)!;
      // As leituras da etapa 5, uma vez para as unidades (cada uma só nas unidades da permissão dela).
      const units = readable.map((id) => unitOf(auth, id)!);
      const costUnits = units.filter((u) => hasAt(auth.grants, u.id, 'stock.costs.read'));
      const purchaseUnits = units.filter((u) => hasAt(auth.grants, u.id, 'purchases.read'));
      const plans = await loadPlans(tx, units, now);
      const idle = on('no_movement') ? await noMovementRows(tx, readable, now, limit('no_movement')) : [];
      const reservationIssues = await reservationDivergences(tx, readable);
      const lateOrders = on('purchase_overdue')
        ? await overduePurchases(tx, purchaseUnits, now, limit('purchase_overdue'))
        : [];
      const costUps = on('acquisition_cost_increase')
        ? await costIncreases(
            tx,
            costUnits.map((u) => u.id),
            now,
            limit('acquisition_cost_increase'),
          )
        : [];
      // ADR-0038: as rotinas da rede ligam e desligam os avisos da conferência e dão o prazo do inventário completo.
      const routines = new Map(
        (
          await tx.notificationSetting.findMany({
            where: { routine: { in: ['daily_stock_check', 'inventory_overdue', 'open_vial_expired'] } },
            select: { routine: true, enabled: true, days: true },
          })
        ).map((r) => [r.routine, r]),
      );
      const enabled = (routine: string) => routines.get(routine)?.enabled ?? true;
      const overdueDays =
        routines.get('inventory_overdue')?.days ?? NOTIFICATION_ROUTINE_CATALOG.inventory_overdue.days!.default;
      const pendingByVaccine = await pendingDosesByVaccine(tx, readable);
      const pendingDivergent = await pendingLedgerDivergences(tx, readable);
      for (const uid of readable) {
        const unit = unitOf(auth, uid)!;
        const today = todayIn(unit.timezone, now);
        const at = (
          kind: StockAlertKind,
          computed: StockAlertPriority,
          message: string,
          entityType: StockAlert['entityType'],
          entityId: string,
          dueOn: string | null = null,
          vaccineId: string | null = null,
        ) => {
          if (!on(kind)) return;
          const key = stockAlertKeyOf(kind, uid, entityId);
          if (byKey.has(key)) return;
          const priority = alertPriorityOf(kind, computed, rules.get(kind));
          byKey.set(key, {
            kind,
            severity: stockAlertSeverityOf(priority),
            priority,
            key,
            unitId: uid,
            unitName: unit.name,
            message,
            entityType,
            entityId,
            dueOn,
            ...(vaccineId ? { vaccineId } : {}),
          });
        };
        const levels = new Map(
          plans.filter((p) => p.unitId === uid).map((p) => [p.vaccineId, { plan: p, level: stockLevelOf(p) }]),
        );

        // Validade (30/60/90 dias) e vencidos com saldo.
        const horizon = new Date(dateColumn(today).getTime() + Math.max(...STOCK_EXPIRY_ALERT_DAYS) * DAY_MS);
        const lots = await tx.stockBalance.findMany({
          where: { unitId: uid, onHand: { gt: 0 }, lot: { expiresOn: { lte: horizon } } },
          select: {
            onHand: true,
            lot: {
              select: {
                id: true,
                lotNumber: true,
                expiresOn: true,
                product: { select: { tradeName: true, vaccineId: true } },
              },
            },
          },
        });
        for (const b of lots) {
          const expires = dateOf(b.lot.expiresOn);
          const days = daysBetween(today, expires);
          const label = `${b.lot.product.tradeName}, lote ${b.lot.lotNumber}`;
          const deadline = days === 0 ? 'vence hoje' : days === 1 ? 'vence amanhã' : `vence em ${String(days)} dias`;
          const quantity = b.onHand === 1 ? '1 dose' : `${String(b.onHand)} doses`;
          if (days < 0)
            at(
              'lot_expired_with_balance',
              'critical',
              `${label} · vencido com ${quantity} (registre a perda)`,
              'lot',
              b.lot.id,
              expires,
              b.lot.product.vaccineId,
            );
          else
            at(
              'lot_expiring',
              days <= 30 ? 'high' : 'info',
              `${label} · ${deadline} (${quantity})`,
              'lot',
              b.lot.id,
              expires,
              b.lot.product.vaccineId,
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
          // (etapa 5) Zerado é o alerta crítico abaixo; o abaixo do mínimo não se repete para a mesma vacina.
          if (available < m.minDoses && !levels.get(m.vaccineId)?.level.outOfStock) {
            at(
              'below_minimum',
              'high',
              `${m.vaccine.name}: ${String(available)} doses disponíveis (mínimo ${String(m.minDoses)})`,
              'vaccine',
              m.vaccineId,
              null,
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
              'high',
              `${eq.name}: sem registro de temperatura há mais de ${String(READING_LATE_HOURS)} horas`,
              'cold_equipment',
              eq.id,
            );
          }
          // (ADR-0045 etapa 4) A calibração ou a manutenção com a data da próxima já passada (pela última ocorrência).
          const due = await tx.$queryRaw<{ kind: string; nextDueOn: Date }[]>`
            SELECT DISTINCT ON (kind) kind, next_due_on AS "nextDueOn"
              FROM cold_equipment_events
             WHERE equipment_id = ${eq.id}::uuid AND kind IN ('calibration', 'maintenance') AND next_due_on IS NOT NULL
             ORDER BY kind, started_at DESC, id DESC`;
          for (const d of due) {
            const dueOn = dateOf(d.nextDueOn);
            if (dueOn >= today) continue;
            at(
              'equipment_service_due',
              'high',
              `${eq.name}: ${d.kind === 'calibration' ? 'calibração' : 'manutenção'} prevista para ${brDate(dueOn)} sem registro`,
              'cold_equipment',
              eq.id,
              dueOn,
            );
          }
        }

        // (ADR-0045 etapa 4, seção 38) Quarentena e bloqueios de temperatura esperando a avaliação técnica.
        const awaiting = await tx.stockBlock.findMany({
          where: {
            unitId: uid,
            endedAt: null,
            dosesRemaining: { gt: 0 },
            origin: { in: [...STOCK_EVALUATED_BLOCK_ORIGINS] },
          },
          select: { id: true, dosesRemaining: true, createdAt: true, lot: { select: { lotNumber: true } } },
          orderBy: { createdAt: 'asc' },
        });
        for (const b of awaiting) {
          at(
            'quarantine_awaiting_evaluation',
            'critical',
            `Lote ${b.lot.lotNumber}: ${String(b.dosesRemaining)} doses em quarentena aguardando a avaliação técnica`,
            'stock_block',
            b.id,
          );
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
              OR: [
                { withoutOrder: true },
                { items: { some: { isBonus: true } } },
                { consumables: { some: { isBonus: true } } },
              ],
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
              'high',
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
            at('stock_request_pending', 'high', 'Pedido do estoque aguardando sua aprovação', 'stock_request', p.id);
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
        // (0.57.0) O cadastro pendente cujas doses não batem com o razão dele.
        for (const d of pendingDivergent.filter((p) => p.unitId === uid))
          at(
            'ledger_divergence',
            'critical',
            'Cadastro pendente divergente do livro-razão: avise o suporte',
            'stock_pending_item',
            d.itemId,
          );

        // (0.57.0, ADR-0045) Doses do saldo inicial com cadastro pendente: travadas até completar a apresentação, o
        // lote e a validade (uma por unidade × vacina).
        for (const p of pendingByVaccine.filter((r) => r.unitId === uid))
          at(
            'registration_pending',
            'critical',
            `${p.vaccineName}: ${String(p.doses)} ${p.doses === 1 ? 'dose' : 'doses'} com cadastro pendente, ` +
              'bloqueadas até completar a apresentação, o lote e a validade',
            'vaccine',
            p.vaccineId,
            null,
            p.vaccineId,
          );

        // M07a (AG3): doses agendadas de hoje a 7 dias ainda sem estoque para reservar (sem dado de pessoa).
        const horizon7 = instantOf(addDays(today, APPOINTMENT_RESERVATION_DAYS + 1), '00:00', unit.timezone);
        const unreserved = await tx.$queryRaw<{ vaccine_id: string; name: string; n: number; first: Date }[]>`
          SELECT i.vaccine_id::text, v.name, count(*)::int AS n, min(a.starts_at) AS first
            FROM appointment_items i
            JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
            JOIN vaccines v ON v.tenant_id = i.tenant_id AND v.id = i.vaccine_id
           WHERE a.unit_id = ${uid}::uuid AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service') AND i.status = 'open'
             AND a.starts_at >= ${instantOf(today, '00:00', unit.timezone)} AND a.starts_at < ${horizon7}
             AND NOT EXISTS (SELECT 1 FROM appointment_reservations r
                              WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id AND r.ended_at IS NULL)
           GROUP BY i.vaccine_id, v.name
           ORDER BY v.name`;
        for (const u of unreserved) {
          at(
            'appointment_doses_unreserved',
            'high',
            `${u.name}: ${String(u.n)} ${u.n === 1 ? 'dose agendada' : 'doses agendadas'} nos próximos 7 dias sem estoque para reservar`,
            'vaccine',
            u.vaccine_id,
            localDateTimeOf(u.first, unit.timezone).date,
            u.vaccine_id,
          );
        }

        // M10a (ADR-0024): transferência chegando para quem recebe e diferença para quem resolve (sem pessoas).
        if (hasAt(auth.grants, uid, 'stock.transfer')) {
          const incoming = await tx.stockTransfer.findMany({
            where: { toUnitId: uid, status: 'in_transit' },
            select: { id: true, number: true, dispatchedAt: true },
            orderBy: { number: 'asc' },
          });
          for (const t of incoming) {
            at(
              'transfer_to_receive',
              'high',
              `Transferência nº ${String(t.number)} a receber`,
              'stock_transfer',
              t.id,
              t.dispatchedAt ? localDateTimeOf(t.dispatchedAt, unit.timezone).date : null,
            );
          }
        }
        if (hasAt(auth.grants, uid, 'stock.transfer.resolve')) {
          const open = await tx.stockTransfer.findMany({
            where: { status: 'discrepancy', OR: [{ toUnitId: uid }, { fromUnitId: uid }] },
            select: { id: true, number: true, receivedAt: true },
            orderBy: { number: 'asc' },
          });
          for (const t of open) {
            // Uma vez só, mesmo quando a pessoa resolve na origem e no destino.
            if (discrepancies.has(t.id)) continue;
            discrepancies.add(t.id);
            at(
              'transfer_discrepancy',
              'high',
              `Transferência nº ${String(t.number)} com diferença a resolver`,
              'stock_transfer',
              t.id,
              t.receivedAt ? localDateTimeOf(t.receivedAt, unit.timezone).date : null,
            );
          }
        }

        // ADR-0038: a conferência do estoque físico.
        // A contagem enviada espera quem aprova e não contou; com diferença, é crítica.
        if (hasAt(auth.grants, uid, 'stock.adjust')) {
          const waiting = await tx.stockInventory.findMany({
            where: {
              unitId: uid,
              status: 'submitted',
              NOT: { counterIds: { has: auth.user.id } },
              counts: { none: { countedBy: auth.user.id } },
            },
            select: {
              id: true,
              scope: true,
              submittedAt: true,
              counts: { select: { countedDoses: true, expectedDoses: true } },
            },
          });
          for (const w of waiting) {
            const lots = w.counts.filter((c) => c.countedDoses !== c.expectedDoses).length;
            const what = w.scope === 'daily' ? 'Conferência do dia' : 'Inventário';
            at(
              'inventory_awaiting_approval',
              lots > 0 ? 'critical' : 'high',
              lots > 0
                ? `${what} com diferença em ${plural(lots, 'lote', 'lotes')}, aguardando sua aprovação`
                : `${what} aguardando sua aprovação`,
              'stock_inventory',
              w.id,
              w.submittedAt ? localDateTimeOf(w.submittedAt, unit.timezone).date : null,
            );
          }
        }
        // A conferência do dia: a aplicação depois da última contagem enviada cobra a de hoje; a do último dia com
        // aplicação que ficou sem conferência (na unidade que já conferiu alguma vez) vira atenção.
        if (hasAt(auth.grants, uid, 'stock.count') && enabled('daily_stock_check')) {
          const dayStart = startOfDayIn(unit.timezone, today);
          const lookback = new Date(dayStart.getTime() - DAILY_CHECK_LOOKBACK_DAYS * DAY_MS);
          const [consumed] = await tx.$queryRaw<{ today: Date | null; before: Date | null }[]>`
            SELECT max(recorded_at) FILTER (WHERE recorded_at >= ${dayStart}) AS today,
                   max(recorded_at) FILTER (WHERE recorded_at < ${dayStart}) AS before
              FROM stock_movements
             WHERE unit_id = ${uid}::uuid AND kind = 'consume' AND recorded_at >= ${lookback}`;
          const lastCheck = await tx.stockInventory.findFirst({
            where: { unitId: uid, status: { in: ['submitted', 'approved', 'closed'] }, submittedAt: { not: null } },
            orderBy: { submittedAt: 'desc' },
            select: { submittedAt: true },
          });
          const checkedAt = lastCheck?.submittedAt ?? null;
          const before = consumed?.before ?? null;
          const todayConsumed = consumed?.today ?? null;
          if (before && checkedAt && checkedAt < before) {
            const day = localDateTimeOf(before, unit.timezone).date;
            at(
              'daily_check_pending',
              'high',
              `A conferência do estoque de ${brDate(day)} não foi feita: faça a de hoje`,
              'unit',
              unitDayAlertId('daily_check_pending', uid, day),
              day,
            );
          } else if (todayConsumed && (!checkedAt || checkedAt < todayConsumed)) {
            at(
              'daily_check_pending',
              'info',
              'Conferência do estoque de hoje pendente',
              'unit',
              unitDayAlertId('daily_check_pending', uid, today),
              today,
            );
          }
        }
        // O inventário completo: N dias depois do último aprovado (ou do primeiro movimento da unidade).
        if (
          (hasAt(auth.grants, uid, 'stock.count') || hasAt(auth.grants, uid, 'stock.adjust')) &&
          enabled('inventory_overdue')
        ) {
          const lastFull = await tx.stockInventory.findFirst({
            where: { unitId: uid, scope: 'full', status: 'approved' },
            orderBy: { approvedAt: 'desc' },
            select: { approvedAt: true },
          });
          let base = lastFull?.approvedAt ?? null;
          if (!base) {
            const [first] = await tx.$queryRaw<{ at: Date | null }[]>`
              SELECT min(recorded_at) AS at FROM stock_movements WHERE unit_id = ${uid}::uuid`;
            base = first?.at ?? null;
          }
          if (base) {
            const baseDay = localDateTimeOf(base, unit.timezone).date;
            const due = addDays(baseDay, overdueDays);
            if (today >= due) {
              at(
                'inventory_overdue',
                'high',
                lastFull
                  ? `Inventário completo atrasado: o último foi aprovado em ${brDate(baseDay)}`
                  : `Nenhum inventário completo aprovado desde ${brDate(baseDay)}`,
                'unit',
                unitDayAlertId('inventory_overdue', uid, due),
                due,
              );
            }
          }
        }
        // O frasco multidose aberto vencido com sobra: a perda das doses que restam (no máximo o saldo do lote).
        if (hasAt(auth.grants, uid, 'stock.loss') && enabled('open_vial_expired')) {
          const vials = await tx.stockOpenVial.findMany({
            where: { unitId: uid, status: 'open', expiresAt: { lte: now } },
            select: { id: true, lotId: true, dosesPerVial: true, dosesUsed: true, expiresAt: true },
            orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
          });
          if (vials.length > 0) {
            const lotIds = [...new Set(vials.map((v) => v.lotId))];
            const lots = new Map(
              (
                await tx.stockLot.findMany({
                  where: { id: { in: lotIds } },
                  select: { id: true, lotNumber: true, product: { select: { tradeName: true } } },
                })
              ).map((l) => [l.id, l]),
            );
            const onHand = new Map(
              (
                await tx.stockBalance.findMany({
                  where: { unitId: uid, lotId: { in: lotIds } },
                  select: { lotId: true, onHand: true },
                })
              ).map((b) => [b.lotId, b.onHand]),
            );
            for (const v of vials) {
              const left = Math.min(v.dosesPerVial - v.dosesUsed, onHand.get(v.lotId) ?? 0);
              const lot = lots.get(v.lotId);
              if (left <= 0 || !lot) continue;
              at(
                'open_vial_expired',
                'critical',
                `${lot.product.tradeName}, lote ${lot.lotNumber}: o frasco aberto venceu (registre a perda de ${plural(left, 'dose', 'doses')})`,
                'stock_open_vial',
                v.id,
                localDateTimeOf(v.expiresAt, unit.timezone).date,
              );
            }
          }
        }

        // ---- (ADR-0045 etapa 5) Inteligência gerencial: só avisa; nenhum alerta movimenta, compra ou muda preço.
        for (const { plan: p, level } of levels.values()) {
          if (level.outOfStock) {
            at(
              'out_of_stock',
              'critical',
              `${p.vaccineName}: estoque zerado${p.committed > 0 ? ` com ${plural(p.committed, 'dose comprometida', 'doses comprometidas')}` : ''}`,
              'vaccine',
              p.vaccineId,
              null,
              p.vaccineId,
            );
          } else if (level.ruptureInDays !== null && level.ruptureInDays <= limit('rupture_forecast')) {
            at(
              'rupture_forecast',
              'high',
              `${p.vaccineName}: pode faltar em ${plural(level.ruptureInDays, 'dia', 'dias')} (${brDate(p.ruptureOn!)}), pela saída média e pelas doses comprometidas`,
              'vaccine',
              p.vaccineId,
              p.ruptureOn,
              p.vaccineId,
            );
          }
          if (level.aboveMaximum) {
            at(
              'above_maximum',
              'medium',
              `${p.vaccineName}: ${plural(p.available, 'dose utilizável', 'doses utilizáveis')}, acima do máximo (${String(p.maximum)})`,
              'vaccine',
              p.vaccineId,
              null,
              p.vaccineId,
            );
          }
          if (level.coverageGap > 0) {
            at(
              'package_coverage_gap',
              'high',
              `${p.vaccineName}: ${plural(level.coverageGap, 'dose de pacote vendido', 'doses de pacotes vendidos')} sem estoque, entrega ou pedido para cobrir`,
              'vaccine',
              p.vaccineId,
              null,
              p.vaccineId,
            );
          }
        }
        for (const r of idle.filter((x) => x.unitId === uid)) {
          at(
            'no_movement',
            'info',
            `${r.vaccineName}: ${plural(r.onHand, 'dose', 'doses')} sem saída há ${String(r.idleDays)} dias`,
            'vaccine',
            r.vaccineId,
            null,
            r.vaccineId,
          );
        }
        for (const r of reservationIssues.filter((x) => x.unitId === uid)) {
          at(
            'reservation_inconsistent',
            'critical',
            `Lote ${r.lotNumber}: ${plural(r.reserved, 'dose reservada', 'doses reservadas')} no saldo e ${String(r.openReservations)} na agenda (avise o suporte)`,
            'balance',
            r.lotId,
          );
        }
        for (const o of lateOrders.filter((x) => x.unitId === uid)) {
          at(
            'purchase_overdue',
            'medium',
            `Pedido de compra ${String(o.number)}: entrega prevista para ${brDate(o.expectedOn)}${o.partial ? ', recebido em parte' : ' e não recebido'}`,
            'purchase_order',
            o.orderId,
            o.expectedOn,
          );
        }
        for (const c of costUps.filter((x) => x.unitId === uid)) {
          at(
            'acquisition_cost_increase',
            'medium',
            `NF ${c.invoiceNumber}: custo por dose de ${c.vaccineName} ${String(c.increasePct).replace('.', ',')}% acima da compra anterior`,
            'receipt',
            c.receiptId,
            c.receivedOn,
          );
        }
        if (on('margin_below_target') && costUnits.some((u) => u.id === uid)) {
          for (const r of await this.intelligence.marginRows(tx, unit, now)) {
            if (r.status !== 'below_minimum' && r.status !== 'below_target') continue;
            at(
              'margin_below_target',
              r.status === 'below_minimum' ? 'high' : 'medium',
              `${r.vaccineName}: margem de contribuição de ${String(r.contributionMarginPct).replace('.', ',')}%, abaixo da ${r.status === 'below_minimum' ? 'mínima' : 'alvo'} do CNPJ`,
              'vaccine',
              r.vaccineId,
              null,
              r.vaccineId,
            );
          }
        }
      }
    });
    const items = [...byKey.values()].sort(
      (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || (a.dueOn ?? '9').localeCompare(b.dueOn ?? '9'),
    );
    return { items };
  }
}
