import { Injectable } from '@nestjs/common';
import type {
  ProfessionalRegistry,
  ReactionCreateRequestSchema,
  ReactionDetail,
  ReactionEntry,
  ReactionEntryKind,
  ReactionEntryRequestSchema,
  ReactionFilters,
  ReactionNotification,
  ReactionPage,
  ReactionSeverity,
  ReactionStatus,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { PiiCipher } from '../../../core/crypto/pii.js';
import { joinSql, type Sql, sql } from '../../../core/db/sql.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { dateColumn, isoDateOf, todayIn } from '../../patients/patient-rules.js';
import { PatientsService } from '../../patients/patients.service.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { clinicalUnits, fieldError, idsOf, readsText, scopeOf, zoneOf } from './center-access.js';
import { registryOf, requireRegistry } from './clinical-registry.js';
import { containsText, lookupIsolation, parseSearch, searchFilter } from './person-search.js';
import { unwrapLookup, VaccinationQueueService } from './queue.service.js';
import { type ReactionSqlRow, reactionRows, toReaction } from './reactions-sql.js';

export type ReactionCreateInput = z.output<typeof ReactionCreateRequestSchema>;
export type ReactionEntryInput = z.output<typeof ReactionEntryRequestSchema>;
type State = Omit<ReactionCreateInput, 'applicationId'>;

const TOLERANCE_MS = 5 * 60_000;

/**
 * Reações e intercorrências depois da vacina (ADR-0068). O caso aponta a aplicação; cada anotação leva a situação inteira
 * e nunca muda. Os textos são cifrados e só quem aplica ou corrige na unidade os lê. Registrar não mexe no estoque, na
 * dose nem no envio ao DataSUS, e não notifica o e-SUS: a notificação oficial é feita pela equipe e anotada aqui.
 */
@Injectable()
export class ReactionsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly pii: PiiCipher,
    private readonly patients: PatientsService,
    private readonly queue: VaccinationQueueService,
  ) {}

  async query(auth: RequestAuth, client: ClientInfo, input: ReactionFilters): Promise<ReactionPage> {
    const scope = scopeOf(clinicalUnits(auth), input.unitId);
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const owner = { tenantId, userId: auth.user.id };
    const after = input.cursor ? this.cursors.decodeName('adverse_events', owner, input.cursor) : null;
    const search = parseSearch(input.search, this.queue.cpfIndexFor(auth, tenantId));
    const outcome = await this.db.run(
      async (tx): Promise<{ ok: ReactionPage } | { limited: number }> => {
        if (search.byCpf) {
          const refused = await this.patients.guardLookup(tx, auth, client, true);
          if (refused) return refused;
        }
        const base: Sql[] = [sql`r.unit_id = ANY (${idsOf(scope)}::uuid[])`];
        const byText = searchFilter(search, sql`r.person_id`, null);
        if (byText) base.push(byText);
        if (input.lot) base.push(containsText(sql`r.lot_number`, input.lot));
        if (input.from) base.push(sql`(r.onset_at AT TIME ZONE r.timezone)::date >= ${input.from}::date`);
        if (input.to) base.push(sql`(r.onset_at AT TIME ZONE r.timezone)::date <= ${input.to}::date`);
        const common = joinSql(base, ' AND ');
        const own: Sql[] = [sql`true`];
        if (input.status) own.push(sql`r.status = ${input.status}`);
        if (input.severity) own.push(sql`r.severity = ${input.severity}`);
        if (input.followUpDue) own.push(sql`r.follow_up_late`);
        const position = after
          ? sql`AND (r.sort_key, r.id) < (${after.name}::text COLLATE "C", ${after.id}::uuid)`
          : sql``;
        const rows = await tx.$queryRaw<ReactionSqlRow[]>`
          ${reactionRows(now)}
          SELECT r.* FROM reactions r WHERE ${common} AND ${joinSql(own, ' AND ')} ${position}
           ORDER BY r.sort_key DESC, r.id DESC LIMIT ${input.limit + 1}`;
        const page = pageFrom(rows, input.limit, (last) =>
          this.cursors.encodeName('adverse_events', owner, { name: last.sort_key, id: last.id }),
        );
        let counts: ReactionPage['counts'] = null;
        if (!after) {
          const [row] = await tx.$queryRaw<NonNullable<ReactionPage['counts']>[]>`
            ${reactionRows(now)}
            SELECT count(*) FILTER (WHERE r.status = 'open')::int AS open,
                   count(*) FILTER (WHERE r.status = 'closed')::int AS closed,
                   count(*) FILTER (WHERE r.follow_up_late)::int AS "followUpDue",
                   count(*) FILTER (WHERE r.status = 'open' AND r.severity = 'serious')::int AS serious
              FROM reactions r WHERE ${common}`;
          counts = row ?? { open: 0, closed: 0, followUpDue: 0, serious: 0 };
        }
        if (search.byCpf) {
          await this.patients.recordLookup(tx, auth, client, {
            byIdentifier: true,
            results: page.items.length,
            truncated: page.nextCursor !== null,
          });
        }
        return {
          ok: {
            today: todayIn(zoneOf(scope), now),
            items: page.items.map(toReaction),
            nextCursor: page.nextCursor,
            counts,
          },
        };
      },
      { isolationLevel: lookupIsolation(search) },
    );
    return unwrapLookup(outcome);
  }

  async detail(auth: RequestAuth, client: ClientInfo, id: string): Promise<ReactionDetail> {
    return this.db.run(
      async (tx) => {
        const view = await this.view(tx, auth, id);
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: view.unit.id,
            unitName: view.unit.name,
            action: 'adverse_event.viewed',
            entityType: 'adverse_event',
            entityId: id,
            entityLabel: view.vaccineName,
            changes: {},
          },
          tx,
        );
        return view;
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async create(auth: RequestAuth, client: ClientInfo, input: ReactionCreateInput): Promise<ReactionDetail> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      // A aplicação fica travada para leitura: uma correção ao mesmo tempo espera, e a reação nasce no registro que vale.
      const [application] = await tx.$queryRaw<
        {
          id: string;
          unit_id: string;
          patient_person_id: string;
          applied_at: Date;
          reversed_at: Date | null;
          timezone: string;
        }[]
      >`
        SELECT a.id, a.unit_id, a.patient_person_id, a.applied_at, a.reversed_at, u.timezone FROM vaccine_applications a
          JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
         WHERE a.id = ${input.applicationId}::uuid FOR UPDATE OF a`;
      if (!application || !hasAt(auth.grants, application.unit_id, 'applications.write')) {
        throw new ProblemException('resource.not_found');
      }
      // Estornada ou substituída por uma correção: a reação entra no registro que vale.
      if (application.reversed_at) throw new ProblemException('application.already_reversed');
      const registry = await requireRegistry(tx, tenantId, auth.user.id);
      this.checkDates(input, { appliedAt: application.applied_at, timezone: application.timezone });
      const event = await tx.adverseEvent.create({
        data: {
          tenantId,
          unitId: application.unit_id,
          applicationId: application.id,
          patientPersonId: application.patient_person_id,
          createdBy: auth.user.id,
        },
        select: { id: true },
      });
      await this.append(tx, {
        tenantId,
        eventId: event.id,
        personId: application.patient_person_id,
        seq: 1,
        kind: 'report',
        status: 'open',
        state: input,
        by: auth.user.id,
        registry,
      });
      const view = await this.view(tx, auth, event.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: view.unit.id,
          unitName: view.unit.name,
          action: 'adverse_event.created',
          entityType: 'adverse_event',
          entityId: event.id,
          entityLabel: view.vaccineName,
          changes: { severity: input.severity, notification: input.notification },
        },
        tx,
      );
      return view;
    });
  }

  async addEntry(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ReactionEntryInput,
  ): Promise<ReactionDetail> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const event = await tx.adverseEvent.findUnique({
        where: { id },
        select: { id: true, unitId: true, patientPersonId: true },
      });
      if (!event || !hasAt(auth.grants, event.unitId, 'applications.write')) {
        throw new ProblemException('resource.not_found');
      }
      const registry = await requireRegistry(tx, tenantId, auth.user.id);
      // Uma anotação por vez no mesmo caso: a segunda pessoa lê a primeira antes de gravar.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:reaction:${tenantId}:${id}`}))`;
      const last = await tx.adverseEventEntry.findFirstOrThrow({
        where: { eventId: id },
        orderBy: { seq: 'desc' },
        select: { seq: true, status: true },
      });
      if (last.seq !== input.lastSeq) throw new ProblemException('reaction.changed');
      if (last.status === 'closed' && input.kind !== 'reopening' && input.kind !== 'correction') {
        throw fieldError('kind', 'O caso está encerrado. Reabra para continuar o acompanhamento.');
      }
      if (last.status === 'open' && input.kind === 'reopening') throw fieldError('kind', 'O caso já está aberto');
      const status: ReactionStatus =
        input.kind === 'closing' ? 'closed' : input.kind === 'reopening' ? 'open' : (last.status as ReactionStatus);
      if (status === 'closed' && input.followUpOn) {
        throw fieldError('followUpOn', 'O caso encerrado não tem próximo contato');
      }
      const current = await this.view(tx, auth, id);
      const unit = auth.units.find((u) => u.id === event.unitId)!;
      this.checkDates(input, { appliedAt: new Date(current.appliedAt), timezone: unit.timezone });
      await this.append(tx, {
        tenantId,
        eventId: id,
        personId: event.patientPersonId,
        seq: last.seq + 1,
        kind: input.kind,
        status,
        state: input,
        by: auth.user.id,
        registry,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'adverse_event.entry_added',
          entityType: 'adverse_event',
          entityId: id,
          entityLabel: current.vaccineName,
          changes: {
            kind: input.kind,
            seq: last.seq + 1,
            severity: input.severity,
            status,
            notification: input.notification,
          },
        },
        tx,
      );
      return this.view(tx, auth, id);
    });
  }

  private checkDates(state: State, application: { appliedAt: Date; timezone: string }): void {
    const now = this.clock.now();
    const today = todayIn(application.timezone, now);
    const onset = new Date(state.onsetAt).getTime();
    if (onset > now.getTime() + TOLERANCE_MS) throw fieldError('onsetAt', 'O início da reação não pode ser futuro');
    // No mesmo minuto vale: a tela informa a hora sem os segundos.
    if (onset < Math.floor(application.appliedAt.getTime() / 60_000) * 60_000) {
      throw fieldError('onsetAt', 'A reação não pode começar antes da aplicação');
    }
    if (state.followUpOn && state.followUpOn < today) {
      throw fieldError('followUpOn', 'O próximo contato não pode ser em um dia que já passou');
    }
    if (state.notifiedOn && state.notifiedOn > today) {
      throw fieldError('notifiedOn', 'O dia da notificação não pode ser futuro');
    }
    if (state.notificationProtocol && state.notification !== 'notified') {
      throw fieldError('notificationProtocol', 'O número só vale para o caso já notificado');
    }
  }

  private async append(
    tx: TenantTransactionClient,
    e: {
      tenantId: string;
      eventId: string;
      personId: string;
      seq: number;
      kind: ReactionEntryKind;
      status: ReactionStatus;
      state: State;
      by: string;
      registry: ProfessionalRegistry;
    },
  ): Promise<void> {
    const owner = { tenantId: e.tenantId, patientId: e.personId };
    await tx.adverseEventEntry.create({
      data: {
        tenantId: e.tenantId,
        eventId: e.eventId,
        patientPersonId: e.personId,
        seq: e.seq,
        kind: e.kind,
        onsetAt: new Date(e.state.onsetAt),
        severity: e.state.severity,
        status: e.status,
        followUpOn: e.state.followUpOn ? dateColumn(e.state.followUpOn) : null,
        notification: e.state.notification,
        notifiedOn: e.state.notifiedOn ? dateColumn(e.state.notifiedOn) : null,
        notificationProtocol: e.state.notificationProtocol,
        description: this.pii.sealNote(owner, 'adverse_event_note', e.state.description),
        conduct: e.state.conduct ? this.pii.sealNote(owner, 'adverse_event_note', e.state.conduct) : null,
        recordedBy: e.by,
        council: e.registry.council,
        number: e.registry.number,
        uf: e.registry.uf,
      },
    });
  }

  private async view(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<ReactionDetail> {
    const tenantId = auth.session.tenantId;
    const [row] = await tx.$queryRaw<ReactionSqlRow[]>`
      ${reactionRows(this.clock.now())} SELECT r.* FROM reactions r WHERE r.id = ${id}::uuid`;
    if (!row || !clinicalUnits(auth).some((u) => u.id === row.unit_id)) {
      throw new ProblemException('resource.not_found');
    }
    const canReadText = readsText(auth, row.unit_id);
    const entries = await tx.adverseEventEntry.findMany({ where: { eventId: id }, orderBy: { seq: 'desc' } });
    const names = new Map(
      (
        await tx.user.findMany({
          where: { id: { in: [...new Set(entries.map((e) => e.recordedBy))] } },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u.name]),
    );
    const open = (personId: string, sealed: Uint8Array | null) =>
      canReadText && sealed ? this.pii.openNote({ tenantId, patientId: personId }, 'adverse_event_note', sealed) : null;
    return {
      ...toReaction(row),
      entries: entries.map((e): ReactionEntry => ({
        seq: e.seq,
        kind: e.kind as ReactionEntryKind,
        onsetAt: e.onsetAt.toISOString(),
        severity: e.severity as ReactionSeverity,
        status: e.status as ReactionStatus,
        followUpOn: isoDateOf(e.followUpOn),
        notification: e.notification as ReactionNotification,
        notifiedOn: isoDateOf(e.notifiedOn),
        notificationProtocol: e.notificationProtocol,
        description: open(e.patientPersonId, e.description),
        conduct: open(e.patientPersonId, e.conduct),
        recorded: {
          at: e.recordedAt.toISOString(),
          userId: e.recordedBy,
          name: names.get(e.recordedBy) ?? '',
        },
        registry: { council: e.council, number: e.number, uf: e.uf } as ProfessionalRegistry,
      })),
      canReadText,
      canWrite:
        hasAt(auth.grants, row.unit_id, 'applications.write') &&
        (await registryOf(tx, tenantId, auth.user.id)) !== null,
    };
  }
}
