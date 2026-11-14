import { Module } from '@nestjs/common';
import {
  SaleDiscountLimitsController,
  SalePricesController,
  SaleServicesController,
} from './sales-config.controller.js';
import { SalesConfigService } from './sales-config.service.js';
import { DoseEntitlementsController, SaleRequestsController, SalesController } from './sales.controller.js';
import { SaleRequestsDispatcher } from './sale-requests.dispatcher.js';
import { SalesService } from './sales.service.js';

/** M05 — vendas (Etapa 4a): configuração (C-12), venda, pedidos e direitos de dose (C-13). */
@Module({
  controllers: [
    SaleServicesController,
    SalePricesController,
    SaleDiscountLimitsController,
    SalesController,
    SaleRequestsController,
    DoseEntitlementsController,
  ],
  providers: [SalesConfigService, SalesService, SaleRequestsDispatcher],
  exports: [SalesConfigService, SalesService],
})
export class SalesModule {}
