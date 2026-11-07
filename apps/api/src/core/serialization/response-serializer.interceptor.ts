import { type CallHandler, type ExecutionContext, Injectable, Logger, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { concatMap, type Observable } from 'rxjs';
import { ProblemException } from '../errors/problem.exception.js';
import { issuePath } from '../errors/validation.js';

/**
 * Chave de metadados do `@SerializeOptions()` do @nestjs/common (`CLASS_SERIALIZER_OPTIONS`,
 * não exportada pelo pacote). Coberta por teste: se o Nest mudar a chave, o teste falha.
 */
export const SERIALIZE_OPTIONS_KEY = 'class_serializer:options';

interface StandardSchemaLike {
  readonly '~standard': {
    validate(value: unknown): StandardResult | Promise<StandardResult>;
  };
}
type StandardResult =
  | { readonly value: unknown; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<{ message: string; path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> }> };

/**
 * Serializa TODA resposta com corpo pelo esquema de resposta declarado na rota
 * (`@ResponseSchema` / `@SerializeOptions({ schema })`), descartando campos desconhecidos.
 *
 * Falha fechada (M01, seção 3.4):
 * - corpo que não valida → 500 `internal_error` + log com a rota e os CAMINHOS das issues
 *   (nunca os valores);
 * - rota que devolve corpo sem esquema declarado → 500 `internal_error` + log.
 * Respostas sem corpo (204, `undefined`/`null`) passam direto.
 */
@Injectable()
export class ResponseSerializerInterceptor implements NestInterceptor {
  private readonly logger = new Logger('ResponseSerializer');

  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const options = this.reflector.getAllAndOverride<{ schema?: StandardSchemaLike } | undefined>(
      SERIALIZE_OPTIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    const schema = options?.schema;
    const route = routeOf(context);
    return next.handle().pipe(concatMap(async (body: unknown) => this.serialize(body, schema, route)));
  }

  private async serialize(body: unknown, schema: StandardSchemaLike | undefined, route: string): Promise<unknown> {
    if (body === undefined || body === null) return body;
    if (!schema) {
      this.logger.error({ route }, 'Rota devolveu corpo sem esquema de resposta declarado');
      throw new ProblemException('internal_error');
    }
    const result = await schema['~standard'].validate(body);
    if (result.issues) {
      const paths = result.issues.map((issue) => issuePath(issue) || '(raiz)');
      this.logger.error({ route, paths }, 'Resposta não confere com o esquema do contrato');
      throw new ProblemException('internal_error');
    }
    return result.value;
  }
}

function routeOf(context: ExecutionContext): string {
  const req = context.switchToHttp().getRequest<Request>();
  const path = (req.originalUrl ?? req.url ?? '').split('?')[0] ?? '';
  return `${req.method} ${path}`;
}
