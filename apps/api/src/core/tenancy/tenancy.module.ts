import { Global, Module } from '@nestjs/common';
import { AuthLookupService } from './auth-lookup.service.js';
import { TenantContext } from './tenant-context.js';
import { TenantDb } from './tenant-db.service.js';

/**
 * Isolamento por tenant (ADR-0004/ADR-0008):
 * - TenantContext: escopo da requisição (AsyncLocalStorage);
 * - TenantDb: transação com `app.tenant_id` — único acesso às tabelas de tenant;
 * - AuthLookupService: as duas consultas de login que precedem o tenant.
 */
@Global()
@Module({
  providers: [TenantContext, TenantDb, AuthLookupService],
  exports: [TenantContext, TenantDb, AuthLookupService],
})
export class TenancyModule {}
