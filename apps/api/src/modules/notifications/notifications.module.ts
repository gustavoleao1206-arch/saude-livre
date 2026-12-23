import { Module } from '@nestjs/common';
import { CompaniesModule } from '../companies/companies.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { OfficialRecordsModule } from '../official-records/official-records.module.js';
import { PurchaseSuggestionsModule } from '../purchase-suggestions/purchase-suggestions.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { StockModule } from '../stock/stock.module.js';
import { NotificationSettingsController, NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

/** M14a e M14c (ADR-0025): a central de avisos, calculada na hora pelos alertas dos módulos. */
@Module({
  imports: [StockModule, FinanceModule, SalesModule, CompaniesModule, PurchaseSuggestionsModule, OfficialRecordsModule],
  controllers: [NotificationsController, NotificationSettingsController],
  providers: [NotificationsService],
})
export class NotificationsModule {}
