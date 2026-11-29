import { Inject, Injectable } from '@nestjs/common';
import type {
  FiscalDocument,
  FiscalDocumentCancelRequestSchema,
  FiscalDocumentListQuerySchema,
  FiscalDocumentPage,
  FiscalDocumentStatus,
  FiscalEnvironment,
  FiscalSettings,
  FiscalSettingsList,
  FiscalSettingsUpdateRequestSchema,
  FiscalTaxRegime,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { FISCAL_PROVIDER, type FiscalProvider } from './fiscal-provider.js';

export type FiscalSettingsInput = z.output<typeof FiscalSettingsUpdateRequestSchema>;
export type FiscalDocumentListQueryParsed = z.output<typeof FiscalDocumentListQuerySchema>;
export type FiscalDocumentCancelInput = z.output<typeof FiscalDocumentCancelRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const money = (v: Prisma.Decimal | { toFixed(d: number): string }) => v.toFixed(2);

const DOCUMENT_SELECT = {
  id: true,
  kind: true,
  status: true,
  environment: true,
  saleId: true,
  unitId: true,
  legalEntityId: true,
  takerKind: true,
  takerName: true,
  amount: true,
  issRate: true,
  issAmount: true,
  cbsRate: true,
  cbsAmount: true,
  ibsRate: true,
  ibsAmount: true,
  serviceCode: true,
  number: true,
  accessKey: true,
  issuedAt: true,
  attempts: true,
  rejectionCode: true,
  rejectionMessage: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  createdAt: true,
} as const satisfies Prisma.FiscalDocumentSelect;
type DocumentRow = Prisma.FiscalDocumentGetPayload<{ select: typeof DOCUMENT_SELECT }>;

/** M13 (ADR-0015): configuração por CNPJ e as NFS-e (fila, reenvio e cancelamento). */
@Injectable()
export class FiscalService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
    @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider,
  ) {}

  // ================================================================ configuração

  /** Todos os CNPJs da rede, com a configuração (ou a padrão, ainda não gravada). */
  async settings(): Promise<FiscalSettingsList> {
    return this.db.run(async (tx) => {
      const entities = await tx.legalEntity.findMany({
        orderBy: { corporateName: 'asc' },
        select: { id: true, cnpj: true, corporateName: true },
      });
      const rows = await tx.fiscalSettings.findMany();
      const byEntity = new Map(rows.map((r) => [r.legalEntityId, r]));
      const certificates = await this.activeCertificates(tx);
      const users = await this.userNames(
        tx,
        rows.map((r) => r.updatedBy),
      );
      return {
        items: entities.map((e) =>
          this.settingsView(e, byEntity.get(e.id) ?? null, users, certificates.get(e.id) ?? null),
        ),
      };
    });
  }

  async updateSettings(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    input: FiscalSettingsInput,
  ): Promise<FiscalSettings> {
    return this.db.run(async (tx) => {
      const entity = await tx.legalEntity.findUnique({
        where: { id: legalEntityId },
        select: { id: true, cnpj: true, corporateName: true },
      });
      if (!entity) throw new ProblemException('resource.not_found');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_settings:${legalEntityId}`}))`;
      const current = await tx.fiscalSettings.findUnique({
        where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId } },
      });
      if ((current?.version ?? 0) !== input.version) throw new ProblemException('resource.version_conflict');
      const data = {
        enabled: input.enabled,
        enabledAt: input.enabled ? (current?.enabled ? current.enabledAt : this.clock.now()) : null,
        municipalRegistration: input.municipalRegistration,
        municipalityCode: input.municipalityCode,
        taxRegime: input.taxRegime,
        serviceCode: input.serviceCode,
        serviceDescription: input.serviceDescription,
        issRate: input.issRate,
        cbsRate: input.cbsRate,
        ibsRate: input.ibsRate,
        updatedBy: auth.user.id,
        updatedAt: this.clock.now(),
      };
      const row = current
        ? await tx.fiscalSettings.update({
            where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId } },
            data: { ...data, version: { increment: 1 } },
          })
        : await tx.fiscalSettings.create({ data: { tenantId: auth.session.tenantId, legalEntityId, ...data } });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.settings_updated',
          entityType: 'fiscal_settings',
          entityId: legalEntityId,
          entityLabel: entity.corporateName,
          changes: {
            enabled: input.enabled,
            taxRegime: input.taxRegime,
            municipalityCode: input.municipalityCode,
            serviceCode: input.serviceCode,
            issRate: input.issRate,
            cbsRate: input.cbsRate,
            ibsRate: input.ibsRate,
          },
        },
        tx,
      );
      const certificate = (await this.activeCertificates(tx, legalEntityId)).get(legalEntityId) ?? null;
      return this.settingsView(entity, row, await this.userNames(tx, [row.updatedBy]), certificate);
    });
  }

  // ================================================================ notas

  async list(auth: RequestAuth, query: FiscalDocumentListQueryParsed): Promise<FiscalDocumentPage> {
    if (!unitsWith(auth.grants, auth.units, 'fiscal.read').includes(query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você vê as notas');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('fiscal_documents', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.fiscalDocument.findMany({
        where: {
          unitId: query.unitId,
          ...(query.status ? { status: query.status } : {}),
          ...(query.saleId ? { saleId: query.saleId } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
        select: DOCUMENT_SELECT,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('fiscal_documents', owner, { name: last.id, id: last.id }),
      );
      return { items: await this.views(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<FiscalDocument> {
    return this.db.run(async (tx) => {
      const row = await tx.fiscalDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT });
      if (!row || !hasAt(auth.grants, row.unitId, 'fiscal.read')) throw new ProblemException('resource.not_found');
      return (await this.views(tx, [row]))[0]!;
    });
  }

  /** Põe na fila a nota de uma venda paga sem nota válida (venda antiga ou depois de uma cancelada). */
  async enqueue(auth: RequestAuth, client: ClientInfo, saleId: string): Promise<FiscalDocument> {
    return this.db.run(async (tx) => {
      const [sale] = await tx.$queryRaw<
        {
          id: string;
          unit_id: string;
          legal_entity_id: string;
          payment_status: string;
          total: Prisma.Decimal;
          customer_kind: string;
          payer_person_id: string | null;
          company_id: string | null;
          taker_name: string | null;
        }[]
      >`SELECT s.id, s.unit_id, s.legal_entity_id, s.payment_status, s.total, s.customer_kind, s.payer_person_id,
               s.company_id, coalesce(c.corporate_name, p.full_name) AS taker_name
          FROM sales s
          LEFT JOIN client_companies c ON c.tenant_id = s.tenant_id AND c.id = s.company_id AND s.customer_kind = 'company'
          LEFT JOIN patients p ON p.tenant_id = s.tenant_id AND p.id = s.payer_person_id AND s.customer_kind <> 'company'
         WHERE s.id = ${saleId}::uuid
         FOR UPDATE OF s`;
      if (!sale || !hasAt(auth.grants, sale.unit_id, 'fiscal.write')) throw new ProblemException('resource.not_found');
      if (sale.payment_status !== 'paid' || Number(sale.total) <= 0) throw new ProblemException('fiscal.sale_not_paid');
      const settings = await tx.fiscalSettings.findUnique({
        where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId: sale.legal_entity_id } },
      });
      if (!settings?.enabled || !settings.serviceCode) throw new ProblemException('fiscal.not_configured');
      const company = sale.customer_kind === 'company';
      const takerId = company ? sale.company_id : sale.payer_person_id;
      if (!takerId) throw new ProblemException('fiscal.sale_not_paid');
      const active = await tx.fiscalDocument.findFirst({
        where: { saleId: sale.id, status: { not: 'cancelled' } },
        select: { id: true },
      });
      if (active) throw new ProblemException('fiscal.document_exists');
      const total = sale.total;
      const tax = (rate: Prisma.Decimal) => total.mul(rate).div(100).toDecimalPlaces(2);
      const row = await tx.fiscalDocument.create({
        data: {
          tenantId: auth.session.tenantId,
          saleId: sale.id,
          unitId: sale.unit_id,
          legalEntityId: sale.legal_entity_id,
          takerKind: company ? 'company' : 'person',
          takerPersonId: company ? null : takerId,
          takerCompanyId: company ? takerId : null,
          takerName: sale.taker_name ?? 'Consumidor',
          amount: total,
          issRate: settings.issRate,
          issAmount: tax(settings.issRate),
          cbsRate: settings.cbsRate,
          cbsAmount: tax(settings.cbsRate),
          ibsRate: settings.ibsRate,
          ibsAmount: tax(settings.ibsRate),
          serviceCode: settings.serviceCode,
        },
        select: DOCUMENT_SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unit_id,
          action: 'fiscal.document_queued',
          entityType: 'fiscal_document',
          entityId: row.id,
          entityLabel: null,
          changes: { amount: money(row.amount) },
        },
        tx,
      );
      return (await this.views(tx, [row]))[0]!;
    });
  }

  /**
   * A rejeitada volta para a fila com o código de serviço e as alíquotas da configuração ATUAL do CNPJ (a rejeição
   * costuma ser de configuração); valor e tomador não mudam.
   */
  async retry(auth: RequestAuth, client: ClientInfo, id: string): Promise<FiscalDocument> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id);
      if (row.status !== 'rejected') throw new ProblemException('fiscal.invalid_status');
      const settings = await tx.fiscalSettings.findUnique({
        where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId: row.legalEntityId } },
      });
      if (!settings?.enabled || !settings.serviceCode) throw new ProblemException('fiscal.not_configured');
      const tax = (rate: Prisma.Decimal) => row.amount.mul(rate).div(100).toDecimalPlaces(2);
      const updated = await tx.fiscalDocument.update({
        where: { id },
        data: {
          status: 'queued',
          nextAttemptAt: this.clock.now(),
          updatedAt: this.clock.now(),
          serviceCode: settings.serviceCode,
          issRate: settings.issRate,
          issAmount: tax(settings.issRate),
          cbsRate: settings.cbsRate,
          cbsAmount: tax(settings.cbsRate),
          ibsRate: settings.ibsRate,
          ibsAmount: tax(settings.ibsRate),
        },
        select: DOCUMENT_SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          action: 'fiscal.document_retried',
          entityType: 'fiscal_document',
          entityId: id,
          entityLabel: null,
          changes: {},
        },
        tx,
      );
      return (await this.views(tx, [updated]))[0]!;
    });
  }

  /** Cancela a autorizada no emissor, com motivo (padrão nacional: 15 a 255 caracteres). */
  async cancel(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FiscalDocumentCancelInput,
  ): Promise<FiscalDocument> {
    const doc = await this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id);
      if (row.status !== 'authorized') throw new ProblemException('fiscal.invalid_status');
      return row;
    });
    if (this.provider.environment !== doc.environment) throw new ProblemException('fiscal.provider_unavailable');
    const result = await this.provider.cancel({ documentId: doc.id, accessKey: doc.accessKey!, reason: input.reason });
    if (!result.ok) throw new ProblemException('fiscal.provider_unavailable');
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id);
      if (row.status !== 'authorized') throw new ProblemException('fiscal.invalid_status');
      const updated = await tx.fiscalDocument.update({
        where: { id },
        data: {
          status: 'cancelled',
          cancelledAt: this.clock.now(),
          cancelledBy: auth.user.id,
          cancelReason: input.reason,
          updatedAt: this.clock.now(),
        },
        select: DOCUMENT_SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          action: 'fiscal.document_cancelled',
          entityType: 'fiscal_document',
          entityId: id,
          entityLabel: row.number,
          changes: {},
        },
        tx,
      );
      return (await this.views(tx, [updated]))[0]!;
    });
  }

  // ================================================================ apoio

  private async lock(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<DocumentRow> {
    await tx.$queryRaw`SELECT id FROM fiscal_documents WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.fiscalDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT });
    if (!row || !hasAt(auth.grants, row.unitId, 'fiscal.write')) throw new ProblemException('resource.not_found');
    return row;
  }

  private async userNames(tx: TenantTransactionClient, ids: (string | null)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (wanted.length === 0) return new Map();
    const users = await tx.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  /** Fim da validade do certificado A1 ativo de cada CNPJ (ADR-0020). */
  private async activeCertificates(tx: TenantTransactionClient, legalEntityId?: string): Promise<Map<string, Date>> {
    const rows = await tx.fiscalCertificate.findMany({
      where: { status: 'active', ...(legalEntityId ? { legalEntityId } : {}) },
      select: { legalEntityId: true, notAfter: true },
    });
    return new Map(rows.map((r) => [r.legalEntityId, r.notAfter]));
  }

  private settingsView(
    entity: { id: string; cnpj: string; corporateName: string },
    row: Prisma.FiscalSettingsGetPayload<object> | null,
    users: Map<string, string>,
    certificateNotAfter: Date | null,
  ): FiscalSettings {
    return {
      legalEntityId: entity.id,
      cnpj: entity.cnpj,
      corporateName: entity.corporateName,
      configured: row !== null,
      enabled: row?.enabled ?? false,
      enabledAt: row?.enabledAt?.toISOString() ?? null,
      municipalRegistration: row?.municipalRegistration ?? null,
      municipalityCode: row?.municipalityCode ?? null,
      taxRegime: (row?.taxRegime ?? 'lucro_real') as FiscalTaxRegime,
      serviceCode: row?.serviceCode ?? null,
      serviceDescription: row?.serviceDescription ?? null,
      issRate: row ? money(row.issRate) : '0.00',
      cbsRate: row ? money(row.cbsRate) : '0.90',
      ibsRate: row ? money(row.ibsRate) : '0.10',
      certificateConfigured: certificateNotAfter !== null,
      certificateExpiresAt: certificateNotAfter?.toISOString() ?? null,
      version: row?.version ?? 0,
      updated: row
        ? { at: row.updatedAt.toISOString(), userId: row.updatedBy, name: users.get(row.updatedBy) ?? '' }
        : null,
    };
  }

  private async views(tx: TenantTransactionClient, rows: DocumentRow[]): Promise<FiscalDocument[]> {
    if (rows.length === 0) return [];
    const [sales, units, entities, users] = await Promise.all([
      tx.sale.findMany({ where: { id: { in: rows.map((r) => r.saleId) } }, select: { id: true, number: true } }),
      tx.unit.findMany({ where: { id: { in: rows.map((r) => r.unitId) } }, select: { id: true, name: true } }),
      tx.legalEntity.findMany({
        where: { id: { in: rows.map((r) => r.legalEntityId) } },
        select: { id: true, cnpj: true, corporateName: true },
      }),
      this.userNames(
        tx,
        rows.map((r) => r.cancelledBy),
      ),
    ]);
    const sale = new Map(sales.map((s) => [s.id, s.number]));
    const unit = new Map(units.map((u) => [u.id, u.name]));
    const entity = new Map(entities.map((e) => [e.id, e]));
    return rows.map((r) => ({
      id: r.id,
      kind: 'nfse' as const,
      status: r.status as FiscalDocumentStatus,
      environment: r.environment as FiscalEnvironment | null,
      sale: { id: r.saleId, number: sale.get(r.saleId) ?? null },
      unit: { id: r.unitId, name: unit.get(r.unitId) ?? '' },
      legalEntity: {
        id: r.legalEntityId,
        cnpj: entity.get(r.legalEntityId)?.cnpj ?? '',
        corporateName: entity.get(r.legalEntityId)?.corporateName ?? '',
      },
      taker: { kind: r.takerKind as 'person' | 'company', name: r.takerName },
      amount: money(r.amount),
      issRate: money(r.issRate),
      issAmount: money(r.issAmount),
      cbsRate: money(r.cbsRate),
      cbsAmount: money(r.cbsAmount),
      ibsRate: money(r.ibsRate),
      ibsAmount: money(r.ibsAmount),
      serviceCode: r.serviceCode,
      number: r.number,
      accessKey: r.accessKey,
      issuedAt: r.issuedAt?.toISOString() ?? null,
      attempts: r.attempts,
      rejection: r.rejectionCode ? { code: r.rejectionCode, message: r.rejectionMessage ?? '' } : null,
      cancelled:
        r.cancelledAt && r.cancelledBy && r.cancelReason
          ? {
              at: r.cancelledAt.toISOString(),
              userId: r.cancelledBy,
              name: users.get(r.cancelledBy) ?? '',
              reason: r.cancelReason,
            }
          : null,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
