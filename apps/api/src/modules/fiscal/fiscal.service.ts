import { Inject, Injectable } from '@nestjs/common';
import { canonicalDpsSeries, saleAcceptsFiscalDocument } from '@sl/contracts';
import type {
  FiscalDocument,
  FiscalDocumentCancelRequestSchema,
  FiscalDocumentListQuerySchema,
  FiscalDocumentPage,
  FiscalDocumentStatus,
  FiscalEnvironment,
  FiscalIssuerChannel,
  FiscalNationalEnvironment,
  FiscalOperationNature,
  FiscalPackageNoteTiming,
  FiscalSaleNotes,
  FiscalSettings,
  FiscalSpecialTaxRegime,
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
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { FISCAL_PROVIDER, type FiscalProvider } from './fiscal-provider.js';
import { NationalFiscalProvider, NationalNotReady, type NfseDocumentRef } from './national/national-fiscal-provider.js';
import { SefinTransportError } from './national/sefin-client.js';
import { FiscalDocumentCipher } from '../../core/crypto/fiscal-document.js';
import { dpsSequenceNext, raiseDpsFloor } from './fiscal-dps-sequence.js';
import { noteFacts, type NoteFacts, reviewOf, saleNotes } from './fiscal-notes.js';

export type FiscalSettingsInput = z.output<typeof FiscalSettingsUpdateRequestSchema>;
type FiscalSettingsRow = Prisma.FiscalSettingsGetPayload<object>;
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

const DEFAULT_ESTABLISHMENT = {
  cnae: null,
  municipalTaxCode: null,
  issWithheld: false,
  operationNature: 'taxable' as FiscalOperationNature,
  incidenceMunicipalityCode: null,
  issuerChannel: 'national_api' as FiscalIssuerChannel,
  applicationWaitMinutes: 0,
  packageNoteTiming: 'payment' as FiscalPackageNoteTiming,
};

/** Os dados do estabelecimento gravados (ADR-0049). */
function establishmentOf(row: FiscalSettingsRow) {
  return {
    cnae: row.cnae,
    municipalTaxCode: row.municipalTaxCode,
    issWithheld: row.issWithheld,
    operationNature: row.operationNature as FiscalOperationNature,
    incidenceMunicipalityCode: row.incidenceMunicipalityCode,
    issuerChannel: row.issuerChannel as FiscalIssuerChannel,
    applicationWaitMinutes: row.applicationWaitMinutes,
    packageNoteTiming: row.packageNoteTiming as FiscalPackageNoteTiming,
  };
}

/** M13 (ADR-0015): configuração por CNPJ e as NFS-e (fila, reenvio e cancelamento). */
@Injectable()
export class FiscalService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
    @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider,
    private readonly national: NationalFiscalProvider,
    private readonly xmlCipher: FiscalDocumentCipher,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NFSE_PRODUCTION_ENABLED'>,
  ) {}

  /** Colunas do emissor nacional a partir do pedido. Na mesma série, o próximo número só avança. */
  private nationalData(input: NonNullable<FiscalSettingsInput['national']>, current: FiscalSettingsRow | null) {
    const series = input.dpsSeries && canonicalDpsSeries(input.dpsSeries);
    const sameSeries =
      current?.nationalEnvironment === input.environment &&
      current.dpsSeries &&
      canonicalDpsSeries(current.dpsSeries) === series;
    const requested = BigInt(input.dpsNextNumber);
    return {
      nationalEnvironment: input.environment,
      nbsCode: input.nbsCode,
      specialTaxRegime: input.specialTaxRegime,
      dpsSeries: series,
      dpsNextNumber: sameSeries && current && current.dpsNextNumber > requested ? current.dpsNextNumber : requested,
      sendIssRate: input.sendIssRate,
      approxTaxFederal: input.approximateTaxes?.federal ?? null,
      approxTaxState: input.approximateTaxes?.state ?? null,
      approxTaxMunicipal: input.approximateTaxes?.municipal ?? null,
      ibsCbsCst: input.ibsCbs.cst,
      ibsCbsClassCode: input.ibsCbs.classCode,
      ibsCbsOperationIndicator: input.ibsCbs.operationIndicator,
    };
  }

  /**
   * Com o emissor nacional ligado, a DPS precisa do município, do serviço e da descrição, de um regime fora do Simples
   * (F7) e da inscrição municipal com até 15 caracteres. Vale também quando o pedido não traz `national` (cliente
   * anterior à 0.24.0) e o emissor já está ligado.
   */
  private checkNationalReady(
    input: FiscalSettingsInput,
    establishment: NonNullable<FiscalSettingsInput['establishment']> | null,
  ): void {
    const errors: { path: string; message: string }[] = [];
    for (const field of ['municipalityCode', 'serviceCode', 'serviceDescription'] as const) {
      if (!input[field]) errors.push({ path: field, message: 'Obrigatório para o emissor nacional ligado' });
    }
    if (input.taxRegime === 'simples_nacional') {
      errors.push({ path: 'taxRegime', message: 'O emissor nacional ainda não atende o Simples Nacional' });
    }
    if ((input.municipalRegistration?.length ?? 0) > 15) {
      errors.push({ path: 'municipalRegistration', message: 'A DPS aceita até 15 caracteres na inscrição municipal' });
    }
    // ADR-0049: a DPS v1 declara serviço tributável, no município do CNPJ, pela API nacional.
    if (establishment) {
      if (establishment.issuerChannel !== 'national_api') {
        errors.push({
          path: 'establishment.issuerChannel',
          message: 'Com o emissor nacional ligado, o canal de emissão é a API da NFS-e Nacional',
        });
      }
      if (establishment.operationNature !== 'taxable') {
        errors.push({
          path: 'establishment.operationNature',
          message: 'A emissão automática atende só a operação tributável',
        });
      }
      if (
        establishment.incidenceMunicipalityCode !== null &&
        establishment.incidenceMunicipalityCode !== input.municipalityCode
      ) {
        errors.push({
          path: 'establishment.incidenceMunicipalityCode',
          message: 'A emissão automática atende só o ISS devido no município do CNPJ',
        });
      }
    }
    if (errors.length > 0) throw new ProblemException('validation_failed', { errors });
  }

  /** As colunas do estabelecimento (ADR-0049) a partir do pedido; sem o bloco, mantém o que está. */
  private establishmentData(input: FiscalSettingsInput['establishment']) {
    if (!input) return {};
    return {
      cnae: input.cnae,
      municipalTaxCode: input.municipalTaxCode,
      issWithheld: input.issWithheld,
      operationNature: input.operationNature,
      incidenceMunicipalityCode: input.incidenceMunicipalityCode,
      issuerChannel: input.issuerChannel,
      applicationWaitMinutes: input.applicationWaitMinutes,
      ...(input.packageNoteTiming ? { packageNoteTiming: input.packageNoteTiming } : {}),
    };
  }

  // ================================================================ configuração

  /** Só para a leitura. Uma configuração legada pode apontar para a grafia de menor piso. */
  private async withDpsFloor(tx: TenantTransactionClient, row: FiscalSettingsRow): Promise<FiscalSettingsRow> {
    const environment = row.nationalEnvironment;
    if (!row.dpsSeries || (environment !== 'homologation' && environment !== 'production')) return row;
    const dpsNextNumber = await dpsSequenceNext(tx, {
      legalEntityId: row.legalEntityId,
      environment,
      series: row.dpsSeries,
      floor: row.dpsNextNumber,
    });
    return { ...row, dpsNextNumber };
  }

  /** Todos os CNPJs da rede, com a configuração (ou a padrão, ainda não gravada). */
  async settings(): Promise<FiscalSettingsList> {
    return this.db.run(async (tx) => {
      const entities = await tx.legalEntity.findMany({
        orderBy: { corporateName: 'asc' },
        select: { id: true, cnpj: true, corporateName: true },
      });
      const rows = await tx.fiscalSettings.findMany();
      const byEntity = new Map<string, FiscalSettingsRow>();
      for (const row of rows) byEntity.set(row.legalEntityId, await this.withDpsFloor(tx, row));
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
      const national = input.national ? this.nationalData(input.national, current) : null;
      const environment = national?.nationalEnvironment ?? current?.nationalEnvironment ?? 'disabled';
      const establishment = input.establishment ?? (current ? establishmentOf(current) : null);
      if (environment !== 'disabled') {
        this.checkNationalReady(input, establishment);
        if (environment === 'production' && !this.env.NFSE_PRODUCTION_ENABLED) {
          throw new ProblemException('fiscal.national_production_locked');
        }
        if (environment === 'production' && input.enabled && !input.national?.productionChannelConfirmed) {
          throw fieldError(
            'national.productionChannelConfirmed',
            'Confirme com a prefeitura e a contabilidade se este CNPJ pode emitir pela API nacional nesta competência e regime.',
          );
        }
        const validUntil = (await this.activeCertificates(tx, legalEntityId)).get(legalEntityId);
        if (!validUntil || validUntil <= this.clock.now()) {
          throw new ProblemException('fiscal.national_certificate_required');
        }
      }
      // A numeração por ambiente e série (ADR-0049): o número pedido vira o piso da sequência, que só sobe.
      if (national && environment !== 'disabled' && national.dpsSeries) {
        national.dpsNextNumber = await raiseDpsFloor(tx, {
          tenantId: auth.session.tenantId,
          legalEntityId,
          environment: environment as 'homologation' | 'production',
          series: national.dpsSeries,
          requested: national.dpsNextNumber,
          now: this.clock.now(),
        });
      }
      const data = {
        ...national,
        ...this.establishmentData(input.establishment),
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
            ...(input.enabled && environment === 'production' ? { productionChannelConfirmed: true } : {}),
            taxRegime: input.taxRegime,
            municipalityCode: input.municipalityCode,
            serviceCode: input.serviceCode,
            issRate: input.issRate,
            cbsRate: input.cbsRate,
            ibsRate: input.ibsRate,
            ...(input.establishment
              ? {
                  cnae: input.establishment.cnae,
                  municipalTaxCode: input.establishment.municipalTaxCode,
                  issWithheld: input.establishment.issWithheld,
                  operationNature: input.establishment.operationNature,
                  incidenceMunicipalityCode: input.establishment.incidenceMunicipalityCode,
                  issuerChannel: input.establishment.issuerChannel,
                  applicationWaitMinutes: input.establishment.applicationWaitMinutes,
                  packageNoteTiming: row.packageNoteTiming,
                }
              : {}),
            ...(national
              ? {
                  nationalEnvironment: national.nationalEnvironment,
                  nbsCode: national.nbsCode,
                  dpsSeries: national.dpsSeries,
                  dpsNextNumber: Number(national.dpsNextNumber),
                  ibsCbsClassCode: national.ibsCbsClassCode,
                }
              : {}),
          },
        },
        tx,
      );
      const certificate = (await this.activeCertificates(tx, legalEntityId)).get(legalEntityId) ?? null;
      const view = national ? row : await this.withDpsFloor(tx, row);
      return this.settingsView(entity, view, await this.userNames(tx, [row.updatedBy]), certificate);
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

  // ================================================================ XML e DANFSe (ADR-0020 §5)

  /**
   * O XML autorizado da NFS-e: decifrado do banco ou, se ainda não foi guardado, consultado na Sefin e guardado
   * cifrado na hora. Só a nota do emissor nacional; `fiscal.read` na unidade; auditado sem o conteúdo.
   */
  async xml(auth: RequestAuth, client: ClientInfo, id: string): Promise<{ fileName: string; xml: string }> {
    const doc = await this.downloadable(auth, id);
    const owner = { tenantId: auth.session.tenantId, legalEntityId: doc.legalEntityId, documentId: doc.id };
    const source: 'stored' | 'sefin' = doc.nfseXmlSealed ? 'stored' : 'sefin';
    const xml = doc.nfseXmlSealed
      ? this.xmlCipher.open(owner, doc.nfseXmlSealed)
      : await this.fromNational(() => this.national.fetchXml(this.refOf(auth, doc)));
    if (!xml) throw new ProblemException('fiscal.document_without_xml', { detail: 'A Sefin não devolveu o XML.' });
    await this.db.run(async (tx) => {
      if (source === 'sefin') {
        await tx.fiscalDocument.updateMany({
          where: { id, nfseXmlSealed: null },
          data: { nfseXmlSealed: this.xmlCipher.seal(owner, xml), nfseXmlStoredAt: this.clock.now() },
        });
      }
      await this.recordDownload(auth, client, doc, 'fiscal.document_xml_downloaded', { source }, tx);
    });
    return { fileName: `NFSe-${doc.number ?? 'sem-numero'}.xml`, xml };
  }

  /** O PDF do DANFSe, pedido ao ADN só agora (não é guardado). Só a nota do emissor nacional; auditado. */
  async danfse(auth: RequestAuth, client: ClientInfo, id: string): Promise<{ fileName: string; pdf: Buffer }> {
    const doc = await this.downloadable(auth, id);
    const pdf = await this.fromNational(() => this.national.fetchDanfse(this.refOf(auth, doc)));
    if (!pdf) throw new ProblemException('fiscal.document_without_xml', { detail: 'O ADN ainda não tem esta nota.' });
    await this.db.run((tx) => this.recordDownload(auth, client, doc, 'fiscal.document_danfse_downloaded', {}, tx));
    return { fileName: `DANFSe-${doc.number ?? 'sem-numero'}.pdf`, pdf };
  }

  private async downloadable(auth: RequestAuth, id: string) {
    const doc = await this.db.run((tx) =>
      tx.fiscalDocument.findUnique({
        where: { id },
        select: {
          id: true,
          unitId: true,
          legalEntityId: true,
          status: true,
          environment: true,
          number: true,
          accessKey: true,
          nfseXmlSealed: true,
        },
      }),
    );
    if (!doc || !hasAt(auth.grants, doc.unitId, 'fiscal.read')) throw new ProblemException('resource.not_found');
    const national = doc.environment === 'homologation' || doc.environment === 'production';
    if (!national || !doc.accessKey || (doc.status !== 'authorized' && doc.status !== 'cancelled')) {
      throw new ProblemException('fiscal.document_without_xml');
    }
    return doc;
  }

  private refOf(
    auth: RequestAuth,
    doc: { legalEntityId: string; environment: string | null; accessKey: string | null },
  ): NfseDocumentRef {
    return {
      tenantId: auth.session.tenantId,
      legalEntityId: doc.legalEntityId,
      environment: doc.environment === 'production' ? 'production' : 'homologation',
      accessKey: doc.accessKey!,
    };
  }

  /** Chamada à Sefin ou ao ADN: sem A1 ou fora do ar viram `fiscal.provider_unavailable` (sem dado pessoal). */
  private async fromNational<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof NationalNotReady) {
        throw new ProblemException('fiscal.provider_unavailable', { detail: error.message });
      }
      if (error instanceof SefinTransportError) throw new ProblemException('fiscal.provider_unavailable');
      throw error;
    }
  }

  private recordDownload(
    auth: RequestAuth,
    client: ClientInfo,
    doc: { id: string; unitId: string; number: string | null },
    action: 'fiscal.document_xml_downloaded' | 'fiscal.document_danfse_downloaded',
    changes: Record<string, unknown>,
    tx: TenantTransactionClient,
  ) {
    return this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: doc.unitId,
        action,
        entityType: 'fiscal_document',
        entityId: doc.id,
        entityLabel: doc.number,
        changes,
      },
      tx,
    );
  }

  /** As notas que a venda deveria ter e as que tem (ADR-0055 §4). */
  async saleNotes(auth: RequestAuth, saleId: string): Promise<FiscalSaleNotes> {
    return this.db.run(async (tx) => {
      const sale = await tx.sale.findUnique({
        where: { id: saleId },
        select: {
          id: true,
          number: true,
          unitId: true,
          status: true,
          paymentStatus: true,
          total: true,
          packageNoteTiming: true,
        },
      });
      if (!sale || !hasAt(auth.grants, sale.unitId, 'fiscal.read')) throw new ProblemException('resource.not_found');
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: sale.unitId }, select: { timezone: true } });
      const settled = ['paid', 'partially_refunded'].includes(sale.paymentStatus);
      return saleNotes(tx, {
        id: sale.id,
        tenantId: auth.session.tenantId,
        number: sale.number,
        // A venda quitada antes desta escolha existir tem a nota no pagamento.
        packageNoteTiming: sale.packageNoteTiming ?? (settled ? 'payment' : null),
        timezone: unit.timezone,
        settled: saleAcceptsFiscalDocument({
          status: sale.status,
          paymentStatus: sale.paymentStatus,
          total: money(sale.total),
        }),
      });
    });
  }

  /**
   * Põe na fila a nota de uma venda paga sem nota válida (venda antiga ou depois de uma cancelada) ou, com a dose, a
   * nota de uma dose de pacote aplicada, na venda em que ela sai por dose (ADR-0055 §4).
   */
  async enqueue(
    auth: RequestAuth,
    client: ClientInfo,
    saleId: string,
    entitlementId: string | null = null,
  ): Promise<FiscalDocument> {
    return this.db.run(async (tx) => {
      const [sale] = await tx.$queryRaw<
        {
          id: string;
          unit_id: string;
          legal_entity_id: string;
          status: string;
          payment_status: string;
          total: Prisma.Decimal;
          note_amount: Prisma.Decimal;
          timing: string | null;
          customer_kind: string;
          payer_person_id: string | null;
          company_id: string | null;
          taker_name: string | null;
        }[]
      >`SELECT s.id, s.unit_id, s.legal_entity_id, s.status, s.payment_status, s.total, s.customer_kind,
               sale_note_amount(s.tenant_id, s.id) AS note_amount, s.package_note_timing AS timing,
               s.payer_person_id, s.company_id, coalesce(c.corporate_name, p.full_name) AS taker_name
          FROM sales s
          LEFT JOIN client_companies c ON c.tenant_id = s.tenant_id AND c.id = s.company_id AND s.customer_kind = 'company'
          LEFT JOIN patients p ON p.tenant_id = s.tenant_id AND p.id = s.payer_person_id AND s.customer_kind <> 'company'
         WHERE s.id = ${saleId}::uuid
         FOR UPDATE OF s`;
      if (!sale || !hasAt(auth.grants, sale.unit_id, 'fiscal.write')) throw new ProblemException('resource.not_found');
      // Depois de uma devolução parcial, o total já é o saldo: a nota substituta sai por ele.
      if (
        !saleAcceptsFiscalDocument({
          status: sale.status,
          paymentStatus: sale.payment_status,
          total: sale.total.toFixed(2),
        })
      ) {
        throw new ProblemException('fiscal.sale_not_paid');
      }
      const settings = await tx.fiscalSettings.findUnique({
        where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId: sale.legal_entity_id } },
      });
      if (!settings?.enabled || !settings.serviceCode) throw new ProblemException('fiscal.not_configured');
      const company = sale.customer_kind === 'company';
      const takerId = company ? sale.company_id : sale.payer_person_id;
      if (!takerId) throw new ProblemException('fiscal.sale_not_paid');
      const dose = entitlementId
        ? await this.appliedDose(tx, auth.session.tenantId, { id: sale.id, timing: sale.timing }, entitlementId)
        : null;
      const total = dose?.amount ?? sale.note_amount;
      if (total.lte(0)) {
        throw fieldError(
          dose ? 'entitlementId' : 'saleId',
          dose
            ? 'Esta dose ficou sem valor no pacote: não há nota a emitir'
            : 'Esta venda só tem pacote, e a nota dele sai em cada dose aplicada',
        );
      }
      const active = await tx.fiscalDocument.findFirst({
        where: { saleId: sale.id, entitlementId, status: { not: 'cancelled' } },
        select: { id: true },
      });
      if (active) throw new ProblemException('fiscal.document_exists');
      const tax = (rate: Prisma.Decimal) => total.mul(rate).div(100).toDecimalPlaces(2);
      const row = await tx.fiscalDocument.create({
        data: {
          tenantId: auth.session.tenantId,
          saleId: sale.id,
          entitlementId,
          competenceAt: dose?.appliedAt ?? null,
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
          changes: { amount: money(row.amount), ...(entitlementId ? { entitlementId } : {}) },
        },
        tx,
      );
      return (await this.views(tx, [row]))[0]!;
    });
  }

  /** A dose de pacote da venda, com a aplicação que vale e a parte dela no pacote. */
  private async appliedDose(
    tx: TenantTransactionClient,
    tenantId: string,
    sale: { id: string; timing: string | null },
    entitlementId: string,
  ): Promise<{ amount: Prisma.Decimal; appliedAt: Date }> {
    const [dose] = await tx.$queryRaw<{ amount: Prisma.Decimal | null; applied_at: Date | null }[]>`
      SELECT x.amount, a.applied_at
        FROM dose_entitlements e
        LEFT JOIN vaccine_applications a ON a.entitlement_id = e.id AND a.reversed_at IS NULL
        LEFT JOIN sale_dose_amounts(${tenantId}::uuid, ${sale.id}::uuid) x ON x.entitlement_id = e.id
       WHERE e.id = ${entitlementId}::uuid AND e.sale_id = ${sale.id}::uuid AND e.package_item_position IS NOT NULL`;
    if (!dose) throw fieldError('entitlementId', 'A dose não é de um pacote desta venda');
    if (sale.timing !== 'application') {
      throw fieldError('entitlementId', 'Nesta venda, o pacote sai na nota do pagamento');
    }
    if (!dose.applied_at || !dose.amount) {
      throw fieldError('entitlementId', 'A nota da dose sai depois que ela é aplicada');
    }
    return { amount: dose.amount, appliedAt: dose.applied_at };
  }

  /**
   * A rejeitada volta para a fila com o código de serviço e as alíquotas da configuração ATUAL do CNPJ (a rejeição
   * costuma ser de configuração) e com o valor que a venda ou a dose tem agora (ADR-0055 §4). O tomador não muda. A nota
   * em consulta conserva tudo o que foi transmitido.
   */
  async retry(auth: RequestAuth, client: ClientInfo, id: string, channelReviewed = false): Promise<FiscalDocument> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id);
      if (row.status !== 'rejected') throw new ProblemException('fiscal.invalid_status');
      const review = row.rejectionCode === 'NFSE-FILA-ANTIGA';
      const consultOnly = row.rejectionCode === 'NFSE-CONFERIR';
      if (review && !channelReviewed) throw new ProblemException('fiscal.invalid_status');
      const settings = await tx.fiscalSettings.findUnique({
        where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId: row.legalEntityId } },
      });
      if (!settings?.enabled || !settings.serviceCode) throw new ProblemException('fiscal.not_configured');
      const facts = consultOnly ? undefined : (await noteFacts(tx, [id])).get(id);
      if (facts?.entitlementId && !facts.applicationId) {
        throw new ProblemException('fiscal.invalid_status', {
          detail: 'A dose desta nota foi estornada. Se ela for aplicada de novo, a nota volta para a fila sozinha.',
        });
      }
      const amount = facts?.amount ?? row.amount;
      // Nada ficou a faturar (a venda foi cancelada ou a dose perdeu o valor).
      if (amount.lte(0)) throw new ProblemException('fiscal.sale_not_paid');
      const tax = (rate: Prisma.Decimal) => amount.mul(rate).div(100).toDecimalPlaces(2);
      const updated = await tx.fiscalDocument.update({
        where: { id },
        data: {
          status: 'queued',
          nextAttemptAt: this.clock.now(),
          updatedAt: this.clock.now(),
          // Na consulta preservamos o retrato que realmente foi transmitido.
          ...(consultOnly
            ? {}
            : {
                // ADR-0049: o reenvio monta outro retrato (a venda pode ter ganho a aplicação, ou a configuração mudou).
                snapshotId: null,
                amount,
                competenceAt: facts?.appliedAt ?? null,
                serviceCode: settings.serviceCode,
                issRate: settings.issRate,
                issAmount: tax(settings.issRate),
                cbsRate: settings.cbsRate,
                cbsAmount: tax(settings.cbsRate),
                ibsRate: settings.ibsRate,
                ibsAmount: tax(settings.ibsRate),
              }),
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
          changes: review ? { channelReviewed: true } : consultOnly ? { consultOnly: true } : {},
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
    // Nota do emissor nacional (ADR-0020) cancela por evento na Sefin; a simulada, no simulado.
    const national = doc.environment === 'homologation' || doc.environment === 'production';
    const provider = national ? this.national : this.provider;
    if (!national && this.provider.environment !== doc.environment) {
      throw new ProblemException('fiscal.provider_unavailable');
    }
    const result = await provider.cancel({
      tenantId: auth.session.tenantId,
      legalEntityId: doc.legalEntityId,
      documentId: doc.id,
      accessKey: doc.accessKey!,
      environment: doc.environment as FiscalEnvironment,
      reason: input.reason,
      reasonCode: input.reasonCode,
    });
    if (!result.ok) {
      if (result.retryable) throw new ProblemException('fiscal.provider_unavailable');
      throw new ProblemException('fiscal.cancel_rejected', {
        detail: `${result.code}: ${result.message}`.slice(0, 500),
      });
    }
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
      establishment: row ? establishmentOf(row) : DEFAULT_ESTABLISHMENT,
      certificateConfigured: certificateNotAfter !== null,
      certificateExpiresAt: certificateNotAfter?.toISOString() ?? null,
      national: {
        environment: (row?.nationalEnvironment ?? 'disabled') as FiscalNationalEnvironment,
        nbsCode: row?.nbsCode ?? null,
        specialTaxRegime: (row?.specialTaxRegime ?? '0') as FiscalSpecialTaxRegime,
        dpsSeries: row?.dpsSeries ? canonicalDpsSeries(row.dpsSeries) : null,
        dpsNextNumber: Number(row?.dpsNextNumber ?? 1),
        sendIssRate: row?.sendIssRate ?? false,
        approximateTaxes:
          row && row.approxTaxFederal !== null && row.approxTaxState !== null && row.approxTaxMunicipal !== null
            ? {
                federal: money(row.approxTaxFederal),
                state: money(row.approxTaxState),
                municipal: money(row.approxTaxMunicipal),
              }
            : null,
        ibsCbs: {
          cst: row?.ibsCbsCst ?? null,
          classCode: row?.ibsCbsClassCode ?? null,
          operationIndicator: row?.ibsCbsOperationIndicator ?? null,
        },
      },
      version: row?.version ?? 0,
      updated: row
        ? { at: row.updatedAt.toISOString(), userId: row.updatedBy, name: users.get(row.updatedBy) ?? '' }
        : null,
    };
  }

  private doseOf(row: DocumentRow, facts: NoteFacts | undefined): Pick<FiscalDocument, 'dose' | 'review'> {
    return {
      dose: facts?.entitlementId
        ? { entitlementId: facts.entitlementId, vaccine: facts.vaccine ?? '', appliedOn: facts.appliedOn }
        : null,
      review: reviewOf({ status: row.status, amount: money(row.amount) }, facts),
    };
  }

  private async views(tx: TenantTransactionClient, rows: DocumentRow[]): Promise<FiscalDocument[]> {
    if (rows.length === 0) return [];
    const [facts, sales, units, entities, users] = await Promise.all([
      noteFacts(
        tx,
        rows.map((r) => r.id),
      ),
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
      ...this.doseOf(r, facts.get(r.id)),
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
