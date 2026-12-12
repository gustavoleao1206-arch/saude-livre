import { Injectable } from '@nestjs/common';
import {
  addDays,
  STOCK_AUDIT_DOCUMENT_TYPE_LABELS,
  STOCK_AUDIT_EXPORT_MAX_ROWS,
  STOCK_AUDIT_MAX_DAYS,
  STOCK_BLOCK_ORIGIN_LABELS,
  STOCK_MOVEMENT_KIND_LABELS,
  type StockAuditDocumentType,
  type StockAuditMovement,
  type StockAuditMovementPage,
  type StockAuditMovementQueryParsed,
  type StockBlockOrigin,
  type StockMovementKind,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { csvTable, type CsvColumn } from '../../core/export/csv.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { sql, type Sql } from '../../core/tenancy/sql.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { StockManagementService } from './stock-management.service.js';
import { todayIn, userNames } from './stock-views.js';

const DEFAULT_DAYS = 30;
const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

interface Row {
  id: string;
  recorded_at: Date;
  unit_id: string;
  unit_name: string;
  kind: string;
  vaccine_id: string;
  vaccine_name: string;
  trade_name: string;
  lot_id: string;
  lot_number: string;
  expires_on: Date;
  on_hand_delta: number;
  reserved_delta: number;
  blocked_delta: number;
  after_on_hand: number;
  after_reserved: number;
  after_blocked: number;
  reason: string | null;
  note: string | null;
  recorded_by: string | null;
  reverses_id: string | null;
  reversed_by_id: string | null;
  receipt_id: string | null;
  invoice_number: string | null;
  transfer_id: string | null;
  transfer_number: number | null;
  inventory_id: string | null;
  inventory_scope: string | null;
  inventory_on: Date | null;
  inventory_approved_by: string | null;
  block_id: string | null;
  block_origin: string | null;
  request_id: string | null;
  request_decided_by: string | null;
  disposal_id: string | null;
  disposal_on: Date | null;
  application_id: string | null;
  evaluated_by: string | null;
}

/**
 * Histórico das movimentações do estoque (ADR-0045 etapa 5, seção 47): cada movimento do livro-razão com o saldo do
 * lote na unidade antes e depois (a soma do razão na ordem do registro), o documento ligado, a justificativa, quem
 * registrou e quem autorizou, e o estorno. Só leitura; o livro-razão continua só de inclusão. Sem o nome da pessoa
 * vacinada (a aplicação aparece só como "Aplicação").
 */
@Injectable()
export class StockAuditHistoryService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly management: StockManagementService,
  ) {}

  private scopeOf(
    auth: RequestAuth,
    query: StockAuditMovementQueryParsed,
    permission: 'stock.read' | 'reports.export',
  ) {
    const units = auth.units.filter(
      (u) =>
        hasAt(auth.grants, u.id, 'stock.read') &&
        (permission === 'stock.read' || hasAt(auth.grants, u.id, 'reports.export')) &&
        (!query.unitId || u.id === query.unitId),
    );
    if (query.unitId && units.length === 0) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você pode consultar o estoque' }],
      });
    }
    if (units.length === 0) throw new ProblemException('access.forbidden');
    const today = todayIn(units[0]!.timezone, this.clock.now());
    const to = query.to ?? today;
    const from = query.from ?? addDays(to, -(DEFAULT_DAYS - 1));
    if (from > to) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'from', message: 'A data inicial deve ser antes da final' }],
      });
    }
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= STOCK_AUDIT_MAX_DAYS) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'from', message: `O período vai até ${String(STOCK_AUDIT_MAX_DAYS)} dias` }],
      });
    }
    return { units, from, to };
  }

  private async rows(
    tx: TenantTransactionClient,
    units: readonly AccessibleUnit[],
    query: StockAuditMovementQueryParsed,
    from: string,
    to: string,
    after: { at: string; id: string } | null,
    limit: number,
  ): Promise<Row[]> {
    const none = sql``;
    const partition: Sql = sql`${query.vaccineId ? sql`AND p.vaccine_id = ${query.vaccineId}::uuid` : none}
      ${query.lotId ? sql`AND m.lot_id = ${query.lotId}::uuid` : none}`;
    const filters: Sql = sql`${query.kind ? sql`AND s.kind = ${query.kind}` : none}
      ${query.recordedBy === 'system' ? sql`AND s.recorded_by IS NULL` : query.recordedBy ? sql`AND s.recorded_by = ${query.recordedBy}::uuid` : none}
      ${after ? sql`AND (s.recorded_at, s.id) < (${new Date(after.at)}::timestamptz, ${after.id}::uuid)` : none}`;
    return tx.$queryRaw<Row[]>(sql`
      WITH s AS (
        SELECT m.id, m.tenant_id, m.recorded_at, m.unit_id, m.kind, m.lot_id, p.vaccine_id, p.trade_name,
               m.on_hand_delta, m.reserved_delta, m.blocked_delta, m.reason, m.note, m.recorded_by, m.reverses_id,
               m.receipt_id, m.inventory_id, m.block_id, m.request_id,
               sum(m.on_hand_delta) OVER w AS after_on_hand,
               sum(m.reserved_delta) OVER w AS after_reserved,
               sum(m.blocked_delta) OVER w AS after_blocked
          FROM stock_movements m
          JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE m.unit_id = ANY(${units.map((u) => u.id)}::uuid[]) ${partition}
        WINDOW w AS (PARTITION BY m.unit_id, m.lot_id ORDER BY m.recorded_at, m.id))
      SELECT s.id::text, s.recorded_at, s.unit_id::text, u.name AS unit_name, s.kind, s.vaccine_id::text,
             v.name AS vaccine_name, s.trade_name, s.lot_id::text, l.lot_number, l.expires_on,
             s.on_hand_delta, s.reserved_delta, s.blocked_delta,
             s.after_on_hand::int, s.after_reserved::int, s.after_blocked::int,
             s.reason, s.note, s.recorded_by::text, s.reverses_id::text,
             (SELECT r.id::text FROM stock_movements r WHERE r.tenant_id = s.tenant_id AND r.reverses_id = s.id
               LIMIT 1) AS reversed_by_id,
             s.receipt_id::text, rc.invoice_number::text,
             tm.transfer_id::text, tm.transfer_number,
             s.inventory_id::text, inv.scope AS inventory_scope, inv.submitted_at AS inventory_on,
             inv.approved_by::text AS inventory_approved_by,
             s.block_id::text, bk.origin AS block_origin,
             s.request_id::text, rq.decided_by::text AS request_decided_by,
             dp.disposal_id::text, dp.disposed_on AS disposal_on,
             va.id::text AS application_id,
             ev.evaluated_by::text
        FROM s
        JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
        JOIN stock_lots l ON l.tenant_id = s.tenant_id AND l.id = s.lot_id
        JOIN vaccines v ON v.tenant_id = s.tenant_id AND v.id = s.vaccine_id
        LEFT JOIN stock_receipts rc ON rc.tenant_id = s.tenant_id AND rc.id = s.receipt_id
        LEFT JOIN LATERAL (
          SELECT t.id AS transfer_id, t.number AS transfer_number
            FROM stock_transfer_movements x
            JOIN stock_transfer_lines tl ON tl.tenant_id = x.tenant_id AND tl.id = x.line_id
            JOIN stock_transfers t ON t.tenant_id = tl.tenant_id AND t.id = tl.transfer_id
           WHERE x.tenant_id = s.tenant_id AND x.movement_id = s.id LIMIT 1) tm ON true
        LEFT JOIN stock_inventories inv ON inv.tenant_id = s.tenant_id AND inv.id = s.inventory_id
        LEFT JOIN stock_blocks bk ON bk.tenant_id = s.tenant_id AND bk.id = s.block_id
        LEFT JOIN stock_requests rq ON rq.tenant_id = s.tenant_id AND rq.id = s.request_id
        LEFT JOIN LATERAL (
          SELECT d.id AS disposal_id, d.disposed_on
            FROM stock_disposal_items di
            JOIN stock_disposals d ON d.tenant_id = di.tenant_id AND d.id = di.disposal_id
           WHERE di.tenant_id = s.tenant_id AND di.movement_id = s.id AND di.active LIMIT 1) dp ON true
        LEFT JOIN LATERAL (
          SELECT a.id FROM vaccine_applications a
           WHERE a.tenant_id = s.tenant_id
             AND (a.stock_movement_id = s.id OR a.reversal_movement_id = s.id OR a.reversal_loss_movement_id = s.id)
           LIMIT 1) va ON true
        LEFT JOIN LATERAL (
          SELECT e.evaluated_by FROM stock_block_evaluations e
           WHERE e.tenant_id = s.tenant_id AND e.movement_id = s.id LIMIT 1) ev ON true
       WHERE (s.recorded_at AT TIME ZONE u.timezone)::date BETWEEN ${from}::date AND ${to}::date ${filters}
       ORDER BY s.recorded_at DESC, s.id DESC
       LIMIT ${limit}`);
  }

  private documentOf(r: Row): StockAuditMovement['document'] {
    const doc = (type: StockAuditDocumentType, id: string, label: string) => ({ type, id, label });
    if (r.receipt_id) return doc('receipt', r.receipt_id, `NF ${r.invoice_number ?? ''}`.trim());
    if (r.transfer_id) return doc('stock_transfer', r.transfer_id, `Transferência nº ${String(r.transfer_number)}`);
    if (r.disposal_id) {
      return doc('stock_disposal', r.disposal_id, `Descarte de ${brDate(r.disposal_on!.toISOString().slice(0, 10))}`);
    }
    if (r.application_id)
      return doc('vaccine_application', r.application_id, STOCK_AUDIT_DOCUMENT_TYPE_LABELS.vaccine_application);
    if (r.inventory_id) {
      const what = r.inventory_scope === 'daily' ? 'Conferência do dia' : 'Inventário';
      return doc(
        'stock_inventory',
        r.inventory_id,
        r.inventory_on ? `${what} de ${brDate(r.inventory_on.toISOString().slice(0, 10))}` : what,
      );
    }
    if (r.request_id) return doc('stock_request', r.request_id, STOCK_AUDIT_DOCUMENT_TYPE_LABELS.stock_request);
    if (r.block_id) {
      const origin = STOCK_BLOCK_ORIGIN_LABELS[r.block_origin as StockBlockOrigin] ?? '';
      return doc('stock_block', r.block_id, origin ? `Bloqueio (${origin})` : 'Bloqueio');
    }
    return null;
  }

  private async toItems(tx: TenantTransactionClient, rows: readonly Row[]): Promise<StockAuditMovement[]> {
    const authorizer = (r: Row) => r.request_decided_by ?? r.inventory_approved_by ?? r.evaluated_by ?? null;
    const names = await userNames(tx, [
      ...rows.flatMap((r) => (r.recorded_by ? [r.recorded_by] : [])),
      ...rows.flatMap((r) => {
        const a = authorizer(r);
        return a ? [a] : [];
      }),
    ]);
    const person = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    return rows.map((r) => {
      const after = { onHand: r.after_on_hand, reserved: r.after_reserved, blocked: r.after_blocked };
      const before = {
        onHand: after.onHand - r.on_hand_delta,
        reserved: after.reserved - r.reserved_delta,
        blocked: after.blocked - r.blocked_delta,
      };
      return {
        id: r.id,
        recordedAt: r.recorded_at.toISOString(),
        unitId: r.unit_id,
        unitName: r.unit_name,
        kind: r.kind as StockMovementKind,
        vaccineId: r.vaccine_id,
        vaccineName: r.vaccine_name,
        tradeName: r.trade_name,
        lotId: r.lot_id,
        lotNumber: r.lot_number,
        expiresOn: r.expires_on.toISOString().slice(0, 10),
        onHandDelta: r.on_hand_delta,
        reservedDelta: r.reserved_delta,
        blockedDelta: r.blocked_delta,
        before: { ...before, available: before.onHand - before.reserved - before.blocked },
        after: { ...after, available: after.onHand - after.reserved - after.blocked },
        document: this.documentOf(r),
        reason: r.reason,
        note: r.note,
        recordedBy: person(r.recorded_by),
        authorizedBy: person(authorizer(r)),
        reversesId: r.reverses_id,
        reversedById: r.reversed_by_id,
      };
    });
  }

  async list(auth: RequestAuth, query: StockAuditMovementQueryParsed): Promise<StockAuditMovementPage> {
    const { units, from, to } = this.scopeOf(auth, query, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const cursor = query.cursor ? this.cursors.decodeName('stock_audit_movements', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await this.rows(
        tx,
        units,
        query,
        from,
        to,
        cursor ? { at: cursor.name, id: cursor.id } : null,
        query.limit + 1,
      );
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_audit_movements', owner, { name: last.recorded_at.toISOString(), id: last.id }),
      );
      return { items: await this.toItems(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  /** CSV do histórico (`reports.export` nas unidades; até 20 mil linhas; limite por hora; auditado sem o conteúdo). */
  async export(
    auth: RequestAuth,
    client: ClientInfo,
    query: StockAuditMovementQueryParsed,
  ): Promise<{ fileName: string; csv: string }> {
    const { units, from, to } = this.scopeOf(auth, query, 'reports.export');
    await this.management.consumeExport(auth);
    return this.db.run(async (tx) => {
      const rows = await this.rows(tx, units, query, from, to, null, STOCK_AUDIT_EXPORT_MAX_ROWS + 1);
      const truncated = rows.length > STOCK_AUDIT_EXPORT_MAX_ROWS;
      const items = await this.toItems(tx, rows.slice(0, STOCK_AUDIT_EXPORT_MAX_ROWS));
      const tz = new Map(units.map((u) => [u.id, u.timezone]));
      const local = (m: StockAuditMovement) =>
        new Intl.DateTimeFormat('pt-BR', {
          timeZone: tz.get(m.unitId),
          dateStyle: 'short',
          timeStyle: 'short',
        }).format(new Date(m.recordedAt));
      const columns: CsvColumn<StockAuditMovement>[] = [
        { label: 'Data e hora', kind: 'text', value: local },
        { label: 'Unidade', kind: 'text', value: (m) => m.unitName },
        { label: 'Tipo', kind: 'text', value: (m) => STOCK_MOVEMENT_KIND_LABELS[m.kind] },
        { label: 'Vacina', kind: 'text', value: (m) => m.vaccineName },
        { label: 'Produto', kind: 'text', value: (m) => m.tradeName },
        { label: 'Lote', kind: 'text', value: (m) => m.lotNumber },
        { label: 'Validade', kind: 'date', value: (m) => m.expiresOn },
        { label: 'Físico (mov.)', kind: 'number', value: (m) => m.onHandDelta },
        { label: 'Reservado (mov.)', kind: 'number', value: (m) => m.reservedDelta },
        { label: 'Bloqueado (mov.)', kind: 'number', value: (m) => m.blockedDelta },
        { label: 'Físico antes', kind: 'number', value: (m) => m.before.onHand },
        { label: 'Físico depois', kind: 'number', value: (m) => m.after.onHand },
        { label: 'Disponível antes', kind: 'number', value: (m) => m.before.available },
        { label: 'Disponível depois', kind: 'number', value: (m) => m.after.available },
        { label: 'Documento', kind: 'text', value: (m) => m.document?.label ?? null },
        { label: 'Motivo', kind: 'text', value: (m) => m.reason },
        { label: 'Observação', kind: 'text', value: (m) => m.note },
        { label: 'Registrado por', kind: 'text', value: (m) => m.recordedBy?.name ?? 'Rotina do sistema' },
        { label: 'Autorizado por', kind: 'text', value: (m) => m.authorizedBy?.name ?? null },
        { label: 'Estorno de', kind: 'text', value: (m) => m.reversesId },
        { label: 'Estornado por', kind: 'text', value: (m) => m.reversedById },
      ];
      const csv = csvTable(columns, items);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'report.exported',
          entityType: 'report',
          entityId: 'stock-audit-movements',
          entityLabel: 'Histórico das movimentações do estoque',
          changes: {
            format: 'csv',
            unitIds: units.map((u) => u.id),
            from,
            to,
            vaccineId: query.vaccineId ?? null,
            rows: items.length,
            truncated,
          },
        },
        tx,
      );
      return { fileName: `historico-estoque-${from}-a-${to}.csv`, csv };
    });
  }
}
