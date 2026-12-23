import { Inject, Injectable } from '@nestjs/common';
import {
  OFFICIAL_RECORD_REVIEW_CODES,
  type OfficialRecordEnvironment,
  type OfficialRecordItem,
  type OfficialRecordKind,
  type OfficialRecordListQuerySchema,
  type OfficialRecordPage,
  type OfficialRecordRetryRequest,
  type OfficialRecordRetryResponse,
  type OfficialRecordStatus,
  type OfficialRecordSummary,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { sql } from '../../core/db/sql.js';
import { requireUnit } from '../stock/stock-reads.service.js';
import { officialEventAtSql } from './official-records-query.js';
import { RNDS_PROVIDER, type RndsProvider } from './rnds-provider.js';

export type OfficialRecordListInput = z.output<typeof OfficialRecordListQuerySchema>;

interface Row {
  id: string;
  kind: string;
  status: string;
  environment: string | null;
  external_id: string | null;
  attempts: number;
  last_error_code: string | null;
  last_error_message: string | null;
  confirmed_at: Date | null;
  updated_at: Date;
  decision: string | null;
  register_confirmed: boolean;
  application_id: string;
  applied_at: Date;
  deadline_at: Date;
  deadline_hours: number;
  next_attempt_at: Date;
  processing_started_at: Date | null;
  last_attempt_at: Date | null;
  missing: string[];
  person_id: string;
  person_name: string;
  vaccine_id: string;
  vaccine_name: string;
  vaccinator_id: string;
  vaccinator_name: string;
}

const UNCONFIRMED = ['pending', 'processing', 'error'];

/**
 * Envio à RNDS, F3 (`.ai/architecture/M08-datasus.md`): o painel anterior, uma linha por envio (lista, contagens e o
 * reprocessar em lote). A tela nova usa `OfficialRecordsWorkspaceService` sobre a mesma fila (ADR-0066). A lista traz o nome da pessoa e a vacina (dado de saúde): leitura auditada, sem o nome no
 * evento.
 */
@Injectable()
export class OfficialRecordsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    @Inject(RNDS_PROVIDER) private readonly provider: RndsProvider,
  ) {}

  async list(auth: RequestAuth, client: ClientInfo, query: OfficialRecordListInput): Promise<OfficialRecordPage> {
    const unit = requireUnit(auth, query.unitId, 'applications.read', 'ver os envios oficiais');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('official_records', owner, query.cursor) : null;
    const now = this.clock.now();
    const late = query.late === 'true';
    return this.db.run(async (tx) => {
      const { timezone } = await tx.unit.findUniqueOrThrow({ where: { id: unit.id }, select: { timezone: true } });
      const rows = await tx.$queryRaw<Row[]>`
        SELECT d.id, d.kind, d.status, d.environment, d.external_id, d.attempts, d.last_error_code,
               d.last_error_message, d.confirmed_at, d.updated_at, d.decision,
               EXISTS (SELECT 1 FROM rnds_outbox r WHERE r.tenant_id = d.tenant_id AND r.application_id = d.application_id
                         AND r.kind = 'register' AND r.status = 'confirmed') AS register_confirmed,
               a.id AS application_id, a.applied_at,
               d.next_attempt_at, d.processing_started_at, d.last_attempt_at, d.deadline_hours,
               timing.event_at + d.deadline_hours * interval '1 hour' AS deadline_at,
               array_remove(ARRAY[
                 CASE WHEN p.cpf_ciphertext IS NULL AND p.cns_ciphertext IS NULL THEN 'CPF ou CNS do paciente' END,
                 CASE WHEN d.context_sealed IS NULL THEN 'grupo de atendimento e condição maternal' END,
                 CASE WHEN un.cnes IS NULL THEN 'CNES da unidade' END,
                 CASE WHEN a.vaccinator_cns_ciphertext IS NULL THEN 'CNS do vacinador na aplicação' END,
                 CASE WHEN coalesce(vp.sipni_code, v.sipni_code) IS NULL THEN 'código SI-PNI da vacina' END,
                 CASE WHEN vp.rnds_manufacturer_code IS NULL THEN 'código do fabricante' END
               ], NULL) AS missing,
               p.id AS person_id, COALESCE(p.social_name, p.full_name) AS person_name,
               v.id AS vaccine_id, v.name AS vaccine_name, u.id AS vaccinator_id, u.name AS vaccinator_name
          FROM rnds_outbox d
          JOIN vaccine_applications a ON a.tenant_id = d.tenant_id AND a.id = d.application_id
          CROSS JOIN LATERAL (SELECT ${officialEventAtSql(sql`d`, this.provider.environment, sql`d.created_at`)} AS event_at) timing
          JOIN units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
          JOIN vaccine_products vp ON vp.tenant_id = a.tenant_id AND vp.id = a.product_id
          JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_person_id
          JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
          JOIN users u ON u.tenant_id = a.tenant_id AND u.id = a.applied_by
         WHERE d.unit_id = ${unit.id}::uuid
           AND (${query.status ?? null}::text IS NULL OR d.status = ${query.status ?? null})
           AND (${query.kind ?? null}::text IS NULL OR d.kind = ${query.kind ?? null})
           AND (NOT ${late} OR (d.status = ANY(${UNCONFIRMED}::text[]) AND timing.event_at + d.deadline_hours * interval '1 hour' <= ${now}))
           AND (${query.from ?? null}::date IS NULL OR (a.applied_at AT TIME ZONE ${timezone})::date >= ${query.from ?? null}::date)
           AND (${query.to ?? null}::date IS NULL OR (a.applied_at AT TIME ZONE ${timezone})::date <= ${query.to ?? null}::date)
           AND (${after?.name ?? null}::timestamptz IS NULL
                OR (a.applied_at, d.id) < (${after?.name ?? null}::timestamptz, ${after?.id ?? null}::uuid))
         ORDER BY a.applied_at DESC, d.id DESC
         LIMIT ${query.limit + 1}`;
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('official_records', owner, { name: last.applied_at.toISOString(), id: last.id }),
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'application.official_records_listed',
          entityType: 'unit',
          entityId: unit.id,
          entityLabel: unit.name,
          changes: {
            status: query.status ?? null,
            kind: query.kind ?? null,
            late,
            from: query.from ?? null,
            to: query.to ?? null,
            count: page.items.length,
          },
        },
        tx,
      );
      return {
        items: page.items.map((r) => toItem(r, now, this.provider.name !== 'disabled')),
        nextCursor: page.nextCursor,
      };
    });
  }

  async summary(auth: RequestAuth, unitId: string): Promise<OfficialRecordSummary> {
    const unit = requireUnit(auth, unitId, 'applications.read', 'ver os envios oficiais');
    return this.db.run(async (tx) => {
      const now = this.clock.now();
      const [row] = await tx.$queryRaw<
        {
          pending: number;
          processing: number;
          error: number;
          confirmed: number;
          skipped: number;
          late: number;
          oldest: Date | null;
          review: number;
          simulated: number;
          homologation: number;
          due_soon: number;
        }[]
      >`
        SELECT count(*) FILTER (WHERE d.status = 'pending')::int AS pending,
               count(*) FILTER (WHERE d.status = 'processing')::int AS processing,
               count(*) FILTER (WHERE d.status = 'error')::int AS error,
               count(*) FILTER (WHERE d.status = 'confirmed')::int AS confirmed,
               count(*) FILTER (WHERE d.status = 'confirmed' AND d.environment = 'simulated')::int AS simulated,
               count(*) FILTER (WHERE d.status = 'confirmed' AND d.environment = 'homologation')::int AS homologation,
               count(*) FILTER (WHERE d.status IN ('error','pending') AND d.last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]))::int AS review,
               count(*) FILTER (WHERE d.status = ANY(${UNCONFIRMED}::text[])
                   AND timing.event_at + d.deadline_hours * interval '1 hour' > ${now}
                   AND timing.event_at + d.deadline_hours * interval '1 hour' <= ${now}::timestamptz +
                     CASE WHEN d.deadline_hours = 360 THEN interval '24 hours' ELSE interval '2 hours' END)::int AS due_soon,
               count(*) FILTER (WHERE d.status = 'skipped')::int AS skipped,
               count(*) FILTER (WHERE d.status = ANY(${UNCONFIRMED}::text[]) AND timing.event_at + d.deadline_hours * interval '1 hour' <= ${now})::int AS late,
               min(timing.event_at) FILTER (WHERE d.status = ANY(${UNCONFIRMED}::text[])) AS oldest
          FROM rnds_outbox d
          JOIN vaccine_applications a ON a.tenant_id = d.tenant_id AND a.id = d.application_id
          CROSS JOIN LATERAL (SELECT ${officialEventAtSql(sql`d`, this.provider.environment, sql`d.created_at`)} AS event_at) timing
         WHERE d.unit_id = ${unit.id}::uuid`;
      return {
        pending: row?.pending ?? 0,
        processing: row?.processing ?? 0,
        error: row?.error ?? 0,
        confirmed: row?.confirmed ?? 0,
        skipped: row?.skipped ?? 0,
        simulated: row?.simulated ?? 0,
        homologation: row?.homologation ?? 0,
        review: row?.review ?? 0,
        dueSoon: row?.due_soon ?? 0,
        provider: this.provider.name,
        late: row?.late ?? 0,
        oldestUnconfirmedAt: row?.oldest ? row.oldest.toISOString() : null,
      };
    });
  }

  /** Devolve à fila os envios com erro; os demais ficam como estão. Envio de outra unidade ou rede: 404. */
  async retry(
    auth: RequestAuth,
    client: ClientInfo,
    input: OfficialRecordRetryRequest,
  ): Promise<OfficialRecordRetryResponse> {
    const unit = requireUnit(auth, input.unitId, 'applications.write', 'reprocessar os envios oficiais');
    const ids = [...new Set(input.outboxIds)];
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          kind: string;
          status: string;
          attempts: number;
          application_id: string;
          last_error_code: string | null;
        }[]
      >`
        SELECT id, kind, status, attempts, application_id, last_error_code FROM rnds_outbox
         WHERE id = ANY(${ids}::uuid[]) AND unit_id = ${unit.id}::uuid
         ORDER BY id FOR UPDATE`;
      if (rows.length !== ids.length) throw new ProblemException('resource.not_found');
      const now = this.clock.now();
      let retried = 0;
      for (const r of rows.filter(
        (x) => x.status === 'error' && !OFFICIAL_RECORD_REVIEW_CODES.includes(x.last_error_code ?? ''),
      )) {
        await tx.rndsOutbox.update({
          where: { id: r.id },
          data: { status: 'pending', nextAttemptAt: now, updatedAt: now, failures: 0 },
        });
        await this.recordRetry(tx, auth, client, unit, r);
        retried += 1;
      }
      return { retried, skipped: rows.length - retried };
    });
  }

  private async recordRetry(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unit: { id: string; name: string },
    r: { kind: string; attempts: number; application_id: string },
  ) {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: unit.id,
        unitName: unit.name,
        action: 'application.official_record_retried',
        entityType: 'vaccine_application',
        entityId: r.application_id,
        changes: { kind: r.kind, attempts: r.attempts, batch: true },
      },
      tx,
    );
  }
}

function toItem(r: Row, now: Date, active: boolean): OfficialRecordItem {
  const open = UNCONFIRMED.includes(r.status);
  const remainingMs = r.deadline_at.getTime() - now.getTime();
  return {
    outboxId: r.id,
    kind: r.kind as OfficialRecordKind,
    status: r.status as OfficialRecordStatus,
    environment: r.environment as OfficialRecordEnvironment | null,
    externalId: r.external_id,
    attempts: r.attempts,
    error: r.last_error_code ? { code: r.last_error_code, message: r.last_error_message ?? '' } : null,
    resolution:
      r.status !== 'skipped' ? null : r.decision === 'external' ? 'external' : r.decision === 'keep' ? 'kept' : null,
    awaitingDecision: r.kind === 'cancel' && r.status === 'pending' && r.decision === null && r.register_confirmed,
    late: open && remainingMs <= 0,
    dueSoon: open && remainingMs > 0 && remainingMs <= (r.deadline_hours === 360 ? 24 : 2) * 3_600_000,
    deadlineAt: r.deadline_at.toISOString(),
    nextAttemptAt: active && r.status === 'pending' ? r.next_attempt_at.toISOString() : null,
    lastAttemptAt:
      (
        r.last_attempt_at ??
        r.processing_started_at ??
        r.confirmed_at ??
        (r.status === 'error' ? r.updated_at : null)
      )?.toISOString() ?? null,
    missing: open && r.kind === 'register' ? r.missing : [],
    applicationId: r.application_id,
    appliedAt: r.applied_at.toISOString(),
    patient: { personId: r.person_id, name: r.person_name },
    vaccine: { id: r.vaccine_id, name: r.vaccine_name },
    vaccinator: { id: r.vaccinator_id, name: r.vaccinator_name },
    confirmedAt: r.confirmed_at ? r.confirmed_at.toISOString() : null,
    updatedAt: r.updated_at.toISOString(),
  };
}
