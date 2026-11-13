import { Module } from '@nestjs/common';
import { OperationalCleanupService } from './operational-cleanup.service.js';

/** Jobs de manutenção da API (limpeza das linhas operacionais vencidas). */
@Module({ providers: [OperationalCleanupService], exports: [OperationalCleanupService] })
export class MaintenanceModule {}
