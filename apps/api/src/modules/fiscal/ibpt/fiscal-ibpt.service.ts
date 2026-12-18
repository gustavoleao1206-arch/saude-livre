import { Inject, Injectable } from '@nestjs/common';
import {
  type FiscalIbptManualRateSchema,
  type FiscalIbptQuote,
  type FiscalIbptRate,
  type FiscalIbptRateSource,
  type FiscalIbptRestoreSchema,
  type FiscalIbptResult,
  type FiscalIbptState,
  type FiscalIbptSync,
  type FiscalIbptUpdateSchema,
  ufOfIbptFileName,
  ufOfMunicipality,
  type Uf,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { FiscalIbptTokenCipher } from '../../../core/crypto/fiscal-ibpt.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { JobTenantsService } from '../../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { sanitizeFileName } from '../../data-imports/spreadsheet.js';
import { todayIn } from '../../patients/patient-rules.js';
import { quoteFromCsv } from './ibpt-csv.js';
import { IBPT_PROVIDER, IbptError, type IbptProvider, type IbptQuote } from './ibpt-provider.js';
import {
  IBPT_TIMEZONE,
  ibptRateOn,
  type IbptRateRow,
  ibptRatesInUse,
  ibptStatusOf,
  type IbptTarget,
  ibptTargetOf,
} from './ibpt-rates.js';

export type FiscalIbptUpdateInput = z.output<typeof FiscalIbptUpdateSchema>;
export type FiscalIbptManualRateInput = z.output<typeof FiscalIbptManualRateSchema>;
export type FiscalIbptRestoreInput = z.output<typeof FiscalIbptRestoreSchema>;

/** Quem pediu a consulta. Sem ele: a rotina automática. */
interface Actor {
  readonly auth: RequestAuth;
  readonly client: ClientInfo;
}

interface Prepared {
  readonly target: IbptTarget;
  readonly cnpj: string;
  readonly token: string;
}

const HISTORY = 30;
const HOUR_MS = 3_600_000;
/** Com a tabela em dia, uma consulta por dia. */
const REFRESH_MS = 24 * HOUR_MS;

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** Espera depois de falhas seguidas: 1 h, 2 h, 4 h… até 24 h. Token recusado só muda quando a pessoa troca: 24 h. */
export const ibptRetryMs = (result: FiscalIbptResult, failures: number): number =>
  result === 'token_rejected' || result === 'code_not_found'
    ? REFRESH_MS
    : Math.min(REFRESH_MS, HOUR_MS * 2 ** Math.min(failures - 1, 5));

const PROBLEM_OF = {
  token_rejected: 'fiscal.ibpt_token_rejected',
  code_not_found: 'fiscal.ibpt_code_not_found',
  expired_table: 'fiscal.ibpt_table_expired',
  invalid_response: 'fiscal.ibpt_unavailable',
  unavailable: 'fiscal.ibpt_unavailable',
} as const satisfies Record<Exclude<FiscalIbptResult, 'updated' | 'unchanged'>, string>;

/**
 * Tributos aproximados pela tabela do IBPT (ADR-0049 etapa 2), por CNPJ: o token cifrado, a consulta à API oficial, o CSV
 * oficial, o preenchimento manual e a volta à tabela automática. A tabela guardada é o cache: a nota nunca consulta o
 * IBPT, e a queda dele não muda nada até a tabela vencer.
 */
@Injectable()
export class FiscalIbptService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cipher: FiscalIbptTokenCipher,
    private readonly jobTenants: JobTenantsService,
    @Inject(IBPT_PROVIDER) private readonly provider: IbptProvider,
  ) {}

  async state(legalEntityId: string): Promise<FiscalIbptState> {
    return this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      return this.view(tx, legalEntityId);
    });
  }

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    input: FiscalIbptUpdateInput,
  ): Promise<FiscalIbptState> {
    const { tenantId } = auth.session;
    return this.db.run(async (tx) => {
      const entity = await this.entity(tx, legalEntityId);
      await this.lock(tx, legalEntityId);
      const current = await tx.fiscalIbptSettings.findFirst({ where: { legalEntityId } });
      if ((current?.version ?? 0) !== input.version) throw new ProblemException('resource.version_conflict');
      const tokenChanged = input.token !== undefined && !(input.token === null && !current?.tokenSealed);
      const hasToken = input.token === undefined ? !!current?.tokenSealed : input.token !== null;
      if (input.enabled && !hasToken) throw new ProblemException('fiscal.ibpt_token_required');
      const now = this.clock.now();
      const data = {
        enabled: input.enabled,
        // Ligou ou trocou o token: a rotina consulta na próxima passada.
        nextCheckAt: !input.enabled ? null : tokenChanged || !current?.enabled ? now : current.nextCheckAt,
        ...(tokenChanged
          ? {
              tokenSealed: input.token ? this.cipher.seal({ tenantId, legalEntityId }, input.token) : null,
              tokenUpdatedAt: input.token ? now : null,
              failures: 0,
            }
          : {}),
        updatedAt: now,
        updatedBy: auth.user.id,
      };
      if (current) {
        await tx.fiscalIbptSettings.update({
          where: { tenantId_legalEntityId: { tenantId, legalEntityId } },
          data: { ...data, version: { increment: 1 } },
        });
      } else {
        await tx.fiscalIbptSettings.create({ data: { tenantId, legalEntityId, ...data } });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.ibpt_settings_updated',
          entityType: 'fiscal_ibpt_settings',
          entityId: legalEntityId,
          entityLabel: entity.corporateName,
          changes: { enabled: input.enabled, accessChanged: tokenChanged },
        },
        tx,
      );
      return this.view(tx, legalEntityId);
    });
  }

  /** "Testar conexão" (`test`: nada é guardado) e "Sincronizar agora" (`sync`). Vale mesmo com a rotina desligada. */
  async sync(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    mode: 'test' | 'sync',
  ): Promise<FiscalIbptSync> {
    const { tenantId } = auth.session;
    const prepared = await this.db.run(async (tx) => {
      const entity = await this.entity(tx, legalEntityId);
      const target = await this.target(tx, legalEntityId);
      const row = await tx.fiscalIbptSettings.findFirst({ where: { legalEntityId } });
      if (!row?.tokenSealed) throw new ProblemException('fiscal.ibpt_token_required');
      return { target, cnpj: entity.cnpj, token: this.cipher.open({ tenantId, legalEntityId }, row.tokenSealed) };
    });
    const answer = await this.ask(prepared);
    const { result, state } = await this.db.run(async (tx) => {
      const entity = await this.entity(tx, legalEntityId);
      const settled =
        mode === 'sync'
          ? await this.settle(tx, tenantId, legalEntityId, prepared.target, answer, { auth, client })
          : null;
      // O token foi apagado enquanto o IBPT respondia.
      if (mode === 'sync' && !settled) throw new ProblemException('resource.version_conflict');
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.ibpt_checked',
          entityType: 'fiscal_ibpt_settings',
          entityId: legalEntityId,
          entityLabel: entity.corporateName,
          changes: { mode, result: typeof answer === 'string' ? answer : (settled ?? 'ok') },
        },
        tx,
      );
      return { result: settled, state: await this.view(tx, legalEntityId) };
    });
    // A falha só vira erro depois de gravada: a situação e a auditoria ficam.
    if (typeof answer === 'string') throw new ProblemException(PROBLEM_OF[answer]);
    const outcome = mode === 'test' ? 'tested' : result === 'unchanged' ? 'unchanged' : 'updated';
    return { outcome, quote: quoteView(answer), state };
  }

  /** "Importar tabela CSV": só a linha do NBS do CNPJ, do arquivo do estado dele. */
  async importCsv(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    body: unknown,
    rawFileName: string | string[] | undefined,
  ): Promise<FiscalIbptSync> {
    if (!Buffer.isBuffer(body) || body.length === 0) throw new ProblemException('fiscal.ibpt_file_invalid');
    const fileName = sanitizeFileName(rawFileName);
    return this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      const target = await this.target(tx, legalEntityId);
      if (!fileName || ufOfIbptFileName(fileName) !== target.uf) {
        throw new ProblemException('fiscal.ibpt_file_other_uf');
      }
      const quote = quoteFromCsv(body, target.serviceCode, target.uf);
      if (quote.validTo < this.today()) throw new ProblemException('fiscal.ibpt_table_expired');
      await this.lock(tx, legalEntityId);
      const outcome = await this.save(tx, auth.session.tenantId, legalEntityId, 'csv', quote, { auth, client });
      return { outcome, quote: quoteView(quote), state: await this.view(tx, legalEntityId) };
    });
  }

  /** Preenchimento manual autorizado: vale antes da tabela automática e encerra o manual anterior. */
  async createManual(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    input: FiscalIbptManualRateInput,
  ): Promise<FiscalIbptState> {
    const { tenantId } = auth.session;
    if (input.validTo < this.today()) throw new ProblemException('fiscal.ibpt_table_expired');
    return this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      const target = await this.target(tx, legalEntityId);
      await this.lock(tx, legalEntityId);
      await this.endManual(tx, auth.user.id, legalEntityId, 'Substituído por outro preenchimento manual');
      const { federal, state, municipal, validFrom, validTo, tableVersion } = input;
      await this.insert(
        tx,
        tenantId,
        legalEntityId,
        'manual',
        { ...target, federal, state, municipal, validFrom, validTo, tableVersion, tableKey: null },
        { auth, client },
        input.reason,
      );
      return this.view(tx, legalEntityId);
    });
  }

  /** "Restaurar configuração automática": encerra o preenchimento manual. */
  async restore(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    input: FiscalIbptRestoreInput,
  ): Promise<FiscalIbptState> {
    return this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      await this.lock(tx, legalEntityId);
      const ended = await this.endManual(tx, auth.user.id, legalEntityId, input.reason);
      if (!ended) throw new ProblemException('fiscal.ibpt_no_manual_rate');
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.ibpt_rate_restored',
          entityType: 'fiscal_ibpt_rate',
          // Como nas cargas: o histórico da configuração é por CNPJ.
          entityId: legalEntityId,
          entityLabel: ended.tableVersion,
          changes: { rateId: ended.id, reason: input.reason, tableVersion: ended.tableVersion },
        },
        tx,
      );
      return this.view(tx, legalEntityId);
    });
  }

  // ================================================================ rotina automática

  /** Os CNPJs da rede com a consulta ligada e na hora de consultar. */
  async due(tenantId: string): Promise<string[]> {
    if (!this.provider.enabled) return [];
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return [];
      const rows = await tx.fiscalIbptSettings.findMany({
        where: { enabled: true, nextCheckAt: { lte: this.clock.now() } },
        select: { legalEntityId: true },
        orderBy: { nextCheckAt: 'asc' },
      });
      return rows.map((r) => r.legalEntityId);
    });
  }

  /**
   * Uma consulta da rotina. Reserva a vez no banco antes de sair (outra instância não repete), consulta fora da
   * transação e grava o resultado. Nulo: a vez já era de outra, a consulta foi desligada ou falta o NBS ou o município.
   */
  async refresh(tenantId: string, legalEntityId: string): Promise<FiscalIbptResult | null> {
    const system = { tenantId, userId: null };
    const prepared = await this.db.runAs(system, async (tx): Promise<Prepared | null> => {
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return null;
      await this.lock(tx, legalEntityId);
      const now = this.clock.now();
      const row = await tx.fiscalIbptSettings.findFirst({ where: { legalEntityId } });
      if (!row?.enabled || !row.tokenSealed || !row.nextCheckAt || row.nextCheckAt > now) return null;
      const settings = await tx.fiscalSettings.findFirst({ where: { legalEntityId } });
      const target = ibptTargetOf(settings);
      await tx.fiscalIbptSettings.update({
        where: { tenantId_legalEntityId: { tenantId, legalEntityId } },
        data: { nextCheckAt: new Date(now.getTime() + HOUR_MS) },
      });
      if (!target) return null;
      const entity = await tx.legalEntity.findUniqueOrThrow({
        where: { id: legalEntityId },
        select: { cnpj: true },
      });
      return { target, cnpj: entity.cnpj, token: this.cipher.open({ tenantId, legalEntityId }, row.tokenSealed) };
    });
    if (!prepared) return null;
    const answer = await this.ask(prepared);
    return this.db.runAs(system, async (tx) => {
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return null;
      return this.settle(tx, tenantId, legalEntityId, prepared.target, answer, null);
    });
  }

  // ================================================================ apoio

  private today(): string {
    return todayIn(IBPT_TIMEZONE, this.clock.now());
  }

  /** A consulta externa, fora de transação: os percentuais ou o motivo da falha. */
  private async ask(p: Prepared): Promise<IbptQuote | keyof typeof PROBLEM_OF> {
    try {
      const quote = await this.provider.quote({ token: p.token, cnpj: p.cnpj, ...p.target });
      return quote.validTo < this.today() ? 'expired_table' : quote;
    } catch (error) {
      if (error instanceof IbptError) return error.reason;
      throw error;
    }
  }

  /** Grava a tabela (se mudou) e a situação da consulta. A falha nunca mexe nas tabelas guardadas. */
  private async settle(
    tx: TenantTransactionClient,
    tenantId: string,
    legalEntityId: string,
    target: IbptTarget,
    answer: IbptQuote | keyof typeof PROBLEM_OF,
    actor: Actor | null,
  ): Promise<FiscalIbptResult | null> {
    await this.lock(tx, legalEntityId);
    const row = await tx.fiscalIbptSettings.findFirst({ where: { legalEntityId } });
    // O token saiu ou a rotina foi desligada enquanto o IBPT respondia: a resposta não vale mais.
    if (!row?.tokenSealed || (!actor && !row.enabled)) return null;
    const now = this.clock.now();
    const failed = typeof answer === 'string';
    const result = failed
      ? answer
      : await this.save(tx, tenantId, legalEntityId, 'api', { ...answer, ...target }, actor);
    const failures = failed ? row.failures + 1 : 0;
    await tx.fiscalIbptSettings.update({
      where: { tenantId_legalEntityId: { tenantId, legalEntityId } },
      data: {
        lastCheckedAt: now,
        lastResult: result,
        failures,
        nextCheckAt: row.enabled
          ? new Date(now.getTime() + (failed ? ibptRetryMs(answer, failures) : REFRESH_MS))
          : null,
      },
    });
    return result;
  }

  /** Guarda a tabela da API ou do CSV, se ela já não é a mais nova guardada. */
  private async save(
    tx: TenantTransactionClient,
    tenantId: string,
    legalEntityId: string,
    source: 'api' | 'csv',
    quote: IbptQuote,
    actor: Actor | null,
  ): Promise<'updated' | 'unchanged'> {
    const latest = (await ibptRatesInUse(tx, legalEntityId, quote)).find((r) => r.source !== 'manual');
    if (latest && sameTable(latest, quote)) return 'unchanged';
    await this.insert(tx, tenantId, legalEntityId, source, quote, actor, null);
    return 'updated';
  }

  private async insert(
    tx: TenantTransactionClient,
    tenantId: string,
    legalEntityId: string,
    source: FiscalIbptRateSource,
    quote: IbptQuote,
    actor: Actor | null,
    reason: string | null,
  ): Promise<void> {
    const row = await tx.fiscalIbptRate.create({
      data: {
        tenantId,
        legalEntityId,
        source,
        serviceCode: quote.serviceCode,
        uf: quote.uf,
        federalRate: quote.federal,
        stateRate: quote.state,
        municipalRate: quote.municipal,
        validFrom: day(quote.validFrom),
        validTo: day(quote.validTo),
        tableVersion: quote.tableVersion,
        tableKey: quote.tableKey,
        reason,
        createdAt: this.clock.now(),
        createdBy: actor?.auth.user.id ?? null,
      },
      select: { id: true },
    });
    await this.audit.record(
      {
        ...(actor
          ? actorOf(actor.auth, actor.client)
          : { tenantId, actorUserId: null, outcome: 'success' as const, client: null }),
        action: 'fiscal.ibpt_rate_saved',
        entityType: 'fiscal_ibpt_rate',
        // O CNPJ, e não a linha: o histórico da configuração é por CNPJ e não mistura matriz e filial.
        entityId: legalEntityId,
        entityLabel: quote.tableVersion,
        changes: {
          rateId: row.id,
          source,
          serviceCode: quote.serviceCode,
          uf: quote.uf,
          federal: quote.federal,
          state: quote.state,
          municipal: quote.municipal,
          validFrom: quote.validFrom,
          validTo: quote.validTo,
          tableVersion: quote.tableVersion,
          ...(reason ? { reason } : {}),
        },
      },
      tx,
    );
  }

  /** Encerra o manual em uso (há no máximo um por CNPJ, qualquer que seja o NBS). Nulo: não havia. */
  private async endManual(tx: TenantTransactionClient, userId: string, legalEntityId: string, reason: string) {
    const current = await tx.fiscalIbptRate.findFirst({
      where: { legalEntityId, source: 'manual', revokedAt: null },
      select: { id: true, tableVersion: true },
    });
    if (!current) return null;
    await tx.fiscalIbptRate.update({
      where: { id: current.id },
      data: { revokedAt: this.clock.now(), revokedBy: userId, revokeReason: reason },
    });
    return current;
  }

  private async lock(tx: TenantTransactionClient, legalEntityId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_ibpt:${legalEntityId}`}))`;
  }

  private async entity(tx: TenantTransactionClient, legalEntityId: string) {
    const entity = await tx.legalEntity.findUnique({
      where: { id: legalEntityId },
      select: { cnpj: true, corporateName: true },
    });
    if (!entity) throw new ProblemException('resource.not_found');
    return entity;
  }

  private async target(tx: TenantTransactionClient, legalEntityId: string): Promise<IbptTarget> {
    const target = ibptTargetOf(await tx.fiscalSettings.findFirst({ where: { legalEntityId } }));
    if (!target) throw new ProblemException('fiscal.ibpt_config_incomplete');
    return target;
  }

  private async view(tx: TenantTransactionClient, legalEntityId: string): Promise<FiscalIbptState> {
    const row = await tx.fiscalIbptSettings.findFirst({ where: { legalEntityId }, omit: { tokenSealed: true } });
    const settings = await tx.fiscalSettings.findFirst({ where: { legalEntityId } });
    const history = await tx.fiscalIbptRate.findMany({
      where: { legalEntityId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: HISTORY,
    });
    const target = ibptTargetOf(settings);
    const inUse = target ? await ibptRatesInUse(tx, legalEntityId, target) : [];
    const current = ibptRateOn(inUse, this.today());
    const ids = [row?.updatedBy, ...[...history, ...inUse].flatMap((r) => [r.createdBy, r.revokedBy])];
    const users = await tx.user.findMany({
      where: { id: { in: [...new Set(ids.filter((id): id is string => !!id))] } },
      select: { id: true, name: true },
    });
    const names = new Map(users.map((u) => [u.id, u.name]));
    return {
      legalEntityId,
      enabled: row?.enabled ?? false,
      tokenConfigured: !!row?.tokenUpdatedAt,
      tokenUpdatedAt: row?.tokenUpdatedAt?.toISOString() ?? null,
      serviceCode: settings?.nbsCode ?? null,
      uf: ufOfMunicipality(settings?.municipalityCode),
      municipalityCode: settings?.municipalityCode ?? null,
      status: ibptStatusOf(inUse, this.today()),
      current: current && rateView(current, names),
      lastCheckedAt: row?.lastCheckedAt?.toISOString() ?? null,
      lastResult: (row?.lastResult ?? null) as FiscalIbptResult | null,
      nextCheckAt: row?.nextCheckAt?.toISOString() ?? null,
      history: history.map((r) => rateView(r, names)),
      version: row?.version ?? 0,
      updated: row
        ? { at: row.updatedAt.toISOString(), userId: row.updatedBy, name: names.get(row.updatedBy) ?? '' }
        : null,
    };
  }
}

const sameTable = (r: IbptRateRow, q: IbptQuote): boolean =>
  r.federalRate.toFixed(2) === q.federal &&
  r.stateRate.toFixed(2) === q.state &&
  r.municipalRate.toFixed(2) === q.municipal &&
  isoDate(r.validFrom) === q.validFrom &&
  isoDate(r.validTo) === q.validTo &&
  r.tableVersion === q.tableVersion;

const quoteView = (q: IbptQuote): FiscalIbptQuote => ({ ...q });

const rateView = (r: IbptRateRow, names: ReadonlyMap<string, string>): FiscalIbptRate => ({
  id: r.id,
  source: r.source as FiscalIbptRateSource,
  serviceCode: r.serviceCode,
  uf: r.uf as Uf,
  federal: r.federalRate.toFixed(2),
  state: r.stateRate.toFixed(2),
  municipal: r.municipalRate.toFixed(2),
  validFrom: isoDate(r.validFrom),
  validTo: isoDate(r.validTo),
  tableVersion: r.tableVersion,
  tableKey: r.tableKey,
  reason: r.reason,
  created: {
    at: r.createdAt.toISOString(),
    userId: r.createdBy,
    name: r.createdBy ? (names.get(r.createdBy) ?? '') : 'Rotina automática',
  },
  revoked: r.revokedAt
    ? {
        at: r.revokedAt.toISOString(),
        userId: r.revokedBy,
        name: names.get(r.revokedBy ?? '') ?? '',
        reason: r.revokeReason ?? '',
      }
    : null,
});
