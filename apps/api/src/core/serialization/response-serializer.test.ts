import { type CallHandler, type ExecutionContext, Logger, SerializeOptions } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProblemException } from '../errors/problem.exception.js';
import { ResponseSerializerInterceptor, SERIALIZE_OPTIONS_KEY } from './response-serializer.interceptor.js';

const UserView = z.object({ id: z.string(), name: z.string(), createdAt: z.iso.datetime() });

class Probe {
  @SerializeOptions({ schema: UserView })
  withSchema(this: void): void {}

  withoutSchema(this: void): void {}
}

const contextFor = (handler: () => void): ExecutionContext =>
  ({
    getHandler: () => handler,
    getClass: () => Probe,
    switchToHttp: () => ({ getRequest: () => ({ method: 'GET', originalUrl: '/api/v1/probe?q=1' }) }),
  }) as unknown as ExecutionContext;

const run = (handler: () => void, body: unknown) =>
  lastValueFrom(
    new ResponseSerializerInterceptor(new Reflector()).intercept(contextFor(handler), {
      handle: () => of(body),
    } as CallHandler),
  );

describe('ResponseSerializerInterceptor', () => {
  beforeAll(() => Logger.overrideLogger(false));

  it('lê o esquema do @SerializeOptions do Nest (chave de metadados estável)', () => {
    expect(Reflect.getMetadata(SERIALIZE_OPTIONS_KEY, Probe.prototype.withSchema)).toEqual({ schema: UserView });
  });

  it('descarta campos fora do contrato (hash, segredo, contadores)', async () => {
    const row = {
      id: 'u1',
      name: 'Ana',
      createdAt: '2026-11-06T12:00:00.000Z',
      passwordHash: '$argon2id$v=19$...',
      secretCiphertext: Buffer.from('x'),
      failedAttempts: 3,
    };
    await expect(run(Probe.prototype.withSchema, row)).resolves.toEqual({
      id: 'u1',
      name: 'Ana',
      createdAt: '2026-11-06T12:00:00.000Z',
    });
  });

  it('saída fora do contrato → internal_error (falha fechada)', async () => {
    const error = await run(Probe.prototype.withSchema, { id: 'u1', name: 'Ana', createdAt: new Date() }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ProblemException);
    expect((error as ProblemException).code).toBe('internal_error');
  });

  it('corpo sem esquema declarado → internal_error; sem corpo (204) passa', async () => {
    const error = await run(Probe.prototype.withoutSchema, { id: 'u1' }).catch((e: unknown) => e);
    expect((error as ProblemException).code).toBe('internal_error');
    await expect(run(Probe.prototype.withoutSchema, undefined)).resolves.toBeUndefined();
  });
});
