import { Module } from '@nestjs/common';
import { JobTenantsService } from './job-tenants.service.js';
import { OperationalCleanupService } from './operational-cleanup.service.js';

/** Jobs de manutenção da API (limpeza das linhas operacionais vencidas; tenants para os jobs da rede). */
@Module({
  providers: [OperationalCleanupService, JobTenantsService],
  exports: [OperationalCleanupService, JobTenantsService],
})
export class MaintenanceModule {}
