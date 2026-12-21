import { Inject, Injectable } from '@nestjs/common';
import {
  FISCAL_DESCRIPTION_SENSITIVE_FIELDS,
  FISCAL_DIAGNOSTIC_STATUS_LABELS,
  type FiscalDescriptionConfig,
  type FiscalDescriptionConfigUpdateSchema,
  type FiscalDiagnosticCheck,
  type FiscalDiagnostics,
  type FiscalDiagnosticStatus,
  type FiscalDocumentContent,
  type FiscalDocumentStatus,
  type FiscalDpsState,
  type FiscalEnvironment,
  type FiscalIssue,
  type FiscalNationalEnvironment,
  type FiscalNoteLine,
  type FiscalNoteTaxes,
  type FiscalPreview,
  type FiscalTaxClassification,
  type FiscalTaxClassificationCreateSchema,
  type FiscalTaxRate,
  type FiscalTaxRateCreateSchema,
  type FiscalTaxRules,
  type FiscalTaxRevokeSchema,
  canonicalDpsSeries,
  centsToMoney,
  formatCnpj,
  maskCpf,
  moneyToCents,
  validateFiscalTemplates,
  saleAcceptsFiscalDocument,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { PiiCipher } from '../../core/crypto/pii.js';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { todayIn } from '../patients/patient-rules.js';
import { hasAt } from '../purchases/purchase-rules.js';
import {
  approximateRatesOf,
  competenceOf,
  describe,
  descriptionSettingsOf,
  loadSaleContent,
  noteTaxes,
  taxRulesFor,
} from './fiscal-content.js';
import { dpsSequenceNext } from './fiscal-dps-sequence.js';
import { FISCAL_PROVIDER, type FiscalProvider } from './fiscal-provider.js';
import {
  approximateRatesFor,
  IBPT_TIMEZONE,
  ibptCoveredUntil,
  ibptRateOn,
  ibptRatesInUse,
  ibptStatusOf,
  ibptTargetOf,
} from './ibpt/ibpt-rates.js';

export type FiscalDescriptionInput = z.output<typeof FiscalDescriptionConfigUpdateSchema>;
export type FiscalTaxRateInput = z.output<typeof FiscalTaxRateCreateSchema>;
export type FiscalTaxClassificationInput = z.output<typeof FiscalTaxClassificationCreateSchema>;
export type FiscalTaxRevokeInput = z.output<typeof FiscalTaxRevokeSchema>;

type SettingsRow = Prisma.FiscalSettingsGetPayload<object>;

const m2 = (v: { toFixed(d: number): string }) => v.toFixed(2);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const brDate = (iso: string) => iso.split('-').reverse().join('/');
const brPercent = (v: string) => `${v.replace('.', ',')}%`;
/** Aviso do certificado A1 com esta antecedência. */
const CERTIFICATE_WARNING_DAYS = 30;
const DPS_HISTORY = 30;
const OWN_APP_SERIES = /^(?:\d{1,4}|[0-4]\d{4})$/;

/**
 * Observações de município vindas de fonte oficial (ADR-0049 §3). Só o que foi confirmado; o resto fica com a
 * conferência genérica. Maceió: FAQ da SEFAZ Maceió V.01.2026 (o GISS Online segue como emissor), as regras E0037 a E0039 do
 * Anexo I da NFS-e Nacional (DPS de contribuinte fora do Simples em município fora do convênio ou não parametrizado é
 * recusada) e a nota de teste de 21/12/2026, recusada na Produção Restrita com E0037.
 */
const MUNICIPALITY_NOTES: Record<string, string> = {
  '2704302':
    'Maceió: a SEFAZ informa que o GISS Online segue como emissor, e a Sefin Nacional recusa a DPS de contribuinte do Lucro Real em município fora do convênio ou não parametrizado (regras E0037 a E0039; a nota de teste de 21/12/2026 voltou com E0037). Confirme com a prefeitura antes de ligar a produção.',
};

const WORST: Record<FiscalDiagnosticStatus, number> = { disabled: 0, ok: 1, warning: 2, error: 3 };

/**
 * Configuração ampliada da NFS-e (ADR-0049): a descrição automática por CNPJ, a numeração da DPS por ambiente e série,
 * as regras do IBS e da CBS por vigência, a prévia da nota (sem valor fiscal), o retrato de cada nota e o diagnóstico.
 */
@Injectable()
export class FiscalConfigService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cipher: PiiCipher,
    @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NFSE_PRODUCTION_ENABLED'>,
  ) {}

  // ================================================================ descrição automática

  async description(legalEntityId: string): Promise<FiscalDescriptionConfig> {
    return this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      return this.descriptionView(tx, legalEntityId);
    });
  }

  async updateDescription(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    input: FiscalDescriptionInput,
  ): Promise<FiscalDescriptionConfig> {
    return this.db.run(async (tx) => {
      const entity = await this.entity(tx, legalEntityId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_description:${legalEntityId}`}))`;
      const current = await tx.fiscalDescriptionSettings.findFirst({ where: { legalEntityId } });
      if ((current?.version ?? 0) !== input.version) throw new ProblemException('resource.version_conflict');
      const now = this.clock.now();
      const data = {
        noteTemplate: input.noteTemplate,
        itemTemplate: input.itemTemplate,
        fields: input.fields,
        groupItems: input.groupItems,
        updatedAt: now,
        updatedBy: auth.user.id,
      };
      if (current) {
        await tx.fiscalDescriptionSettings.update({
          where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId } },
          data: { ...data, version: { increment: 1 } },
        });
      } else {
        await tx.fiscalDescriptionSettings.create({
          data: { tenantId: auth.session.tenantId, legalEntityId, ...data },
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.description_updated',
          entityType: 'fiscal_description_settings',
          entityId: legalEntityId,
          entityLabel: entity.corporateName,
          changes: {
            fields: input.fields,
            groupItems: input.groupItems,
            templatesChanged:
              !current || current.noteTemplate !== input.noteTemplate || current.itemTemplate !== input.itemTemplate,
          },
        },
        tx,
      );
      return this.descriptionView(tx, legalEntityId);
    });
  }

  private async descriptionView(tx: TenantTransactionClient, legalEntityId: string): Promise<FiscalDescriptionConfig> {
    const row = await tx.fiscalDescriptionSettings.findFirst({ where: { legalEntityId } });
    const settings = await descriptionSettingsOf(tx, legalEntityId, null);
    const names = row ? await this.userNames(tx, [row.updatedBy]) : new Map<string, string>();
    return {
      legalEntityId,
      noteTemplate: settings.noteTemplate,
      itemTemplate: settings.itemTemplate,
      fields: [...settings.fields],
      groupItems: settings.groupItems,
      isDefault: row === null,
      version: row?.version ?? 0,
      updated: row
        ? { at: row.updatedAt.toISOString(), userId: row.updatedBy, name: names.get(row.updatedBy) ?? '' }
        : null,
    };
  }

  // ================================================================ numeração da DPS

  async dpsState(legalEntityId: string): Promise<FiscalDpsState> {
    return this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      const settings = await tx.fiscalSettings.findFirst({ where: { legalEntityId } });
      const environment = (settings?.nationalEnvironment ?? 'disabled') as FiscalNationalEnvironment;
      // Uma linha por ambiente e série numérica, mesmo que a configuração antiga tenha usado várias grafias.
      const rows = await tx.$queryRaw<{ environment: string; series: string; next: bigint }[]>`
        SELECT environment, series::int::text AS series, max(next_number) AS next
          FROM fiscal_dps_sequences
         WHERE legal_entity_id = ${legalEntityId}::uuid
         GROUP BY environment, series::int ORDER BY environment, series::int`;
      const used = await tx.$queryRaw<
        { environment: string | null; series: string; last_used: bigint; last_change: Date }[]
      >`SELECT dps_environment AS environment, dps_series::int::text AS series, max(dps_number) AS last_used,
               max(updated_at) AS last_change
          FROM fiscal_documents
         WHERE legal_entity_id = ${legalEntityId}::uuid AND dps_id IS NOT NULL
         GROUP BY dps_environment, dps_series::int`;
      const authorized = await tx.$queryRaw<
        { environment: string; series: string; dps_number: bigint; number: string; issued_at: Date }[]
      >`SELECT DISTINCT ON (dps_environment, dps_series::int) dps_environment AS environment, dps_series::int::text AS series,
               dps_number, number, issued_at
          FROM fiscal_documents
         WHERE legal_entity_id = ${legalEntityId}::uuid AND dps_environment IS NOT NULL
           AND status IN ('authorized', 'cancelled') AND number IS NOT NULL AND issued_at IS NOT NULL
         ORDER BY dps_environment, dps_series::int, dps_number DESC`;
      const key = (env: string | null, series: string) => `${env}|${series}`;
      const usedBy = new Map(used.map((u) => [key(u.environment, u.series), u]));
      const authBy = new Map(authorized.map((a) => [key(a.environment, a.series), a]));
      const currentSeries = settings?.dpsSeries ? canonicalDpsSeries(settings.dpsSeries) : null;
      if (environment !== 'disabled' && currentSeries && settings) {
        const current = rows.find((r) => r.environment === environment && r.series === currentSeries);
        if (!current) rows.push({ environment, series: currentSeries, next: settings.dpsNextNumber });
        else if (settings.dpsNextNumber > current.next) current.next = settings.dpsNextNumber;
      }
      const history = await tx.fiscalDocument.findMany({
        where: { legalEntityId, dpsId: { not: null } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: DPS_HISTORY,
        select: {
          id: true,
          dpsEnvironment: true,
          dpsSeries: true,
          dpsNumber: true,
          status: true,
          number: true,
          issuedAt: true,
          updatedAt: true,
        },
      });
      return {
        legalEntityId,
        environment,
        sequences: rows.map((r) => {
          const u = usedBy.get(key(r.environment, r.series));
          const a = authBy.get(key(r.environment, r.series));
          const unknown = usedBy.get(key(null, r.series));
          return {
            environment: r.environment as 'homologation' | 'production',
            series: r.series,
            nextNumber: Number(unknown && unknown.last_used >= r.next ? unknown.last_used + 1n : r.next),
            lastUsedNumber: u?.last_used ? Number(u.last_used) : null,
            lastAuthorized: a
              ? { dpsNumber: Number(a.dps_number), nfseNumber: a.number, issuedAt: a.issued_at.toISOString() }
              : null,
            lastTransmissionAt: u?.last_change?.toISOString() ?? null,
            current: r.environment === environment && r.series === currentSeries,
          };
        }),
        history: history.map((h) => ({
          documentId: h.id,
          environment: h.dpsEnvironment as 'homologation' | 'production' | null,
          series: h.dpsSeries ?? '',
          dpsNumber: Number(h.dpsNumber ?? 1n),
          status: h.status as FiscalDocumentStatus,
          nfseNumber: h.number,
          transmittedAt: h.status === 'queued' ? null : h.updatedAt.toISOString(),
          issuedAt: h.issuedAt?.toISOString() ?? null,
        })),
      };
    });
  }

  // ================================================================ IBS e CBS por vigência

  async taxRules(): Promise<FiscalTaxRules> {
    return this.db.run(async (tx) => {
      const rates = await tx.fiscalTaxRate.findMany({ orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }] });
      const classes = await tx.fiscalTaxClassification.findMany({
        orderBy: [{ classCode: 'asc' }, { validFrom: 'desc' }],
      });
      const names = await this.userNames(tx, [
        ...rates.flatMap((r) => [r.createdBy, r.revokedBy]),
        ...classes.flatMap((c) => [c.createdBy, c.revokedBy]),
      ]);
      return { rates: rates.map((r) => rateView(r, names)), classifications: classes.map((c) => classView(c, names)) };
    });
  }

  async createTaxRate(auth: RequestAuth, client: ClientInfo, input: FiscalTaxRateInput): Promise<FiscalTaxRate> {
    return this.db.run(async (tx) => {
      const row = await this.overlapSafe(() =>
        tx.fiscalTaxRate.create({
          data: {
            tenantId: auth.session.tenantId,
            validFrom: day(input.validFrom),
            validTo: input.validTo ? day(input.validTo) : null,
            municipalityCode: input.municipalityCode,
            cbsRate: input.cbsRate,
            ibsStateRate: input.ibsStateRate,
            ibsMunicipalRate: input.ibsMunicipalRate,
            excludeIss: input.excludeIss,
            excludePisCofins: input.excludePisCofins,
            addsToNoteTotal: input.addsToNoteTotal,
            legalBasis: input.legalBasis,
            source: input.source,
            createdAt: this.clock.now(),
            createdBy: auth.user.id,
          },
        }),
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.tax_rate_created',
          entityType: 'fiscal_tax_rate',
          entityId: row.id,
          entityLabel: `${input.validFrom}${input.validTo ? ` a ${input.validTo}` : ''}`,
          changes: {
            validFrom: input.validFrom,
            validTo: input.validTo,
            municipalityCode: input.municipalityCode,
            cbsRate: input.cbsRate,
            ibsStateRate: input.ibsStateRate,
            ibsMunicipalRate: input.ibsMunicipalRate,
            excludeIss: input.excludeIss,
            excludePisCofins: input.excludePisCofins,
            addsToNoteTotal: input.addsToNoteTotal,
          },
        },
        tx,
      );
      return rateView(row, await this.userNames(tx, [row.createdBy]));
    });
  }

  async revokeTaxRate(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FiscalTaxRevokeInput,
  ): Promise<FiscalTaxRate> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM fiscal_tax_rates WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.fiscalTaxRate.findUnique({ where: { id } });
      if (!current) throw new ProblemException('resource.not_found');
      if (current.revokedAt) throw new ProblemException('fiscal.tax_rule_revoked');
      const row = await tx.fiscalTaxRate.update({
        where: { id },
        data: { revokedAt: this.clock.now(), revokedBy: auth.user.id, revokeReason: input.reason },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.tax_rate_revoked',
          entityType: 'fiscal_tax_rate',
          entityId: id,
          entityLabel: isoDate(current.validFrom),
          changes: {
            validFrom: isoDate(current.validFrom),
            validTo: current.validTo ? isoDate(current.validTo) : null,
            municipalityCode: current.municipalityCode,
          },
        },
        tx,
      );
      return rateView(row, await this.userNames(tx, [row.createdBy, row.revokedBy]));
    });
  }

  async createTaxClassification(
    auth: RequestAuth,
    client: ClientInfo,
    input: FiscalTaxClassificationInput,
  ): Promise<FiscalTaxClassification> {
    return this.db.run(async (tx) => {
      const row = await this.overlapSafe(() =>
        tx.fiscalTaxClassification.create({
          data: {
            tenantId: auth.session.tenantId,
            cst: input.cst,
            classCode: input.classCode,
            description: input.description,
            cbsReduction: input.cbsReduction,
            ibsStateReduction: input.ibsStateReduction,
            ibsMunicipalReduction: input.ibsMunicipalReduction,
            nbsCodes: input.nbsCodes,
            validFrom: day(input.validFrom),
            validTo: input.validTo ? day(input.validTo) : null,
            legalBasis: input.legalBasis,
            createdAt: this.clock.now(),
            createdBy: auth.user.id,
          },
        }),
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.tax_classification_created',
          entityType: 'fiscal_tax_classification',
          entityId: row.id,
          entityLabel: input.classCode,
          changes: {
            cst: input.cst,
            classCode: input.classCode,
            cbsReduction: input.cbsReduction,
            ibsStateReduction: input.ibsStateReduction,
            ibsMunicipalReduction: input.ibsMunicipalReduction,
            nbsCodes: input.nbsCodes,
            validFrom: input.validFrom,
            validTo: input.validTo,
          },
        },
        tx,
      );
      return classView(row, await this.userNames(tx, [row.createdBy]));
    });
  }

  async revokeTaxClassification(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FiscalTaxRevokeInput,
  ): Promise<FiscalTaxClassification> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM fiscal_tax_classifications WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.fiscalTaxClassification.findUnique({ where: { id } });
      if (!current) throw new ProblemException('resource.not_found');
      if (current.revokedAt) throw new ProblemException('fiscal.tax_rule_revoked');
      const row = await tx.fiscalTaxClassification.update({
        where: { id },
        data: { revokedAt: this.clock.now(), revokedBy: auth.user.id, revokeReason: input.reason },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.tax_classification_revoked',
          entityType: 'fiscal_tax_classification',
          entityId: id,
          entityLabel: current.classCode,
          changes: { cst: current.cst, classCode: current.classCode, validFrom: isoDate(current.validFrom) },
        },
        tx,
      );
      return classView(row, await this.userNames(tx, [row.createdBy, row.revokedBy]));
    });
  }

  /** A vigência sobreposta (a guarda do banco confere sob trava) vira `fiscal.tax_rule_overlap`. */
  private async overlapSafe<T>(create: () => Promise<T>): Promise<T> {
    try {
      return await create();
    } catch (error) {
      // O adaptador do driver não repassa o CONSTRAINT do RAISE; o código vem no começo da mensagem.
      if (databaseCodeOf(error) === 'fiscal_tax_rule_overlap') {
        throw new ProblemException('fiscal.tax_rule_overlap');
      }
      throw error;
    }
  }

  // ================================================================ prévia e conteúdo da nota

  /** A prévia da nota de uma venda: não reserva número, não grava nada e não tem valor fiscal. */
  async preview(auth: RequestAuth, saleId: string, entitlementId: string | null = null): Promise<FiscalPreview> {
    return this.db.run(async (tx) => {
      const sale = await tx.sale.findUnique({
        where: { id: saleId },
        select: {
          id: true,
          number: true,
          unitId: true,
          legalEntityId: true,
          status: true,
          paymentStatus: true,
          total: true,
          customerKind: true,
          payerPersonId: true,
          companyId: true,
          packageNoteTiming: true,
        },
      });
      if (!sale || !hasAt(auth.grants, sale.unitId, 'fiscal.read')) throw new ProblemException('resource.not_found');
      if (sale.status !== 'confirmed') {
        throw new ProblemException('fiscal.preview_unavailable', {
          errors: [{ path: 'saleId', message: 'A prévia é da venda confirmada' }],
        });
      }
      const [unit, entity, settings, existing] = await Promise.all([
        tx.unit.findUniqueOrThrow({ where: { id: sale.unitId }, select: { id: true, name: true, timezone: true } }),
        tx.legalEntity.findUniqueOrThrow({
          where: { id: sale.legalEntityId },
          select: { id: true, cnpj: true, corporateName: true },
        }),
        tx.fiscalSettings.findFirst({ where: { legalEntityId: sale.legalEntityId } }),
        tx.fiscalDocument.findFirst({
          where: { saleId: sale.id, entitlementId, status: { not: 'cancelled' } },
          orderBy: { createdAt: 'desc' },
          select: { id: true, status: true, amount: true, createdAt: true },
        }),
      ]);
      const issues: FiscalIssue[] = [];
      const descSettings = await descriptionSettingsOf(tx, sale.legalEntityId, settings?.serviceDescription ?? null);
      const settled = saleAcceptsFiscalDocument({
        status: sale.status,
        paymentStatus: sale.paymentStatus,
        total: sale.total.toFixed(2),
      });
      // ADR-0055 §4: a escolha gravada na quitação; antes dela, a do CNPJ hoje.
      const byDose = (sale.packageNoteTiming ?? (settled ? 'payment' : settings?.packageNoteTiming)) === 'application';
      const content = await loadSaleContent(tx, auth.session.tenantId, sale.id, {
        scope: { entitlementId, withoutPackages: byDose },
        fields: descSettings.fields,
        timezone: unit.timezone,
        cipher: this.cipher,
      });
      const partial = byDose || entitlementId !== null;
      const amountCents = existing
        ? moneyToCents(m2(existing.amount))
        : partial
          ? content.totalCents
          : moneyToCents(m2(sale.total));
      const competence =
        (entitlementId ? content.entries[0]?.appliedOn : null) ??
        (existing ? competenceOf(unit.timezone, existing.createdAt) : todayIn(unit.timezone, this.clock.now()));
      const approximate = settings ? await approximateRatesFor(tx, settings, competence) : null;
      const described = describe(descSettings, content, amountCents, approximate, true);
      if (!settings?.enabled) {
        issues.push({
          level: 'warning',
          code: 'not_enabled',
          message: 'A emissão automática está desligada neste CNPJ',
        });
      }
      if (!settled) {
        issues.push({ level: 'warning', code: 'not_paid', message: 'A nota sai quando a venda estiver paga' });
      }
      if (existing) {
        issues.push({ level: 'warning', code: 'document_exists', message: 'A venda já tem nota fiscal' });
      }
      if (content.entries.length === 0 && partial) {
        issues.push({
          level: 'error',
          code: 'package_by_dose',
          message: entitlementId
            ? 'A dose não é de um pacote ativo desta venda'
            : 'Esta venda só tem pacote: a nota sai em cada dose aplicada',
        });
      } else if (entitlementId && !byDose) {
        issues.push({
          level: 'error',
          code: 'package_by_dose',
          message: 'Nesta venda, o pacote sai na nota do pagamento',
        });
      } else if (entitlementId && content.pendingApplications > 0) {
        issues.push({ level: 'error', code: 'dose_not_applied', message: 'A nota sai depois que a dose é aplicada' });
      }
      if (content.entries.length === 0 && partial) {
        // Sem linhas, não há o que descrever; o motivo já está na lista.
      } else if (described.ok) {
        for (const w of described.warnings) issues.push({ level: 'warning', code: 'description', message: w });
      } else {
        for (const e of described.errors) issues.push({ level: 'error', code: e.code, message: e.message });
      }
      if (!approximate) {
        issues.push({
          level: 'warning',
          code: 'approximate_missing',
          message: 'Sem os percentuais dos tributos aproximados (Lei 12.741/2012): a nota não informa o valor',
        });
      }
      let taxes: FiscalNoteTaxes | null = null;
      if (settings) {
        const rules = await taxRulesFor(tx, competence, settings.municipalityCode, settings.ibsCbsClassCode);
        taxes = noteTaxes({
          competence,
          amountCents,
          issRate: m2(settings.issRate),
          issWithheld: settings.issWithheld && sale.customerKind === 'company',
          rules,
          approximate,
        });
        if (!taxes.ibsCbs) {
          issues.push({
            level: 'warning',
            code: 'ibs_cbs_rules_missing',
            message:
              'Sem alíquota ou classificação do IBS/CBS vigente na competência: a nota usa a alíquota fixa da configuração',
          });
        }
      }
      const nationalEnv = (settings?.nationalEnvironment ?? 'disabled') as FiscalNationalEnvironment;
      const environment: FiscalEnvironment | null =
        nationalEnv !== 'disabled' ? nationalEnv : this.provider.name === 'simulated' ? 'simulated' : null;
      let dps: FiscalPreview['dps'] = null;
      if (nationalEnv !== 'disabled' && settings?.dpsSeries) {
        const next = await dpsSequenceNext(tx, {
          legalEntityId: sale.legalEntityId,
          environment: nationalEnv,
          series: settings.dpsSeries,
          floor: settings.dpsNextNumber,
        });
        dps = { environment: nationalEnv, series: canonicalDpsSeries(settings.dpsSeries), nextNumber: Number(next) };
      }
      return {
        preview: true,
        environment,
        sale: { id: sale.id, number: sale.number, paid: settled },
        unit: { id: unit.id, name: unit.name },
        provider: {
          legalEntityId: entity.id,
          cnpj: entity.cnpj,
          corporateName: entity.corporateName,
          municipalRegistration: settings?.municipalRegistration ?? null,
          municipalityCode: settings?.municipalityCode ?? null,
        },
        taker: await this.taker(tx, auth.session.tenantId, sale),
        description: described.ok ? described.description : null,
        additionalInfo: described.ok ? described.additionalInfo : null,
        mode: described.ok ? described.mode : null,
        lines: described.ok
          ? described.lines.map((l) => ({
              number: l.number,
              kind: l.kind,
              name: l.name,
              manufacturer: l.manufacturer,
              lotNumber: l.lotNumber,
              expiresOn: l.expiresOn,
              applied: l.applied,
              appliedOn: l.appliedOn,
              packageName: l.packageName,
              quantity: l.quantity,
              unitPrice: centsToMoney(l.unitPriceCents),
              discount: centsToMoney(l.discountCents),
              total: centsToMoney(l.totalCents),
            }))
          : [],
        totals: {
          gross: centsToMoney(content.grossCents),
          discount: centsToMoney(content.discountCents),
          total: centsToMoney(content.totalCents),
        },
        taxes,
        dps,
        existingDocument: existing ? { id: existing.id, status: existing.status as FiscalDocumentStatus } : null,
        issues,
        canEmit: !issues.some((i) => i.level === 'error') && settled && !existing && settings?.enabled === true,
      };
    });
  }

  /** O tomador da prévia, com o CPF mascarado (o CNPJ da empresa sai inteiro). */
  private async taker(
    tx: TenantTransactionClient,
    tenantId: string,
    sale: { customerKind: string; payerPersonId: string | null; companyId: string | null },
  ): Promise<FiscalPreview['taker']> {
    if (sale.customerKind === 'company' && sale.companyId) {
      const c = await tx.clientCompany.findUniqueOrThrow({
        where: { id: sale.companyId },
        select: { cnpj: true, corporateName: true },
      });
      return { kind: 'company', name: c.corporateName, document: formatCnpj(c.cnpj) };
    }
    if (sale.payerPersonId) {
      const p = await tx.patient.findUniqueOrThrow({
        where: { id: sale.payerPersonId },
        select: { id: true, fullName: true, socialName: true, cpfCiphertext: true },
      });
      const cpf = p.cpfCiphertext ? this.cipher.open({ tenantId, patientId: p.id }, 'cpf', p.cpfCiphertext) : null;
      return { kind: 'person', name: p.socialName ?? p.fullName, document: cpf ? maskCpf(cpf) : null };
    }
    return null;
  }

  /** O retrato imutável da nota: a descrição, as linhas (uma por dose, com o lote) e os tributos. */
  async content(auth: RequestAuth, id: string): Promise<FiscalDocumentContent> {
    return this.db.run(async (tx) => {
      const doc = await tx.fiscalDocument.findUnique({
        where: { id },
        select: { id: true, unitId: true, snapshotId: true },
      });
      if (!doc || !hasAt(auth.grants, doc.unitId, 'fiscal.read')) throw new ProblemException('resource.not_found');
      if (!doc.snapshotId) return { documentId: doc.id, snapshot: null };
      const snap = await tx.fiscalDocumentSnapshot.findUniqueOrThrow({
        where: { id: doc.snapshotId },
        include: { items: { orderBy: { position: 'asc' } } },
      });
      return {
        documentId: doc.id,
        snapshot: {
          createdAt: snap.createdAt.toISOString(),
          description: snap.description,
          additionalInfo: snap.additionalInfo,
          mode: snap.mode as 'full' | 'compact' | 'split',
          lines: snap.items.map((i): FiscalNoteLine => ({
            number: i.position,
            kind: i.kind as 'vaccine' | 'service',
            name: i.name,
            manufacturer: i.manufacturer,
            lotNumber: i.lotNumber,
            expiresOn: i.expiresOn ? isoDate(i.expiresOn) : null,
            applied: i.applied,
            appliedOn: i.appliedOn ? isoDate(i.appliedOn) : null,
            packageName: i.packageName,
            quantity: i.quantity,
            unitPrice: m2(i.unitPrice),
            discount: m2(i.discount),
            total: m2(i.total),
          })),
          taxes: snap.taxes as unknown as FiscalNoteTaxes,
        },
      };
    });
  }

  // ================================================================ diagnóstico

  /** Conferências locais de cada CNPJ (nada vai à Sefin): 🟢 ok, 🟡 pendência, 🔴 erro, ⚪ desligado. */
  async diagnostics(): Promise<FiscalDiagnostics> {
    return this.db.run(async (tx) => {
      const now = this.clock.now();
      const entities = await tx.legalEntity.findMany({
        orderBy: { corporateName: 'asc' },
        select: { id: true, cnpj: true, corporateName: true },
      });
      const items = [];
      for (const e of entities) {
        const settings = await tx.fiscalSettings.findFirst({ where: { legalEntityId: e.id } });
        const checks = await this.checksFor(tx, e.id, settings, now);
        const status: FiscalDiagnosticStatus = !settings?.enabled
          ? 'disabled'
          : checks.reduce<FiscalDiagnosticStatus>((w, c) => (WORST[c.status] > WORST[w] ? c.status : w), 'ok');
        items.push({ legalEntityId: e.id, cnpj: e.cnpj, corporateName: e.corporateName, status, checks });
      }
      return { checkedAt: now.toISOString(), items };
    });
  }

  private async checksFor(tx: TenantTransactionClient, legalEntityId: string, s: SettingsRow | null, now: Date) {
    const out: FiscalDiagnostics['items'][number]['checks'] = [];
    const add = (
      check: FiscalDiagnosticCheck,
      label: string,
      status: FiscalDiagnosticStatus,
      message: string,
      fix: string | null = null,
    ) => out.push({ check, label, status, message, fix: status === 'ok' || status === 'disabled' ? null : fix });
    const nationalEnv = (s?.nationalEnvironment ?? 'disabled') as FiscalNationalEnvironment;
    const national = nationalEnv !== 'disabled';
    const offNational = (check: FiscalDiagnosticCheck, label: string) =>
      add(check, label, 'disabled', 'Emissor nacional desligado neste CNPJ');

    // Certificado A1.
    const cert = await tx.fiscalCertificate.findFirst({
      where: { legalEntityId, status: 'active' },
      select: { notAfter: true },
    });
    if (!national && !cert) offNational('certificate', 'Certificado digital A1');
    else if (!cert)
      add(
        'certificate',
        'Certificado digital A1',
        'error',
        'Sem certificado A1',
        'Envie o certificado A1 (.pfx) do CNPJ',
      );
    else if (cert.notAfter <= now) {
      add('certificate', 'Certificado digital A1', 'error', 'O certificado A1 venceu', 'Envie o certificado novo');
    } else if (cert.notAfter.getTime() - now.getTime() < CERTIFICATE_WARNING_DAYS * 86_400_000) {
      add(
        'certificate',
        'Certificado digital A1',
        'warning',
        `O certificado vence em ${isoDate(cert.notAfter).split('-').reverse().join('/')}`,
        'Providencie a renovação do certificado',
      );
    } else
      add(
        'certificate',
        'Certificado digital A1',
        'ok',
        `Válido até ${isoDate(cert.notAfter).split('-').reverse().join('/')}`,
      );

    // Inscrição municipal.
    if (!s?.municipalRegistration) {
      add(
        'municipal_registration',
        'Inscrição municipal',
        'error',
        'Sem inscrição municipal',
        'Informe a inscrição municipal do CNPJ',
      );
    } else if (s.municipalRegistration.length > 15) {
      add(
        'municipal_registration',
        'Inscrição municipal',
        'error',
        'A DPS aceita até 15 caracteres',
        'Confira a inscrição',
      );
    } else add('municipal_registration', 'Inscrição municipal', 'ok', 'Informada');

    // Regime tributário.
    if ((s?.taxRegime ?? 'lucro_real') === 'simples_nacional') {
      add(
        'tax_regime',
        'Regime tributário',
        'error',
        'O emissor ainda não atende o Simples Nacional',
        'Confira o regime',
      );
    } else
      add(
        'tax_regime',
        'Regime tributário',
        'ok',
        s?.taxRegime === 'lucro_presumido' ? 'Lucro Presumido' : 'Lucro Real',
      );

    // Código de serviço (cTribNac) e código municipal.
    if (!s?.serviceCode || !/^\d{6}$/.test(s.serviceCode)) {
      add('service_code', 'Código de tributação nacional', 'error', 'Sem o código de 6 dígitos', 'Informe o cTribNac');
    } else {
      add(
        'service_code',
        'Código de tributação nacional',
        'ok',
        `cTribNac ${s.serviceCode}${s.municipalTaxCode ? ` · cTribMun ${s.municipalTaxCode}` : ''}`,
      );
    }

    // Regras do IBS/CBS vigentes hoje (para NBS e classificação).
    const today = isoDate(now);
    const rules = await taxRulesFor(tx, today, s?.municipalityCode ?? null, s?.ibsCbsClassCode ?? null);

    // NBS.
    if (!s?.nbsCode) {
      if (national) add('nbs', 'Código NBS', 'error', 'Sem o código NBS', 'Informe o NBS do serviço (9 dígitos)');
      else add('nbs', 'Código NBS', 'warning', 'Sem o código NBS', 'Informe o NBS do serviço (9 dígitos)');
    } else if (
      rules.classification &&
      rules.classification.nbsCodes.length > 0 &&
      !rules.classification.nbsCodes.includes(s.nbsCode)
    ) {
      add(
        'nbs',
        'Código NBS',
        'warning',
        `O NBS ${s.nbsCode} não está entre os da classificação ${rules.classification.classCode}`,
        'Confira o NBS ou a classificação tributária com a contabilidade',
      );
    } else add('nbs', 'Código NBS', 'ok', `NBS ${s.nbsCode}`);

    // Série e numeração da DPS.
    if (!national) {
      offNational('dps_series', 'Série da DPS');
      offNational('dps_numbering', 'Numeração da DPS');
    } else if (!s?.dpsSeries || !OWN_APP_SERIES.test(s.dpsSeries) || Number(s.dpsSeries) === 0) {
      add(
        'dps_series',
        'Série da DPS',
        'error',
        'Série ausente ou fora de 1 a 49999 (E0010)',
        'Informe a série do aplicativo próprio',
      );
      add('dps_numbering', 'Numeração da DPS', 'error', 'Sem série, sem numeração', 'Informe a série');
    } else {
      add(
        'dps_series',
        'Série da DPS',
        'ok',
        `Série ${canonicalDpsSeries(s.dpsSeries)} (${nationalEnv === 'production' ? 'produção' : 'Produção Restrita'})`,
      );
      const next = await dpsSequenceNext(tx, {
        legalEntityId,
        environment: nationalEnv,
        series: s.dpsSeries,
        floor: s.dpsNextNumber,
      });
      const [used] = await tx.$queryRaw<{ max: bigint | null }[]>`
        SELECT max(dps_number) AS max FROM fiscal_documents
         WHERE legal_entity_id = ${legalEntityId}::uuid AND dps_environment = ${nationalEnv}
           AND dps_series::int = ${s.dpsSeries}::int`;
      if (used?.max !== null && used?.max !== undefined && used.max >= next) {
        add(
          'dps_numbering',
          'Numeração da DPS',
          'error',
          `O próximo número (${String(next)}) não passa do último usado (${String(used.max)})`,
          'Grave a configuração de novo: o número sobe sozinho',
        );
      } else add('dps_numbering', 'Numeração da DPS', 'ok', `Próximo número: ${String(next)}`);
    }

    // ISS.
    if (!s || Number(s.issRate) === 0) {
      add(
        'iss',
        'ISS',
        'warning',
        'Alíquota do ISS zerada',
        'Informe a alíquota do município (confirmada pela contabilidade)',
      );
    } else {
      add(
        'iss',
        'ISS',
        'ok',
        `${m2(s.issRate).replace('.', ',')}%${s.issWithheld ? ' · retido quando o tomador é empresa' : ''}`,
      );
    }

    // IBS e CBS.
    if (!rules.rate) {
      add(
        'ibs_cbs',
        'IBS e CBS',
        'warning',
        'Sem alíquota do IBS e da CBS vigente hoje: a nota usa a alíquota fixa da configuração',
        'Cadastre as alíquotas do período com a fundamentação legal',
      );
    } else {
      add(
        'ibs_cbs',
        'IBS e CBS',
        'ok',
        `CBS ${rules.rate.cbs.replace('.', ',')}% · IBS UF ${rules.rate.ibsState.replace('.', ',')}% · IBS Mun ${rules.rate.ibsMunicipal.replace('.', ',')}%`,
      );
    }

    // Classificação tributária.
    if (!s?.ibsCbsCst || !s.ibsCbsClassCode) {
      add(
        'tax_classification',
        'Classificação tributária (CST e cClassTrib)',
        national ? 'error' : 'warning',
        'Sem CST ou cClassTrib',
        'Informe o CST e a classificação na configuração',
      );
    } else if (!s.ibsCbsClassCode.startsWith(s.ibsCbsCst)) {
      add(
        'tax_classification',
        'Classificação tributária (CST e cClassTrib)',
        'error',
        'A classificação não começa pelo CST (E0959)',
        'Confira o CST e a classificação',
      );
    } else if (!rules.classification) {
      add(
        'tax_classification',
        'Classificação tributária (CST e cClassTrib)',
        'warning',
        `Sem a redução da classificação ${s.ibsCbsClassCode} vigente hoje`,
        'Cadastre a classificação com as reduções e a fundamentação',
      );
    } else {
      add(
        'tax_classification',
        'Classificação tributária (CST e cClassTrib)',
        'ok',
        `CST ${s.ibsCbsCst} · cClassTrib ${s.ibsCbsClassCode} · redução ${rules.classification.cbs.replace('.', ',')}%`,
      );
    }

    // Tributos aproximados: a tabela do IBPT vigente hoje ou, sem ela, os percentuais digitados na configuração.
    const approx = s ? approximateRatesOf(s) : null;
    const ibptToday = todayIn(IBPT_TIMEZONE, now);
    const ibptTarget = ibptTargetOf(s);
    const ibptRows = ibptTarget ? await ibptRatesInUse(tx, legalEntityId, ibptTarget) : [];
    const ibptStatus = ibptStatusOf(ibptRows, ibptToday);
    const ibptCurrent = ibptRateOn(ibptRows, ibptToday);
    const ibptEnabled = (await tx.fiscalIbptSettings.findFirst({ where: { legalEntityId } }))?.enabled ?? false;
    if (ibptCurrent) {
      const until = brDate(ibptCoveredUntil(ibptRows, ibptToday)!);
      const origin = ibptCurrent.source === 'manual' ? 'Preenchimento manual' : 'IBPT';
      add(
        'approximate_taxes',
        'Tributos aproximados (Lei 12.741/2012)',
        ibptStatus === 'expiring' ? 'warning' : 'ok',
        `${origin}, versão ${ibptCurrent.tableVersion}, vale até ${until} · Federal ${brPercent(m2(ibptCurrent.federalRate))} · Estadual ${brPercent(m2(ibptCurrent.stateRate))} · Municipal ${brPercent(m2(ibptCurrent.municipalRate))}`,
        ibptStatus === 'expiring' ? 'Atualize a tabela do IBPT antes do vencimento' : undefined,
      );
    } else if (approx && (ibptEnabled || ibptStatus === 'expired')) {
      add(
        'approximate_taxes',
        'Tributos aproximados (Lei 12.741/2012)',
        'warning',
        `${ibptStatus === 'expired' ? 'A tabela do IBPT venceu' : 'Ainda sem a tabela do IBPT'}: a nota usa os percentuais digitados na configuração`,
        'Atualize a tabela do IBPT',
      );
    } else if (!approx) {
      add(
        'approximate_taxes',
        'Tributos aproximados (Lei 12.741/2012)',
        national ? 'error' : 'warning',
        ibptStatus === 'expired'
          ? 'A tabela do IBPT venceu e não há outros percentuais'
          : 'Sem os percentuais aproximados',
        'Atualize a tabela do IBPT ou informe os percentuais da tabela vigente (federal, estadual e municipal)',
      );
    } else if (Number(approx.federal) + Number(approx.state) + Number(approx.municipal) === 0) {
      add(
        'approximate_taxes',
        'Tributos aproximados (Lei 12.741/2012)',
        'warning',
        'Os percentuais estão zerados',
        'Confira os percentuais da tabela vigente',
      );
    } else {
      add(
        'approximate_taxes',
        'Tributos aproximados (Lei 12.741/2012)',
        'ok',
        `Federal ${approx.federal.replace('.', ',')}% · Estadual ${approx.state.replace('.', ',')}% · Municipal ${approx.municipal.replace('.', ',')}%`,
      );
    }

    // Descrição automática.
    const desc = await descriptionSettingsOf(tx, legalEntityId, s?.serviceDescription ?? null);
    const templateIssues = validateFiscalTemplates(desc.noteTemplate, desc.itemTemplate);
    if (templateIssues.length > 0) {
      add('description', 'Descrição automática', 'error', templateIssues[0]!.message, 'Corrija o modelo da descrição');
    } else if (!desc.fields.includes('lot') || !desc.fields.includes('expiry')) {
      add(
        'description',
        'Descrição automática',
        'warning',
        'O lote ou a validade estão desligados: a nota sai sem a rastreabilidade',
        'Ligue o lote e a validade na descrição',
      );
    } else if (desc.fields.some((f) => FISCAL_DESCRIPTION_SENSITIVE_FIELDS.includes(f))) {
      add(
        'description',
        'Descrição automática',
        'warning',
        'Dados pessoais do paciente ligados na descrição (LGPD)',
        'Confirme a necessidade ou desligue os dados do paciente',
      );
    } else add('description', 'Descrição automática', 'ok', 'Com lote e validade, sem dados do paciente');

    // Canal de emissão e município.
    const channel = s?.issuerChannel ?? 'national_api';
    if (channel === 'municipal_system') {
      add(
        'issuer_channel',
        'Canal de emissão',
        'error',
        'Sistema da prefeitura: sem integração, a emissão automática não sai',
        'Emita pelo sistema da prefeitura até a integração',
      );
    } else if (
      s &&
      (s.operationNature !== 'taxable' ||
        (s.incidenceMunicipalityCode && s.incidenceMunicipalityCode !== s.municipalityCode))
    ) {
      add(
        'issuer_channel',
        'Canal de emissão',
        'error',
        'A emissão automática atende só a operação tributável no município do CNPJ',
        'Confira a natureza da operação e o município de incidência',
      );
    } else add('issuer_channel', 'Canal de emissão', 'ok', 'API da NFS-e Nacional');

    if (!s?.municipalityCode) {
      add('municipality', 'Município', 'error', 'Sem o código IBGE do município', 'Informe o município do CNPJ');
    } else if (MUNICIPALITY_NOTES[s.municipalityCode]) {
      add(
        'municipality',
        'Município',
        'warning',
        MUNICIPALITY_NOTES[s.municipalityCode]!,
        'Confirme o canal de emissão com a prefeitura',
      );
    } else add('municipality', 'Município', 'ok', `IBGE ${s.municipalityCode}`);

    // Ambiente.
    if (!national) {
      add(
        'environment',
        'Ambiente',
        this.provider.name === 'simulated' ? 'ok' : 'warning',
        this.provider.name === 'simulated'
          ? 'Emissor simulado (sem valor fiscal)'
          : 'Emissor nacional desligado: as notas ficam na fila sem emitir',
        'Ligue a Produção Restrita para testar com o certificado',
      );
    } else if (nationalEnv === 'production' && !this.env.NFSE_PRODUCTION_ENABLED) {
      add(
        'environment',
        'Ambiente',
        'error',
        'Produção travada no servidor',
        'A liberação da produção é do proprietário',
      );
    } else {
      add(
        'environment',
        'Ambiente',
        'ok',
        nationalEnv === 'production' ? 'Produção (com valor fiscal)' : 'Produção Restrita (sem valor fiscal)',
      );
    }
    return out;
  }

  // ================================================================ apoio

  private async entity(tx: TenantTransactionClient, legalEntityId: string) {
    const entity = await tx.legalEntity.findUnique({
      where: { id: legalEntityId },
      select: { id: true, cnpj: true, corporateName: true },
    });
    if (!entity) throw new ProblemException('resource.not_found');
    return entity;
  }

  private async userNames(tx: TenantTransactionClient, ids: (string | null)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (wanted.length === 0) return new Map();
    const users = await tx.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }
}

/** Rótulo do status do diagnóstico (para a tela, que mostra 🟢🟡🔴⚪). */
export const diagnosticLabel = (s: FiscalDiagnosticStatus) => FISCAL_DIAGNOSTIC_STATUS_LABELS[s];

const stamp = (at: Date, userId: string, names: Map<string, string>) => ({
  at: at.toISOString(),
  userId,
  name: names.get(userId) ?? '',
});

function rateView(r: Prisma.FiscalTaxRateGetPayload<object>, names: Map<string, string>): FiscalTaxRate {
  return {
    id: r.id,
    validFrom: isoDate(r.validFrom),
    validTo: r.validTo ? isoDate(r.validTo) : null,
    municipalityCode: r.municipalityCode,
    cbsRate: m2(r.cbsRate),
    ibsStateRate: m2(r.ibsStateRate),
    ibsMunicipalRate: m2(r.ibsMunicipalRate),
    excludeIss: r.excludeIss,
    excludePisCofins: r.excludePisCofins,
    addsToNoteTotal: r.addsToNoteTotal,
    legalBasis: r.legalBasis,
    source: r.source,
    created: stamp(r.createdAt, r.createdBy, names),
    revoked:
      r.revokedAt && r.revokedBy ? { ...stamp(r.revokedAt, r.revokedBy, names), reason: r.revokeReason ?? '' } : null,
  };
}

function classView(
  c: Prisma.FiscalTaxClassificationGetPayload<object>,
  names: Map<string, string>,
): FiscalTaxClassification {
  return {
    id: c.id,
    cst: c.cst,
    classCode: c.classCode,
    description: c.description,
    cbsReduction: m2(c.cbsReduction),
    ibsStateReduction: m2(c.ibsStateReduction),
    ibsMunicipalReduction: m2(c.ibsMunicipalReduction),
    nbsCodes: c.nbsCodes,
    validFrom: isoDate(c.validFrom),
    validTo: c.validTo ? isoDate(c.validTo) : null,
    legalBasis: c.legalBasis,
    created: stamp(c.createdAt, c.createdBy, names),
    revoked:
      c.revokedAt && c.revokedBy ? { ...stamp(c.revokedAt, c.revokedBy, names), reason: c.revokeReason ?? '' } : null,
  };
}
