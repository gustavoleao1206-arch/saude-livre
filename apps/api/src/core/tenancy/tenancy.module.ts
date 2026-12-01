import { Global, Module } from '@nestjs/common';
import { AuthLookupService } from './auth-lookup.service.js';
import { TenantContext } from './tenant-context.js';
import { TenantDb } from './tenant-db.service.js';
import { PublicBrandLookup } from './public-brand-lookup.service.js';

/**
 * Isolamento por tenant (ADR-0004/ADR-0008):
 * - TenantContext: escopo da requisição (AsyncLocalStorage);
 * - TenantDb: transação com `app.tenant_id` — único acesso às tabelas de tenant;
 * - AuthLookupService: as duas consultas de login que precedem o tenant;
 * - PublicBrandLookup: a marca do endereço na tela de login (M15d, ADR-0029).
 */
@Global()
@Module({
  providers: [TenantContext, TenantDb, AuthLookupService, PublicBrandLookup],
  exports: [TenantContext, TenantDb, AuthLookupService, PublicBrandLookup],
})
export class TenancyModule {}
