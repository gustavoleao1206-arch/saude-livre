import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { type TenantScope, TenantContext } from './tenant-context.js';
import {
  runInTenantTransaction,
  type TenantTransactionClient,
  type TenantTransactionOptions,
} from './tenant-transaction.js';

/**
 * Acesso a dados de tenant na API (papel sl_app). Toda leitura ou escrita em tabela de
 * tenant passa por aqui — módulos não injetam o PrismaService (regra de lint).
 *
 * ```ts
 * const units = await this.db.run((tx) => tx.unit.findMany({ where: { status: 'active' } }));
 * ```
 */
@Injectable()
export class TenantDb {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: TenantContext,
  ) {}

  /** Executa `fn` numa transação com o tenant do contexto da requisição (rejeita sem contexto). */
  async run<T>(fn: (tx: TenantTransactionClient) => Promise<T>, options?: TenantTransactionOptions): Promise<T> {
    return runInTenantTransaction(this.prisma, this.context.require(), fn, options);
  }

  /**
   * Executa `fn` com um escopo explícito. Só para fluxos em que o tenant acabou de ser obtido
   * no servidor sem sessão completa (ex.: login, depois do AuthLookupService).
   */
  async runAs<T>(
    scope: TenantScope | { tenantId: string; userId?: string | null },
    fn: (tx: TenantTransactionClient) => Promise<T>,
    options?: TenantTransactionOptions,
  ): Promise<T> {
    return runInTenantTransaction(this.prisma, scope, fn, options);
  }
}
