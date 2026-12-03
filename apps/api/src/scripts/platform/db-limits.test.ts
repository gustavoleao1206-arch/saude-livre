import { describe, expect, it } from 'vitest';
import { DeadlineExceededError, isContention, isTimeout, limitTransaction, sqlState } from './db-limits.js';

// ADR-0034 (achado 8 da terceira revisão): os prazos de cada passo e os erros que o Prisma 7 traz do banco.
describe('prazos das transações longas da plataforma (ADR-0034)', () => {
  const prismaError = (code: string, message: string) =>
    Object.assign(new Error(`Raw query failed. Code: \`${code}\`. Message: \`${message}\``), {
      code: 'P2010',
      meta: { driverAdapterError: { cause: { originalCode: code } } },
    });

  it('reconhece o prazo vencido: o do passo, o teto da transação, o do Prisma (P2028) e o nosso', () => {
    expect(isTimeout(prismaError('57014', 'canceling statement due to statement timeout'))).toBe(true);
    expect(isTimeout(prismaError('25P04', 'terminating connection due to transaction timeout'))).toBe(true);
    expect(isTimeout(Object.assign(new Error('Transaction already closed'), { code: 'P2028' }))).toBe(true);
    expect(isTimeout(new DeadlineExceededError())).toBe(true);
    expect(isTimeout(prismaError('23505', 'duplicate key value'))).toBe(false);
  });

  it('reconhece a disputa pela linha da rede (tentar de novo resolve)', () => {
    expect(isContention(prismaError('55P03', 'could not obtain lock on row in relation "tenants"'))).toBe(true);
    expect(isContention(prismaError('40001', 'could not serialize access due to concurrent update'))).toBe(true);
    expect(sqlState(new Error('deadlock detected'))).toBe('40P01');
    expect(isContention(prismaError('57014', 'canceling statement due to statement timeout'))).toBe(false);
  });

  it('cada passo recebe o que falta do prazo, e o passo sem prazo nem começa', async () => {
    const sent: string[] = [];
    const tx = {
      $executeRawUnsafe: (sql: string) => {
        sent.push(sql);
        return Promise.resolve(0);
      },
    } as unknown as Parameters<typeof limitTransaction>[0];
    const { bound, remainingMs } = await limitTransaction(tx, 10 * 60_000);
    expect(sent[0]).toBe('SET LOCAL transaction_timeout = 570000');
    expect(sent).toContain(`SET LOCAL client_connection_check_interval = '5s'`);
    expect(sent.at(-1)).toMatch(/^SET LOCAL statement_timeout = \d+$/);
    expect(remainingMs()).toBeLessThanOrEqual(9 * 60_000);
    await bound();
    await expect(limitTransaction(tx, 60_500)).rejects.toBeInstanceOf(DeadlineExceededError);
  });
});
