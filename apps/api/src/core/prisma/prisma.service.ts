import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/**
 * Cliente Prisma da aplicação (papel sl_app, sujeito a RLS).
 * A conexão é aberta sob demanda: a API sobe mesmo com o banco indisponível
 * e o /health informa o estado.
 *
 * Tabelas de tenant NÃO são acessadas diretamente por este cliente: use o TenantDb
 * (src/core/tenancy), que abre a transação com `app.tenant_id` (ADR-0004), ou o
 * AuthLookupService para as duas consultas de login (ADR-0008).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(APP_ENV) env: Env) {
    super({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL, max: 10 }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
