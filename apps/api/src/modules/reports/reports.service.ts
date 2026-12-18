import {
  conservationOccurrencesReport,
  disposalsReport,
  quarantineReport,
  temperatureLogReport,
} from './definitions/sanitary-reports.js';
import { Injectable } from '@nestjs/common';
import {
  applyReportQueryRules,
  REPORT_CATALOG,
  REPORT_CODES,
  REPORT_EXPORTS_PER_HOUR,
  localDateTimeOf,
  type ReportCatalog,
  type ReportCode,
  ReportCodeSchema,
  reportComparedPeriod,
  type ReportExportFormat,
  type ReportOptions,
  type ReportQueryInput,
  type ReportQueryParsed,
  type ReportTable,
} from '@sl/contracts';
import { AccessDeniedProblem } from '../../core/access/access-denial.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { validationProblem } from '../../core/errors/validation.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { UsageService } from '../../core/usage/usage.service.js';
import { PackageReportsService } from '../packages/package-reports.service.js';
import { unitsWith } from '../purchases/purchase-rules.js';
import { appliedDosesReport, appointmentsReport, cashSessionsReport } from './definitions/activity-reports.js';
import type { ReportRunner } from './definitions/definition.js';
import { packageDemandReport, packagesReport } from './definitions/package-reports.js';
import { registryReport } from './definitions/registry-report.js';
import { stockPositionReport } from './definitions/stock-position-report.js';
import { expiryReport, lossesReport, stockMovementReport } from './definitions/stock-reports.js';
import { scopeUnits } from './report-scope.js';
import { buildReportTable } from './report-table.js';

/** Teto de cada consulta (seção 16.8): o relatório pesado não segura o banco. */
const STATEMENT_TIMEOUT = '15s';
const TRANSACTION_TIMEOUT_MS = 20_000;

interface Resolved {
  readonly code: ReportCode;
  readonly query: ReportQueryParsed & { readonly unitIds: string[] };
  readonly units: readonly AccessibleUnit[];
}

/**
 * M12 Relatórios (ADR-0021): o catálogo, o relatório em tabela e a exportação (CSV ou impressão). Só agregados (RL4).
 * Ver: `reports.read` em todas as unidades; exportar: `reports.export` (sensível, MFA), auditado e limitado por hora.
 */
@Injectable()
export class ReportsService {
  private readonly runners: Readonly<Record<ReportCode, ReportRunner>>;

  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly usage: UsageService,
    packageReports: PackageReportsService,
  ) {
    this.runners = {
      'applied-doses': appliedDosesReport,
      'stock-movement': stockMovementReport,
      expiry: expiryReport,
      losses: lossesReport,
      appointments: appointmentsReport,
      'cash-sessions': cashSessionsReport,
      packages: packagesReport(packageReports),
      'package-demand': packageDemandReport(packageReports),
      registry: registryReport,
      // (ADR-0045 etapa 4) Relatórios sanitários.
      'temperature-log': temperatureLogReport,
      'conservation-occurrences': conservationOccurrencesReport,
      quarantine: quarantineReport,
      disposals: disposalsReport,
      // (ADR-0052 etapa 0) O estoque no fim de um dia.
      'stock-position': stockPositionReport,
    };
  }

  /** `GET /reports/catalog`: cada relatório com as unidades em que a pessoa vê e em que exporta. */
  catalog(auth: RequestAuth): ReportCatalog {
    const read = unitsWith(auth.grants, auth.units, 'reports.read');
    const exportable = new Set(unitsWith(auth.grants, auth.units, 'reports.export'));
    return {
      items: REPORT_CODES.map((code) => ({
        code,
        unitIds: read,
        exportUnitIds: read.filter((id) => exportable.has(id)),
      })),
    };
  }

  /** `GET /reports/options`: as vacinas e os pacotes ativos da rede (só id e nome) para os filtros. */
  async options(): Promise<ReportOptions> {
    return this.db.run(async (tx) => {
      const [vaccines, packages] = await Promise.all([
        tx.vaccine.findMany({
          where: { status: 'active' },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        tx.vaccinePackage.findMany({
          where: { status: 'active' },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
      ]);
      return { vaccines, packages };
    });
  }

  /** `GET /reports/:code`. */
  async table(auth: RequestAuth, code: string, input: ReportQueryInput): Promise<ReportTable> {
    const resolved = this.resolve(auth, code, input, false);
    return this.build(auth, resolved);
  }

  /** `GET /reports/:code/export`, `/print` e `/spreadsheet`: confere o limite, monta o relatório e audita (sem o conteúdo). */
  async export(
    auth: RequestAuth,
    client: ClientInfo,
    code: string,
    input: ReportQueryInput,
    format: ReportExportFormat,
  ): Promise<ReportTable> {
    const resolved = this.resolve(auth, code, input, true);
    await this.consumeExport(auth);
    const table = await this.build(auth, resolved);
    const q = resolved.query;
    await this.audit.record({
      ...actorOf(auth, client),
      action: 'report.exported',
      entityType: 'report',
      entityId: resolved.code,
      entityLabel: REPORT_CATALOG[resolved.code].title,
      changes: {
        format,
        unitIds: q.unitIds,
        from: q.from,
        to: q.to,
        groupBy: q.groupBy,
        compare: q.compare,
        vaccineId: q.vaccineId,
        packageId: q.packageId,
        lossReason: q.lossReason,
        rows: table.rows.length,
        truncated: table.truncated,
      },
    });
    return table;
  }

  /** O código, as regras do relatório e as unidades (cada uma precisa da permissão; sem `unitIds`, todas). */
  private resolve(auth: RequestAuth, rawCode: string, input: ReportQueryInput, exporting: boolean): Resolved {
    const parsedCode = ReportCodeSchema.safeParse(rawCode);
    if (!parsedCode.success) throw new ProblemException('resource.not_found');
    const code = parsedCode.data;
    const rules = applyReportQueryRules(code, input);
    if (!rules.success) throw validationProblem(rules.issues);
    const allowed = new Set(unitsWith(auth.grants, auth.units, 'reports.read'));
    if (exporting) {
      const exportable = new Set(unitsWith(auth.grants, auth.units, 'reports.export'));
      for (const id of allowed) if (!exportable.has(id)) allowed.delete(id);
    }
    const permission = exporting ? 'reports.export' : 'reports.read';
    const requested = rules.data.unitIds ?? [...allowed];
    for (const unitId of requested) {
      if (!allowed.has(unitId)) {
        throw new AccessDeniedProblem(
          'access.unit_not_allowed',
          { details: { rule: 'report_unit', permission, unitId } },
          { errors: [{ path: 'unitIds', message: 'Selecione só unidades em que você consulta os relatórios' }] },
        );
      }
    }
    if (requested.length === 0) throw new AccessDeniedProblem('access.forbidden', { details: { permission } });
    const units = requested.map((id) => auth.units.find((unit) => unit.id === id)!);
    // Uma data futura sairia com a posição de agora e o título de um dia que não chegou.
    const { to } = rules.data;
    if (REPORT_CATALOG[code].period === 'as_of' && to) {
      const now = this.clock.now();
      if (units.some((unit) => to > localDateTimeOf(now, unit.timezone).date))
        throw validationProblem([{ path: ['to'], message: 'Escolha a data de hoje ou uma anterior' }]);
    }
    return { code, query: { ...rules.data, unitIds: requested }, units };
  }

  /** O período atual e, com comparação, o comparado; cada um numa transação somente leitura com teto de tempo. */
  private async build(auth: RequestAuth, { code, query, units }: Resolved): Promise<ReportTable> {
    const runner = this.runners[code];
    const now = this.clock.now();
    const period = query.from && query.to ? { from: query.from, to: query.to } : null;
    const compared = period ? reportComparedPeriod(period.from, period.to, query.compare) : null;
    const run = (p: { from: string; to: string } | null) =>
      this.db.run(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          await tx.$executeRaw`SELECT set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`;
          return runner.run({ tx, auth, units: scopeUnits(units, p, now), query, period: p, now });
        },
        { timeout: TRANSACTION_TIMEOUT_MS },
      );
    const current = await run(period);
    const previous = compared ? await run(compared) : null;
    return buildReportTable({
      code,
      query,
      units,
      generatedAt: now,
      current,
      previous,
      compared,
      ...(runner.percentTotal ? { percentTotal: runner.percentTotal } : {}),
      ...(runner.noTotal ? { noTotal: runner.noTotal } : {}),
    });
  }

  /** Até `REPORT_EXPORTS_PER_HOUR` exportações por pessoa em uma hora (contadores de uso do M02). */
  private async consumeExport(auth: RequestAuth): Promise<void> {
    const check = await this.db.run((tx) =>
      this.usage.consume(tx, { tenantId: auth.session.tenantId, userId: auth.user.id }, 'report_export', [
        { windowHours: 1, max: REPORT_EXPORTS_PER_HOUR },
      ]),
    );
    if (!check.allowed) {
      throw new ProblemException('report.export_limit_reached', { retryAfterSeconds: check.retryAfterSeconds });
    }
  }
}
