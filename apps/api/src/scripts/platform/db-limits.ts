import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/**
 * (ADR-0034) Prazos e erros do banco nas transações longas da plataforma (o lacre, as etapas da eliminação).
 *
 * - `statement_timeout` antes de cada consulta pesada, com o que falta do prazo menos a folga: nenhuma passa do fim, e
 *   o comando cancelado volta como erro na própria transação (o Prisma desfaz numa conexão viva).
 * - O prazo do Prisma (`timeout`) vence depois disso: o ROLLBACK dele encontra a conexão livre (P2028 no passo seguinte).
 * - `transaction_timeout` (PostgreSQL 17+) só como teto de reserva, metade da folga DEPOIS do prazo do Prisma: se o
 *   processo travar, o banco encerra a sessão e solta as travas. Antes ele vinha primeiro e derrubava a sessão; o
 *   temporizador do Prisma tentava o ROLLBACK numa conexão morta e o erro escapava solto (o processo caía).
 * - `idle_in_transaction_session_timeout` e `client_connection_check_interval`: se o comando morre ou a conexão cai, o
 *   banco desfaz e solta as travas.
 */

export class DeadlineExceededError extends Error {
  override readonly name = 'DeadlineExceededError';
  constructor() {
    super('O prazo da transação acabou.');
  }
}

/** Liga os prazos da transação e devolve o `bound()`, para rodar antes de cada consulta pesada. */
export async function limitTransaction(
  tx: TenantTransactionClient,
  timeoutMs: number,
): Promise<{ bound: () => Promise<void>; remainingMs: () => number }> {
  // A folga antes do prazo do Prisma: 1 minuto nas transações longas, um quarto do prazo nas curtas (os testes).
  const margin = Math.min(60_000, Math.floor(timeoutMs / 4));
  const deadline = Date.now() + timeoutMs - margin;
  await tx.$executeRawUnsafe(`SET LOCAL transaction_timeout = ${Math.floor(timeoutMs + margin / 2)}`);
  await tx.$executeRawUnsafe(`SET LOCAL idle_in_transaction_session_timeout = '5min'`);
  await tx.$executeRawUnsafe(`SET LOCAL client_connection_check_interval = '5s'`);
  const remainingMs = () => Math.floor(deadline - Date.now());
  const bound = async () => {
    const left = remainingMs();
    if (left < Math.min(1_000, margin)) throw new DeadlineExceededError();
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${left}`);
  };
  await bound();
  return { bound, remainingMs };
}

/** O código SQLSTATE do erro do banco (Prisma 7 com driver adapter), pela mensagem e pelos metadados. */
export function sqlState(error: unknown): string | null {
  let text = String(error);
  try {
    text += JSON.stringify((error as { meta?: unknown }).meta ?? {});
  } catch {
    // meta sem JSON: fica só a mensagem
  }
  const code = /\b(55P03|57014|40P01|40001|25P03|25P04|57P01|57P05)\b/.exec(text)?.[1];
  if (code) return code;
  if (/could not obtain lock|lock not available/i.test(text)) return '55P03';
  if (/canceling statement due to statement timeout/i.test(text)) return '57014';
  if (/deadlock detected/i.test(text)) return '40P01';
  if (/could not serialize access/i.test(text)) return '40001';
  if (/transaction timeout/i.test(text)) return '25P04';
  return null;
}

/**
 * O prazo da transação acabou: o `statement_timeout` de um passo, o `transaction_timeout` do banco, o prazo do Prisma
 * (P2028, "Transaction already closed") ou o nosso `bound()`.
 */
export function isTimeout(error: unknown): boolean {
  if (error instanceof DeadlineExceededError) return true;
  const code = (error as { code?: unknown }).code;
  if (code === 'P2028') return true;
  if (/Transaction already closed|transaction timeout|expired transaction/i.test(String(error))) return true;
  const state = sqlState(error);
  return state === '57014' || state === '25P03' || state === '25P04';
}

/** Outra operação segurava a linha da rede, ou o retrato não pôde ser mantido: tentar de novo resolve. */
export function isContention(error: unknown): boolean {
  const state = sqlState(error);
  return state === '55P03' || state === '40001' || state === '40P01';
}
