import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { FiscalDistributionEnvironment } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { FiscalDocumentCipher } from '../../core/crypto/fiscal-document.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { cancelServiceNotePayables, issueServiceNotePayable } from '../finance/note-payables.js';
import { SERVICE_CREDIT_BATCH, suggestServiceCredits } from './credits/fiscal-credit-notes.js';
import {
  brasiliaDay,
  CANCELLING_EVENTS,
  type DistributedNote,
  distributionPath,
  type DistributionItem,
  readDistributedDocument,
  readDistributionReply,
  serviceNotePayable,
} from './national/adn-distribution.js';
import { NationalFiscalProvider, NationalNotReady } from './national/national-fiscal-provider.js';
import { SefinTransportError } from './national/sefin-client.js';

const INTERVAL_MS = 60_000;
const MINUTE_MS = 60_000;
/** Com a fila vazia, a próxima busca é em uma hora. */
const UP_TO_DATE_MINUTES = 60;
/** Espera depois de uma falha passageira. */
const BACKOFF_MINUTES = [5, 15, 60];
/** Bloqueada (certificado ou autorização): confere uma vez por dia, para voltar sozinha depois de corrigida. */
const BLOCKED_MINUTES = 24 * 60;
/** O `Retry-After` do ADN vale, até um dia. */
const MAX_RETRY_AFTER_MINUTES = 24 * 60;
/** Lotes por CNPJ numa rodada (até 50 documentos cada); o que sobrar continua na próxima. */
const MAX_BATCHES = 40;
/** A busca que parou no meio (a API caiu) libera a reserva depois disto. Cada lote gravado renova o prazo. */
export const DISTRIBUTION_STALE_MINUTES = 5;

export interface FiscalDistributionResult {
  runs: number;
  notes: number;
  events: number;
  unreadable: number;
  failed: number;
}

interface Claimed {
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly runId: string;
  readonly cnpj: string;
  readonly lastNsu: bigint;
  readonly failures: number;
}

interface Totals {
  issued: number;
  received: number;
  other: number;
  events: number;
  unreadable: number;
}

type Ending =
  | { readonly kind: 'up_to_date' }
  | { readonly kind: 'more' }
  | { readonly kind: 'blocked'; readonly code: string }
  | { readonly kind: 'failed'; readonly code: string; readonly retryAfterSeconds: number | null }
  /** A reserva não é mais nossa, a busca foi desligada ou a rede parou: nada a gravar. */
  | { readonly kind: 'lost' };

/** O ambiente da busca: dados reais leem a Produção; qualquer outro ambiente, a Produção Restrita (ADR-0050 §3). */
export const distributionEnvironment = (env: Pick<Env, 'DATA_ENVIRONMENT'>): FiscalDistributionEnvironment =>
  env.DATA_ENVIRONMENT === 'real' ? 'production' : 'homologation';

/**
 * Busca no Ambiente Nacional as notas emitidas e recebidas de cada CNPJ ligado (ADR-0050). Confere a cada minuto quem
 * está na hora; para cada CNPJ, pede lotes a partir do último NSU até a fila acabar. Cada lote é gravado com o novo
 * último NSU na mesma transação: uma queda no meio recomeça do lote que faltou. Só leitura no ADN. Desligada nos testes
 * (chamam `runOnce`).
 */
@Injectable()
export class FiscalDistributionSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('FiscalDistribution');
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly jobTenants: JobTenantsService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly national: NationalFiscalProvider,
    private readonly cipher: FiscalDocumentCipher,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV' | 'DATA_ENVIRONMENT'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => this.wake(), INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Começa uma rodada já, sem esperar o minuto (o "Buscar agora"). Nos testes, só o `runOnce` explícito busca. */
  wake(): void {
    if (this.env.NODE_ENV === 'test') return;
    void this.runOnce().catch(() => undefined);
  }

  async runOnce(): Promise<FiscalDistributionResult> {
    const result: FiscalDistributionResult = { runs: 0, notes: 0, events: 0, unreadable: 0, failed: 0 };
    if (this.running) return result;
    this.running = true;
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        for (const sync of await this.claim(tenantId)) await this.run(sync, result);
      }
      return result;
    } catch (error) {
      this.logger.error({ err: error }, 'Falha na busca das notas no Ambiente Nacional');
      throw error;
    } finally {
      this.running = false;
    }
  }

  private claim(tenantId: string): Promise<Claimed[]> {
    const environment = distributionEnvironment(this.env);
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return [];
      const now = this.clock.now();
      const stale = new Date(now.getTime() - DISTRIBUTION_STALE_MINUTES * MINUTE_MS);
      const rows = await tx.$queryRaw<(Omit<Claimed, 'tenantId' | 'lastNsu'> & { lastNsu: string })[]>`
        WITH due AS (
          SELECT s.legal_entity_id FROM fiscal_distribution_syncs s
           WHERE s.environment = ${environment} AND s.enabled AND s.next_run_at <= ${now}
             AND (s.running_since IS NULL OR s.running_since < ${stale})
           ORDER BY s.next_run_at
           FOR UPDATE SKIP LOCKED
        )
        UPDATE fiscal_distribution_syncs s
           SET run_id = uuidv7(), running_since = ${now}, last_run_at = ${now}, updated_at = ${now}
          FROM due, legal_entities e
         WHERE s.environment = ${environment} AND s.legal_entity_id = due.legal_entity_id
           AND e.tenant_id = s.tenant_id AND e.id = s.legal_entity_id
        RETURNING s.legal_entity_id AS "legalEntityId", s.run_id AS "runId", e.cnpj AS "cnpj",
                  s.last_nsu::text AS "lastNsu", s.failures AS "failures"`;
      return rows.map((r) => ({ ...r, tenantId, lastNsu: BigInt(r.lastNsu) }));
    });
  }

  private async run(sync: Claimed, result: FiscalDistributionResult): Promise<void> {
    const totals: Totals = { issued: 0, received: 0, other: 0, events: 0, unreadable: 0 };
    result.runs += 1;
    const ending = await this.fetchAll(sync, totals).catch((error: unknown): Ending => {
      if (error instanceof NationalNotReady) return { kind: 'blocked', code: error.code };
      if (error instanceof SefinTransportError) return { kind: 'failed', code: 'sem_conexao', retryAfterSeconds: null };
      this.logger.error({ err: error }, 'Falha ao gravar as notas do Ambiente Nacional');
      return { kind: 'failed', code: 'falha_interna', retryAfterSeconds: null };
    });
    result.notes += totals.issued + totals.received + totals.other;
    result.events += totals.events;
    result.unreadable += totals.unreadable;
    if (ending.kind === 'failed' || ending.kind === 'blocked') result.failed += 1;
    await this.suggestCredits(sync);
    await this.finish(sync, ending, totals);
  }

  /**
   * ADR-0054 §14: as notas recebidas viram sugestão de crédito de CBS e IBS. Fica fora da gravação das notas: uma falha aqui
   * não desfaz a busca, e o que faltar entra na rodada seguinte.
   */
  private async suggestCredits(sync: Claimed): Promise<void> {
    const { tenantId, legalEntityId, cnpj } = sync;
    const owner = { tenantId, legalEntityId, cnpj, environment: distributionEnvironment(this.env) };
    try {
      let read = SERVICE_CREDIT_BATCH;
      while (read === SERVICE_CREDIT_BATCH) {
        read = await this.db.runAs({ tenantId, userId: null }, async (tx) =>
          (await this.hold(tx, sync)) ? suggestServiceCredits(tx, this.cipher, owner) : 0,
        );
      }
    } catch (error) {
      this.logger.error({ err: error }, 'Falha ao sugerir os créditos das notas recebidas');
    }
  }

  private fetchAll(sync: Claimed, totals: Totals): Promise<Ending> {
    const environment = distributionEnvironment(this.env);
    return this.national.withDistribution(
      { tenantId: sync.tenantId, legalEntityId: sync.legalEntityId, environment },
      async (get): Promise<Ending> => {
        let last = sync.lastNsu;
        for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
          // Antes de cada chamada externa: a rede pode ter parado, e a busca pode ter sido desligada.
          if (!(await this.stillOurs(sync))) return { kind: 'lost' };
          const reply = readDistributionReply(await get(distributionPath(last, sync.cnpj)), {
            after: last,
            environment,
            now: this.clock.now(),
          });
          if (reply.kind === 'empty') return { kind: 'up_to_date' };
          if (reply.kind === 'blocked') return reply;
          if (reply.kind === 'unavailable') {
            return { kind: 'failed', code: reply.code, retryAfterSeconds: reply.retryAfterSeconds };
          }
          if (!(await this.save(sync, reply.items, reply.last, totals))) return { kind: 'lost' };
          last = reply.last;
        }
        return { kind: 'more' };
      },
    );
  }

  /** A linha da busca, travada, se a reserva ainda é desta rodada e a rede e a busca continuam ligadas. */
  private async hold(tx: TenantTransactionClient, sync: Claimed): Promise<boolean> {
    if (!(await this.jobTenants.stillActive(tx, sync.tenantId))) return false;
    const rows = await tx.$queryRaw<{ ok: number }[]>`
      SELECT 1 AS ok FROM fiscal_distribution_syncs
       WHERE legal_entity_id = ${sync.legalEntityId}::uuid AND environment = ${distributionEnvironment(this.env)}
         AND run_id = ${sync.runId}::uuid AND enabled
       FOR UPDATE`;
    return rows.length > 0;
  }

  private stillOurs(sync: Claimed): Promise<boolean> {
    return this.db.runAs({ tenantId: sync.tenantId, userId: null }, (tx) => this.hold(tx, sync));
  }

  /** Grava o lote e o novo último NSU numa transação; `false` se a reserva se perdeu (nada foi gravado). */
  private async save(
    sync: Claimed,
    items: readonly DistributionItem[],
    last: bigint,
    totals: Totals,
  ): Promise<boolean> {
    const environment = distributionEnvironment(this.env);
    const { tenantId, legalEntityId } = sync;
    const now = this.clock.now();
    const received = new Map<string, DistributedNote>();
    const rows = items.map((item) => {
      const id = randomUUID();
      const document = readDistributedDocument(item, sync.cnpj);
      if (document.kind === 'note' && document.role === 'received') received.set(id, document);
      const base = {
        tenantId,
        id,
        legalEntityId,
        environment,
        nsu: item.nsu,
        kind: document.kind,
        accessKey: document.accessKey,
        xmlSealed: this.cipher.sealDistribution({ tenantId, legalEntityId, documentId: id }, document.xml),
        receivedAt: now,
      };
      if (document.kind === 'unreadable') return { ...base, occurredAt: now };
      if (document.kind === 'event') return { ...base, eventCode: document.code, occurredAt: document.at };
      return {
        ...base,
        occurredAt: document.issuedAt,
        role: document.role,
        status: 'active',
        number: document.number,
        competence: new Date(`${document.competence}T00:00:00Z`),
        counterpartyKind: document.counterparty.kind,
        counterpartyName: document.counterparty.name,
        counterpartyDocument: document.counterparty.document,
        serviceCode: document.serviceCode,
        amount: document.amount,
        issAmount: document.issAmount,
        issWithheld: document.issWithheld,
        netAmount: document.netAmount,
      };
    });
    const saved = await this.db.runAs({ tenantId, userId: null }, async (tx) => {
      if (!(await this.hold(tx, sync))) return null;
      // A mesma nota (pela chave) ou o mesmo NSU não entram de novo.
      const inserted = await tx.fiscalDistributionDocument.createManyAndReturn({
        data: rows,
        skipDuplicates: true,
        select: { id: true, kind: true, role: true, accessKey: true },
      });
      await this.applyCancellations(tx, tenantId, legalEntityId, environment, [
        ...new Set(inserted.map((r) => r.accessKey).filter((k): k is string => k !== null)),
      ]);
      await this.issuePayables(
        tx,
        { tenantId, legalEntityId, environment },
        inserted.flatMap((r) => {
          const note = received.get(r.id);
          return note ? [{ id: r.id, note }] : [];
        }),
      );
      await tx.fiscalDistributionSync.update({
        where: { tenantId_legalEntityId_environment: { tenantId, legalEntityId, environment } },
        data: { lastNsu: last, runningSince: now, updatedAt: now },
      });
      return inserted;
    });
    if (!saved) return false;
    for (const row of saved) {
      if (row.kind === 'event') totals.events += 1;
      else if (row.kind === 'unreadable') totals.unreadable += 1;
      else if (row.role === 'issued') totals.issued += 1;
      else if (row.role === 'received') totals.received += 1;
      else totals.other += 1;
    }
    return true;
  }

  /** A situação das notas destas chaves pelos eventos guardados: o evento pode ter chegado antes ou depois da nota. */
  private async applyCancellations(
    tx: TenantTransactionClient,
    tenantId: string,
    legalEntityId: string,
    environment: FiscalDistributionEnvironment,
    accessKeys: readonly string[],
  ): Promise<void> {
    if (accessKeys.length === 0) return;
    const events = await tx.fiscalDistributionDocument.findMany({
      where: {
        legalEntityId,
        environment,
        kind: 'event',
        accessKey: { in: [...accessKeys] },
        eventCode: { in: Object.keys(CANCELLING_EVENTS) },
      },
      orderBy: { nsu: 'asc' },
      select: { accessKey: true, eventCode: true },
    });
    for (const status of ['substituted', 'cancelled'] as const) {
      const keys = events.filter((e) => CANCELLING_EVENTS[e.eventCode!] === status).map((e) => e.accessKey!);
      if (keys.length === 0) continue;
      await tx.fiscalDistributionDocument.updateMany({
        where: { legalEntityId, environment, kind: 'note', status: 'active', accessKey: { in: keys } },
        data: { status },
      });
    }
    // ADR-0054 §13: a conta a pagar da nota que perdeu a validade.
    const voided = await tx.fiscalDistributionDocument.findMany({
      where: {
        legalEntityId,
        environment,
        kind: 'note',
        role: 'received',
        status: { in: ['cancelled', 'substituted'] },
        accessKey: { in: events.map((e) => e.accessKey!) },
      },
      select: { id: true, status: true },
    });
    await cancelServiceNotePayables(
      tx,
      this.audit,
      tenantId,
      voided.map((n) => ({ id: n.id, status: n.status as 'cancelled' | 'substituted' })),
      this.clock.now(),
    );
  }

  /**
   * ADR-0054 §13: a nota recebida vira conta a pagar "a conferir". Só a emitida a partir do dia em que a busca foi ligada
   * (o histórico pode já estar pago) e a de fora da rede (entre CNPJs da rede existe o acerto mensal).
   */
  private async issuePayables(
    tx: TenantTransactionClient,
    owner: { tenantId: string; legalEntityId: string; environment: FiscalDistributionEnvironment },
    notes: readonly { readonly id: string; readonly note: DistributedNote }[],
  ): Promise<void> {
    if (notes.length === 0) return;
    const { payablesFrom } = await tx.fiscalDistributionSync.findUniqueOrThrow({
      where: { tenantId_legalEntityId_environment: owner },
      select: { payablesFrom: true },
    });
    const from = payablesFrom.toISOString().slice(0, 10);
    const recent = notes.filter((n) => brasiliaDay(n.note.issuedAt) >= from);
    if (recent.length === 0) return;
    const [active, own] = await Promise.all([
      tx.fiscalDistributionDocument.findMany({
        where: { id: { in: recent.map((n) => n.id) }, status: 'active' },
        select: { id: true },
      }),
      tx.legalEntity.findMany({ select: { cnpj: true } }),
    ]);
    const valid = new Set(active.map((d) => d.id));
    const network = new Set(own.map((e) => e.cnpj));
    for (const { id, note } of recent) {
      const cnpj = note.counterparty.kind === 'company' ? note.counterparty.document : null;
      if (!valid.has(id) || (cnpj && network.has(cnpj))) continue;
      await issueServiceNotePayable(
        tx,
        this.audit,
        {
          id,
          tenantId: owner.tenantId,
          legalEntityId: owner.legalEntityId,
          number: note.number,
          accessKey: note.accessKey,
          issuedOn: brasiliaDay(note.issuedAt),
          issuer: { cnpj, name: note.counterparty.name },
          payable: serviceNotePayable(note.xml, note),
        },
        null,
      );
    }
  }

  /** Solta a reserva, marca a próxima busca e audita o que chegou (só contagens, sem ator). */
  private async finish(sync: Claimed, ending: Ending, totals: Totals): Promise<void> {
    const environment = distributionEnvironment(this.env);
    await this.db.runAs({ tenantId: sync.tenantId, userId: null }, async (tx) => {
      // A rede parou no meio: nada mais é gravado nela (ADR-0034, o lacre confere a rede congelada). A reserva vence
      // sozinha, e a busca continua do último lote se a rede voltar.
      if (!(await this.jobTenants.stillActive(tx, sync.tenantId))) return;
      const now = this.clock.now();
      const inMinutes = (minutes: number) => new Date(now.getTime() + minutes * MINUTE_MS);
      const failures = ending.kind === 'failed' ? sync.failures + 1 : 0;
      const backoff = BACKOFF_MINUTES[Math.min(failures, BACKOFF_MINUTES.length) - 1] ?? 60;
      const asked =
        ending.kind === 'failed' ? Math.min((ending.retryAfterSeconds ?? 0) / 60, MAX_RETRY_AFTER_MINUTES) : 0;
      const outcome =
        ending.kind === 'up_to_date'
          ? { upToDateAt: now, nextRunAt: inMinutes(UP_TO_DATE_MINUTES), problemCode: null, blocked: false }
          : ending.kind === 'more'
            ? { nextRunAt: now, problemCode: null, blocked: false }
            : ending.kind === 'blocked'
              ? { nextRunAt: inMinutes(BLOCKED_MINUTES), problemCode: ending.code, blocked: true }
              : ending.kind === 'failed'
                ? { nextRunAt: inMinutes(Math.max(backoff, asked)), problemCode: ending.code, blocked: false }
                : {};
      await tx.fiscalDistributionSync.updateMany({
        where: { legalEntityId: sync.legalEntityId, environment, runId: sync.runId },
        data: {
          runId: null,
          runningSince: null,
          updatedAt: now,
          ...(ending.kind === 'lost' ? {} : { failures }),
          ...outcome,
        },
      });
      if (Object.values(totals).every((n) => n === 0)) return;
      const row = await tx.fiscalDistributionSync.findUniqueOrThrow({
        where: {
          tenantId_legalEntityId_environment: {
            tenantId: sync.tenantId,
            legalEntityId: sync.legalEntityId,
            environment,
          },
        },
        select: { lastNsu: true },
      });
      await this.audit.record(
        {
          tenantId: sync.tenantId,
          action: 'fiscal.distribution_fetched',
          outcome: 'success',
          actorUserId: null,
          entityType: 'fiscal_distribution',
          entityId: sync.legalEntityId,
          changes: { environment, ...totals, lastNsu: Number(row.lastNsu) },
        },
        tx,
      );
    });
  }
}
