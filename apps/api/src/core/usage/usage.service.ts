import { Injectable } from '@nestjs/common';
import { ClockService } from '../clock/clock.service.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';

/**
 * Limites de uso por usuário contra cópia em massa da base (M02 2.4.9), gravados no banco: valem
 * em todas as sessões e não zeram quando a API reinicia.
 *
 * - Contadores em janelas de 1 hora (`usage_counters`). O limite "por hora" olha a janela atual; o
 *   "por dia" soma as 24 janelas mais recentes (janela móvel de 24 h).
 * - Itens distintos (`usage_subjects`): o mesmo cadastro reaberto dentro de 24 h não conta de novo.
 * - Cada verificação trava o par usuário × contador (`pg_advisory_xact_lock`) até o fim da
 *   transação: duas requisições simultâneas não passam juntas do limite.
 * - Quem chama decide o que fazer ao bater o limite (recusar com `patient.usage_limit_reached`,
 *   auditar fora da transação que será desfeita).
 */
export type UsageBucket =
  | 'patient_search'
  | 'identifier_miss'
  | 'identifier_reveal'
  | 'cpf_lookup'
  | 'report_export'
  // M13 (ADR-0032): o pacote mensal do contador.
  | 'fiscal_export'
  // ADR-0037: leituras de documentos por IA (30 por hora por pessoa) e buscas de fornecedor pelo CNPJ na Receita.
  | 'document_ai_read'
  | 'supplier_cnpj_lookup';
export type DistinctUsageBucket = 'patient_view';

export interface UsageLimit {
  readonly windowHours: 1 | 24;
  readonly max: number;
}

export interface UsageSubjectRef {
  readonly tenantId: string;
  readonly userId: string;
}

export type UsageCheck =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      /** Quando a próxima ação volta a caber no limite (segundos, arredondado para cima). */
      readonly retryAfterSeconds: number;
      readonly limit: UsageLimit;
    };

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Início da janela de 1 hora (UTC) de um instante. */
export const hourWindowOf = (at: Date): Date => new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);

interface WindowRow {
  window_start: Date;
  count: number;
}

/**
 * Avalia os limites sobre as janelas gravadas, considerando `adding` ações a mais. Puro (testado
 * sem banco). Janela de 24 h = a janela atual e as 23 anteriores; a mais antiga sai às `início + 24 h`.
 */
export function evaluateLimits(
  windows: readonly WindowRow[],
  limits: readonly UsageLimit[],
  now: Date,
  adding: number,
): UsageCheck {
  const current = hourWindowOf(now).getTime();
  for (const limit of limits) {
    const from = current - (limit.windowHours - 1) * HOUR_MS;
    const inWindow = windows
      .filter((w) => w.window_start.getTime() >= from && w.window_start.getTime() <= current)
      .sort((x, y) => x.window_start.getTime() - y.window_start.getTime());
    const used = inWindow.reduce((sum, w) => sum + w.count, 0);
    if (used + adding <= limit.max) continue;
    // Libera quando janelas antigas suficientes saírem do período.
    let remaining = used + adding;
    let releaseAt = current + limit.windowHours * HOUR_MS;
    for (const w of inWindow) {
      remaining -= w.count;
      releaseAt = w.window_start.getTime() + limit.windowHours * HOUR_MS;
      if (remaining <= limit.max) break;
    }
    const retryAfterSeconds = Math.max(1, Math.ceil((releaseAt - now.getTime()) / 1000));
    return { allowed: false, retryAfterSeconds, limit };
  }
  return { allowed: true };
}

@Injectable()
export class UsageService {
  constructor(private readonly clock: ClockService) {}

  /**
   * Confere se cabe mais 1 ação e, cabendo, a conta na janela atual. Não cabendo, nada é contado.
   * `count: false` só confere (ex.: antes de uma busca por identificador, que só conta se vier vazia).
   */
  async consume(
    tx: TenantTransactionClient,
    ref: UsageSubjectRef,
    bucket: UsageBucket,
    limits: readonly UsageLimit[],
    options: { count?: boolean } = {},
  ): Promise<UsageCheck> {
    const now = this.clock.now();
    await this.lock(tx, ref, bucket);
    const since = new Date(hourWindowOf(now).getTime() - DAY_MS + HOUR_MS);
    const windows = await tx.$queryRaw<WindowRow[]>`
      SELECT window_start, count FROM usage_counters
      WHERE tenant_id = ${ref.tenantId}::uuid AND user_id = ${ref.userId}::uuid AND bucket = ${bucket}
        AND window_start >= ${since}`;
    // Só conferir também pergunta "cabe mais uma?" (a ação conta depois, com `record`).
    const check = evaluateLimits(windows, limits, now, 1);
    if (check.allowed && (options.count ?? true)) await this.increment(tx, ref, bucket, now);
    return check;
  }

  /** Conta 1 ação na janela atual, sem conferir (ex.: busca por identificador que veio vazia). */
  async record(tx: TenantTransactionClient, ref: UsageSubjectRef, bucket: UsageBucket): Promise<void> {
    await this.lock(tx, ref, bucket);
    await this.increment(tx, ref, bucket, this.clock.now());
  }

  /**
   * Itens DISTINTOS nas últimas 24 h (ex.: cadastros diferentes abertos por dia). O item já contado
   * na janela passa sem contar de novo; um item novo conta se couber em `max`.
   */
  async consumeDistinct(
    tx: TenantTransactionClient,
    ref: UsageSubjectRef,
    bucket: DistinctUsageBucket,
    subjectId: string,
    max: number,
  ): Promise<UsageCheck> {
    const now = this.clock.now();
    const since = new Date(now.getTime() - DAY_MS);
    await this.lock(tx, ref, bucket);
    const [seen] = await tx.$queryRaw<{ counted_at: Date }[]>`
      SELECT counted_at FROM usage_subjects
      WHERE tenant_id = ${ref.tenantId}::uuid AND user_id = ${ref.userId}::uuid AND bucket = ${bucket}
        AND subject_id = ${subjectId}::uuid`;
    if (seen && seen.counted_at > since) return { allowed: true };
    const rows = await tx.$queryRaw<{ counted_at: Date }[]>`
      SELECT counted_at FROM usage_subjects
      WHERE tenant_id = ${ref.tenantId}::uuid AND user_id = ${ref.userId}::uuid AND bucket = ${bucket}
        AND counted_at > ${since}
      ORDER BY counted_at`;
    if (rows.length >= max) {
      // Libera quando o item mais antigo que excede o limite sair da janela de 24 h.
      const oldest = rows[rows.length - max]!.counted_at;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest.getTime() + DAY_MS - now.getTime()) / 1000));
      return { allowed: false, retryAfterSeconds, limit: { windowHours: 24, max } };
    }
    await tx.$executeRaw`
      INSERT INTO usage_subjects (tenant_id, user_id, bucket, subject_id, counted_at)
      VALUES (${ref.tenantId}::uuid, ${ref.userId}::uuid, ${bucket}, ${subjectId}::uuid, ${now})
      ON CONFLICT (tenant_id, user_id, bucket, subject_id) DO UPDATE SET counted_at = EXCLUDED.counted_at`;
    return { allowed: true };
  }

  private async lock(tx: TenantTransactionClient, ref: UsageSubjectRef, bucket: string): Promise<void> {
    const key = `sl:usage:${ref.tenantId}:${ref.userId}:${bucket}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  private async increment(tx: TenantTransactionClient, ref: UsageSubjectRef, bucket: UsageBucket, now: Date) {
    const window = hourWindowOf(now);
    await tx.$executeRaw`
      INSERT INTO usage_counters (tenant_id, user_id, bucket, window_start, count)
      VALUES (${ref.tenantId}::uuid, ${ref.userId}::uuid, ${bucket}, ${window}, 1)
      ON CONFLICT (tenant_id, user_id, bucket, window_start) DO UPDATE SET count = usage_counters.count + 1`;
  }
}
