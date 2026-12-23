import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type ApplicationDose,
  type ApplicationSite,
  maskCns,
  maskCpf,
  OFFICIAL_RECORD_STATE_GROUP,
  type OfficialRecordAction,
  type OfficialRecordApplicationItem,
  type OfficialRecordApplicationPage,
  type OfficialRecordDecisionRequestSchema,
  type OfficialRecordDetail,
  type OfficialRecordEnvironment,
  type OfficialRecordEvent,
  type OfficialRecordExternalBatchRequestSchema,
  type OfficialRecordExternalBatchResponse,
  type OfficialRecordIssue,
  type OfficialRecordOverview,
  type OfficialRecordOverviewRequestSchema,
  type OfficialRecordResumeBatchRequestSchema,
  type OfficialRecordResumeBatchResponse,
  type OfficialRecordResumeRequestSchema,
  type OfficialRecordState,
  type OfficialRecordVersion,
  officialRecordStatesOf,
  type RectificationOfficialEffect,
  RNDS_LEPROSY_CONTACT_CODE,
  type VaccineRoute,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { PiiCipher } from '../../core/crypto/pii.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { requireUnit } from '../stock/stock-reads.service.js';
import {
  lateSql,
  type OfficialRecordFilter,
  type OfficialRecordRow,
  type OfficialRecordSearchInput,
  officialRecordsSql,
  searchMatches,
  soonSql,
} from './official-records-query.js';
import { RiaAssembler } from './ria-assembler.js';
import { riaChanges, riaContent, riaMissing } from './ria-bundle.js';
import { RndsChannelService, type RndsChannelView } from './rnds-channel.service.js';
import {
  CORRECTION_MESSAGES,
  isReviewCode,
  MISSING_ISSUES,
  RNDS_INVALID_DATA_CODE,
  rndsIssue,
  STATE_MESSAGES,
} from './rnds-errors.js';
import { RNDS_PROVIDER, type RndsProvider } from './rnds-provider.js';

type OverviewInput = z.output<typeof OfficialRecordOverviewRequestSchema>;
type DecisionInput = z.output<typeof OfficialRecordDecisionRequestSchema>;
type ExternalInput = z.output<typeof OfficialRecordExternalBatchRequestSchema>;
type ResumeInput = z.output<typeof OfficialRecordResumeRequestSchema>;
type ResumeBatchInput = z.output<typeof OfficialRecordResumeBatchRequestSchema>;

/** Antes de qualquer envio confirmado: a pessoa ainda pode dizer que a dose foi registrada por outra via. */
const UNSENT: readonly OfficialRecordState[] = [
  'previous_record',
  'before_start',
  'duplicate',
  'missing_data',
  'rejected',
  'exhausted',
  'waiting_channel',
  'queued',
  'retrying',
];
/** Pode já estar na RNDS: só sai se uma pessoa liberar (ou, no registro anterior, quando ele sair de lá). */
const HELD: readonly OfficialRecordState[] = ['previous_record', 'before_start'];
/** A RNDS recusou a exclusão ou a retificação: nada mudou lá, e a pessoa pode desistir. O incerto não entra aqui. */
const refusedChange = (row: OfficialRecordRow): boolean =>
  row.active_status === 'error' &&
  (row.active_kind !== 'register' || row.correction === 'open') &&
  !isReviewCode(row.active_code);
/** (ADR-0072) A correção de um registro que a RNDS já tem, ou pode ter: não cabe dizer que veio de outra via. */
const continuesRecord = (row: OfficialRecordRow): boolean => row.correction === 'open' || row.correction === 'busy';
const ACCEPTED: readonly OfficialRecordState[] = ['confirmed', 'homologated', 'simulated'];

/** (ADR-0072) Os prazos de uma unidade, para a central de avisos. */
export interface OfficialRecordDeadlines {
  readonly count: number;
  readonly first: Date;
  readonly last: Date;
}
export interface OfficialRecordDeadlineAlerts {
  readonly late: OfficialRecordDeadlines | null;
  readonly soon: OfficialRecordDeadlines | null;
  /** O envio está ligado, mas a unidade não consegue enviar agora. */
  readonly stopped: boolean;
}

const DECISION_TITLES: Record<string, string> = {
  replace: 'Retificação autorizada',
  exclude: 'Exclusão autorizada',
  keep: 'Registro mantido na RNDS',
  external: 'Marcada como registrada por outra via',
  release: 'Liberada para envio',
};

/**
 * Envio ao DATASUS (ADR-0066): a tela nova, com uma linha por aplicação. A lista prioriza o que exige ação ou está perto
 * do prazo; o painel mostra a sequência do que aconteceu; as decisões que mudam um registro oficial exigem permissão,
 * motivo e confirmação. Nenhuma ação aqui toca em estoque, pacote, cobrança ou nota.
 */
@Injectable()
export class OfficialRecordsWorkspaceService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly pii: PiiCipher,
    private readonly channels: RndsChannelService,
    private readonly assembler: RiaAssembler,
    @Inject(RNDS_PROVIDER) private readonly provider: RndsProvider,
  ) {}

  // ---------------------------------------------------------------- leituras

  async overview(auth: RequestAuth, input: OverviewInput): Promise<OfficialRecordOverview> {
    const unitIds = this.unitIds(auth, input.unitId);
    return this.db.run(async (tx) => {
      const now = this.clock.now();
      const views = await this.channels.views(tx, unitIds);
      const query = officialRecordsSql(
        { ...input, unitIds },
        views,
        this.options(now),
        await searchMatches(tx, input.search),
      );
      const rows = await tx.$queryRaw<
        { state: OfficialRecordState; total: number; late: number; soon: number; touched: string }[]
      >`
        SELECT x.state, count(*)::int AS total, count(*) FILTER (WHERE ${lateSql(now)})::int AS late,
               count(*) FILTER (WHERE ${soonSql(now)})::int AS soon, max(x.active_updated)::text AS touched
          FROM (${query}) x GROUP BY x.state ORDER BY x.state`;
      const counts = { action: 0, processing: 0, review: 0, confirmed: 0, closed: 0, total: 0 };
      for (const row of rows) {
        counts[OFFICIAL_RECORD_STATE_GROUP[row.state] ?? 'closed'] += row.total;
        counts.total += row.total;
      }
      const environment = this.provider.environment;
      const [last] = await tx.$queryRaw<{ at: Date | null }[]>`
        SELECT max(confirmed_at) AS at FROM rnds_outbox
         WHERE unit_id = ANY(${unitIds}::uuid[]) AND status = 'confirmed'
           AND (${environment}::text IS NULL OR environment = ${environment})`;
      const vaccines = await tx.$queryRaw<{ id: string; name: string }[]>`
        SELECT v.id, v.name FROM vaccines v
         WHERE EXISTS (SELECT 1 FROM vaccine_applications a
                        WHERE a.tenant_id = v.tenant_id AND a.vaccine_id = v.id AND a.unit_id = ANY(${unitIds}::uuid[]))
         ORDER BY v.name, v.id`;
      const vaccinators = await tx.$queryRaw<{ id: string; name: string }[]>`
        SELECT u.id, u.name FROM users u
         WHERE EXISTS (SELECT 1 FROM vaccine_applications a
                        WHERE a.tenant_id = u.tenant_id AND a.applied_by = u.id AND a.unit_id = ANY(${unitIds}::uuid[]))
         ORDER BY u.name, u.id`;
      return {
        refreshedAt: now.toISOString(),
        // Muda quando algum envio muda: a tela só relê a lista (que é auditada) quando precisa.
        revision: createHash('sha256').update(JSON.stringify(rows)).digest('base64url').slice(0, 22),
        environment,
        units: views.map((v) => ({ id: v.unitId, name: v.name, timezone: v.timezone, channel: v.state })),
        counts,
        late: rows.reduce((sum, r) => sum + r.late, 0),
        dueSoon: rows.reduce((sum, r) => sum + r.soon, 0),
        lastConfirmedAt: last?.at?.toISOString() ?? null,
        vaccines,
        vaccinators,
        canConfigure: unitIds.some((id) => hasAt(auth.grants, id, 'admin.units.manage')),
      };
    });
  }

  /**
   * (ADR-0072) Para o sino: quantos registros da unidade passaram do prazo oficial ou estão perto dele, pela mesma conta da
   * lista. A fila bloqueada (certificado vencido, RNDS fora do ar) também avisa, porque o prazo não para. Com o envio
   * desligado, nulo: ninguém espera que a dose saia. Só números, sem pessoa nem dose; por isso não gera auditoria.
   */
  async deadlineAlerts(auth: RequestAuth, unitId: string): Promise<OfficialRecordDeadlineAlerts | null> {
    const unit = requireUnit(auth, unitId, 'applications.read', 'ver os prazos do envio ao DATASUS');
    if (this.provider.name === 'disabled') return null;
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const views = await this.channels.views(tx, [unit.id]);
      const channel = views[0]!;
      // A situação do canal mostra primeiro o que falta (o certificado, por exemplo); quem diz se está ligado é a chave.
      if (this.provider.name === 'fhir' && !channel.settings?.enabled) return null;
      const query = officialRecordsSql({ unitIds: [unit.id], unfinished: true }, views, this.options(now), {
        vaccines: [],
        users: [],
      });
      const rows = await tx.$queryRaw<{ late: boolean; count: number; first: Date; last: Date }[]>`
        SELECT ${lateSql(now)} AS late, count(*)::int AS count, min(x.deadline_at) AS first, max(x.deadline_at) AS last
          FROM (${query}) x
         WHERE ${lateSql(now)} OR ${soonSql(now)}
         GROUP BY 1`;
      return {
        late: rows.find((r) => r.late) ?? null,
        soon: rows.find((r) => !r.late) ?? null,
        stopped: channel.state !== 'ready' && channel.state !== 'simulated',
      };
    });
  }

  async search(
    auth: RequestAuth,
    client: ClientInfo,
    input: OfficialRecordSearchInput,
  ): Promise<OfficialRecordApplicationPage> {
    const unitIds = this.unitIds(auth, input.unitId);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = input.cursor ? this.cursors.decodeName('official_record_applications', owner, input.cursor) : null;
    const position = after ? (JSON.parse(after.name) as [string, number, string]) : null;
    if (position && position.length !== 3) throw invalidCursor();
    // A página seguinte usa a hora da primeira: o prazo que vence no meio da rolagem não muda ninguém de lugar.
    const now = position ? new Date(position[0]) : this.clock.now();
    const states = input.state ? [input.state] : input.group ? officialRecordStatesOf(input.group) : null;
    return this.db.run(async (tx) => {
      const views = await this.channels.views(tx, unitIds);
      const query = officialRecordsSql(
        { ...input, unitIds },
        views,
        this.options(now),
        await searchMatches(tx, input.search),
      );
      const rows = await tx.$queryRaw<OfficialRecordRow[]>`
        SELECT y.*, y.sort_key::text AS sort_key FROM (
          SELECT x.*, CASE WHEN x.bucket <= 4 THEN extract(epoch FROM coalesce(x.deadline_at, x.applied_at))
                           ELSE -extract(epoch FROM x.applied_at) END AS sort_key
            FROM (${query}) x
           WHERE (${states}::text[] IS NULL OR x.state = ANY(${states}::text[]))
             AND (${input.deadline ?? null}::text IS DISTINCT FROM 'late' OR ${lateSql(now)})
             AND (${input.deadline ?? null}::text IS DISTINCT FROM 'soon' OR ${soonSql(now)})
        ) y
         WHERE (${position === null} OR (y.bucket, y.sort_key, y.application_id)
                 > (${position?.[1] ?? 0}::int, ${position?.[2] ?? '0'}::numeric, ${after?.id ?? null}::uuid))
         ORDER BY y.bucket, y.sort_key, y.application_id
         LIMIT ${input.limit + 1}`;
      const page = pageFrom(rows, input.limit, (last) =>
        this.cursors.encodeName('official_record_applications', owner, {
          name: JSON.stringify([now.toISOString(), last.bucket, last.sort_key]),
          id: last.application_id,
        }),
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          ...(input.unitId ? { unitId: input.unitId, unitName: views[0]?.name ?? null } : {}),
          action: 'application.official_records_listed',
          entityType: 'unit',
          entityId: input.unitId ?? null,
          changes: {
            status: input.state ?? input.group ?? null,
            kind: null,
            late: input.deadline === 'late',
            from: input.from ?? null,
            to: input.to ?? null,
            count: page.items.length,
          },
        },
        tx,
      );
      return {
        items: page.items.map((r) => this.item(auth, r, now)),
        nextCursor: page.nextCursor,
      };
    });
  }

  async detail(auth: RequestAuth, client: ClientInfo, id: string): Promise<OfficialRecordDetail> {
    return this.db.run(async (tx) => {
      const detail = await this.view(tx, auth, id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: detail.item.unit.id,
          unitName: detail.item.unit.name,
          action: 'application.official_record_viewed',
          entityType: 'vaccine_application',
          entityId: id,
          changes: { state: detail.item.state },
        },
        tx,
      );
      return detail;
    });
  }

  /**
   * (ADR-0072) O que corrigir esta aplicação na Central faria com o registro oficial dela, agora. A Central mostra antes de
   * gravar. Quem chama já conferiu a permissão. Nulo quando a dose não tem envio.
   */
  async correctionEffect(tx: TenantTransactionClient, id: string): Promise<RectificationOfficialEffect | null> {
    const app = await tx.vaccineApplication.findUniqueOrThrow({ where: { id }, select: { unitId: true } });
    const { row } = await this.load(tx, app.unitId, id);
    // Enviada só em outro ambiente (a homologação): neste, ela ainda não saiu.
    if (!row) return (await tx.rndsOutbox.count({ where: { applicationId: id } })) > 0 ? 'first_send' : null;
    if (row.state === 'before_start') return 'before_start';
    if (row.state === 'external') return 'other_system';
    const unsent =
      row.register_status === 'skipped' ||
      (['pending', 'error'].includes(row.register_status) && !isReviewCode(row.active_code));
    if (unsent) {
      const effects = { open: 'replace', busy: 'checking', used: 'already_replaced', gone: 'first_send' } as const;
      return effects[row.correction ?? 'gone'];
    }
    if (row.register_status !== 'confirmed') return 'checking';
    if (row.substitution) return 'already_replaced';
    if (row.active_kind !== 'replace' || refusedChange(row)) return 'replace';
    if (row.active_status === 'confirmed') return 'already_replaced';
    return row.active_status === 'processing' || isReviewCode(row.active_code) ? 'checking' : 'replace';
  }

  // ---------------------------------------------------------------- retomar

  /** `retry` devolve à fila o que pode ser enviado de novo; `check` antecipa a consulta do resultado incerto. */
  async resume(auth: RequestAuth, client: ClientInfo, id: string, input: ResumeInput): Promise<OfficialRecordDetail> {
    return this.db.run(async (tx) => {
      const { row } = await this.lockForWrite(tx, auth, id, 'applications.write');
      if (!(await this.requeue(tx, auth, client, row, input.mode, false)))
        throw new ProblemException('application.official_record_not_retryable');
      return this.view(tx, auth, id);
    });
  }

  /** Tentar de novo em lote. O que mudou de situação no meio, ou só pode ser conferido, fica de fora, sem erro. */
  async resumeBatch(
    auth: RequestAuth,
    client: ClientInfo,
    input: ResumeBatchInput,
  ): Promise<OfficialRecordResumeBatchResponse> {
    const unit = requireUnit(auth, input.unitId, 'applications.write', 'tentar de novo os envios oficiais');
    const ids = [...new Set(input.applicationIds)].sort();
    return this.db.run(async (tx) => {
      let resumed = 0;
      for (const id of ids) {
        const { row } = await this.lockForWrite(tx, auth, id, 'applications.write');
        if (row.unit_id !== unit.id) throw new ProblemException('resource.not_found');
        if (await this.requeue(tx, auth, client, row, 'retry', true)) resumed += 1;
      }
      return { resumed, skipped: ids.length - resumed };
    });
  }

  private async requeue(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: OfficialRecordRow,
    mode: ResumeInput['mode'],
    batch: boolean,
  ): Promise<boolean> {
    const review = isReviewCode(row.active_code);
    const waiting = row.active_status === 'pending' && row.active_code !== null;
    const allowed =
      mode === 'check'
        ? review && ['pending', 'error'].includes(row.active_status)
        : !review && (row.active_status === 'error' || waiting) && !HELD.includes(row.state);
    if (!allowed) return false;
    const now = this.clock.now();
    await tx.rndsOutbox.update({
      where: { id: row.active_id },
      data: { status: 'pending', nextAttemptAt: now, updatedAt: now, failures: 0 },
    });
    await this.event(tx, auth, row, 'resumed', { code: mode === 'check' ? 'CONSULTA' : 'MANUAL' });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: row.unit_id,
        unitName: row.unit_name,
        action: 'application.official_record_retried',
        entityType: 'vaccine_application',
        entityId: row.application_id,
        entityLabel: row.vaccine_name,
        changes: { kind: row.active_kind, attempts: row.attempts, batch },
      },
      tx,
    );
    return true;
  }

  // ---------------------------------------------------------------- decisões

  async decide(auth: RequestAuth, client: ClientInfo, id: string, input: DecisionInput): Promise<OfficialRecordDetail> {
    return this.db.run(async (tx) => {
      const { row } = await this.lockForWrite(tx, auth, id, 'applications.reverse');
      const now = this.clock.now();
      const decided = { decidedAt: now, decidedBy: auth.user.id, updatedAt: now };
      switch (input.decision) {
        case 'replace': {
          await this.replace(tx, auth, row, input);
          break;
        }
        case 'exclude':
        case 'keep': {
          if (row.state !== 'exclusion_decision' && !(input.decision === 'keep' && refusedChange(row)))
            throw new ProblemException('official_record.not_allowed');
          await tx.rndsOutbox.update({
            where: { id: row.active_id },
            data:
              input.decision === 'exclude'
                ? { ...decided, decision: 'exclude', decisionCause: input.cause, nextAttemptAt: now }
                : { ...decided, decision: 'keep', decisionCause: null, status: 'skipped' },
          });
          await this.event(tx, auth, row, 'decision', { decision: input.decision, reason: input.reason });
          break;
        }
        case 'external': {
          await this.markExternal(tx, auth, row, input.reason);
          break;
        }
        case 'release': {
          // A correção de um registro em conferência espera a resposta: liberada, ela poderia virar uma segunda dose.
          if (!HELD.includes(row.state) || continuesRecord(row))
            throw new ProblemException('official_record.not_allowed');
          await tx.rndsOutbox.update({
            where: { id: row.active_id },
            data: { ...decided, decision: 'release', status: 'pending', failures: 0, nextAttemptAt: now },
          });
          await this.event(tx, auth, row, 'decision', { decision: 'release', reason: input.reason });
          break;
        }
      }
      await this.recordDecision(tx, auth, client, row, input.decision, 'cause' in input ? input.cause : null);
      return this.view(tx, auth, id);
    });
  }

  /** As anteriores ao início do envio, em lote. O que mudou de situação no meio fica de fora, sem erro. */
  async externalBatch(
    auth: RequestAuth,
    client: ClientInfo,
    input: ExternalInput,
  ): Promise<OfficialRecordExternalBatchResponse> {
    const unit = requireUnit(auth, input.unitId, 'applications.reverse', 'decidir sobre os envios oficiais');
    const ids = [...new Set(input.applicationIds)].sort();
    return this.db.run(async (tx) => {
      let marked = 0;
      for (const id of ids) {
        const { row } = await this.lockForWrite(tx, auth, id, 'applications.reverse');
        if (row.unit_id !== unit.id) throw new ProblemException('resource.not_found');
        if (row.state !== 'before_start') continue;
        await this.markExternal(tx, auth, row, input.reason);
        await this.recordDecision(tx, auth, client, row, 'external', null);
        marked += 1;
      }
      return { marked, skipped: ids.length - marked };
    });
  }

  private async markExternal(tx: TenantTransactionClient, auth: RequestAuth, row: OfficialRecordRow, reason: string) {
    if (!UNSENT.includes(row.state) || row.active_kind !== 'register' || continuesRecord(row))
      throw new ProblemException('official_record.not_allowed');
    const now = this.clock.now();
    await tx.rndsOutbox.update({
      where: { id: row.active_id },
      data: { status: 'skipped', decision: 'external', decidedAt: now, decidedBy: auth.user.id, updatedAt: now },
    });
    await this.event(tx, auth, row, 'decision', { decision: 'external', reason });
  }

  /** Retificação oficial: o mesmo identificador local, o documento aceito como referência, uma vez por registro. */
  private async replace(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    row: OfficialRecordRow,
    input: Extract<DecisionInput, { decision: 'replace' }>,
  ): Promise<void> {
    const tenantId = auth.session.tenantId;
    const already = await tx.rndsOutbox.findFirst({ where: { applicationId: row.application_id, kind: 'replace' } });
    if (already || (row.substitution && row.register_status === 'confirmed'))
      throw new ProblemException('official_record.already_replaced');
    if (!ACCEPTED.includes(row.state) || row.reversed_at) throw new ProblemException('official_record.not_allowed');
    const accepted = await this.assembler.accepted(tx, {
      tenantId,
      applicationId: row.application_id,
      patientId: row.person_id,
    });
    const loaded = await this.assembler.read(tx, { tenantId, applicationId: row.application_id }, input.ria);
    const content = riaContent(loaded);
    const missing = riaMissing(content);
    if (missing.length > 0 && this.provider.name !== 'simulated')
      throw new ProblemException('official_record.incomplete', {
        errors: missing.map((m) => ({ path: 'decision', message: MISSING_ISSUES[m].message })),
      });
    if (!accepted || riaChanges(accepted, content).length === 0)
      throw new ProblemException('official_record.nothing_to_replace');
    const now = this.clock.now();
    const owner = { tenantId, patientId: row.person_id };
    const created = await tx.rndsOutbox.create({
      data: {
        tenantId,
        applicationId: row.application_id,
        unitId: row.unit_id,
        kind: 'replace',
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
        decision: 'replace',
        decidedAt: now,
        decidedBy: auth.user.id,
        contextSealed: input.ria
          ? this.pii.sealNote(
              owner,
              'application_note',
              JSON.stringify({ applicationId: row.application_id, ...input.ria }),
            )
          : null,
      },
      select: { id: true },
    });
    await this.event(tx, auth, { ...row, active_id: created.id }, 'decision', {
      decision: 'replace',
      reason: input.reason,
    });
  }

  private recordDecision(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: OfficialRecordRow,
    decision: string,
    cause: string | null,
  ): Promise<void> {
    return this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: row.unit_id,
        unitName: row.unit_name,
        action: 'application.official_record_decided',
        entityType: 'vaccine_application',
        entityId: row.application_id,
        entityLabel: row.vaccine_name,
        changes: { decision, cause, from: row.state },
      },
      tx,
    );
  }

  // ---------------------------------------------------------------- apoio

  private options(now: Date) {
    return { provider: this.provider.name, environment: this.provider.environment, now };
  }

  /** Uma unidade pedida, ou todas em que a pessoa lê aplicações (a visão consolidada). */
  private unitIds(auth: RequestAuth, unitId: string | undefined): string[] {
    if (unitId) return [requireUnit(auth, unitId, 'applications.read', 'ver os envios oficiais').id];
    return unitsWith(auth.grants, auth.units, 'applications.read');
  }

  private async one(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
  ): Promise<{ row: OfficialRecordRow; channel: RndsChannelView }> {
    const app = await tx.vaccineApplication.findUnique({ where: { id }, select: { unitId: true } });
    // Outra unidade, outra rede ou inexistente: a mesma resposta.
    if (!app || !hasAt(auth.grants, app.unitId, 'applications.read')) throw new ProblemException('resource.not_found');
    const { row, channel } = await this.load(tx, app.unitId, id);
    if (!row) throw new ProblemException('resource.not_found');
    return { row, channel };
  }

  private async load(
    tx: TenantTransactionClient,
    unitId: string,
    id: string,
  ): Promise<{ row: OfficialRecordRow | undefined; channel: RndsChannelView }> {
    const views = await this.channels.views(tx, [unitId]);
    const filter: OfficialRecordFilter = { unitIds: [unitId], applicationId: id };
    const query = officialRecordsSql(filter, views, this.options(this.clock.now()), { vaccines: [], users: [] });
    const [row] = await tx.$queryRaw<OfficialRecordRow[]>`SELECT x.*, '0' AS sort_key FROM (${query}) x`;
    return { row, channel: views[0]! };
  }

  /** Trava na mesma ordem do estorno: a aplicação e depois a fila. */
  private async lockForWrite(tx: TenantTransactionClient, auth: RequestAuth, id: string, permission: string) {
    await tx.$queryRaw`SELECT id FROM vaccine_applications WHERE id = ${id}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM rnds_outbox WHERE application_id = ${id}::uuid ORDER BY id FOR UPDATE`;
    const found = await this.one(tx, auth, id);
    if (!hasAt(auth.grants, found.row.unit_id, permission)) throw new ProblemException('access.forbidden');
    return found;
  }

  private async event(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    row: OfficialRecordRow,
    kind: 'resumed' | 'decision',
    data: { code?: string; decision?: string; reason?: string },
  ): Promise<void> {
    await tx.rndsEvent.create({
      data: {
        tenantId: auth.session.tenantId,
        applicationId: row.application_id,
        outboxId: row.active_id,
        kind,
        occurredAt: this.clock.now(),
        actorUserId: auth.user.id,
        environment: this.provider.environment,
        code: data.code ?? null,
        decision: data.decision ?? null,
        detailSealed: data.reason
          ? this.pii.sealNote(
              { tenantId: auth.session.tenantId, patientId: row.person_id },
              'application_note',
              JSON.stringify({ applicationId: row.application_id, reason: data.reason }),
            )
          : null,
      },
    });
  }

  /** O motivo de uma decisão. Só abre com o número da aplicação em que foi gravado. */
  private reason(
    tenantId: string,
    personId: string,
    event: { applicationId: string; detailSealed: Uint8Array | null },
  ) {
    if (!event.detailSealed) return null;
    const data = JSON.parse(
      this.pii.openNote({ tenantId, patientId: personId }, 'application_note', event.detailSealed),
    ) as Record<string, unknown>;
    return data.applicationId === event.applicationId && typeof data.reason === 'string' ? data.reason : null;
  }

  private document(tenantId: string, row: OfficialRecordRow): string | null {
    const owner = { tenantId, patientId: row.person_id };
    if (row.cpf_ciphertext) return maskCpf(this.pii.open(owner, 'cpf', row.cpf_ciphertext));
    return row.cns_ciphertext ? maskCns(this.pii.open(owner, 'cns', row.cns_ciphertext)) : null;
  }

  /** Os motivos, cada um com o cadastro que resolve. */
  private issues(row: OfficialRecordRow): OfficialRecordIssue[] {
    const targetId = (target: OfficialRecordIssue['target']): string | null =>
      ({
        patient: row.person_id,
        professional: row.vaccinator_id,
        unit: row.unit_id,
        settings: row.unit_id,
        vaccine: row.vaccine_id,
        product: row.product_id,
        context: null,
        responsible: null,
      })[target ?? 'context'];
    const full = (i: Omit<OfficialRecordIssue, 'targetId'>): OfficialRecordIssue => ({
      ...i,
      targetId: targetId(i.target),
    });
    if (row.state === 'missing_data') return row.missing.map((m) => full(MISSING_ISSUES[m]));
    const waits = row.correction === 'busy' || row.correction === 'used' ? row.correction : 'other';
    const correction = row.state === 'before_start' ? row.state : row.state === 'previous_record' ? waits : null;
    const stateMessage = row.rectifies_id && correction ? CORRECTION_MESSAGES[correction] : STATE_MESSAGES[row.state];
    if (stateMessage) return [{ code: row.state, message: stateMessage, target: null, targetId: null }];
    const open = ['rejected', 'exhausted', 'duplicate', 'uncertain', 'retrying'].includes(row.state);
    if (!open || !row.active_code) return [];
    const known = rndsIssue(row.active_code);
    // Aqui a fila sabe mais que a lista: a mensagem gravada diz qual dado não serve.
    const message = (known.code === RNDS_INVALID_DATA_CODE && row.active_message) || known.message;
    return [full({ ...known, message })];
  }

  /** Tudo o que a pessoa pode fazer agora; a primeira é a ação da linha. */
  private actions(auth: RequestAuth, row: OfficialRecordRow, issues: OfficialRecordIssue[]): OfficialRecordAction[] {
    const can = (code: string) => hasAt(auth.grants, row.unit_id, code);
    const write = can('applications.write');
    const decide = can('applications.reverse');
    const list: OfficialRecordAction[] = [];
    const target = issues.find((i) => i.target && i.target !== 'responsible')?.target ?? null;
    switch (row.state) {
      case 'missing_data':
      case 'rejected':
        if (issues.some((i) => i.target === 'context') && this.isApplicator(auth, row)) list.push('complete_context');
        if (issues.some((i) => i.target === 'settings') && can('admin.units.manage')) list.push('open_settings');
        if (target && target !== 'context' && target !== 'settings') list.push('fix');
        if (row.state === 'rejected' && write) list.push('retry');
        break;
      case 'exhausted':
        if (write) list.push('retry');
        break;
      case 'retrying':
        if (write) list.push('retry');
        break;
      case 'uncertain':
        if (write) list.push('check');
        break;
      case 'exclusion_decision':
        if (decide) list.push('decide_exclusion');
        break;
      case 'duplicate':
        if (decide && !continuesRecord(row)) list.push('mark_external');
        if (write) list.push('check');
        break;
      case 'previous_record':
      case 'before_start':
        if (decide && !continuesRecord(row)) list.push('mark_external', 'release');
        break;
      case 'waiting_channel':
        if (can('admin.units.manage')) list.push('open_settings');
        break;
    }
    if (decide && refusedChange(row)) list.push('keep_record');
    const unsent = row.active_kind === 'register' && UNSENT.includes(row.state) && !continuesRecord(row);
    if (decide && unsent && !list.includes('mark_external')) list.push('mark_external');
    return list;
  }

  private isApplicator(auth: RequestAuth, row: OfficialRecordRow): boolean {
    return (
      auth.user.id === row.vaccinator_id && hasAt(auth.grants, row.unit_id, 'applications.write') && !row.reversed_at
    );
  }

  private item(auth: RequestAuth, row: OfficialRecordRow, now: Date): OfficialRecordApplicationItem {
    const issues = this.issues(row);
    const first = this.actions(auth, row, issues)[0] ?? null;
    const left = row.deadline_at ? row.deadline_at.getTime() - now.getTime() : null;
    return {
      applicationId: row.application_id,
      state: row.state,
      group: OFFICIAL_RECORD_STATE_GROUP[row.state],
      appliedAt: row.applied_at.toISOString(),
      timezone: row.timezone,
      deadlineAt: row.deadline_at?.toISOString() ?? null,
      late: row.bucket === 0,
      dueSoon: left !== null && left > 0 && row.bucket !== 0 && this.isSoon(row, left),
      patient: { personId: row.person_id, name: row.person_name, document: this.document(auth.session.tenantId, row) },
      vaccine: { id: row.vaccine_id, name: row.vaccine_name },
      dose: row.dose as ApplicationDose,
      lotNumber: row.lot_number,
      unit: { id: row.unit_id, name: row.unit_name },
      vaccinator: { id: row.vaccinator_id, name: row.vaccinator_name },
      nextAttemptAt:
        ['retrying', 'uncertain', 'replacing', 'excluding'].includes(row.state) && row.active_status === 'pending'
          ? row.active_next.toISOString()
          : null,
      issue: issues[0] ?? null,
      // Marcar como registrada por outra via só é a ação da linha quando é ela que resolve a pendência.
      action: first === 'mark_external' && !['before_start', 'duplicate'].includes(row.state) ? null : first,
    };
  }

  private isSoon(row: OfficialRecordRow, left: number): boolean {
    const hours = (row as unknown as { deadline_hours: number }).deadline_hours;
    return left <= (hours === 360 ? 24 : 2) * 3_600_000;
  }

  private async view(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<OfficialRecordDetail> {
    const tenantId = auth.session.tenantId;
    const { row, channel } = await this.one(tx, auth, id);
    const now = this.clock.now();
    const issues = this.issues(row);
    const actions = this.actions(auth, row, issues);
    const outbox = await tx.rndsOutbox.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'asc' } });
    const events = await tx.rndsEvent.findMany({
      where: { applicationId: id },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    // O registro na RNDS pode ter nascido de outra aplicação (ADR-0072): as versões são as dele, com a de cada correção.
    const continues = row.corrects_id !== null && (row.substitution || (row.correction !== 'gone' && !row.external_id));
    const originalId = continues ? row.corrects_id! : id;
    const replacements = await tx.rndsOutbox.findMany({
      where: { correctsApplicationId: originalId, replacesExternalId: { not: null }, status: 'confirmed' },
      select: { id: true },
    });
    const versions = await tx.rndsVersion.findMany({
      where: { OR: [{ applicationId: originalId }, { outboxId: { in: replacements.map((r) => r.id) } }] },
      orderBy: { number: 'asc' },
    });
    const replaced = await tx.rndsEvent.findMany({
      where: { outboxId: { in: versions.map((v) => v.outboxId) }, decision: 'replace' },
    });
    const excluded = await tx.rndsOutbox.count({
      where: { applicationId: { in: versions.map((v) => v.applicationId) }, kind: 'cancel', status: 'confirmed' },
    });
    const people = [row.vaccinator_id, ...events.map((e) => e.actorUserId)].filter((x) => x !== null);
    const names = new Map(
      (await tx.user.findMany({ where: { id: { in: people } }, select: { id: true, name: true } })).map((u) => [
        u.id,
        u.name,
      ]),
    );
    const canDecide = hasAt(auth.grants, row.unit_id, 'applications.reverse');
    const reasonOf = (e: { applicationId: string; detailSealed: Uint8Array | null } | undefined): string | null =>
      e && canDecide ? this.reason(tenantId, row.person_id, e) : null;

    let changes: string[] = [];
    const replaceable =
      ACCEPTED.includes(row.state) &&
      !row.reversed_at &&
      !row.substitution &&
      !outbox.some((o) => o.kind === 'replace');
    if (replaceable) {
      const accepted = await this.assembler.accepted(tx, { tenantId, applicationId: id, patientId: row.person_id });
      const current = await this.assembler.read(tx, { tenantId, applicationId: id });
      if (accepted) changes = riaChanges(accepted, riaContent(current));
      // Sem cadastro corrigido ainda cabe retificar o contexto (grupo, condição maternal): a tela mostra o que muda.
      if (canDecide) actions.push('replace');
    }

    const previous =
      row.state === 'previous_record' && row.previous_id
        ? await tx.vaccineApplication.findUnique({ where: { id: row.previous_id }, select: { id: true, unitId: true } })
        : null;
    return {
      item: this.item(auth, row, now),
      recordedAt: row.created_at.toISOString(),
      route: row.route as VaccineRoute,
      site: row.site as ApplicationSite,
      lotExpiresOn: row.lot_expires_on.toISOString().slice(0, 10),
      manufacturer: row.manufacturer,
      environment: (row.environment as OfficialRecordEnvironment | null) ?? this.provider.environment,
      channel: channel.state,
      attempts: outbox.reduce((sum, o) => sum + o.attempts, 0),
      lastAttemptAt: row.last_attempt_at?.toISOString() ?? null,
      localId: originalId,
      externalId: row.external_id,
      issues,
      canCompleteContext:
        row.state === 'missing_data' && issues.some((i) => i.target === 'context') && this.isApplicator(auth, row),
      needsLeprosyContact: await this.isBcg(tx, row),
      events: timeline(row, outbox, events, names, reasonOf),
      versions: versions.map((v, i): OfficialRecordVersion => ({
        number: v.number,
        externalId: v.externalId,
        replacesExternalId: v.replacesExternalId,
        environment: v.environment as OfficialRecordEnvironment,
        confirmedAt: v.confirmedAt.toISOString(),
        reason: reasonOf(replaced.find((e) => e.outboxId === v.outboxId)),
        status: i < versions.length - 1 ? 'replaced' : excluded > 0 ? 'excluded' : 'current',
      })),
      actions,
      changes,
      // O anterior pode ser de uma unidade que esta pessoa não lê: aí ela não recebe nem o número.
      previousApplicationId: previous && hasAt(auth.grants, previous.unitId, 'applications.read') ? previous.id : null,
      correctedById: row.state === 'corrected' ? row.corrected_by : null,
    };
  }

  private async isBcg(tx: TenantTransactionClient, row: OfficialRecordRow): Promise<boolean> {
    const product = await tx.vaccineProduct.findUniqueOrThrow({
      where: { id: row.product_id },
      select: { sipniCode: true, vaccine: { select: { sipniCode: true } } },
    });
    return (product.sipniCode ?? product.vaccine.sipniCode) === RNDS_LEPROSY_CONTACT_CODE;
  }
}

interface OutboxLike {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly externalId: string | null;
  readonly replacesExternalId: string | null;
  readonly confirmedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly lastErrorCode: string | null;
}
interface EventLike {
  readonly applicationId: string;
  readonly outboxId: string;
  readonly kind: string;
  readonly occurredAt: Date;
  readonly actorUserId: string | null;
  readonly code: string | null;
  readonly httpStatus: number | null;
  readonly externalId: string | null;
  readonly decision: string | null;
  readonly detailSealed: Uint8Array | null;
}

const KIND_WORDS: Record<string, { confirmed: string; rejected: string }> = {
  register: { confirmed: 'Confirmado pela RNDS', rejected: 'Registro recusado' },
  replace: { confirmed: 'Retificação confirmada pela RNDS', rejected: 'Retificação recusada' },
  cancel: { confirmed: 'Exclusão confirmada pela RNDS', rejected: 'Exclusão recusada' },
};
const CONFIRMED_BY: Record<string, string> = {
  simulated: 'Envio simulado, sem valor oficial',
  homologation: 'Aceito em homologação, sem valor oficial',
};

/** A sequência do que aconteceu, da aplicação à última resposta. Linhas antigas sem evento mostram o que a fila guardou. */
function timeline(
  row: OfficialRecordRow,
  outbox: readonly OutboxLike[],
  events: readonly EventLike[],
  names: ReadonlyMap<string, string>,
  reasonOf: (event: EventLike) => string | null,
): OfficialRecordEvent[] {
  const list: OfficialRecordEvent[] = [
    {
      at: row.applied_at.toISOString(),
      kind: 'applied',
      title: 'Dose aplicada',
      detail: null,
      actor: row.vaccinator_name,
    },
    {
      at: row.created_at.toISOString(),
      kind: 'queued',
      title: 'Registro guardado para envio',
      detail: null,
      actor: null,
    },
  ];
  if (row.reversed_at)
    list.push({
      at: row.reversed_at.toISOString(),
      kind: 'reversed',
      title: row.corrected_by ? 'Registro corrigido na Central de Vacinação' : 'Aplicação estornada no CRM',
      detail: null,
      actor: null,
    });
  // A correção que saiu como retificação do registro original (ADR-0072) fala como retificação.
  const wordsOf = (o: OutboxLike | undefined) =>
    KIND_WORDS[o?.kind === 'register' && o.replacesExternalId ? 'replace' : (o?.kind ?? 'register')]!;
  const byId = new Map(outbox.map((o) => [o.id, o]));
  for (const e of events) {
    const words = wordsOf(byId.get(e.outboxId));
    const [code] = (e.code ?? '').split(':');
    const reason = code ? rndsIssue(code).message : null;
    const actor = e.actorUserId ? (names.get(e.actorUserId) ?? null) : null;
    const base = { at: e.occurredAt.toISOString(), actor };
    switch (e.kind) {
      case 'confirmed':
        list.push({
          ...base,
          kind: 'confirmed',
          title: (row.environment && CONFIRMED_BY[row.environment]) ?? words.confirmed,
          detail: e.externalId ? `Identificador ${e.externalId}` : null,
        });
        break;
      case 'rejected':
        list.push({ ...base, kind: 'rejected', title: words.rejected, detail: reason });
        break;
      case 'postponed':
        list.push({ ...base, kind: 'postponed', title: 'Nova tentativa programada', detail: reason });
        break;
      case 'uncertain':
        list.push({ ...base, kind: 'uncertain', title: 'Resultado em conferência', detail: reason });
        break;
      case 'blocked':
        list.push({ ...base, kind: 'blocked', title: 'Envio da unidade parado', detail: reason });
        break;
      case 'resumed':
        list.push({
          ...base,
          kind: 'resumed',
          title:
            {
              CADASTRO: 'Cadastro corrigido, envio retomado',
              CONSULTA: 'Consulta pedida',
              CONTEXTO: 'Atendimento completado, envio retomado',
            }[code ?? ''] ?? 'Envio retomado',
          detail: null,
        });
        break;
      case 'decision':
        list.push({
          ...base,
          kind: 'decision',
          title: DECISION_TITLES[e.decision ?? ''] ?? 'Decisão registrada',
          detail: reasonOf(e),
        });
        break;
      case 'unchanged':
        list.push({
          ...base,
          kind: 'unchanged',
          title: 'Nada a enviar',
          detail: 'A correção não mudou nenhum dado oficial: a RNDS já tem o registro certo.',
        });
        break;
    }
  }
  for (const o of outbox) {
    if (events.some((e) => e.outboxId === o.id && ['confirmed', 'rejected', 'postponed', 'uncertain'].includes(e.kind)))
      continue;
    const words = wordsOf(o);
    if (o.confirmedAt)
      list.push({
        at: o.confirmedAt.toISOString(),
        kind: 'confirmed',
        title: (row.environment && CONFIRMED_BY[row.environment]) ?? words.confirmed,
        detail: o.externalId ? `Identificador ${o.externalId}` : null,
        actor: null,
      });
    else if (o.lastErrorCode && o.status === 'error')
      list.push({
        at: o.updatedAt.toISOString(),
        kind: 'rejected',
        title: words.rejected,
        detail: rndsIssue(o.lastErrorCode).message,
        actor: null,
      });
  }
  return list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
