import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { RequestAuth } from '../auth/request-auth.js';
import { ClockService } from '../clock/clock.service.js';
import { isUniqueViolation } from '../db/db-errors.js';
import { ProblemException } from '../errors/problem.exception.js';
import { TenantDb } from '../tenancy/tenant-db.service.js';

/** Cabeçalho `Idempotency-Key` (minúsculo, como o Express o entrega). */
export const IDEMPOTENCY_HEADER = 'idempotency-key';
/** Validade de uma chave: repetições depois disso executam a operação de novo. */
export const IDEMPOTENCY_TTL_HOURS = 24;
/** Mesmo formato do CHECK `idempotency_keys_key_check`: 8–255 caracteres ASCII visíveis. */
const KEY_PATTERN = /^[!-~]{8,255}$/;

export interface IdempotentRequest {
  readonly auth: RequestAuth;
  /** Valor do cabeçalho (ausente = operação comum, sem idempotência). */
  readonly key: string | undefined;
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Caminho concreto, sem query string (ex.: `/api/v1/users/<id>/reset-password`). */
  readonly path: string;
  /** Corpo já validado pelo contrato (entra no hash que identifica a requisição). */
  readonly body: unknown;
  readonly statusCode: number;
  /**
   * Guarda a resposta para repetir numa nova tentativa. `false` nas respostas com senha
   * provisória (M01 3.4): a tabela guarda só o status, e a repetição responde
   * `conflict.idempotency` em vez de reenviar a senha.
   */
  readonly storeResponse: boolean;
}

/** JSON com chaves ordenadas: o mesmo corpo sempre gera o mesmo hash. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

export const requestHash = (method: string, path: string, body: unknown): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    createHash('sha256')
      .update(JSON.stringify(canonical({ method, path, body: body ?? null })))
      .digest(),
  );

type Reservation =
  | { kind: 'reserved'; id: string }
  | {
      kind: 'existing';
      row: { method: string; path: string; requestHash: Uint8Array; statusCode: number | null; response: unknown };
    };

/**
 * `Idempotency-Key` nos POSTs de criação (usuário, CNPJ, unidade, papel) e na nova senha
 * provisória (M01 3.4/3.6). A chave é por usuário e vale 24 h:
 * - primeira vez: a chave é reservada (linha "em andamento"), a operação roda e o resultado é
 *   gravado (status e, quando permitido, a resposta);
 * - repetição com o mesmo corpo depois de concluída: devolve a resposta gravada sem repetir a
 *   operação (ou `conflict.idempotency` quando a resposta não pode ser guardada);
 * - mesma chave com outro corpo/rota, ou repetição enquanto a primeira ainda roda:
 *   `conflict.idempotency` (409);
 * - a operação falhou: a reserva é desfeita (o cliente pode tentar de novo com a mesma chave).
 */
@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger('Idempotency');

  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  async run<T>(request: IdempotentRequest, work: () => Promise<T>): Promise<T> {
    if (request.key === undefined) return work();
    if (!KEY_PATTERN.test(request.key)) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'Idempotency-Key', message: 'Use de 8 a 255 caracteres visíveis (sem espaços nem acentos)' }],
      });
    }
    const hash = requestHash(request.method, request.path, request.body);
    const reservation = await this.reserve(request, request.key, hash);
    if (reservation.kind === 'existing') return this.replay<T>(request, hash, reservation.row);

    let result: T;
    try {
      result = await work();
    } catch (error) {
      await this.release(reservation.id);
      throw error;
    }
    try {
      await this.db.run((tx) =>
        tx.idempotencyKey.update({
          where: { id: reservation.id },
          data: {
            statusCode: request.statusCode,
            ...(request.storeResponse ? { response: result as Prisma.InputJsonValue } : {}),
          },
        }),
      );
    } catch (error) {
      // A operação já foi gravada: a resposta segue; a chave fica "em andamento" até vencer.
      this.logger.error({ err: (error as Error).name }, 'Falha ao concluir a chave de idempotência');
    }
    return result;
  }

  private async reserve(request: IdempotentRequest, key: string, hash: Uint8Array<ArrayBuffer>): Promise<Reservation> {
    const { tenantId } = request.auth.session;
    const userId = request.auth.user.id;
    const where = { tenantId_userId_key: { tenantId, userId, key } };
    const select = {
      id: true,
      method: true,
      path: true,
      requestHash: true,
      statusCode: true,
      response: true,
      expiresAt: true,
    };
    try {
      return await this.db.run(async (tx): Promise<Reservation> => {
        const now = this.clock.now();
        const existing = await tx.idempotencyKey.findUnique({ where, select });
        if (existing && existing.expiresAt > now) return { kind: 'existing', row: existing };
        // Chave vencida: a nova requisição a reaproveita.
        if (existing) await tx.idempotencyKey.delete({ where: { id: existing.id } });
        const created = await tx.idempotencyKey.create({
          data: {
            tenantId,
            userId,
            key,
            method: request.method,
            path: request.path.slice(0, 512),
            requestHash: hash,
            createdAt: now,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_HOURS * 3_600_000),
          },
          select: { id: true },
        });
        return { kind: 'reserved', id: created.id };
      });
    } catch (error) {
      // Corrida: outra requisição com a mesma chave reservou primeiro.
      if (!isUniqueViolation(error)) throw error;
      const row = await this.db.run((tx) => tx.idempotencyKey.findUnique({ where, select }));
      if (!row) throw new ProblemException('conflict.idempotency');
      return { kind: 'existing', row };
    }
  }

  private replay<T>(
    request: IdempotentRequest,
    hash: Uint8Array,
    row: { method: string; path: string; requestHash: Uint8Array; statusCode: number | null; response: unknown },
  ): T {
    const sameRequest =
      row.method === request.method &&
      row.path === request.path &&
      Buffer.from(row.requestHash).equals(Buffer.from(hash));
    if (!sameRequest) {
      throw new ProblemException('conflict.idempotency', {
        detail: 'Esta chave de idempotência já foi usada em outra solicitação.',
      });
    }
    if (row.statusCode === null) {
      throw new ProblemException('conflict.idempotency', {
        detail: 'A solicitação com esta chave ainda está em andamento.',
      });
    }
    if (row.response === null) {
      throw new ProblemException('conflict.idempotency', {
        detail: 'Esta solicitação já foi concluída. A senha provisória não é exibida de novo.',
      });
    }
    return row.response as T;
  }

  private async release(id: string): Promise<void> {
    try {
      await this.db.run((tx) => tx.idempotencyKey.deleteMany({ where: { id, statusCode: null } }));
    } catch (error) {
      this.logger.error({ err: (error as Error).name }, 'Falha ao liberar a chave de idempotência');
    }
  }
}
