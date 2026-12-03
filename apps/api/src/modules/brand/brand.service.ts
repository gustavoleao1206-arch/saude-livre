import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type Brand,
  BRAND_LOGO_MAX_BYTES,
  BRAND_LOGO_MAX_SIDE,
  BRAND_LOGO_MIN_SIDE,
  type BrandLogoType,
  type BrandSettings,
  type PublicBrand,
  type UpdateBrandSettingsRequest,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { toBytes } from '../../core/crypto/secret-box.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { MailDispatcher } from '../../core/mail/mail-dispatcher.service.js';
import { PublicBrandLookup } from '../../core/tenancy/public-brand-lookup.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { inspectImage } from './image-inspect.js';

/** O logotipo para entregar: bytes, tipo e o resumo (ETag e versão da URL). */
export interface LogoFile {
  readonly contentType: BrandLogoType;
  readonly data: Uint8Array;
  readonly sha256: string;
}

const version = (sha256: string) => sha256.slice(0, 16);
const sessionLogoUrl = (sha256: string) => `/api/v1/brand/logo?v=${version(sha256)}`;
const publicLogoUrl = (host: string, sha256: string) =>
  `/api/v1/public/brand/logo?host=${encodeURIComponent(host)}&v=${version(sha256)}`;

/**
 * Marca por rede (M15d, decisão M15-4; ADR-0029).
 *
 * - A rede (`admin.settings.manage`, só de rede) troca o nome de exibição e o logotipo; os endereços (domínios) são da
 *   plataforma e aqui só se leem.
 * - A sessão recebe a marca da própria rede (`SessionContext.brand`); o login recebe a do endereço, pelas funções
 *   SECURITY DEFINER `public_brand_by_host` e `public_brand_logo_by_host` (só nome e logotipo, nunca a rede).
 * - "Ambiente de demonstração" só fora de produção: `DATA_ENVIRONMENT` diferente de `real`.
 * - (ADR-0035) `passwordResetByEmail`: a redefinição de senha por e-mail está ligada (`MAIL_PROVIDER`).
 */
@Injectable()
export class BrandService {
  constructor(
    private readonly db: TenantDb,
    private readonly lookup: PublicBrandLookup,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'DATA_ENVIRONMENT'>,
    private readonly mail: MailDispatcher,
  ) {}

  get demonstration(): boolean {
    return this.env.DATA_ENVIRONMENT !== 'real';
  }

  /** A marca da rede da sessão (barra e impressos). */
  async ofSession(tx: TenantTransactionClient, tenantId: string, tenantName: string): Promise<Brand> {
    const brand = await tx.tenantBrand.findUnique({
      where: { tenantId },
      select: { displayName: true, logoSha256: true },
    });
    return {
      name: brand?.displayName ?? tenantName,
      logoUrl: brand?.logoSha256 ? sessionLogoUrl(brand.logoSha256) : null,
    };
  }

  /** O logotipo da rede da sessão (nulo sem logotipo). */
  async sessionLogo(auth: RequestAuth): Promise<LogoFile | null> {
    const row = await this.db.run((tx) =>
      tx.tenantBrand.findUnique({
        where: { tenantId: auth.session.tenantId },
        select: { logo: true, logoContentType: true, logoSha256: true },
      }),
    );
    if (!row?.logo || !row.logoContentType || !row.logoSha256) return null;
    return { contentType: row.logoContentType as BrandLogoType, data: row.logo, sha256: row.logoSha256 };
  }

  /** A marca do endereço para a tela de login (sem sessão). */
  async ofHost(host: string): Promise<PublicBrand> {
    const row = await this.lookup.brandByHost(host);
    return {
      tenant: row ? { name: row.name, logoUrl: row.logoSha256 ? publicLogoUrl(host, row.logoSha256) : null } : null,
      demonstration: this.demonstration,
      // (ADR-0035) O "Esqueci a senha" do login: o link por e-mail só com o envio ligado (`MAIL_PROVIDER`).
      passwordResetByEmail: this.mail.enabled,
    };
  }

  async hostLogo(host: string): Promise<LogoFile | null> {
    const row = await this.lookup.logoByHost(host);
    return row ? { contentType: row.contentType as BrandLogoType, data: row.data, sha256: row.sha256 } : null;
  }

  async settings(auth: RequestAuth): Promise<BrandSettings> {
    return this.db.run((tx) => this.read(tx, auth.session.tenantId));
  }

  async update(auth: RequestAuth, client: ClientInfo, input: UpdateBrandSettingsRequest): Promise<BrandSettings> {
    const tenantId = auth.session.tenantId;
    const displayName = input.displayName?.trim() || null;
    return this.db.run(async (tx) => {
      const before = await this.lock(tx, tenantId);
      if ((before?.displayName ?? null) === displayName) return this.read(tx, tenantId);
      await this.upsert(tx, auth, { displayName });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'settings.brand_updated',
          entityType: 'settings',
          entityId: tenantId,
          entityLabel: 'Marca da rede',
          changes: { before: { displayName: before?.displayName ?? null }, after: { displayName } },
        },
        tx,
      );
      return this.read(tx, tenantId);
    });
  }

  /** Troca o logotipo: o tipo declarado precisa bater com o dos bytes; até 200 KB e lados de 16 a 4096 px. */
  async replaceLogo(
    auth: RequestAuth,
    client: ClientInfo,
    declaredType: string | undefined,
    body: unknown,
  ): Promise<BrandSettings> {
    const bytes = Buffer.isBuffer(body) ? body : null;
    const info = bytes && bytes.length > 0 && bytes.length <= BRAND_LOGO_MAX_BYTES ? inspectImage(bytes) : null;
    const type = (declaredType ?? '').split(';')[0]!.trim().toLowerCase();
    if (
      !bytes ||
      !info ||
      info.type !== type ||
      info.width < BRAND_LOGO_MIN_SIDE ||
      info.height < BRAND_LOGO_MIN_SIDE ||
      info.width > BRAND_LOGO_MAX_SIDE ||
      info.height > BRAND_LOGO_MAX_SIDE
    ) {
      throw new ProblemException('brand.logo_invalid');
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const before = await this.lock(tx, tenantId);
      if (before?.logoSha256 === sha256) return this.read(tx, tenantId);
      await this.upsert(tx, auth, {
        logo: toBytes(bytes),
        logoContentType: info.type,
        logoSha256: sha256,
        logoWidth: info.width,
        logoHeight: info.height,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'settings.brand_logo_updated',
          entityType: 'settings',
          entityId: tenantId,
          entityLabel: 'Marca da rede',
          changes: { contentType: info.type, size: bytes.length, width: info.width, height: info.height, sha256 },
        },
        tx,
      );
      return this.read(tx, tenantId);
    });
  }

  /** Tira o logotipo só se ainda for o que a tela mostra (`sha256`, como um If-Match). */
  async removeLogo(auth: RequestAuth, client: ClientInfo, sha256: string): Promise<BrandSettings> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const before = await this.lock(tx, tenantId);
      if (!before?.logoSha256 || before.logoSha256 !== sha256) throw new ProblemException('resource.not_found');
      await this.upsert(tx, auth, {
        logo: null,
        logoContentType: null,
        logoSha256: null,
        logoWidth: null,
        logoHeight: null,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'settings.brand_logo_removed',
          entityType: 'settings',
          entityId: tenantId,
          entityLabel: 'Marca da rede',
          changes: { sha256: before.logoSha256 },
        },
        tx,
      );
      return this.read(tx, tenantId);
    });
  }

  /** Serializa as mudanças da marca da rede (a linha pode ainda não existir: o lock é na linha da rede). */
  private async lock(tx: TenantTransactionClient, tenantId: string) {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
    return tx.tenantBrand.findUnique({ where: { tenantId }, select: { displayName: true, logoSha256: true } });
  }

  private async upsert(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    data: {
      displayName?: string | null;
      logo?: Uint8Array<ArrayBuffer> | null;
      logoContentType?: string | null;
      logoSha256?: string | null;
      logoWidth?: number | null;
      logoHeight?: number | null;
    },
  ): Promise<void> {
    const tenantId = auth.session.tenantId;
    const stamp = { updatedAt: this.clock.now(), updatedBy: auth.user.id };
    await tx.tenantBrand.upsert({
      where: { tenantId },
      create: { tenantId, ...data, ...stamp },
      update: { ...data, ...stamp },
    });
  }

  private async read(tx: TenantTransactionClient, tenantId: string): Promise<BrandSettings> {
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
    const brand = await tx.tenantBrand.findUnique({
      where: { tenantId },
      select: {
        displayName: true,
        logo: false,
        logoContentType: true,
        logoSha256: true,
        logoWidth: true,
        logoHeight: true,
        updatedAt: true,
      },
    });
    const size = brand?.logoSha256
      ? ((
          await tx.$queryRaw<{ n: number }[]>`
            SELECT octet_length(logo)::int AS n FROM tenant_brands WHERE tenant_id = ${tenantId}::uuid`
        )[0]?.n ?? 0)
      : 0;
    const domains = await tx.tenantDomain.findMany({
      where: { tenantId },
      orderBy: { hostname: 'asc' },
      select: { hostname: true },
    });
    return {
      tenantName: tenant.name,
      displayName: brand?.displayName ?? null,
      logo:
        brand?.logoSha256 && brand.logoContentType && brand.logoWidth && brand.logoHeight
          ? {
              contentType: brand.logoContentType as BrandLogoType,
              size,
              width: brand.logoWidth,
              height: brand.logoHeight,
              sha256: brand.logoSha256,
              url: sessionLogoUrl(brand.logoSha256),
            }
          : null,
      domains: domains.map((d) => d.hostname),
      updatedAt: brand?.updatedAt.toISOString() ?? null,
    };
  }
}
