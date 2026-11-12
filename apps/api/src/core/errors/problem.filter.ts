import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Problem } from '@sl/contracts';
import type { Request, Response } from 'express';
import { ProblemException } from './problem.exception.js';

/**
 * Descrição segura de um erro inesperado para o log. Erros do Prisma/driver podem trazer
 * valores de linhas na mensagem (ex.: "Failing row contains ..."), por isso deles só saem o
 * código e os metadados estruturais; dos demais, nome, mensagem e pilha (erros de programação).
 */
export function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { type: typeof error };
  const code = (error as { code?: unknown }).code;
  if (/^Prisma|DriverAdapter/.test(error.name) || error.constructor.name.startsWith('Prisma')) {
    const meta = (error as { meta?: Record<string, unknown> }).meta ?? {};
    const safeMeta = Object.fromEntries(
      ['modelName', 'target', 'constraint', 'field_name', 'driverAdapterError']
        .filter((key) => key in meta)
        .map((key) => [key, key === 'driverAdapterError' ? '[omitido]' : meta[key]]),
    );
    return { name: error.name, code, meta: safeMeta };
  }
  return { name: error.name, code, message: error.message, stack: error.stack };
}

/** Exceções do framework (rota inexistente, JSON malformado, corpo grande demais...) por status. */
const FRAMEWORK_ERRORS: Readonly<Record<number, () => ProblemException>> = {
  401: () => new ProblemException('auth.unauthenticated'),
  403: () => new ProblemException('access.forbidden'),
  404: () => new ProblemException('resource.not_found'),
  405: () => new ProblemException('resource.not_found'),
  429: () => new ProblemException('auth.rate_limited'),
  400: () =>
    new ProblemException('validation_failed', {
      detail: 'O corpo da requisição não pôde ser lido. Envie um JSON válido.',
    }),
  413: () =>
    new ProblemException('validation_failed', { status: 413, detail: 'O corpo da requisição é grande demais.' }),
  415: () => new ProblemException('validation_failed', { status: 415, detail: 'Envie o corpo como application/json.' }),
};

/** Recusas do body-parser (corpo, codificação, charset) com o texto para o usuário. */
const BODY_ERROR_DETAILS: Readonly<Record<string, string>> = {
  'encoding.unsupported': 'Codificação do corpo não suportada. Envie o JSON sem compressão.',
  'charset.unsupported': 'Conjunto de caracteres não suportado. Envie o corpo em UTF-8.',
};

/**
 * Erro do body-parser (pacote `http-errors`: `status` 4xx, `expose` e `type`, ex.:
 * `entity.too.large`, `encoding.unsupported`). Antes viravam 500 `internal_error`, com a pilha no
 * log (revisão final do M01, S9): um corpo grande ou um `Content-Encoding` inválido não é erro do
 * servidor.
 */
function fromBodyParserError(error: unknown): ProblemException | null {
  if (!(error instanceof Error)) return null;
  const { status, expose, type } = error as { status?: unknown; expose?: unknown; type?: unknown };
  if (typeof status !== 'number' || status < 400 || status >= 500 || expose !== true || typeof type !== 'string') {
    return null;
  }
  const mapped = FRAMEWORK_ERRORS[status]?.();
  const detail = BODY_ERROR_DETAILS[type];
  if (detail) return new ProblemException('validation_failed', { status, detail });
  return mapped ?? new ProblemException('validation_failed', { status });
}

function fromHttpException(exception: HttpException): ProblemException {
  const status = exception.getStatus();
  const mapped = FRAMEWORK_ERRORS[status];
  if (mapped) return mapped();
  return status < 500
    ? new ProblemException('validation_failed', { status })
    : new ProblemException('internal_error', { status: 500 });
}

/**
 * Filtro global: TODA resposta de erro sai como `application/problem+json` (RFC 9457) com
 * `code` do catálogo `PROBLEM_CODES`. Erros inesperados viram `internal_error` (500) sem
 * detalhes internos e são registrados no log (sem corpo da requisição nem dados pessoais).
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const problem = this.toProblem(exception, req);

    if (res.headersSent) {
      this.logger.error({ route: routeOf(req) }, 'Erro depois de a resposta começar a ser enviada');
      return;
    }
    res.status(problem.status);
    res.setHeader('Content-Type', 'application/problem+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (problem.retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(problem.retryAfterSeconds));
    res.send(JSON.stringify(problem));
  }

  private toProblem(exception: unknown, req: Request): Problem {
    if (exception instanceof ProblemException) {
      if (exception.getStatus() >= 500) this.logUnexpected(exception, req);
      return exception.toProblem();
    }
    if (exception instanceof HttpException) {
      const mapped = fromHttpException(exception);
      if (mapped.getStatus() >= 500) this.logUnexpected(exception, req);
      return mapped.toProblem();
    }
    const bodyError = fromBodyParserError(exception);
    if (bodyError) return bodyError.toProblem();
    this.logUnexpected(exception, req);
    return new ProblemException('internal_error').toProblem();
  }

  private logUnexpected(exception: unknown, req: Request): void {
    this.logger.error({ err: describeError(exception), route: routeOf(req) }, 'Erro inesperado');
  }
}

/** Método e caminho sem query string (a query pode conter dados pessoais). */
function routeOf(req: Request): string {
  const path = (req.originalUrl ?? req.url ?? '').split('?')[0] ?? '';
  return `${req.method} ${path}`;
}
