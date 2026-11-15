import { Module } from '@nestjs/common';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import {
  CardAcquirersController,
  FinanceAccountsController,
  FinanceCategoriesController,
  FinanceOpeningsController,
  FinanceUnitSettingsController,
} from './finance-config.controller.js';
import { FinanceConfigService } from './finance-config.service.js';
import { FinanceReconciliationService } from './finance-reconciliation.service.js';
import { FinanceTitlesController } from './finance-titles.controller.js';
import { FinanceTitlesService } from './finance-titles.service.js';

/**
 * M06 — base do financeiro (Etapa 4a): contas, saldo inicial, configurações, adquirentes e categorias,
 * e a conferência diária do razão (`FinanceReconciliationService`).
 */
@Module({
  imports: [MaintenanceModule],
  controllers: [
    FinanceAccountsController,
    FinanceOpeningsController,
    FinanceUnitSettingsController,
    CardAcquirersController,
    FinanceCategoriesController,
    FinanceTitlesController,
  ],
  providers: [FinanceConfigService, FinanceReconciliationService, FinanceTitlesService],
  exports: [FinanceConfigService],
})
export class FinanceModule {}
