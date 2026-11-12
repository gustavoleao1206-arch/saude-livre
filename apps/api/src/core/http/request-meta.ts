import { applyDecorators, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import type { Request } from 'express';
import { IDEMPOTENCY_HEADER } from '../idempotency/idempotency.service.js';
import { type ClientInfo, clientInfo } from './client-info.js';

/** Dados da requisição que os serviços administrativos usam (auditoria e idempotência). */
export interface RequestMeta {
  readonly client: ClientInfo;
  /** Caminho concreto, sem query string (ex.: `/api/v1/users/<id>/reset-password`). */
  readonly path: string;
  /** Cabeçalho `Idempotency-Key`, se enviado (só o primeiro valor). */
  readonly idempotencyKey: string | undefined;
}

/** Injeta o `RequestMeta` no handler. */
export const CurrentRequest = createParamDecorator((_data: unknown, context: ExecutionContext): RequestMeta => {
  const req = context.switchToHttp().getRequest<Request>();
  const header = req.headers[IDEMPOTENCY_HEADER];
  return {
    client: clientInfo(req),
    path: (req.originalUrl ?? req.url ?? '').split('?')[0] ?? '',
    idempotencyKey: Array.isArray(header) ? header[0] : header,
  };
});

/** Documenta o cabeçalho `Idempotency-Key` opcional no OpenAPI. */
export const ApiIdempotencyKey = (options: { required?: boolean } = {}): MethodDecorator =>
  applyDecorators(
    ApiHeader({
      name: 'Idempotency-Key',
      required: options.required ?? false,
      description:
        'Chave única por tentativa (8–255 caracteres ASCII visíveis, ex.: UUID). Repetir a mesma chave com o mesmo ' +
        'corpo em até 24 h devolve o resultado da primeira execução sem repeti-la; com outro corpo, ou enquanto a ' +
        'primeira ainda roda, responde `conflict.idempotency`.' +
        (options.required ? ' **Obrigatório** nesta rota (sem ele, `validation_failed`).' : ''),
    }),
  );
