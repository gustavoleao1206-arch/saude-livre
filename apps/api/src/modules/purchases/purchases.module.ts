import { Module } from '@nestjs/common';
import { PurchaseQuotesController } from './purchase-quotes.controller.js';
import { PurchaseQuotesService } from './purchase-quotes.service.js';
import { PurchaseApprovalLimitsController, PurchaseOrdersController } from './purchases.controller.js';
import { PurchasesService } from './purchases.service.js';

/** M03 — pedidos de compra, transições, alçadas e aprovação; cotações (ADR-0045, etapa 3). */
@Module({
  controllers: [PurchaseOrdersController, PurchaseApprovalLimitsController, PurchaseQuotesController],
  providers: [PurchasesService, PurchaseQuotesService],
  exports: [PurchasesService],
})
export class PurchasesModule {}
