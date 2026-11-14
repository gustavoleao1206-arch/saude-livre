import { Module } from '@nestjs/common';
import {
  CardAcquirersController,
  FinanceAccountsController,
  FinanceCategoriesController,
  FinanceOpeningsController,
  FinanceUnitSettingsController,
} from './finance-config.controller.js';
import { FinanceConfigService } from './finance-config.service.js';

/** M06 — base do financeiro (Etapa 4a): contas, saldo inicial, configurações, adquirentes e categorias. */
@Module({
  controllers: [
    FinanceAccountsController,
    FinanceOpeningsController,
    FinanceUnitSettingsController,
    CardAcquirersController,
    FinanceCategoriesController,
  ],
  providers: [FinanceConfigService],
  exports: [FinanceConfigService],
})
export class FinanceModule {}
