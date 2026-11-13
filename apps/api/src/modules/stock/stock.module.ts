import { Module } from '@nestjs/common';
import { ColdChainService } from './cold-chain.service.js';
import { InventoriesService } from './inventories.service.js';
import { ReceiptsService } from './receipts.service.js';
import { StockController } from './stock.controller.js';
import { ColdEquipmentsController, StockInventoriesController } from './stock-more.controller.js';
import { StockAlertsService } from './stock-alerts.service.js';
import { StockOpsService } from './stock-ops.service.js';
import { StockReadsService } from './stock-reads.service.js';

/** M04 — estoque de vacinas (ADR-0010: a `stock_post` é o único escritor do saldo e do razão). */
@Module({
  controllers: [StockController, StockInventoriesController, ColdEquipmentsController],
  providers: [
    StockReadsService,
    ReceiptsService,
    StockOpsService,
    InventoriesService,
    ColdChainService,
    StockAlertsService,
  ],
})
export class StockModule {}
