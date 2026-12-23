import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_ROUTINE_CATALOG,
  NOTIFICATION_ROUTINES,
  type Notification,
  type NotificationList,
  type NotificationRoutine,
  type NotificationSettingList,
  type NotificationSettingsUpdateSchema,
  PURCHASE_SUGGESTION_DEFAULT_COVERAGE_DAYS,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { CompanyRecordsService } from '../companies/company-records.service.js';
import { FinanceReportsService } from '../finance/finance-reports.service.js';
import { OfficialRecordsWorkspaceService } from '../official-records/official-records-workspace.service.js';
import { PurchaseSuggestionsService } from '../purchase-suggestions/purchase-suggestions.service.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { SalesReportsService } from '../sales/sales-reports.service.js';
import { StockAlertsService } from '../stock/stock-alerts.service.js';
import { daysBetween, todayIn } from '../stock/stock-views.js';

type SettingsInput = z.output<typeof NotificationSettingsUpdateSchema>;
interface Effective {
  enabled: boolean;
  days: number | null;
}

const RANK = { critical: 0, warning: 1, info: 2 } as const;

/** A semana ISO do dia (`2026w48`) e a segunda-feira dela: a chave e a data do aviso semanal da sugestão de compra. */
export function isoWeekOf(day: string): { id: string; monday: string } {
  const DAY = 86_400_000;
  const mondayOf = (time: number) => time - ((new Date(time).getUTCDay() + 6) % 7) * DAY;
  const monday = mondayOf(Date.parse(`${day}T00:00:00Z`));
  // A semana é do ano da quinta-feira dela; a primeira é a que tem o dia 4 de janeiro.
  const year = new Date(monday + 3 * DAY).getUTCFullYear();
  const week = 1 + Math.round((monday - mondayOf(Date.UTC(year, 0, 4))) / (7 * DAY));
  return { id: `${year}w${String(week).padStart(2, '0')}`, monday: new Date(monday).toISOString().slice(0, 10) };
}

/**
 * Central de avisos (ADR-0025): junta, na hora, os alertas que os módulos já calculam para quem lê, na unidade pedida.
 * Cada módulo entra só com a leitura dele na unidade, e o próprio módulo filtra pelas permissões. As rotinas prontas
 * da rede ligam, desligam e dão o prazo. A única gravação da leitura é o "visto" de cada pessoa.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly stock: StockAlertsService,
    private readonly finance: FinanceReportsService,
    private readonly sales: SalesReportsService,
    private readonly companies: CompanyRecordsService,
    private readonly suggestions: PurchaseSuggestionsService,
    private readonly officialRecords: OfficialRecordsWorkspaceService,
  ) {}

  async list(auth: RequestAuth, unitId: string): Promise<NotificationList> {
    const unit = auth.units.find((u) => u.id === unitId);
    if (!unit) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade do seu vínculo' }],
      });
    }
    const can = (code: string) => hasAt(auth.grants, unitId, code);
    const unitName = (id: string | null) => (id ? (auth.units.find((u) => u.id === id)?.name ?? null) : null);
    const items: Notification[] = [];
    const settings = await this.effective();
    const today = todayIn(unit.timezone, this.clock.now());

    if (can('stock.read')) {
      for (const a of (await this.quiet(() => this.stock.list(auth, unitId)))?.items ?? []) {
        items.push({
          source: 'stock',
          kind: a.kind,
          entityType: a.entityType,
          key: `stock:${a.kind}:${a.entityId}`,
          severity: a.severity,
          unitId: a.unitId,
          unitName: a.unitName,
          message: a.message,
          refId: a.entityId,
          at: a.dueOn ?? today,
          seen: false,
        });
      }
    }
    if (can('finance.read')) {
      for (const a of (await this.quiet(() => this.finance.alerts(auth, { unitId })))?.items ?? []) {
        items.push({
          source: 'finance',
          kind: a.kind,
          entityType: null,
          key: `finance:${a.kind}:${a.refId ?? a.unitId ?? 'rede'}`,
          severity: a.kind === 'ledger_divergence' ? 'critical' : 'warning',
          unitId: a.unitId,
          unitName: unitName(a.unitId),
          message: a.message,
          refId: a.refId,
          at: a.createdAt,
          seen: false,
        });
      }
      const dueSoon = settings.get('title_due_soon');
      if (dueSoon?.enabled && dueSoon.days) {
        const days = dueSoon.days;
        for (const a of (await this.quiet(() => this.finance.dueSoon(auth, unitId, days))) ?? []) {
          items.push({
            source: 'finance',
            kind: 'title_due_soon',
            entityType: null,
            key: `finance:title_due_soon:${a.refId}`,
            severity: 'info',
            unitId: a.unitId,
            unitName: unitName(a.unitId),
            message: a.message,
            refId: a.refId,
            at: a.dueOn,
            seen: false,
          });
        }
      }
    }
    if (can('sales.read')) {
      for (const a of (await this.quiet(() => this.sales.alerts(auth, unitId)))?.items ?? []) {
        items.push({
          source: 'sales',
          kind: a.kind,
          entityType: null,
          key: `sales:${a.kind}:${a.refId}`,
          severity: 'warning',
          unitId: a.unitId,
          unitName: unitName(a.unitId),
          message: a.message,
          refId: a.refId,
          at: a.createdAt,
          seen: false,
        });
      }
    }

    if (can('companies.read')) {
      for (const a of (await this.quiet(() => this.companies.alerts(auth, unitId))) ?? []) {
        items.push({
          source: 'companies',
          kind: a.kind,
          entityType: null,
          key: `companies:${a.kind}:${a.contractId}`,
          severity: a.severity,
          unitId: a.unitId,
          unitName: unitName(a.unitId),
          message: a.message,
          refId: a.contractId,
          at: a.at,
          seen: false,
        });
      }
    }

    // A sugestão de compra da semana, para quem faz pedidos na unidade. A chave leva a semana: o aviso já visto volta na semana
    // seguinte se ainda houver compra sugerida. Só a contagem, porque o cálculo é pesado e a tela mostra o resto.
    if (settings.get('purchase_suggestion_weekly')?.enabled && can('purchases.write')) {
      const suggestion = await this.quiet(() =>
        this.suggestions.list(auth, { unitId, coverageDays: PURCHASE_SUGGESTION_DEFAULT_COVERAGE_DAYS }),
      );
      const vaccines = suggestion?.items.filter((i) => i.suggestedDoses > 0).length ?? 0;
      if (vaccines > 0) {
        const week = isoWeekOf(today);
        items.push({
          source: 'purchases',
          kind: 'purchase_suggestion',
          entityType: null,
          key: `purchases:purchase_suggestion:${week.id}-${unitId.slice(-12)}`,
          severity: 'info',
          unitId,
          unitName: unit.name,
          message: `Sugestão de compra da semana: ${vaccines} ${vaccines === 1 ? 'vacina' : 'vacinas'} com compra sugerida`,
          refId: null,
          at: week.monday,
          seen: false,
        });
      }
    }

    // O prazo oficial do envio ao DATASUS (ADR-0072): um aviso por unidade e situação, só com a contagem. A chave leva o dia e
    // o prazo mais recente: o aviso já visto volta no dia seguinte, ou antes, se mais um registro entrar na conta.
    const lateRoutine = settings.get('official_record_late')?.enabled;
    const soonRoutine = settings.get('official_record_due_soon')?.enabled;
    if ((lateRoutine || soonRoutine) && can('applications.read')) {
      const deadlines = await this.quiet(() => this.officialRecords.deadlineAlerts(auth, unitId));
      for (const [kind, found] of [
        ['send_late', deadlines?.late],
        ['send_due_soon', deadlines?.soon],
      ] as const) {
        if (!found) continue;
        const records = `${found.count} ${found.count === 1 ? 'registro' : 'registros'}`;
        const where = kind === 'send_late' ? 'fora do prazo' : 'perto do prazo';
        const newest = Math.floor(found.last.getTime() / 1000).toString(36);
        items.push({
          source: 'official_records',
          kind,
          entityType: null,
          key: `official_records:${kind}:${today.replaceAll('-', '')}-${newest}-${unitId.slice(-12)}`,
          severity: kind === 'send_late' ? 'critical' : 'warning',
          unitId,
          unitName: unit.name,
          message: `${records} ${where} de envio ao DATASUS${deadlines?.stopped ? '. O envio da unidade está parado' : ''}`,
          refId: null,
          at: found.first.toISOString(),
          seen: false,
        });
      }
    }

    // Rotinas prontas da rede: a desligada some; as que têm prazo, só dentro dele.
    const visible = new Map<string, Notification>();
    for (const n of items) {
      const routine = NOTIFICATION_ROUTINES.find(
        (r) => NOTIFICATION_ROUTINE_CATALOG[r].source === n.source && NOTIFICATION_ROUTINE_CATALOG[r].kind === n.kind,
      );
      const rule = routine ? settings.get(routine) : undefined;
      if (rule && !rule.enabled) continue;
      if (rule && rule.days !== null && daysBetween(today, n.at.slice(0, 10)) > rule.days) continue;
      if (!visible.has(n.key)) visible.set(n.key, n);
    }
    const keys = [...visible.keys()];
    const seen = keys.length
      ? new Set(
          (
            await this.db.run((tx) =>
              tx.notificationSeen.findMany({
                where: { userId: auth.user.id, notificationKey: { in: keys } },
                select: { notificationKey: true },
              }),
            )
          ).map((s) => s.notificationKey),
        )
      : new Set<string>();
    const out = [...visible.values()].map((n) => ({ ...n, seen: seen.has(n.key) }));
    out.sort(
      (a, b) => Number(a.seen) - Number(b.seen) || RANK[a.severity] - RANK[b.severity] || a.at.localeCompare(b.at),
    );
    return { items: out, unseen: out.filter((n) => !n.seen).length };
  }

  /** Marca os avisos como vistos pela própria pessoa (repetir a marca não muda nada). */
  async markSeen(auth: RequestAuth, keys: readonly string[]): Promise<{ marked: number }> {
    const result = await this.db.run((tx) =>
      tx.notificationSeen.createMany({
        data: keys.map((notificationKey) => ({
          tenantId: auth.session.tenantId,
          userId: auth.user.id,
          notificationKey,
        })),
        skipDuplicates: true,
      }),
    );
    return { marked: result.count };
  }

  async settings(): Promise<NotificationSettingList> {
    const rows = await this.db.run((tx) => tx.notificationSetting.findMany());
    return {
      items: NOTIFICATION_ROUTINES.map((routine) => {
        const row = rows.find((r) => r.routine === routine);
        const days = NOTIFICATION_ROUTINE_CATALOG[routine].days;
        return {
          routine,
          enabled: row?.enabled ?? NOTIFICATION_ROUTINE_CATALOG[routine].enabledByDefault,
          days: days ? (row?.days ?? days.default) : null,
          updatedAt: row ? row.updatedAt.toISOString() : null,
        };
      }),
    };
  }

  async updateSettings(auth: RequestAuth, client: ClientInfo, input: SettingsInput): Promise<NotificationSettingList> {
    const now = this.clock.now();
    await this.db.run(async (tx) => {
      for (const item of input.items) {
        const days = NOTIFICATION_ROUTINE_CATALOG[item.routine].days ? (item.days ?? null) : null;
        await tx.notificationSetting.upsert({
          where: { tenantId_routine: { tenantId: auth.session.tenantId, routine: item.routine } },
          create: {
            tenantId: auth.session.tenantId,
            routine: item.routine,
            enabled: item.enabled,
            days,
            updatedAt: now,
            updatedBy: auth.user.id,
          },
          update: { enabled: item.enabled, days, updatedAt: now, updatedBy: auth.user.id },
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'notifications.settings_updated',
          entityType: 'settings',
          entityId: auth.session.tenantId,
          entityLabel: 'Rotinas da central de avisos',
          changes: {
            items: input.items.map((i) => ({ routine: i.routine, enabled: i.enabled, days: i.days ?? null })),
          },
        },
        tx,
      );
    });
    return this.settings();
  }

  private async effective(): Promise<Map<NotificationRoutine, Effective>> {
    const { items } = await this.settings();
    return new Map(items.map((s) => [s.routine, { enabled: s.enabled, days: s.days }]));
  }

  /** O módulo que recusa a leitura (sem a permissão na unidade) fica de fora, sem derrubar a central. */
  private async quiet<T>(read: () => Promise<T>): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof ProblemException) return null;
      throw error;
    }
  }
}
