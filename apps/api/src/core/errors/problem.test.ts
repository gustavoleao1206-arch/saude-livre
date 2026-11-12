import { NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import {
  AuditEventListQuerySchema,
  ChangeActiveUnitRequestSchema,
  CreateUserRequestSchema,
  LoginRequestSchema,
  ProblemSchema,
  UserListQuerySchema,
  UuidSchema,
} from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProblemException } from './problem.exception.js';
import { canonicalUuids, ContractValidationPipe } from './validation.js';

describe('ProblemException', () => {
  it('usa status e mensagem do catálogo e preenche o campo padrão', () => {
    const problem = new ProblemException('auth.password_too_common').toProblem();
    expect(ProblemSchema.parse(problem)).toEqual({
      type: 'about:blank',
      title: 'Essa senha é muito comum. Escolha outra.',
      status: 422,
      code: 'auth.password_too_common',
      errors: [{ path: 'newPassword', message: 'Essa senha é muito comum. Escolha outra.' }],
    });
  });

  it('bloqueio traz retryAfterSeconds e detalhe', () => {
    const problem = new ProblemException('auth.account_locked', { retryAfterSeconds: 899.2, detail: 'x' }).toProblem();
    expect(problem).toMatchObject({ status: 423, code: 'auth.account_locked', retryAfterSeconds: 900, detail: 'x' });
  });

  it('não confunde exceções do framework', () => {
    expect(new NotFoundException()).not.toBeInstanceOf(ProblemException);
    expect(new PayloadTooLargeException().getStatus()).toBe(413);
  });
});

describe('ContractValidationPipe', () => {
  const pipe = new ContractValidationPipe();

  const problemOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(ProblemException);
      return (error as ProblemException).toProblem();
    }
    throw new Error('era esperada uma falha de validação');
  };

  it('corpo inválido → validation_failed com caminhos em pontos', async () => {
    const schema = z.object({ memberships: z.array(z.object({ unitId: UuidSchema })) });
    const problem = await problemOf(
      pipe.transform({ memberships: [{ unitId: 'x' }] }, { type: 'body', schema } as never),
    );
    expect(problem.code).toBe('validation_failed');
    expect(problem.status).toBe(400);
    expect(problem.errors?.[0]?.path).toBe('memberships.0.unitId');
  });

  it('login: e-mail e senha obrigatórios, mensagens pt-BR', async () => {
    const problem = await problemOf(pipe.transform({}, { type: 'body', schema: LoginRequestSchema } as never));
    expect(problem.errors?.map((e) => e.path).sort()).toEqual(['email', 'password']);
  });

  it('parâmetro de rota: o caminho começa pelo nome do parâmetro', async () => {
    const problem = await problemOf(pipe.transform('abc', { type: 'param', data: 'id', schema: UuidSchema } as never));
    expect(problem.errors?.[0]?.path).toBe('id');
  });

  it('valor válido sai transformado pelo esquema (e-mail normalizado)', async () => {
    const value = await pipe.transform({ email: ' Ana@Exemplo.TEST ', password: 'x' }, {
      type: 'body',
      schema: LoginRequestSchema,
    } as never);
    expect(value).toEqual({ email: 'ana@exemplo.test', password: 'x' });
  });

  describe('UUIDs da entrada saem na forma canônica (minúsculas)', () => {
    const UPPER = '0199A6A2-7B3C-7D4E-8F90-0123456789AB';
    const lower = UPPER.toLowerCase();

    it('parâmetro de rota', async () => {
      expect(await pipe.transform(UPPER, { type: 'param', data: 'id', schema: UuidSchema } as never)).toBe(lower);
    });

    it('corpo (listas, campos anuláveis) e query (opcionais), sem tocar em texto que não é UUID', async () => {
      const body = await pipe.transform(
        {
          name: UPPER,
          email: 'pessoa@rede-demo.test',
          memberships: [
            { roleId: UPPER, unitId: UPPER },
            { roleId: UPPER, unitId: null },
          ],
        },
        { type: 'body', schema: CreateUserRequestSchema } as never,
      );
      expect(body).toEqual({
        // `name` é texto livre: continua como foi digitado, mesmo parecendo um UUID.
        name: UPPER,
        email: 'pessoa@rede-demo.test',
        memberships: [
          { roleId: lower, unitId: lower },
          { roleId: lower, unitId: null },
        ],
      });
      const query = await pipe.transform({ unitId: UPPER, roleId: UPPER, q: UPPER }, {
        type: 'query',
        schema: UserListQuerySchema,
      } as never);
      expect(query).toEqual({ unitId: lower, roleId: lower, q: UPPER, limit: 25 });
      const audit = await pipe.transform({ actorUserId: UPPER, unitId: UPPER }, {
        type: 'query',
        schema: AuditEventListQuerySchema,
      } as never);
      expect(audit).toMatchObject({ actorUserId: lower, unitId: lower });
      expect(
        await pipe.transform({ unitId: UPPER }, { type: 'body', schema: ChangeActiveUnitRequestSchema } as never),
      ).toEqual({ unitId: lower });
    });

    it('sem esquema (decorators próprios), o valor passa intacto', async () => {
      const value = { id: UPPER };
      expect(await pipe.transform(value, { type: 'custom' } as never)).toBe(value);
    });
  });
});

describe('canonicalUuids', () => {
  it('percorre opcionais, padrões, pipes e arrays; transforms arbitrários ficam como estão', () => {
    const UPPER = 'ABCDEF01-2345-4678-89AB-CDEF01234567';
    const schema = z.object({
      a: UuidSchema.optional(),
      b: z.array(UuidSchema.nullable()).default([]),
      c: z.preprocess((v) => v, UuidSchema),
      d: UuidSchema.transform((v) => `x-${v}`),
      e: z.string(),
    });
    const out = canonicalUuids(schema, { a: UPPER, b: [UPPER, null], c: UPPER, d: `x-${UPPER}`, e: UPPER });
    expect(out).toEqual({
      a: UPPER.toLowerCase(),
      b: [UPPER.toLowerCase(), null],
      c: UPPER.toLowerCase(),
      d: `x-${UPPER}`,
      e: UPPER,
    });
  });
});
