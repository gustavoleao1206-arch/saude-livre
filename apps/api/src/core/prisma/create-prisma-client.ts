import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';

/**
 * Cliente Prisma avulso para comandos locais (semente, bootstrap) e testes.
 * A API em execução usa o PrismaService (papel sl_app); comandos administrativos usam a URL
 * de migração (papel sl_owner), que também está sujeito ao RLS (FORCE ROW LEVEL SECURITY).
 */
export function createPrismaClient(connectionString: string, options: { max?: number } = {}): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, max: options.max ?? 5 }) });
}

/** Nome do banco de uma URL postgres, sem credenciais (para mensagens no terminal). */
export function databaseNameOf(connectionString: string): string {
  try {
    return decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, '')) || '(padrão)';
  } catch {
    return '(URL inválida)';
  }
}
