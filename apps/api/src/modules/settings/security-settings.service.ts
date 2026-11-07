import { Injectable } from '@nestjs/common';
import { type SecuritySettings, SecuritySettingsSchema, type UpdateSecuritySettingsRequest } from '@sl/contracts';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { validationProblem } from '../../core/errors/validation.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

const SELECT = { sessionIdleMinutes: true, sessionMaxHours: true, mfaReauthIdleHours: true } as const;

/**
 * Configurações de segurança do tenant (M01 2.4.7/2.4.8) — `admin.settings.manage` de rede.
 * Valem para as sessões e dispositivos confiáveis a partir da próxima renovação (as durações
 * máximas já emitidas não mudam).
 */
@Injectable()
export class SecuritySettingsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  async get(auth: RequestAuth): Promise<SecuritySettings> {
    return this.db.run((tx) => this.read(tx, auth.session.tenantId));
  }

  /**
   * Mescla com os valores ATUAIS (lidos sob lock da linha do tenant) e revalida o resultado com
   * `SecuritySettingsSchema`: enviar só `sessionMaxHours: 1` com inatividade atual de 120 min é
   * recusado em `sessionIdleMinutes`.
   */
  async update(auth: RequestAuth, client: ClientInfo, input: UpdateSecuritySettingsRequest): Promise<SecuritySettings> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      // `NO KEY UPDATE`: serializa as alterações sem bloquear as FKs (tenant_id) do resto do tenant.
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
      const current = await this.read(tx, tenantId);
      const merged = SecuritySettingsSchema.safeParse({ ...current, ...input });
      if (!merged.success) throw validationProblem(merged.error.issues);
      const diff = diffFields(current, merged.data);
      if (!diff) return current;
      await tx.tenant.update({ where: { id: tenantId }, data: merged.data });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'settings.security_updated',
          entityType: 'settings',
          entityId: tenantId,
          entityLabel: 'Segurança da rede',
          changes: diff,
        },
        tx,
      );
      return merged.data;
    });
  }

  private async read(tx: TenantTransactionClient, tenantId: string): Promise<SecuritySettings> {
    return tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: SELECT });
  }
}
