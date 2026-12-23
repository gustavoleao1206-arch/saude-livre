import { SalesDeskController } from './sales-desk.controller.js';
import { Module } from '@nestjs/common';
import {
  SaleDiscountLimitsController,
  SalePricesController,
  SaleServicesController,
} from './sales-config.controller.js';
import { SalesConfigService } from './sales-config.service.js';
import {
  DoseEntitlementsController,
  SaleRefundsController,
  SaleRequestsController,
  SalesController,
} from './sales.controller.js';
import { SaleAdjustmentsService } from './sale-adjustments.service.js';
import { SalePartiesService } from './sale-parties.service.js';
import { SalePaymentsService } from './sale-payments.service.js';
import { SaleRequestsDispatcher } from './sale-requests.dispatcher.js';
import { SalesReportsService } from './sales-reports.service.js';
import { SalesService } from './sales.service.js';

/** M05 — vendas (Etapa 4a): configuração (C-12), venda, pedidos e direitos de dose, pagamentos e recibos (C-13). */
@Module({
  controllers: [
    SalesDeskController,
    SaleServicesController,
    SalePricesController,
    SaleDiscountLimitsController,
    SalesController,
    SaleRequestsController,
    DoseEntitlementsController,
    SaleRefundsController,
  ],
  providers: [
    SalesConfigService,
    SalesService,
    SalePartiesService,
    SalePaymentsService,
    SaleAdjustmentsService,
    SalesReportsService,
    SaleRequestsDispatcher,
  ],
  // M14a (ADR-0025): a central de avisos lê os alertas de vendas e caixa.
  exports: [SalesConfigService, SalesService, SalePartiesService, SalesReportsService],
})
export class SalesModule {}
