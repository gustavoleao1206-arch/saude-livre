import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  REPORT_EXPORTS_PER_HOUR,
  STOCK_ALERT_KIND_LABELS,
  STOCK_ALERT_KINDS,
  STOCK_ALERT_RULE_CATALOG,
  STOCK_DAILY_SUMMARY_ITEM_LABELS,
  STOCK_DAILY_SUMMARY_ITEMS,
  STOCK_ROUTINE_CATALOG,
  STOCK_ROUTINE_RETRY_MINUTES,
  STOCK_ROUTINES,
  STOCK_SCHEDULED_REPORT_CATALOG,
  STOCK_SCHEDULED_REPORT_KINDS,
  stockAlertRuleProblem,
  stockAlertThresholdOf,
  type BrTimezone,
  type StockAlertKind,
  type StockAlertPriority,
  type StockAlertRule,
  type StockAlertRuleList,
  type StockAlertRuleUpdate,
  type StockDailySummary,
  type StockDailySummaryItemKey,
  type StockRoutine,
  type StockRoutineCountKey,
  type StockRoutineCounts,
  type StockRoutineList,
  type StockRoutineRun,
  type StockRoutineRunListQueryParsed,
  type StockRoutineRunPage,
  type StockScheduledReport,
  type StockScheduledReportKind,
  type StockScheduledReportListQueryParsed,
  type StockScheduledReportPage,
} from '@sl/contracts';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { csvTable, type CsvColumn } from '../../core/export/csv.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { UsageService } from '../../core/usage/usage.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { StockIntelligenceService } from './stock-intelligence.service.js';
import {
  REPORT_COLUMNS,
  reportLabelOf,
  routinePeriodOf,
  runRoutineWork,
  totalsOf,
  type ReportCell,
  type ReportRow,
  type RoutinePeriod,
} from './stock-routine-work.js';
import { userNames } from './stock-views.js';

/** A rotina olha as redes a cada 15 minutos (o dia, a semana e o mês viram no fuso da rede). */
export const ROUTINE_TICK_MS = 15 * 60_000;
/** Primeira passada 20 minutos depois de subir (depois da rotina do vencido, que roda aos 15). */
export const ROUTINE_FIRST_RUN_MS = 20 * 60_000;
/** Execução "rodando" há mais que isso é de um processo que caiu: vira falha e pode tentar de novo. */
export const ROUTINE_STALE_MS = 60 * 60_000;

const PRIORITIES: readonly StockAlertPriority[] = ['critical', 'high', 'medium', 'info'];
const iso = (d: Date) => d.toISOString();
const dateOnly = (d: Date) => d.toISOString().slice(0, 10);
const dateColumn = (date: string) => new Date(`${date}T00:00:00.000Z`);

interface RunRow {
  id: string;
  routine: string;
  periodKey: string;
  periodFrom: Date;
  periodTo: Date;
  attempt: number;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  nextAttemptAt: Date | null;
  errorCode: string | null;
  summary: unknown;
  requestedBy: string | null;
}

/** O resumo gravado pela rotina (`{ units: { [unitId]: contagens } }`). */
function summaryOf(value: unknown): { units?: Record<string, StockRoutineCounts> } | null {
  return value !== null && typeof value === 'object' ? value : null;
}

export interface RoutineTickResult {
  tenants: number;
  runs: number;
  failed: number;
}

/** As unidades ativas da rede, a primeira (a mais antiga) primeiro: o fuso dela é o das rotinas. */
async function activeUnits(tx: TenantTransactionClient): Promise<AccessibleUnit[]> {
  const rows = await tx.unit.findMany({
    where: { status: 'active' },
    select: {
      id: true,
      name: true,
      code: true,
      city: true,
      uf: true,
      timezone: true,
      legalEntityId: true,
      legalEntity: { select: { cnpj: true, corporateName: true, tradeName: true } },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((u) => ({
    id: u.id,
    name: u.name,
    code: u.code,
    city: u.city,
    uf: u.uf,
    timezone: u.timezone as BrTimezone,
    legalEntityId: u.legalEntityId,
    legalEntityName: u.legalEntity.tradeName ?? u.legalEntity.corporateName,
    legalEntityCnpj: u.legalEntity.cnpj,
  }));
}

function errorCodeOf(error: unknown): string {
  if (error instanceof ProblemException) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Za-z0-9_.:-]{1,60}$/.test(code)) return `db.${code}`;
  return 'stock.routine_error';
}

/**
 * Inteligência gerencial do estoque (ADR-0045, etapa 5): as regras dos alertas, as rotinas automáticas (com registro
 * de execução, falha e nova tentativa), o resumo gerencial do dia e os relatórios programados. A automação conta,
 * avisa e guarda; quem decide é uma pessoa. Nada movimenta estoque, compra, muda preço ou descarta, e nada sai do
 * servidor (o canal de envio é decisão do proprietário). Nos testes a rotina não agenda (use `runOnce`).
 */
@Injectable()
export class StockManagementService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('StockRoutines');
  private timer: NodeJS.Timeout | undefined;
  private first: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly jobTenants: JobTenantsService,
    private readonly intelligence: StockIntelligenceService,
    private readonly usage: UsageService,
    private readonly cursors: CursorCodec,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test') return;
    const tick = () => void this.runOnce().catch(() => undefined);
    this.first = setTimeout(() => {
      tick();
      this.timer = setInterval(tick, ROUTINE_TICK_MS);
      this.timer.unref();
    }, ROUTINE_FIRST_RUN_MS);
    this.first.unref();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  // ------------------------------------------------------------------ regras dos alertas (seção 40)

  private canSeeCosts(auth: RequestAuth): boolean {
    return unitsWith(auth.grants, auth.units, 'stock.costs.read').length > 0;
  }

  async alertRules(auth: RequestAuth): Promise<StockAlertRuleList> {
    const costs = this.canSeeCosts(auth);
    return this.db.run(async (tx) => {
      const rows = await tx.stockAlertRule.findMany();
      const names = await userNames(
        tx,
        rows.map((r) => r.updatedBy),
      );
      const byKind = new Map(rows.map((r) => [r.kind, r]));
      const items = STOCK_ALERT_KINDS.filter((k) => costs || !STOCK_ALERT_RULE_CATALOG[k].costs).map((kind) =>
        this.ruleOf(kind, byKind.get(kind), names),
      );
      return { items, canManage: networkPermissions(auth.grants).includes('stock.settings.manage') };
    });
  }

  private ruleOf(
    kind: StockAlertKind,
    row:
      | { enabled: boolean; priority: string | null; threshold: number | null; updatedAt: Date; updatedBy: string }
      | undefined,
    names: ReadonlyMap<string, string>,
  ): StockAlertRule {
    const def = STOCK_ALERT_RULE_CATALOG[kind];
    const custom = !def.locked && row?.priority ? (row.priority as StockAlertPriority) : null;
    return {
      kind,
      label: STOCK_ALERT_KIND_LABELS[kind],
      enabled: def.locked || def.notificationRoutine !== null ? true : (row?.enabled ?? true),
      enabledEditable: !def.locked && def.notificationRoutine === null,
      priority: custom ?? def.defaultPriority,
      defaultPriority: def.defaultPriority,
      customPriority: custom !== null,
      threshold: stockAlertThresholdOf(kind, row?.threshold),
      thresholdDef: def.threshold ? { ...def.threshold } : null,
      locked: def.locked,
      notificationRoutine: def.notificationRoutine,
      costs: def.costs,
      updatedAt: row ? iso(row.updatedAt) : null,
      updatedBy: row ? (names.get(row.updatedBy) ?? '') : null,
    };
  }

  async updateAlertRule(
    auth: RequestAuth,
    client: ClientInfo,
    kind: StockAlertKind,
    input: StockAlertRuleUpdate,
  ): Promise<StockAlertRule> {
    const def = STOCK_ALERT_RULE_CATALOG[kind];
    if (def.costs && !this.canSeeCosts(auth)) throw new ProblemException('resource.not_found');
    if (def.locked && (!input.enabled || input.priority !== null || input.threshold !== null)) {
      throw new ProblemException('stock.alert_rule_locked');
    }
    const problem = stockAlertRuleProblem(kind, input);
    if (problem) {
      const path = def.notificationRoutine && !input.enabled ? 'enabled' : 'threshold';
      throw new ProblemException('validation_failed', { errors: [{ path, message: problem }] });
    }
    if (input.priority !== null && !PRIORITIES.includes(input.priority)) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'priority', message: 'Selecione a prioridade' }],
      });
    }
    return this.db.run(async (tx) => {
      const tenantId = auth.session.tenantId;
      // Uma regra por vez (a trava da linha; sem linha, a chave primária recusa a segunda inclusão).
      await tx.$queryRaw`SELECT 1 FROM stock_alert_rules WHERE kind = ${kind} FOR UPDATE`;
      const before = await tx.stockAlertRule.findUnique({ where: { tenantId_kind: { tenantId, kind } } });
      const data = {
        enabled: def.notificationRoutine ? true : input.enabled,
        priority: input.priority,
        threshold: def.threshold ? input.threshold : null,
        updatedAt: this.clock.now(),
        updatedBy: auth.user.id,
      };
      const row = before
        ? await tx.stockAlertRule.update({ where: { tenantId_kind: { tenantId, kind } }, data })
        : await tx.stockAlertRule.create({ data: { tenantId, kind, ...data } });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.alert_rule_changed',
          entityType: 'stock_alert_rule',
          entityId: kind,
          entityLabel: STOCK_ALERT_KIND_LABELS[kind],
          changes: {
            kind,
            // Sem linha ainda: a regra estava no padrão do catálogo (ligada, prioridade e limite padrão).
            before: before
              ? { enabled: before.enabled, priority: before.priority, threshold: before.threshold }
              : { enabled: true, priority: null, threshold: null },
            after: { enabled: row.enabled, priority: row.priority, threshold: row.threshold },
          },
        },
        tx,
      );
      return this.ruleOf(kind, row, new Map([[auth.user.id, auth.user.name]]));
    });
  }

  // ------------------------------------------------------------------ rotinas (seção 41)

  /** Uma passada em todas as redes ativas: roda o que está devido (ou a nova tentativa que chegou a hora). */
  async runOnce(): Promise<RoutineTickResult> {
    const result: RoutineTickResult = { tenants: 0, runs: 0, failed: 0 };
    for (const tenantId of await this.jobTenants.activeTenantIds()) {
      result.tenants += 1;
      try {
        const due = await this.db.runAs({ tenantId, userId: null }, async (tx) => {
          if (!(await this.jobTenants.stillActive(tx, tenantId))) return [];
          const units = await activeUnits(tx);
          if (units.length === 0) return [];
          const now = this.clock.now();
          const todo: { routine: StockRoutine; period: RoutinePeriod; attempt: number }[] = [];
          for (const routine of STOCK_ROUTINES) {
            const period = routinePeriodOf(routine, now, units[0]!.timezone);
            if (!period.due) continue;
            const runs = await this.runsOf(tx, routine, period.key);
            const next = this.nextAttempt(runs, now);
            if (next !== null) todo.push({ routine, period, attempt: next });
          }
          return todo;
        });
        for (const t of due) {
          const run = await this.execute(tenantId, t.routine, t.period, t.attempt, null);
          if (!run) continue;
          result.runs += 1;
          if (run.status === 'failed') result.failed += 1;
        }
      } catch (error) {
        this.logger.warn(`passada das rotinas falhou (${errorCodeOf(error)})`);
      }
    }
    return result;
  }

  private async runsOf(tx: TenantTransactionClient, routine: StockRoutine, periodKey: string): Promise<RunRow[]> {
    return tx.stockRoutineRun.findMany({ where: { routine, periodKey }, orderBy: { attempt: 'asc' } });
  }

  /**
   * A próxima tentativa automática do período (nulo: nada a fazer). Concluída: nada. Rodando: nada (a não ser que o
   * processo tenha caído, aí a execução vira falha). Falhou: a próxima depois do intervalo, até a quarta tentativa.
   */
  private nextAttempt(runs: readonly RunRow[], now: Date): number | null {
    if (runs.some((r) => r.status === 'succeeded')) return null;
    const last = runs.at(-1);
    if (!last) return 1;
    // Rodando há mais de uma hora: o processo caiu; a próxima tentativa fecha essa como falha antes de abrir a nova.
    if (last.status === 'running') {
      return now.getTime() - last.startedAt.getTime() >= ROUTINE_STALE_MS ? last.attempt + 1 : null;
    }
    if (last.nextAttemptAt === null || last.nextAttemptAt > now) return null;
    return last.attempt + 1;
  }

  /** Marca como falha a execução que ficou "rodando" de um processo que caiu (para a rotina tentar de novo). */
  private async closeStale(tx: TenantTransactionClient, runs: readonly RunRow[], now: Date): Promise<void> {
    for (const r of runs) {
      if (r.status !== 'running' || now.getTime() - r.startedAt.getTime() < ROUTINE_STALE_MS) continue;
      await tx.stockRoutineRun.update({
        where: { id: r.id },
        data: {
          status: 'failed',
          finishedAt: now,
          errorCode: 'stock.routine_interrupted',
          nextAttemptAt: r.attempt <= STOCK_ROUTINE_RETRY_MINUTES.length ? now : null,
        },
      });
    }
  }

  /** Roda uma tentativa: abre a execução, faz o trabalho numa transação e fecha como concluída ou falha. */
  private async execute(
    tenantId: string,
    routine: StockRoutine,
    period: RoutinePeriod,
    attempt: number,
    requestedBy: string | null,
  ): Promise<RunRow | null> {
    const scope = { tenantId, userId: requestedBy };
    let run: RunRow;
    try {
      run = await this.db.runAs(scope, async (tx) => {
        await this.closeStale(tx, await this.runsOf(tx, routine, period.key), this.clock.now());
        return tx.stockRoutineRun.create({
          data: {
            tenantId,
            routine,
            periodKey: period.key,
            periodFrom: dateColumn(period.from),
            periodTo: dateColumn(period.to),
            attempt,
            requestedBy,
            startedAt: this.clock.now(),
          },
        });
      });
    } catch (error) {
      // Outra passada abriu a mesma tentativa (ou uma execução já roda): fica com ela.
      if (errorCodeOf(error) === 'db.P2002') return null;
      throw error;
    }
    try {
      // A posição semanal reúne lotes e cadastros pendentes. Uma aprovação durante a leitura não pode
      // fazer uma dose aparecer nos dois conjuntos ou desaparecer de ambos.
      const options = routine === 'weekly_stock_report' ? { isolationLevel: 'RepeatableRead' as const } : undefined;
      return await this.db.runAs(
        scope,
        async (tx) => {
          const units = await activeUnits(tx);
          const now = this.clock.now();
          const out = await runRoutineWork(routine, { tx, units, now, period, intelligence: this.intelligence });
          if (out.report) {
            const columns = REPORT_COLUMNS[out.report.kind];
            await tx.stockScheduledReport.create({
              data: {
                tenantId,
                kind: out.report.kind,
                periodKey: period.key,
                periodFrom: dateColumn(period.from),
                periodTo: dateColumn(period.to),
                runId: run.id,
                generatedAt: now,
                rowCount: out.report.rows.length,
                columns: columns.map((c) => ({ ...c })),
                rows: out.report.rows.map((r) => ({ unitId: r.unitId, cells: r.cells })),
                totals: totalsOf(columns, out.report.rows),
                notes: out.report.notes,
              },
            });
          }
          return tx.stockRoutineRun.update({
            where: { id: run.id },
            data: { status: 'succeeded', finishedAt: now, summary: { units: out.units } },
          });
        },
        options,
      );
    } catch (error) {
      const code = errorCodeOf(error);
      // Só o código e a tentativa (sem dado de pessoa nem da rede).
      this.logger.warn(`rotina ${routine} falhou na tentativa ${String(attempt)} (${code})`);
      const now = this.clock.now();
      const retry = STOCK_ROUTINE_RETRY_MINUTES[attempt - 1];
      return this.db.runAs(scope, (tx) =>
        tx.stockRoutineRun.update({
          where: { id: run.id },
          data: {
            status: 'failed',
            finishedAt: now,
            errorCode: code.slice(0, 80),
            nextAttemptAt: retry === undefined ? null : new Date(now.getTime() + retry * 60_000),
          },
        }),
      );
    }
  }

  private readableUnits(auth: RequestAuth): AccessibleUnit[] {
    return auth.units.filter((u) => hasAt(auth.grants, u.id, 'stock.read'));
  }

  /** A execução como a pessoa vê: as contagens só das unidades em que ela lê o estoque. */
  private runOf(r: RunRow, readable: readonly AccessibleUnit[], reportId: string | null): StockRoutineRun {
    const summary = summaryOf(r.summary);
    let units: StockRoutineRun['units'] = null;
    let totals: StockRoutineCounts | null = null;
    if (summary?.units) {
      units = [];
      totals = {};
      for (const u of readable) {
        const counts = summary.units[u.id];
        if (!counts) continue;
        units.push({ unitId: u.id, unitName: u.name, counts });
        for (const [k, v] of Object.entries(counts)) {
          totals[k as StockRoutineCountKey] = (totals[k as StockRoutineCountKey] ?? 0) + (v ?? 0);
        }
      }
    }
    return {
      id: r.id,
      routine: r.routine as StockRoutine,
      periodKey: r.periodKey,
      periodFrom: dateOnly(r.periodFrom),
      periodTo: dateOnly(r.periodTo),
      attempt: r.attempt,
      status: r.status as StockRoutineRun['status'],
      startedAt: iso(r.startedAt),
      finishedAt: r.finishedAt ? iso(r.finishedAt) : null,
      nextAttemptAt: r.nextAttemptAt ? iso(r.nextAttemptAt) : null,
      errorCode: r.errorCode,
      requestedBy: r.requestedBy,
      totals,
      units,
      reportId,
    };
  }

  private async reportIdsOf(tx: TenantTransactionClient, runIds: readonly string[]): Promise<Map<string, string>> {
    if (runIds.length === 0) return new Map();
    const reports = await tx.stockScheduledReport.findMany({
      where: { runId: { in: [...runIds] } },
      select: { id: true, runId: true },
    });
    return new Map(reports.map((r) => [r.runId, r.id]));
  }

  private async withNames(tx: TenantTransactionClient, runs: StockRoutineRun[]): Promise<StockRoutineRun[]> {
    const names = await userNames(
      tx,
      runs.flatMap((r) => (r.requestedBy ? [r.requestedBy] : [])),
    );
    return runs.map((r) => ({ ...r, requestedBy: r.requestedBy ? (names.get(r.requestedBy) ?? '') : null }));
  }

  async routines(auth: RequestAuth): Promise<StockRoutineList> {
    const readable = this.readableUnits(auth);
    return this.db.run(async (tx) => {
      const units = await activeUnits(tx);
      const timezone = units[0]?.timezone ?? readable[0]?.timezone ?? 'America/Sao_Paulo';
      const now = this.clock.now();
      const items: StockRoutineList['items'] = [];
      for (const routine of STOCK_ROUTINES) {
        const def = STOCK_ROUTINE_CATALOG[routine];
        const period = routinePeriodOf(routine, now, timezone);
        const last = await tx.stockRoutineRun.findFirst({
          where: { routine },
          orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        });
        const lastSuccess = await tx.stockRoutineRun.findFirst({
          where: { routine, status: 'succeeded' },
          orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
          select: { finishedAt: true },
        });
        const current = await this.runsOf(tx, routine, period.key);
        const reports = await this.reportIdsOf(tx, last ? [last.id] : []);
        const [lastRun] = last
          ? await this.withNames(tx, [this.runOf(last, readable, reports.get(last.id) ?? null)])
          : [];
        items.push({
          routine,
          label: def.label,
          cadence: def.cadence,
          description: def.description,
          currentPeriodKey: period.key,
          due: period.due,
          lastRun: lastRun ?? null,
          lastSuccessAt: lastSuccess?.finishedAt ? iso(lastSuccess.finishedAt) : null,
          canReprocess:
            period.due && units.length > 0 && !current.some((r) => r.status === 'succeeded' || r.status === 'running'),
        });
      }
      return { items, timezone, canManage: networkPermissions(auth.grants).includes('stock.settings.manage') };
    });
  }

  async routineRuns(auth: RequestAuth, query: StockRoutineRunListQueryParsed): Promise<StockRoutineRunPage> {
    const readable = this.readableUnits(auth);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_routine_runs', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.stockRoutineRun.findMany({
        where: {
          ...(query.routine ? { routine: query.routine } : {}),
          ...(after
            ? {
                OR: [
                  { startedAt: { lt: new Date(after.name) } },
                  { startedAt: new Date(after.name), id: { lt: after.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_routine_runs', owner, { name: iso(last.startedAt), id: last.id }),
      );
      const reports = await this.reportIdsOf(
        tx,
        page.items.map((r) => r.id),
      );
      return {
        items: await this.withNames(
          tx,
          page.items.map((r) => this.runOf(r, readable, reports.get(r.id) ?? null)),
        ),
        nextCursor: page.nextCursor,
      };
    });
  }

  /** "Reprocessar" o período atual (gestor da rede; auditado). Responde a execução já terminada (concluída ou falha). */
  async reprocess(auth: RequestAuth, client: ClientInfo, routine: StockRoutine): Promise<StockRoutineRun> {
    const tenantId = auth.session.tenantId;
    const claim = await this.db.run(async (tx) => {
      const units = await activeUnits(tx);
      if (units.length === 0) throw new ProblemException('stock.routine_not_due');
      const now = this.clock.now();
      const period = routinePeriodOf(routine, now, units[0]!.timezone);
      if (!period.due) throw new ProblemException('stock.routine_not_due');
      const runs = await this.runsOf(tx, routine, period.key);
      if (runs.some((r) => r.status === 'succeeded')) throw new ProblemException('stock.routine_done');
      const running = runs.filter((r) => r.status === 'running');
      if (running.some((r) => now.getTime() - r.startedAt.getTime() < ROUTINE_STALE_MS)) {
        throw new ProblemException('stock.routine_running');
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.routine_reprocessed',
          entityType: 'stock_routine_run',
          entityId: routine,
          entityLabel: STOCK_ROUTINE_CATALOG[routine].label,
          changes: { routine, periodKey: period.key, attempt: (runs.at(-1)?.attempt ?? 0) + 1 },
        },
        tx,
      );
      return { period, attempt: (runs.at(-1)?.attempt ?? 0) + 1 };
    });
    const run = await this.execute(tenantId, routine, claim.period, claim.attempt, auth.user.id);
    if (!run) throw new ProblemException('stock.routine_running');
    return this.db.run(async (tx) => {
      const reports = await this.reportIdsOf(tx, [run.id]);
      const [out] = await this.withNames(tx, [this.runOf(run, this.readableUnits(auth), reports.get(run.id) ?? null)]);
      return out!;
    });
  }

  // ------------------------------------------------------------------ resumo gerencial do dia (seção 41)

  async dailySummary(auth: RequestAuth, unitId: string | undefined): Promise<StockDailySummary> {
    const readable = this.readableUnits(auth).filter((u) => !unitId || u.id === unitId);
    if (unitId && readable.length === 0) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você pode consultar o estoque' }],
      });
    }
    const source: Record<StockDailySummaryItemKey, { routine: StockRoutine; keys: StockRoutineCountKey[] }> = {
      criticalStock: { routine: 'daily_critical_stock', keys: ['belowMinimum', 'outOfStock'] },
      expiring30Doses: { routine: 'daily_expiry', keys: ['expiring30Doses'] },
      purchaseRecommended: { routine: 'daily_purchase_suggestions', keys: ['purchaseRecommended'] },
      pendingTransfers: { routine: 'daily_transfer_suggestions', keys: ['pendingTransfers'] },
      rupture7d: { routine: 'daily_rupture', keys: ['rupture7d'] },
      integrityIssues: {
        routine: 'daily_integrity',
        keys: [
          'ledgerDivergences',
          'reservationDivergences',
          'blockedMismatches',
          'expiredFreeLots',
          'pendingLedgerDivergences',
        ],
      },
      // (0.57.0) As doses do saldo inicial com cadastro pendente (contadas pela conferência do dia).
      registrationPending: { routine: 'daily_integrity', keys: ['pendingRegistrationDoses'] },
    };
    return this.db.run(async (tx) => {
      const units = await activeUnits(tx);
      const tenant = await tx.tenant.findFirst({ select: { name: true } });
      const routines = [...new Set(Object.values(source).map((s) => s.routine))];
      if (units.length === 0) {
        return { date: null, generatedAt: null, text: null, items: [], missing: routines };
      }
      const now = this.clock.now();
      const date = routinePeriodOf('daily_expiry', now, units[0]!.timezone).key;
      const runs = await tx.stockRoutineRun.findMany({
        where: { routine: { in: routines }, periodKey: date, status: 'succeeded' },
      });
      const byRoutine = new Map(runs.map((r) => [r.routine, r]));
      const missing = routines.filter((r) => !byRoutine.has(r));
      const items: StockDailySummary['items'] = [];
      for (const key of STOCK_DAILY_SUMMARY_ITEMS) {
        const s = source[key];
        const run = byRoutine.get(s.routine);
        if (!run) continue;
        const perUnit = summaryOf(run.summary)?.units ?? {};
        let value = 0;
        for (const u of readable) for (const k of s.keys) value += perUnit[u.id]?.[k] ?? 0;
        items.push({ key, label: STOCK_DAILY_SUMMARY_ITEM_LABELS[key], value, routine: s.routine });
      }
      if (items.length === 0) return { date: null, generatedAt: null, text: null, items, missing };
      const generatedAt = runs.reduce(
        (m, r) => (r.finishedAt && r.finishedAt > m ? r.finishedAt : m),
        runs[0]!.startedAt,
      );
      const v = (k: StockDailySummaryItemKey) => items.find((i) => i.key === k)?.value;
      const n = (count: number, one: string, many: string) => `${String(count)} ${count === 1 ? one : many}`;
      const parts: string[] = [];
      const critical = v('criticalStock');
      if (critical !== undefined) parts.push(n(critical, 'vacina com estoque crítico', 'vacinas com estoque crítico'));
      const expiring = v('expiring30Doses');
      if (expiring !== undefined) parts.push(n(expiring, 'dose vencendo em 30 dias', 'doses vencendo em 30 dias'));
      const purchases = v('purchaseRecommended');
      if (purchases !== undefined) parts.push(n(purchases, 'compra recomendada', 'compras recomendadas'));
      const transfers = v('pendingTransfers');
      if (transfers !== undefined) parts.push(n(transfers, 'transferência pendente', 'transferências pendentes'));
      const rupture = v('rupture7d');
      if (rupture !== undefined)
        parts.push(n(rupture, 'vacina pode faltar em 7 dias', 'vacinas podem faltar em 7 dias'));
      const pendingRegistration = v('registrationPending');
      if (pendingRegistration !== undefined && pendingRegistration > 0)
        parts.push(n(pendingRegistration, 'dose com cadastro pendente', 'doses com cadastro pendente'));
      const integrity = v('integrityIssues');
      if (integrity !== undefined) {
        parts.push(
          integrity === 0
            ? 'conferência de integridade sem problemas'
            : n(integrity, 'problema na conferência de integridade', 'problemas na conferência de integridade'),
        );
      }
      const scopeName = unitId ? readable[0]!.name : (tenant?.name ?? 'da rede');
      return {
        date,
        generatedAt: iso(generatedAt),
        text: `Estoque ${scopeName}: ${parts.join(', ')}.`,
        items,
        missing,
      };
    });
  }

  // ------------------------------------------------------------------ relatórios programados (seções 41 e 43)

  /** Os tipos que a pessoa vê (rentabilidade e fornecedores só com a leitura de custos). */
  private reportKindsOf(auth: RequestAuth): StockScheduledReportKind[] {
    const costs = this.readableUnits(auth).some((unit) => hasAt(auth.grants, unit.id, 'stock.costs.read'));
    return STOCK_SCHEDULED_REPORT_KINDS.filter((k) => costs || !STOCK_SCHEDULED_REPORT_CATALOG[k].costsRequired);
  }

  async scheduledReports(
    auth: RequestAuth,
    query: StockScheduledReportListQueryParsed,
  ): Promise<StockScheduledReportPage> {
    const kinds = this.reportKindsOf(auth).filter((k) => !query.kind || k === query.kind);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_scheduled_reports', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.stockScheduledReport.findMany({
        where: {
          kind: { in: kinds },
          ...(after
            ? {
                OR: [
                  { generatedAt: { lt: new Date(after.name) } },
                  { generatedAt: new Date(after.name), id: { lt: after.id } },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          kind: true,
          periodKey: true,
          periodFrom: true,
          periodTo: true,
          generatedAt: true,
        },
        orderBy: [{ generatedAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_scheduled_reports', owner, { name: iso(last.generatedAt), id: last.id }),
      );
      // O contador segue o mesmo recorte da leitura, inclusive quando o relatório contém várias unidades.
      // Uma consulta para a página inteira, sem transportar os dados financeiros de cada relatório.
      const readable = this.readableUnits(auth).map((u) => u.id);
      const costUnits = readable.filter((id) => hasAt(auth.grants, id, 'stock.costs.read'));
      const financial = kinds.filter((kind) => STOCK_SCHEDULED_REPORT_CATALOG[kind].costsRequired);
      const counts = page.items.length
        ? await tx.$queryRaw<{ id: string; visible: number }[]>`
        SELECT r.id, count(*)::int AS visible
          FROM stock_scheduled_reports r
          CROSS JOIN LATERAL jsonb_array_elements(r.rows) entry
         WHERE r.id = ANY(${page.items.map((r) => r.id)}::uuid[])
           AND (entry->>'unitId') = ANY(${readable}::text[])
           AND (r.kind <> ALL(${financial}::text[]) OR (entry->>'unitId') = ANY(${costUnits}::text[]))
         GROUP BY r.id`
        : [];
      const countById = new Map(counts.map((r) => [r.id, r.visible]));
      return {
        items: page.items.map((r) => ({
          id: r.id,
          kind: r.kind as StockScheduledReportKind,
          label: reportLabelOf(r.kind as StockScheduledReportKind),
          periodKey: r.periodKey,
          periodFrom: dateOnly(r.periodFrom),
          periodTo: dateOnly(r.periodTo),
          generatedAt: iso(r.generatedAt),
          rowCount: countById.get(r.id) ?? 0,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  /** O relatório como a pessoa vê: as linhas das unidades dela; sem custos, sem as colunas de custo. */
  async scheduledReport(auth: RequestAuth, id: string): Promise<StockScheduledReport> {
    return this.db.run((tx) => this.reportFor(tx, auth, id));
  }

  private async reportFor(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    mode: 'view' | 'export' = 'view',
  ): Promise<StockScheduledReport> {
    const row = await tx.stockScheduledReport.findUnique({
      where: { tenantId_id: { tenantId: auth.session.tenantId, id } },
    });
    const kind = row?.kind as StockScheduledReportKind | undefined;
    if (!row || !kind || !this.reportKindsOf(auth).includes(kind)) throw new ProblemException('resource.not_found');
    // Forme o recorte antes de calcular colunas e totais. A autorização de uma unidade
    // não se estende ao CSV das demais unidades em que o usuário só pode consultar.
    const readable = new Set(
      this.readableUnits(auth)
        .filter((u) => mode === 'view' || hasAt(auth.grants, u.id, 'reports.export'))
        .map((u) => u.id),
    );
    const costUnits = new Set(unitsWith(auth.grants, auth.units, 'stock.costs.read'));
    const all = (row.rows as unknown as ReportRow[]) ?? [];
    // Relatório só de custo: as linhas das unidades em que a pessoa vê custos; os outros, as unidades em que lê.
    const costsRequired = STOCK_SCHEDULED_REPORT_CATALOG[kind].costsRequired;
    if (mode === 'export' && ![...readable].some((unitId) => !costsRequired || costUnits.has(unitId))) {
      throw new ProblemException('access.forbidden');
    }
    const visible = all.filter((r) => readable.has(r.unitId) && (!costsRequired || costUnits.has(r.unitId)));
    const showCosts =
      visible.length > 0
        ? visible.every((r) => costUnits.has(r.unitId))
        : [...readable].some((unitId) => costUnits.has(unitId));
    // Relatórios históricos conservam o conjunto de colunas gravado na geração. A autorização de
    // cada coluna vem sempre do catálogo atual, inclusive para exportações de posições antigas.
    const saved =
      kind === 'weekly_stock' ? new Set((row.columns as unknown as { key: string }[]).map((c) => c.key)) : null;
    const columns = REPORT_COLUMNS[kind].filter((c) => (showCosts || !c.cost) && (!saved || saved.has(c.key)));
    const keys = new Set(columns.map((c) => c.key));
    const strip = (cells: Record<string, ReportCell>) =>
      Object.fromEntries(Object.entries(cells).filter(([k]) => keys.has(k)));
    const tenant = await tx.tenant.findFirst({ select: { name: true } });
    return {
      id: row.id,
      kind,
      label: reportLabelOf(kind),
      periodKey: row.periodKey,
      periodFrom: dateOnly(row.periodFrom),
      periodTo: dateOnly(row.periodTo),
      generatedAt: iso(row.generatedAt),
      rowCount: visible.length,
      company: tenant?.name ?? '',
      columns: columns.map(({ key, label, type, cost }) => ({ key, label, type, cost })),
      rows: visible.map((r) => strip(r.cells)),
      totals: strip(totalsOf(columns, visible)),
      costsHidden: !showCosts && REPORT_COLUMNS[kind].some((c) => c.cost),
      unitsHidden: visible.length < all.length,
      notes: (row.notes as unknown as string[]) ?? [],
    };
  }

  /** CSV do relatório (`reports.export`; limite por hora das exportações; auditado sem o conteúdo). */
  async exportScheduledReport(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
  ): Promise<{ fileName: string; csv: string }> {
    // O relatório existe e a pessoa o vê antes de contar a exportação (id errado não gasta o limite).
    await this.db.run((tx) => this.reportFor(tx, auth, id, 'export'));
    await this.consumeExport(auth);
    return this.db.run(async (tx) => {
      const report = await this.reportFor(tx, auth, id, 'export');
      const columns: CsvColumn<Record<string, ReportCell>>[] = report.columns.map((c) => ({
        label: c.label,
        kind: c.type === 'money' || c.type === 'percent' ? 'money' : c.type === 'integer' ? 'number' : c.type,
        value: (row) => {
          const v = row[c.key] ?? null;
          return c.type === 'percent' && v !== null ? String(v) : v;
        },
      }));
      const totalRow = report.totals ? { ...report.totals, [report.columns[0]!.key]: 'Total' } : null;
      const csv = csvTable(columns, totalRow ? [...report.rows, totalRow] : report.rows);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'report.exported',
          entityType: 'report',
          entityId: `stock-scheduled:${report.kind}`,
          entityLabel: `${report.label} (${report.periodKey})`,
          changes: {
            format: 'csv',
            from: report.periodFrom,
            to: report.periodTo,
            rows: report.rows.length,
            truncated: false,
          },
        },
        tx,
      );
      return { fileName: `${report.kind}-${report.periodKey}.csv`, csv };
    });
  }

  async consumeExport(auth: RequestAuth): Promise<void> {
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
