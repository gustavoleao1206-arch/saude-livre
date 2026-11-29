import { Injectable } from '@nestjs/common';
import type { AuditAction, AuditEntityType, AuditOutcome } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { ClockService } from '../clock/clock.service.js';
import { type ClientInfo, ipHint } from '../http/client-info.js';
import { TenantDb } from '../tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';
import { clip, maskChanges } from './masking.js';

/** Evento de auditoria (M01, seção 2.4.10). Nunca inclua senha, token ou código. */
export interface AuditEntry {
  readonly tenantId: string;
  readonly action: AuditAction;
  readonly outcome: AuditOutcome;
  readonly actorUserId?: string | null;
  readonly actorSessionId?: string | null;
  /** Unidade do evento; o nome é gravado junto (consultado se não for informado). */
  readonly unitId?: string | null;
  readonly unitName?: string | null;
  readonly entityType?: AuditEntityType | null;
  readonly entityId?: string | null;
  /** Rótulo de exibição do alvo, já sem dado sensível (ex.: nome do usuário, código da unidade). */
  readonly entityLabel?: string | null;
  /**
   * Antes/depois ou contexto; mascarado antes de gravar pela lista de campos permitidos da ação
   * (`AUDIT_CHANGE_FIELDS` em masking.ts — campo fora da lista vira `[oculto]`).
   */
  readonly changes?: Record<string, unknown> | null;
  readonly client?: ClientInfo | null;
}

/**
 * Grava eventos no livro-razão de auditoria (append-only: o papel da aplicação só tem
 * INSERT/SELECT e um gatilho recusa UPDATE/DELETE).
 *
 * Com `tx`, o evento entra na MESMA transação da operação auditada (some junto se ela for
 * desfeita). Sem `tx`, abre uma transação própria no tenant do evento — use esse caminho para
 * registrar falhas e negações ANTES de lançar o erro, fora da transação que será desfeita.
 */
@Injectable()
export class AuditService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  async record(entry: AuditEntry, tx?: TenantTransactionClient): Promise<void> {
    const write = async (client: TenantTransactionClient): Promise<void> => {
      let unitName = entry.unitName ?? null;
      // Revisão da 4b (S8): o CNPJ da unidade entra em todo evento com unidade.
      let legalEntityId: string | null = null;
      if (entry.unitId) {
        const unit = await client.unit.findUnique({
          where: { id: entry.unitId },
          select: { name: true, legalEntityId: true },
        });
        if (unitName === null) unitName = unit?.name ?? null;
        legalEntityId = unit?.legalEntityId ?? null;
      }
      const changes = maskChanges(entry.action, entry.changes);
      await client.auditEvent.create({
        data: {
          tenantId: entry.tenantId,
          occurredAt: this.clock.now(),
          action: entry.action,
          outcome: entry.outcome,
          actorUserId: entry.actorUserId ?? null,
          actorSessionId: entry.actorSessionId ?? null,
          // Unidade sem nome resolvido (ex.: apagada) não entra: o CHECK exige o nome com o id.
          unitId: unitName === null ? null : (entry.unitId ?? null),
          unitName: clip(unitName, 120),
          legalEntityId: unitName === null ? null : legalEntityId,
          entityType: entry.entityType ?? null,
          entityId: clip(entry.entityId, 100),
          entityLabel: clip(entry.entityLabel, 200),
          ipHint: ipHint(entry.client?.ip),
          userAgent: entry.client?.userAgent ?? null,
          requestId: entry.client?.requestId ?? null,
          ...(changes === null ? {} : { changes: changes as Prisma.InputJsonObject }),
        },
      });
    };
    if (tx) return write(tx);
    return this.db.runAs({ tenantId: entry.tenantId, userId: entry.actorUserId ?? null }, write);
  }
}
