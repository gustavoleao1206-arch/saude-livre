import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  FISCAL_EXPORTS_PER_HOUR,
  type FiscalWithholdingExportQuery,
  type FiscalWithholdingQuery,
  type FiscalWithholdingReport,
  type FiscalWithholdingRow,
  formatCnpj,
  moneyToCents,
  REINF_EVENTS,
  WITHHOLDING_ROWS_LIMIT,
  type WITHHOLDING_SIDES,
  WITHHOLDING_SIDE_LABELS,
  WITHHOLDING_TAX_LABELS,
  WITHHOLDING_TAXES,
  withholdingExportFileName,
  withholdingsCents,
  type WithholdingTax,
} from '@sl/contracts';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import { type CsvKind, csvTable } from '../../../core/export/csv.js';
import { buildXlsx, XLSX_MIME } from '../../../core/export/xlsx-writer.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { UsageService } from '../../../core/usage/usage.service.js';
import { monthStart, nextMonth } from '../../accounting/accounting-scope.js';
import { previousBusinessDay } from '../../finance/business-days.js';
import { withholdingItems } from '../../finance/withholdings.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { dateOf } from '../../stock/stock-views.js';

type Side = (typeof WITHHOLDING_SIDES)[number];
type Num = { toFixed(d: number): string };
interface Row {
  readonly id: string;
  readonly title_id: string;
  readonly direction: string;
  readonly settled_on: Date;
  readonly issued_on: Date;
  readonly unit_id: string;
  readonly unit_name: string;
  readonly legal_entity_id: string;
  readonly cnpj: string;
  readonly entity_name: string;
  readonly party_name: string;
  readonly party_cnpj: string | null;
  readonly document_number: string | null;
  readonly description: string;
  readonly principal: Num;
  readonly withheld: Num;
  readonly withholdings: unknown;
}

/** Os grupos do vencimento: os federais juntos, o INSS e o ISS, que é do município. */
const DUE_GROUPS: readonly (readonly WithholdingTax[])[] = [['irrf', 'csll', 'pis', 'cofins'], ['inss'], ['iss']];
/**
 * O último dia útil até o dia 20 do mês seguinte ao do pagamento: vale para os federais (Lei 10.833/2003, art. 35; Lei
 * 11.196/2005, art. 70) e para o INSS (Lei 8.212/1991, art. 31).
 */
const federalDueOn = (month: string): string =>
  dateOf(previousBusinessDay(new Date(`${nextMonth(month)}-20T00:00:00Z`)));

/** ADR-0057 §6 — as retenções na fonte do mês, pela data do pagamento, e a base da EFD-Reinf. */
@Injectable()
export class FiscalWithholdingsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly usage: UsageService,
  ) {}

  async report(auth: RequestAuth, query: FiscalWithholdingQuery): Promise<FiscalWithholdingReport> {
    const units = this.units(auth, query.unitId);
    const rows = await this.db.run((tx) => this.rows(tx, units, query.month));
    const side = (of: Side) => {
      const list = rows[of];
      const totals = WITHHOLDING_TAXES.flatMap((tax) => {
        const cents = list.reduce((sum, r) => sum + withholdingsCents(r.items.filter((i) => i.tax === tax)), 0n);
        return cents > 0n ? [{ tax, amount: centsToMoney(cents) }] : [];
      });
      const sum = (pick: (r: FiscalWithholdingRow) => string) =>
        centsToMoney(list.reduce((total, r) => total + moneyToCents(pick(r)), 0n));
      return {
        total: sum((r) => r.withheld),
        totals,
        unspecified: sum((r) => r.unspecified),
        rows: list.slice(0, WITHHOLDING_ROWS_LIMIT),
        count: list.length,
      };
    };
    const made = side('made');
    return {
      month: query.month,
      suffered: side('suffered'),
      made: {
        ...made,
        due: DUE_GROUPS.flatMap((group) => {
          const items = made.totals.filter((t) => group.includes(t.tax));
          return items.length === 0
            ? []
            : [
                {
                  taxes: items.map((t) => t.tax),
                  amount: centsToMoney(withholdingsCents(items)),
                  dueOn: group.includes('iss') ? null : federalDueOn(query.month),
                },
              ];
        }),
      },
    };
  }

  /** CSV ou Excel para o contador: quem pagou, quem recebeu, a nota, as datas, o bruto e cada tributo. */
  async export(
    auth: RequestAuth,
    client: ClientInfo,
    query: FiscalWithholdingExportQuery,
  ): Promise<{ fileName: string; contentType: string; data: Buffer }> {
    const units = this.units(auth, query.unitId);
    const check = await this.db.run((tx) =>
      this.usage.consume(tx, { tenantId: auth.session.tenantId, userId: auth.user.id }, 'fiscal_export', [
        { windowHours: 1, max: FISCAL_EXPORTS_PER_HOUR },
      ]),
    );
    if (!check.allowed) {
      throw new ProblemException('fiscal.export_limit_reached', { retryAfterSeconds: check.retryAfterSeconds });
    }
    const rows = (await this.db.run((tx) => this.rows(tx, units, query.month)))[query.side];
    const columns = exportColumns(query.side);
    const data =
      query.format === 'csv'
        ? Buffer.from(
            csvTable(
              columns.map((c) => ({
                label: c.label,
                kind: c.kind === 'date' ? ('text' as const) : c.kind,
                // Data no formato brasileiro, como no diário contábil.
                value: (r: FiscalWithholdingRow) =>
                  c.kind === 'date' ? c.value(r)!.split('-').reverse().join('/') : c.value(r),
              })),
              rows,
            ),
            'utf8',
          )
        : buildXlsx(
            [
              {
                name: WITHHOLDING_SIDE_LABELS[query.side],
                columns: columns.map((c) => ({
                  header: c.label,
                  width: c.width,
                  type: c.kind === 'number' ? ('text' as const) : c.kind,
                })),
                rows: rows.map((r) => columns.map((c) => c.value(r))),
              },
            ],
            { modifiedAt: this.clock.now(), timeZone: units[0]?.timezone ?? 'America/Maceio' },
          );
    const unit = query.unitId ? units[0]! : null;
    const entity = unit ?? units[0]!;
    await this.audit.record({
      ...actorOf(auth, client),
      action: 'fiscal.withholdings_exported',
      entityType: unit ? 'unit' : 'legal_entity',
      entityId: unit ? unit.id : entity.legalEntityId,
      entityLabel: query.month,
      changes: {
        month: query.month,
        side: query.side,
        format: query.format,
        rows: rows.length,
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      },
    });
    return {
      fileName: withholdingExportFileName(query.side, query.month, query.format),
      contentType: query.format === 'csv' ? 'text/csv; charset=utf-8' : XLSX_MIME,
      data,
    };
  }

  private units(auth: RequestAuth, unitId: string | undefined): AccessibleUnit[] {
    const units = auth.units.filter((u) => (!unitId || u.id === unitId) && hasAt(auth.grants, u.id, 'fiscal.read'));
    if (unitId && units.length === 0) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você pode ver notas' }],
      });
    }
    return units;
  }

  private async rows(
    tx: TenantTransactionClient,
    units: readonly AccessibleUnit[],
    month: string,
  ): Promise<Record<Side, FiscalWithholdingRow[]>> {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT s.id, s.title_id, t.direction, b.settled_on, t.issued_on, t.unit_id, u.name AS unit_name, t.legal_entity_id, e.cnpj,
             coalesce(e.trade_name, e.corporate_name) AS entity_name, t.counterparty_name AS party_name,
             coalesce(c.cnpj, p.cnpj, n.issuer_cnpj, substring(d.counterparty_document FROM '^[0-9A-Z]{12}[0-9]{2}$')) AS party_cnpj, t.document_number, t.description,
             s.principal, s.withheld, s.withholdings
        FROM finance_settlements s
        JOIN finance_settlement_batches b ON b.tenant_id = s.tenant_id AND b.id = s.batch_id
        JOIN finance_titles t ON t.tenant_id = s.tenant_id AND t.id = s.title_id
        JOIN units u ON u.tenant_id = t.tenant_id AND u.id = t.unit_id
        JOIN legal_entities e ON e.tenant_id = t.tenant_id AND e.id = t.legal_entity_id
        LEFT JOIN client_companies c ON c.tenant_id = t.tenant_id AND c.id = t.company_id
        LEFT JOIN suppliers p ON p.tenant_id = t.tenant_id AND p.id = t.supplier_id
        LEFT JOIN fiscal_distribution_documents d ON d.tenant_id = t.tenant_id AND d.id = t.distribution_document_id
        LEFT JOIN nfe_documents n ON n.tenant_id = t.tenant_id AND n.id = t.nfe_document_id
       WHERE s.withheld > 0 AND s.reversed_at IS NULL AND t.unit_id = ANY(${units.map((x) => x.id)}::uuid[])
         AND b.settled_on >= ${monthStart(month)}::date AND b.settled_on < ${monthStart(nextMonth(month))}::date
       ORDER BY b.settled_on, t.counterparty_name, s.id`;
    const out: Record<Side, FiscalWithholdingRow[]> = { suffered: [], made: [] };
    for (const r of rows) {
      const items = withholdingItems(r.withholdings);
      const withheld = r.withheld.toFixed(2);
      out[r.direction === 'receivable' ? 'suffered' : 'made'].push({
        settlementId: r.id,
        titleId: r.title_id,
        settledOn: dateOf(r.settled_on),
        issuedOn: dateOf(r.issued_on),
        unit: { id: r.unit_id, name: r.unit_name },
        legalEntity: { id: r.legal_entity_id, cnpj: r.cnpj, name: r.entity_name },
        party: { name: r.party_name, cnpj: r.party_cnpj },
        documentNumber: r.document_number,
        description: r.description,
        gross: r.principal.toFixed(2),
        withheld,
        items,
        unspecified: centsToMoney(moneyToCents(withheld) - withholdingsCents(items)),
      });
    }
    return out;
  }
}

interface ExportColumn {
  readonly label: string;
  readonly kind: Exclude<CsvKind, 'number'> | 'number';
  readonly width: number;
  readonly value: (r: FiscalWithholdingRow) => string | null;
}
const exportColumns = (side: Side): ExportColumn[] => {
  const ours = (r: FiscalWithholdingRow) => formatCnpj(r.legalEntity.cnpj);
  const theirs = (r: FiscalWithholdingRow) => r.party.cnpj && formatCnpj(r.party.cnpj);
  const payer = side === 'made' ? ours : theirs;
  const receiver = side === 'made' ? theirs : ours;
  return [
    { label: 'CNPJ de quem pagou', kind: 'text', width: 20, value: payer },
    { label: 'CNPJ de quem recebeu', kind: 'text', width: 20, value: receiver },
    { label: side === 'made' ? 'Fornecedor' : 'Cliente', kind: 'text', width: 40, value: (r) => r.party.name },
    { label: 'Nota', kind: 'text', width: 16, value: (r) => r.documentNumber },
    { label: 'Emissão', kind: 'date', width: 12, value: (r) => r.issuedOn },
    { label: 'Pagamento', kind: 'date', width: 12, value: (r) => r.settledOn },
    { label: 'Valor bruto', kind: 'money', width: 14, value: (r) => r.gross },
    ...WITHHOLDING_TAXES.map((tax): ExportColumn => ({
      label:
        side === 'made' && REINF_EVENTS[tax]
          ? `${WITHHOLDING_TAX_LABELS[tax]} (${REINF_EVENTS[tax]})`
          : WITHHOLDING_TAX_LABELS[tax],
      kind: 'money',
      width: 16,
      value: (r) => r.items.find((i) => i.tax === tax)?.amount ?? '0.00',
    })),
    { label: 'Sem separação', kind: 'money', width: 14, value: (r) => r.unspecified },
    { label: 'Total retido', kind: 'money', width: 14, value: (r) => r.withheld },
    { label: 'Descrição', kind: 'text', width: 48, value: (r) => r.description },
    { label: 'Unidade', kind: 'text', width: 24, value: (r) => r.unit.name },
  ];
};
