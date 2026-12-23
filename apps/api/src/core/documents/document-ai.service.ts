import { Inject, Injectable } from '@nestjs/common';
import {
  DOCUMENT_AI_READS_PER_USER_HOUR,
  type DocumentReadingScreen,
  type DocumentReadingStatus,
  type DocumentReadingWarning,
} from '@sl/contracts';
import type { RequestAuth } from '../auth/request-auth.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';
import { UsageService } from '../usage/usage.service.js';
import {
  DOCUMENT_READER,
  type DocumentAiResult,
  type DocumentAiUsage,
  type DocumentReader,
  DocumentReaderUnavailableError,
} from './document-reader.provider.js';
import { DocumentOcr } from './document-ocr.js';

/** O mês do limite e do uso: o calendário de Brasília (o país tem um fuso de negócio; o limite é da rede). */
const MONTH_TIME_ZONE = 'America/Sao_Paulo';

/** O que a IA trouxe (nulo na recusa ou na falha) e o que ela custou (nulo quando não houve cobrança). */
export interface DocumentAiOutcome<T> {
  readonly data: T | null;
  readonly usage: DocumentAiUsage | null;
}

/**
 * (ADR-0037) O uso da IA na leitura de documentos, comum às telas: se ela pode ser usada agora (servidor, rede e
 * limite do mês), o limite de 30 por hora por pessoa, a chamada (a recusa e a falha viram aviso, nunca erro) e o
 * registro do custo em `document_ai_reads`.
 */
@Injectable()
export class DocumentAiService {
  constructor(
    private readonly usage: UsageService,
    @Inject(DOCUMENT_READER) readonly reader: DocumentReader,
    private readonly ocr: DocumentOcr,
  ) {}

  /** O uso da IA no mês (a tela avisa antes; o administrador vê o custo). */
  async status(tx: TenantTransactionClient, auth: RequestAuth): Promise<DocumentReadingStatus> {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: auth.session.tenantId },
      select: { documentAiReadsPerMonth: true },
    });
    const used = await this.monthUsage(tx);
    return {
      aiEnabled: this.reader.enabled && tenant.documentAiReadsPerMonth > 0,
      ocrEnabled: this.ocr.enabled,
      monthlyLimit: tenant.documentAiReadsPerMonth,
      usedThisMonth: used.count,
      estimatedCostUsd: (Number(used.costMicroUsd) / 1_000_000).toFixed(2),
    };
  }

  /** O motivo de a IA não poder ser usada agora (sem contar nada), ou nulo. */
  async peekGate(tx: TenantTransactionClient, auth: RequestAuth): Promise<DocumentReadingWarning | null> {
    if (!this.reader.enabled) return 'ai_disabled';
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: auth.session.tenantId },
      select: { documentAiReadsPerMonth: true },
    });
    if (tenant.documentAiReadsPerMonth === 0) return 'ai_disabled';
    const used = await this.monthUsage(tx);
    return used.count >= tenant.documentAiReadsPerMonth ? 'ai_network_limit' : null;
  }

  /**
   * Conta a leitura no limite da pessoa (30 por hora), sob a trava dos contadores de uso. O do mês é conferido antes:
   * duas leituras ao mesmo tempo na última vaga do mês podem passar o limite em uma (o limite é de custo, não de
   * segurança).
   */
  async consume(tx: TenantTransactionClient, auth: RequestAuth): Promise<DocumentReadingWarning | null> {
    const check = await this.usage.consume(
      tx,
      { tenantId: auth.session.tenantId, userId: auth.user.id },
      'document_ai_read',
      [{ windowHours: 1, max: DOCUMENT_AI_READS_PER_USER_HOUR }],
    );
    return check.allowed ? null : 'ai_user_limit';
  }

  /** Chama a IA: a recusa vira `ai_refused` (cobra o que houver) e a falha, `ai_unavailable`. */
  async call<T>(
    read: () => Promise<DocumentAiResult<T>>,
    warnings: Set<DocumentReadingWarning>,
  ): Promise<DocumentAiOutcome<T>> {
    try {
      const result = await read();
      if (result.status === 'refused') {
        warnings.add('ai_refused');
        return { data: null, usage: result.usage };
      }
      return { data: result.data, usage: result.usage };
    } catch (error) {
      if (!(error instanceof DocumentReaderUnavailableError)) throw error;
      warnings.add('ai_unavailable');
      return { data: null, usage: error.usage };
    }
  }

  /** Registra a leitura cobrada (só a contagem e o custo; o documento nunca é guardado). */
  async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    screen: DocumentReadingScreen,
    usage: DocumentAiUsage,
  ): Promise<void> {
    await tx.documentAiRead.create({
      data: {
        tenantId: auth.session.tenantId,
        userId: auth.user.id,
        unitId,
        screen,
        model: usage.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costMicroUsd: BigInt(usage.costMicroUsd),
      },
      select: { id: true },
    });
  }

  private async monthUsage(tx: TenantTransactionClient): Promise<{ count: number; costMicroUsd: bigint }> {
    const [row] = await tx.$queryRaw<{ n: bigint; cost: bigint | null }[]>`
      SELECT count(*) AS n, sum(cost_micro_usd)::bigint AS cost FROM document_ai_reads
      WHERE read_at >= (date_trunc('month', now() AT TIME ZONE ${MONTH_TIME_ZONE}) AT TIME ZONE ${MONTH_TIME_ZONE})`;
    return { count: Number(row?.n ?? 0n), costMicroUsd: row?.cost ?? 0n };
  }
}
