import { Module } from '@nestjs/common';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { ColdChainService } from './cold-chain.service.js';
import { InventoriesService } from './inventories.service.js';
import { ReceiptsService } from './receipts.service.js';
import { StockController } from './stock.controller.js';
import { ColdEquipmentsController, StockInventoriesController } from './stock-more.controller.js';
import { StockAlertsService } from './stock-alerts.service.js';
import { StockOpsService } from './stock-ops.service.js';
import { StockReadsService } from './stock-reads.service.js';
import { StockReconciliationService } from './stock-reconciliation.service.js';
import { StockTransfersController } from './stock-transfers.controller.js';
import { StockTransfersService } from './stock-transfers.service.js';

/**
 * M04 — estoque de vacinas (ADR-0010: a `stock_post` é o único escritor do saldo e do razão), com a
 * conferência diária do razão (C-11).
 */
@Module({
  imports: [MaintenanceModule],
  controllers: [StockController, StockInventoriesController, ColdEquipmentsController, StockTransfersController],
  providers: [
    StockReadsService,
    ReceiptsService,
    StockOpsService,
    InventoriesService,
    ColdChainService,
    StockAlertsService,
    StockReconciliationService,
    StockTransfersService,
  ],
  // M14a (ADR-0025): a central de avisos lê os alertas do estoque.
  exports: [StockAlertsService],
})
export class StockModule {}
