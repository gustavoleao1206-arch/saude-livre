import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { TokenHasher } from '../auth/auth-crypto.service.js';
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
  /** Corpo já validado pelo contrato (entra no HMAC que identifica a requisição). */
  readonly body: unknown;
  readonly statusCode: number;
  /**
   * Guarda a resposta para repetir numa nova tentativa. `false` nas respostas com senha
   * provisória (M01 3.4): a tabela guarda só o status, e a repetição responde
   * `conflict.idempotency` em vez de reenviar a senha. Nas rotas de dados pessoais (M02), use
   * `replayById` (a tabela guarda só o id criado).
   */
  readonly storeResponse: boolean;
  /** (M02) Sem o cabeçalho → `validation_failed` em `Idempotency-Key`. */
  readonly required?: boolean;
}

/**
 * (M02 3.5) Repetição sem guardar a resposta: a tabela guarda só o id do registro criado, e a
 * repetição o relê (`reload`), já com os dados atuais e as regras de acesso de agora.
 */
export interface ReplayById<T> {
  readonly idOf: (result: T) => string;
  readonly reload: (id: string) => Promise<T>;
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

/**
 * Texto canônico da requisição (método, rota e corpo com chaves ordenadas): o mesmo corpo sempre
 * gera o mesmo texto. Vai para o HMAC; nunca é gravado.
 */
export const canonicalRequest = (method: string, path: string, body: unknown): string =>
  JSON.stringify(canonical({ method, path, body: body ?? null }));

interface StoredKey {
  method: string;
  path: string;
  requestHash: Uint8Array;
  statusCode: number | null;
  response: unknown;
  createdId: string | null;
}

type Reservation = { kind: 'reserved'; id: string } | { kind: 'existing'; row: StoredKey };

/**
 * `Idempotency-Key` nos POSTs de criação (usuário, CNPJ, unidade, papel, paciente, vínculo,
 * consentimento) e na nova senha provisória (M01 3.4/3.6, M02 3.5). A chave é por usuário e vale 24 h:
 * - o corpo é identificado por HMAC com chave fora do banco (`SESSION_PEPPER`, finalidade
 *   `idempotency_request`): até o M01 era SHA-256 sem chave, e um corpo com CPF seria recuperável
 *   por força bruta a partir da tabela;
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
    private readonly hasher: TokenHasher,
  ) {}

  /** HMAC da requisição (32 bytes): o que a tabela guarda para reconhecer a repetição. */
  requestHash(method: string, path: string, body: unknown): Uint8Array<ArrayBuffer> {
    return this.hasher.hash('idempotency_request', canonicalRequest(method, path, body));
  }

  async run<T>(request: IdempotentRequest, work: () => Promise<T>, replayById?: ReplayById<T>): Promise<T> {
    if (request.key === undefined) {
      if (!request.required) return work();
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'Idempotency-Key', message: 'Envie o cabeçalho Idempotency-Key' }],
      });
    }
    if (!KEY_PATTERN.test(request.key)) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'Idempotency-Key', message: 'Use de 8 a 255 caracteres visíveis (sem espaços nem acentos)' }],
      });
    }
    const hash = this.requestHash(request.method, request.path, request.body);
    const reservation = await this.reserve(request, request.key, hash);
    if (reservation.kind === 'existing') return this.replay<T>(request, hash, reservation.row, replayById);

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
            ...(replayById
              ? { createdId: replayById.idOf(result) }
              : request.storeResponse
                ? { response: result as Prisma.InputJsonValue }
                : {}),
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
      createdId: true,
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

  private async replay<T>(
    request: IdempotentRequest,
    hash: Uint8Array,
    row: StoredKey,
    replayById: ReplayById<T> | undefined,
  ): Promise<T> {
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
    if (replayById && row.createdId !== null) return replayById.reload(row.createdId);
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
