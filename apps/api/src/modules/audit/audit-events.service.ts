import { Injectable } from '@nestjs/common';
import {
  AUDIT_MAX_RANGE_DAYS,
  type AuditAction,
  type AuditEntityType,
  type AuditEventListQueryParsed,
  type AuditEventPage,
  type AuditOutcome,
} from '@sl/contracts';
import { effectivePermissions } from '../../core/access/effective-permissions.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { decodeAuditCursor, encodeCursor, pageFrom } from '../../core/pagination/cursor.js';
import { isUuid } from '../../core/tenancy/tenant-context.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';

const DAY_MS = 86_400_000;

interface EventRow {
  id: string;
  occurred_at: Date;
  /** `occurred_at` com microssegundos (UTC), só para o cursor. */
  cursor_at: string;
  action: string;
  outcome: string;
  actor_user_id: string | null;
  actor_name: string | null;
  unit_id: string | null;
  unit_name: string | null;
  entity_type: string | null;
  entity_id: string | null;
  entity_label: string | null;
  ip_hint: string | null;
  request_id: string | null;
  changes: unknown;
}

/**
 * Período da consulta (M01 4.3): sem `to`, vale o momento atual; sem `from`, os 366 dias antes
 * de `to`. A API repete a validação do contrato depois de completar o período (o contrato só
 * compara quando os dois vêm na query).
 */
export function auditPeriod(
  query: Pick<AuditEventListQueryParsed, 'from' | 'to'>,
  now: Date,
): { from: Date; to: Date } {
  const to = query.to ? new Date(query.to) : now;
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - AUDIT_MAX_RANGE_DAYS * DAY_MS);
  if (from > to) {
    throw new ProblemException('validation_failed', {
      errors: [
        query.to
          ? { path: 'to', message: 'A data final deve ser igual ou posterior à inicial' }
          : { path: 'from', message: 'A data inicial não pode ser posterior ao momento atual' },
      ],
    });
  }
  if (to.getTime() - from.getTime() > AUDIT_MAX_RANGE_DAYS * DAY_MS) {
    throw new ProblemException('validation_failed', {
      errors: [
        { path: query.to ? 'to' : 'from', message: `O período deve ter no máximo ${AUDIT_MAX_RANGE_DAYS} dias` },
      ],
    });
  }
  return { from, to };
}

/**
 * Consulta da auditoria (M01 4.3) — `admin.audit.read` de rede (guard no controller). Livro-razão
 * append-only: o cursor `(occurred_at, id)` em ordem decrescente é estável (eventos novos entram
 * só no topo; nenhuma linha muda ou some).
 */
@Injectable()
export class AuditEventsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, query: AuditEventListQueryParsed): Promise<AuditEventPage> {
    const { from, to } = auditPeriod(query, this.clock.now());
    const after = query.cursor ? decodeAuditCursor(query.cursor) : null;
    const tenantId = auth.session.tenantId;
    // `entity_id` é texto (gravado na forma canônica): um UUID digitado em maiúsculas também acha.
    const entityId =
      query.entityId !== undefined && isUuid(query.entityId) ? query.entityId.toLowerCase() : query.entityId;
    // Filtros opcionais como parâmetros (`$n IS NULL OR ...`): consulta fixa, sem SQL montado.
    const rows = await this.db.run(
      (tx) =>
        tx.$queryRaw<EventRow[]>`
        SELECT e.id, e.occurred_at,
               to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
               e.action, e.outcome, e.actor_user_id, u.name AS actor_name, e.unit_id, e.unit_name,
               e.entity_type, e.entity_id, e.entity_label, e.ip_hint, e.request_id, e.changes
        FROM audit_events AS e
        LEFT JOIN users AS u ON u.tenant_id = e.tenant_id AND u.id = e.actor_user_id
        WHERE e.tenant_id = ${tenantId}::uuid
          AND e.occurred_at >= ${from} AND e.occurred_at <= ${to}
          AND (${query.action ?? null}::text IS NULL OR e.action = ${query.action ?? null}::text)
          AND (${query.outcome ?? null}::text IS NULL OR e.outcome = ${query.outcome ?? null}::text)
          AND (${query.actorUserId ?? null}::uuid IS NULL OR e.actor_user_id = ${query.actorUserId ?? null}::uuid)
          AND (${query.unitId ?? null}::uuid IS NULL OR e.unit_id = ${query.unitId ?? null}::uuid)
          AND (${query.entityType ?? null}::text IS NULL OR e.entity_type = ${query.entityType ?? null}::text)
          AND (${entityId ?? null}::text IS NULL OR e.entity_id = ${entityId ?? null}::text)
          AND (${after?.occurredAt ?? null}::timestamptz IS NULL
               OR (e.occurred_at, e.id) < (${after?.occurredAt ?? null}::timestamptz, ${after?.id ?? null}::uuid))
        ORDER BY e.occurred_at DESC, e.id DESC
        LIMIT ${query.limit + 1}`,
    );
    const page = pageFrom(rows, query.limit, (last) => encodeCursor('audit', [last.cursor_at, last.id]));
    // O nome exibido só na consulta de UM cadastro ("quem abriu este cadastro"); nas listas gerais,
    // "Paciente" (a auditoria não pode virar uma listagem dos nomes da base, S3).
    const patientLabel =
      entityId !== undefined && query.entityType === 'patient'
        ? await this.patientLabels(auth, page.items)
        : (id: string | null) => (id ? 'Paciente' : null);
    return {
      items: page.items.map((row) => ({
        id: row.id,
        occurredAt: row.occurred_at.toISOString(),
        action: row.action as AuditAction,
        outcome: row.outcome as AuditOutcome,
        actor: row.actor_user_id === null ? null : { userId: row.actor_user_id, name: row.actor_name ?? '' },
        unitId: row.unit_id,
        unitName: row.unit_name,
        entityType: row.entity_type as AuditEntityType | null,
        entityId: row.entity_id,
        entityLabel: row.entity_type === 'patient' ? patientLabel(row.entity_id) : row.entity_label,
        ipHint: row.ip_hint,
        requestId: row.request_id,
        changes:
          row.changes !== null && typeof row.changes === 'object' && !Array.isArray(row.changes)
            ? (row.changes as Record<string, unknown>)
            : null,
      })),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * (M02 2.4.11) A trilha imutável não guarda o nome do paciente: a leitura mostra o nome EXIBIDO de
   * agora, só para quem tem `patients.read` na unidade da requisição; os demais veem "Paciente".
   * Assim a anonimização futura do cadastro também anonimiza a trilha.
   */
  private async patientLabels(
    auth: RequestAuth,
    rows: readonly Pick<EventRow, 'entity_type' | 'entity_id'>[],
  ): Promise<(id: string | null) => string | null> {
    const ids = [...new Set(rows.flatMap((r) => (r.entity_type === 'patient' && r.entity_id ? [r.entity_id] : [])))];
    if (ids.length === 0) return () => null;
    const unitId = auth.requestUnitId ?? auth.activeUnitId;
    if (!effectivePermissions(auth.grants, unitId).includes('patients.read')) return (id) => (id ? 'Paciente' : null);
    const people = await this.db.run((tx) =>
      tx.patient.findMany({
        where: { id: { in: ids.filter(isUuid) } },
        select: { id: true, fullName: true, socialName: true },
      }),
    );
    const names = new Map(people.map((p) => [p.id, p.socialName ?? p.fullName]));
    return (id) => (id ? (names.get(id) ?? 'Paciente') : null);
  }
}
