import { Inject, Injectable } from '@nestjs/common';
import type { OfficialRecordChannelState } from '@sl/contracts';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { FiscalCertificateCipher } from '../../core/crypto/fiscal-certificate.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { RndsUnitSettings } from '../../generated/prisma/client.js';
import { parseA1 } from '../fiscal/a1-certificate.js';
import type { RndsEnvironment } from './rnds-endpoints.js';
import type { RndsTls } from './rnds-http.js';

/** Depois de uma falha de conexão, a unidade espera isto antes de a fila tentar de novo. */
export const RNDS_CHANNEL_WAIT_MS = 5 * 60_000;

export interface RndsChannelView {
  readonly unitId: string;
  readonly name: string;
  readonly uf: string;
  readonly timezone: string;
  readonly cnes: string | null;
  readonly settings: RndsUnitSettings | null;
  readonly certificate: { readonly id: string; readonly notAfter: Date } | null;
  readonly state: OfficialRecordChannelState;
}

export interface RndsOpenChannel {
  readonly tenantId: string;
  readonly unitId: string;
  readonly uf: string;
  readonly cnes: string;
  readonly environment: RndsEnvironment;
  readonly requesterId: string;
  readonly certificateId: string;
  readonly tls: RndsTls;
}

/** Fim do dia local: a credencial vale até o último dia dela. */
const endOfDay = (day: Date): number => day.getTime() + 27 * 3_600_000;

/** A situação da unidade, do que falta primeiro ao que só depende da RNDS. */
export function channelState(
  provider: Env['RNDS_PROVIDER'],
  view: Omit<RndsChannelView, 'state'>,
  now: Date,
): OfficialRecordChannelState {
  if (provider !== 'fhir') return provider;
  const { settings, certificate, cnes } = view;
  if (!settings) return 'not_configured';
  if (!cnes) return 'cnes_missing';
  if (cnes !== settings.authorizedCnes) return 'cnes_mismatch';
  if (settings.validUntil && endOfDay(settings.validUntil) <= now.getTime()) return 'credential_expired';
  if (!certificate) return 'certificate_missing';
  if (certificate.notAfter <= now) return 'certificate_expired';
  if (!settings.enabled) return 'off';
  if (settings.connectionOk !== false) return 'ready';
  return settings.connectionCode === 'RNDS-ACESSO' ? 'access_denied' : 'unavailable';
}

/**
 * O canal de cada unidade com a RNDS (ADR-0066): a credencial do ambiente da instalação e o certificado A1 do CNPJ da
 * unidade, que já fica no cofre do servidor. Uma credencial só serve à unidade e ao ambiente em que foi cadastrada.
 */
@Injectable()
export class RndsChannelService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly certificates: FiscalCertificateCipher,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'RNDS_PROVIDER' | 'RNDS_ENVIRONMENT'>,
  ) {}

  get environment(): RndsEnvironment {
    return this.env.RNDS_ENVIRONMENT;
  }

  /** As unidades pedidas, na ordem do nome. */
  async views(tx: TenantTransactionClient, unitIds: readonly string[]): Promise<RndsChannelView[]> {
    const now = this.clock.now();
    const units = await tx.unit.findMany({
      where: { id: { in: [...unitIds] } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, uf: true, timezone: true, cnes: true, legalEntityId: true },
    });
    const settings = await tx.rndsUnitSettings.findMany({
      where: { unitId: { in: units.map((u) => u.id) }, environment: this.environment },
    });
    const certificates = await tx.fiscalCertificate.findMany({
      where: { legalEntityId: { in: units.map((u) => u.legalEntityId) }, status: 'active' },
      select: { id: true, legalEntityId: true, notAfter: true },
    });
    return units.map((u) => {
      const view = {
        unitId: u.id,
        name: u.name,
        uf: u.uf,
        timezone: u.timezone,
        cnes: u.cnes,
        settings: settings.find((s) => s.unitId === u.id) ?? null,
        certificate: certificates.find((c) => c.legalEntityId === u.legalEntityId) ?? null,
      };
      return { ...view, state: channelState(this.env.RNDS_PROVIDER, view, now) };
    });
  }

  /**
   * Abre a credencial da unidade. `forTest`: o teste de conexão roda antes de ligar o envio e ignora a espera.
   * O segredo fica só na memória de quem chamou.
   */
  open(tenantId: string, unitId: string, forTest = false): Promise<RndsOpenChannel | null> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      const [view] = await this.views(tx, [unitId]);
      if (!view?.settings || !view.cnes || !view.certificate) return null;
      const failed = view.state === 'unavailable' || view.state === 'access_denied';
      const waiting =
        failed && (view.settings.connectionAt?.getTime() ?? 0) + RNDS_CHANNEL_WAIT_MS > this.clock.now().getTime();
      const allowed = forTest
        ? failed || view.state === 'ready' || view.state === 'off'
        : view.state === 'ready' || (failed && !waiting);
      if (!allowed) return null;
      const row = await tx.fiscalCertificate.findUniqueOrThrow({
        where: { id: view.certificate.id },
        select: { id: true, legalEntityId: true, pfxSealed: true, passwordSealed: true },
      });
      const { pfx, password } = this.certificates.open(
        { tenantId, legalEntityId: row.legalEntityId, certificateId: row.id },
        { pfx: row.pfxSealed, password: row.passwordSealed },
      );
      const a1 = parseA1(pfx, password);
      return {
        tenantId,
        unitId,
        uf: view.uf,
        cnes: view.cnes,
        environment: this.environment,
        requesterId: view.settings.requesterId,
        certificateId: row.id,
        tls: { privateKeyPem: a1.privateKeyPem, certificatePem: a1.certificatePem, chainPem: a1.chainPem },
      };
    });
  }

  /** Guarda o resultado da última conversa com a RNDS, para a tela e para a espera da fila. */
  async recordConnection(tenantId: string, unitId: string, ok: boolean, code: string): Promise<void> {
    await this.db.runAs({ tenantId, userId: null }, (tx) =>
      tx.rndsUnitSettings.updateMany({
        where: { unitId, environment: this.environment },
        data: { connectionAt: this.clock.now(), connectionOk: ok, connectionCode: code },
      }),
    );
  }
}
