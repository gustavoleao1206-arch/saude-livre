import { Module } from '@nestjs/common';
import {
  SaleDiscountLimitsController,
  SalePricesController,
  SaleServicesController,
} from './sales-config.controller.js';
import { SalesConfigService } from './sales-config.service.js';

/** M05 — vendas (Etapa 4a). Na C-12: serviços vendáveis, tabela de preços e alçadas de desconto. */
@Module({
  controllers: [SaleServicesController, SalePricesController, SaleDiscountLimitsController],
  providers: [SalesConfigService],
  exports: [SalesConfigService],
})
export class SalesModule {}
