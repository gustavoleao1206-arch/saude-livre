import { Module } from '@nestjs/common';
import { PurchaseApprovalLimitsController, PurchaseOrdersController } from './purchases.controller.js';
import { PurchasesService } from './purchases.service.js';

/** M03 — pedidos de compra, transições, alçadas e aprovação. */
@Module({
  controllers: [PurchaseOrdersController, PurchaseApprovalLimitsController],
  providers: [PurchasesService],
  exports: [PurchasesService],
})
export class PurchasesModule {}
