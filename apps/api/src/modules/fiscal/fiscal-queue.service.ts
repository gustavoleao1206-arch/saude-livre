import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { TenantInactiveError } from '../../core/tenancy/tenant-active.js';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { FiscalDocumentCipher } from '../../core/crypto/fiscal-document.js';
import { PiiCipher } from '../../core/crypto/pii.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { FISCAL_PROVIDER, type FiscalProvider, type NfseEmission, type NfseResult } from './fiscal-provider.js';
import { NationalFiscalProvider, nfseBelongsTo } from './national/national-fiscal-provider.js';
import { freezeDocument, type FreezeOutcome } from './fiscal-snapshot.js';

const INTERVAL_MS = 30_000;
const BATCH = 20;
/** Nota esquecida em `processing` (API caiu no meio) volta para a fila depois disto. */
const STALE_MINUTES = 10;
/** O emissor parou porque a rede foi suspensa no meio (nada foi à Sefin). */
const SUSPENDED = Symbol('suspended');
/** Espera antes de tentar de novo um erro passageiro do emissor: 1, 5, 15 e 60 minutos. */
const BACKOFF_MINUTES = [1, 5, 15, 60];

export interface FiscalQueueResult {
  tenants: number;
  authorized: number;
  rejected: number;
  postponed: number;
}

type Claimed = NfseEmission & {
  readonly attempts: number;
  readonly nationalEnvironment: string;
  readonly requiresReview: boolean;
};

/**
 * Processa a fila de NFS-e (ADR-0015) a cada 30 s, por rede: reserva até 20 notas (`processing`), emite fora da
 * transação e grava o resultado (`authorized` ou `rejected`, ou de volta à fila num erro passageiro), com
 * auditoria sem ator. Desligada nos testes (chamam `runOnce`) e com o emissor `disabled`.
 */
@Injectable()
export class FiscalQueueService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('FiscalQueue');
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly jobTenants: JobTenantsService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider,
    private readonly national: NationalFiscalProvider,
    private readonly xmlCipher: FiscalDocumentCipher,
    private readonly cipher: PiiCipher,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    // Roda mesmo com o FISCAL_PROVIDER desligado: um CNPJ pode ter o emissor nacional ligado (ADR-0020).
    if (this.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.runOnce().catch(() => undefined), INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<FiscalQueueResult> {
    const result: FiscalQueueResult = { tenants: 0, authorized: 0, rejected: 0, postponed: 0 };
    if (this.running) return result;
    this.running = true;
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        for (const doc of await this.claim(tenantId)) await this.process(doc, result);
      }
      return result;
    } catch (error) {
      this.logger.error({ err: error }, 'Falha ao processar a fila de notas fiscais');
      throw error;
    } finally {
      this.running = false;
    }
  }

  /** A rede continua ativa? Se não, desfaz a reserva da nota. */
  private stillActiveOrRelease(doc: Claimed): Promise<boolean> {
    return this.db.runAs({ tenantId: doc.tenantId, userId: null }, async (tx) => {
      if (await this.jobTenants.stillActive(tx, doc.tenantId)) {
        const [active] = await tx.$queryRaw<{ id: string }[]>`
          SELECT d.id FROM fiscal_documents d
          JOIN fiscal_settings s ON s.tenant_id = d.tenant_id AND s.legal_entity_id = d.legal_entity_id
          WHERE d.id = ${doc.documentId}::uuid AND d.status = 'processing' AND d.attempts = ${doc.attempts}
            AND s.enabled AND s.national_environment = ${doc.nationalEnvironment}`;
        if (active) return true;
      }
      await this.release(tx, doc);
      return false;
    });
  }

  /** Desfaz a reserva da nota que não foi à Sefin: volta a `queued`, sem a tentativa contada. */
  private release(tx: TenantTransactionClient, doc: Claimed): Promise<number> {
    return tx.$executeRaw`
      UPDATE fiscal_documents
         SET status = 'queued', attempts = greatest(attempts - 1, 0), processing_started_at = NULL,
             updated_at = ${this.clock.now()}
       WHERE id = ${doc.documentId}::uuid AND status = 'processing' AND attempts = ${doc.attempts}`;
  }

  private claim(tenantId: string): Promise<Claimed[]> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      // A lista da rodada envelhece: a rede suspensa no meio dela não reserva nota nenhuma.
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return [];
      const now = this.clock.now();
      await tx.$executeRaw`
        UPDATE fiscal_documents SET status = 'queued', processing_started_at = NULL, updated_at = ${now},
          rejection_code = CASE WHEN dps_id IS NOT NULL THEN 'NFSE-CONFERIR' ELSE rejection_code END,
          rejection_message = CASE WHEN dps_id IS NOT NULL THEN 'Processamento interrompido. Consultando a DPS de origem.' ELSE rejection_message END
         WHERE status = 'processing' AND processing_started_at < ${new Date(now.getTime() - STALE_MINUTES * 60_000)}`;
      // Uma DPS já reservada aguarda o emissor nacional. Nunca a encaminhe ao emissor simulado.
      const fallback = this.provider.name !== 'disabled';
      return tx.$queryRaw<Claimed[]>`
        WITH picked AS (
          SELECT f.id FROM fiscal_documents f
            JOIN fiscal_settings fs ON fs.tenant_id = f.tenant_id AND fs.legal_entity_id = f.legal_entity_id
           WHERE f.status = 'queued' AND fs.enabled AND f.next_attempt_at <= ${now}
             AND (fs.national_environment <> 'disabled' OR (${fallback} AND f.dps_id IS NULL))
           ORDER BY f.created_at
           LIMIT ${BATCH}
           FOR UPDATE OF f SKIP LOCKED
        )
        UPDATE fiscal_documents d
           SET status = 'processing', attempts = d.attempts + 1, processing_started_at = ${now}, updated_at = ${now}
          FROM picked, legal_entities e, fiscal_settings s
         WHERE d.id = picked.id AND e.tenant_id = d.tenant_id AND e.id = d.legal_entity_id
           AND s.tenant_id = d.tenant_id AND s.legal_entity_id = d.legal_entity_id
        RETURNING d.tenant_id AS "tenantId", d.id AS "documentId", d.legal_entity_id AS "legalEntityId",
                  d.attempts AS "attempts", e.cnpj AS "cnpj", d.created_at AS "createdAt",
                  s.national_environment AS "nationalEnvironment",
                  (d.dps_id IS NULL AND coalesce(greatest(d.created_at,d.channel_reviewed_at) <
                    coalesce(s.channel_enabled_at,s.enabled_at), d.channel_reviewed_at IS NULL)) AS "requiresReview",
                  (coalesce(d.rejection_code = 'NFSE-CONFERIR', false) OR (d.dps_id IS NOT NULL AND
                    d.dps_environment = s.national_environment AND d.rejection_code IS NULL AND
                    d.created_at < coalesce(s.channel_enabled_at,s.enabled_at,'infinity'::timestamptz))) AS "consultOnly",
                  coalesce(s.municipal_registration, '') AS "municipalRegistration",
                  coalesce(s.municipality_code, '') AS "municipalityCode", d.service_code AS "serviceCode",
                  coalesce(s.service_description, '') AS "serviceDescription", d.amount::text AS "amount",
                  d.iss_rate::text AS "issRate", d.taker_kind AS "takerKind", d.taker_name AS "takerName"`;
    });
  }

  private async process(doc: Claimed, result: FiscalQueueResult): Promise<void> {
    // Rede suspensa depois da reserva: a nota não é emitida e a reserva é desfeita (sem contar a tentativa); ela volta
    // à fila quando a rede for reativada.
    if (!(await this.stillActiveOrRelease(doc))) return;
    if (doc.requiresReview) {
      await this.finish(
        doc,
        {
          ok: false,
          retryable: false,
          code: 'NFSE-FILA-ANTIGA',
          message:
            'A obrigação é anterior à ativação do canal. Confira a competência e procure notas já emitidas fora do sistema antes de liberar esta venda.',
        },
        result,
      );
      return;
    }
    // ADR-0049: o retrato da nota (descrição, linhas com lote e tributos) é gravado antes de emitir, na sua transação.
    const frozen = await this.db
      .runAs({ tenantId: doc.tenantId, userId: null }, (tx) =>
        freezeDocument(tx, {
          tenantId: doc.tenantId,
          documentId: doc.documentId,
          consultOnly: doc.consultOnly === true,
          now: this.clock.now(),
          cipher: this.cipher,
          textCipher: this.xmlCipher,
        }),
      )
      .catch((error: unknown): FreezeOutcome | typeof SUSPENDED => {
        if (error instanceof TenantInactiveError) return SUSPENDED;
        this.logger.error({ err: error }, 'Falha ao gravar o retrato da nota fiscal');
        return { kind: 'error' };
      });
    if (frozen === SUSPENDED) {
      await this.db.runAs({ tenantId: doc.tenantId, userId: null }, (tx) => this.release(tx, doc));
      return;
    }
    if (frozen.kind === 'wait') {
      // A nota espera a aplicação das doses (a configuração do CNPJ manda): volta à fila sem contar a tentativa.
      await this.db.runAs({ tenantId: doc.tenantId, userId: null }, async (tx) => {
        await this.release(tx, doc);
        await tx.fiscalDocument.updateMany({
          where: { id: doc.documentId, status: 'queued' },
          data: { nextAttemptAt: frozen.until },
        });
      });
      result.postponed += 1;
      return;
    }
    if (frozen.kind === 'invalid' || frozen.kind === 'error') {
      await this.finish(
        doc,
        frozen.kind === 'invalid'
          ? { ok: false, retryable: false, code: frozen.code, message: frozen.message }
          : {
              ok: false,
              retryable: true,
              code: 'snapshot_error',
              message: 'Falha ao preparar a nota; nova tentativa.',
            },
        result,
      );
      return;
    }
    const provider = doc.nationalEnvironment !== 'disabled' ? this.national : this.provider;
    // ADR-0055 §4: a venda mudou depois que a DPS foi reservada. Pergunta se a nota saiu, sem enviar outra.
    const attempt = frozen.kind === 'consult' ? { ...doc, consultOnly: true } : doc;
    const serviceDescription = frozen.kind === 'frozen' ? frozen.note.description : doc.serviceDescription;
    const outcome = await provider
      .emit({ ...attempt, claimAttempt: doc.attempts, serviceDescription }, this.clock.now())
      .catch((error: unknown) =>
        error instanceof TenantInactiveError
          ? SUSPENDED
          : ({
              ok: false,
              retryable: true,
              code: 'provider_error',
              message: 'Falha de comunicação. Confira o retorno do emissor.',
            } as const),
      );
    // O emissor nacional confere a rede na transação que reserva o número da DPS: suspensa ali, nada foi à Sefin, e a
    // reserva é desfeita mesmo que a rede já tenha sido reativada (ela sai na próxima rodada).
    if (outcome === SUSPENDED) {
      await this.db.runAs({ tenantId: doc.tenantId, userId: null }, (tx) => this.release(tx, doc));
      return;
    }
    await this.finish(attempt, outcome, result);
  }

  /** Grava o resultado da emissão: autorizada, de volta à fila (erro passageiro) ou rejeitada. */
  private async finish(doc: Claimed, outcome: NfseResult, result: FiscalQueueResult): Promise<void> {
    await this.db.runAs({ tenantId: doc.tenantId, userId: null }, async (tx) => {
      const now = this.clock.now();
      // Uma resposta atrasada de outro processo nunca sobrescreve uma tentativa mais recente.
      const [claim] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM fiscal_documents WHERE id = ${doc.documentId}::uuid AND status = 'processing'
          AND attempts = ${doc.attempts} FOR UPDATE`;
      if (!claim) return;
      if (outcome.ok) {
        let number = outcome.number;
        if (number === null) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_number:${doc.legalEntityId}:${outcome.environment}`}))`;
          const [last] = await tx.$queryRaw<{ n: number | null }[]>`
            SELECT max(number::bigint)::int AS n FROM fiscal_documents
             WHERE legal_entity_id = ${doc.legalEntityId}::uuid AND environment = ${outcome.environment}`;
          number = String((last?.n ?? 0) + 1);
        }
        await tx.fiscalDocument.update({
          where: { id: doc.documentId },
          data: {
            status: 'authorized',
            environment: outcome.environment,
            number,
            accessKey: outcome.accessKey,
            issuedAt: outcome.issuedAt,
            rejectionCode: null,
            rejectionMessage: null,
            processingStartedAt: null,
            updatedAt: now,
            // ADR-0020 §5: o XML autorizado (com o tomador) só em repouso cifrado.
            ...(outcome.xml && nfseBelongsTo(outcome.xml, outcome.accessKey)
              ? {
                  nfseXmlSealed: this.xmlCipher.seal(
                    { tenantId: doc.tenantId, legalEntityId: doc.legalEntityId, documentId: doc.documentId },
                    outcome.xml,
                  ),
                  nfseXmlStoredAt: now,
                }
              : {}),
          },
        });
        await this.record(doc, 'fiscal.document_authorized', { number, environment: outcome.environment }, tx);
        result.authorized += 1;
        return;
      }
      if (outcome.retryable && doc.attempts <= BACKOFF_MINUTES.length) {
        const wait = BACKOFF_MINUTES[Math.min(doc.attempts, BACKOFF_MINUTES.length) - 1] ?? 60;
        const uncertain =
          doc.consultOnly ||
          ['sefin_unreachable', 'sefin_no_key', 'sefin_wrong_key', 'sefin_wrong_xml', 'E0014', 'http_408'].includes(
            outcome.code,
          );
        await tx.fiscalDocument.update({
          where: { id: doc.documentId },
          data: {
            status: 'queued',
            nextAttemptAt: new Date(now.getTime() + wait * 60_000),
            ...(uncertain
              ? {
                  rejectionCode: 'NFSE-CONFERIR',
                  rejectionMessage: 'Aguardando confirmação do emissor. Consultando a mesma DPS.',
                }
              : {}),
            processingStartedAt: null,
            updatedAt: now,
          },
        });
        result.postponed += 1;
        return;
      }
      const review =
        doc.consultOnly ||
        (outcome.retryable && doc.nationalEnvironment !== 'disabled' && outcome.code !== 'snapshot_error');
      const rejectionCode = review ? 'NFSE-CONFERIR' : outcome.code;
      await tx.fiscalDocument.update({
        where: { id: doc.documentId },
        data: {
          status: 'rejected',
          rejectionCode,
          rejectionMessage: review
            ? 'Sem confirmação do emissor após as tentativas automáticas. Consulte a DPS antes de emitir qualquer documento.'
            : outcome.message,
          processingStartedAt: null,
          updatedAt: now,
        },
      });
      await this.record(doc, 'fiscal.document_rejected', { code: rejectionCode }, tx);
      result.rejected += 1;
    });
  }

  private record(
    doc: Claimed,
    action: 'fiscal.document_authorized' | 'fiscal.document_rejected',
    changes: Record<string, unknown>,
    tx: Parameters<Parameters<TenantDb['runAs']>[1]>[0],
  ) {
    return this.audit.record(
      {
        tenantId: doc.tenantId,
        action,
        outcome: action === 'fiscal.document_authorized' ? 'success' : 'failure',
        actorUserId: null,
        entityType: 'fiscal_document',
        entityId: doc.documentId,
        changes,
      },
      tx,
    );
  }
}
