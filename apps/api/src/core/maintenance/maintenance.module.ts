import { Module } from '@nestjs/common';
import { JobTenantsService } from './job-tenants.service.js';
import { MessageLookupService } from './message-lookup.service.js';
import { OperationalCleanupService } from './operational-cleanup.service.js';

/** Jobs de manutenção da API (limpeza das linhas operacionais vencidas; tenants para os jobs da rede; dono das mensagens do webhook). */
@Module({
  providers: [OperationalCleanupService, JobTenantsService, MessageLookupService],
  exports: [OperationalCleanupService, JobTenantsService, MessageLookupService],
})
export class MaintenanceModule {}
