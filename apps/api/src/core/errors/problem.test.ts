import { NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { LoginRequestSchema, ProblemSchema, UuidSchema } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProblemException } from './problem.exception.js';
import { ContractValidationPipe } from './validation.js';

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
});
