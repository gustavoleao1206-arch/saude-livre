import { Module } from '@nestjs/common';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { ColdChainService } from './cold-chain.service.js';
import { ConsumableStockController } from './consumable-stock.controller.js';
import { ConsumableStockService } from './consumable-stock.service.js';
import { InventoriesService } from './inventories.service.js';
import { ReceiptDocumentReadingController } from './receipt-document-reading.controller.js';
import { ReceiptDocumentReadingService } from './receipt-document-reading.service.js';
import { ReceiptDraftsController } from './receipt-drafts.controller.js';
import { ReceiptDraftsService } from './receipt-drafts.service.js';
import { ReceiptsService } from './receipts.service.js';
import { StockController } from './stock.controller.js';
import { ColdEquipmentsController, StockInventoriesController } from './stock-more.controller.js';
import { StockAlertsService } from './stock-alerts.service.js';
import { StockAutomationController } from './stock-automation.controller.js';
import { StockAutomationService } from './stock-automation.service.js';
import { StockCenterController } from './stock-center.controller.js';
import { StockCostsController } from './stock-costs.controller.js';
import { StockCostsService } from './stock-costs.service.js';
import { StockIntelligenceController } from './stock-intelligence.controller.js';
import { StockIntelligenceService } from './stock-intelligence.service.js';
import { StockCenterService } from './stock-center.service.js';
import { StockOpsService } from './stock-ops.service.js';
import { StockPendingService } from './stock-pending.service.js';
import { StockReadsService } from './stock-reads.service.js';
import { StockReconciliationService } from './stock-reconciliation.service.js';
import { ColdEquipmentEventsController, StockSanitaryController } from './stock-sanitary.controller.js';
import { StockSanitaryService } from './stock-sanitary.service.js';
import { StockExpiryService } from './stock-expiry.service.js';
import { StockAuditHistoryService } from './stock-audit-history.service.js';
import { StockInsightsController } from './stock-insights.controller.js';
import { StockInsightsService } from './stock-insights.service.js';
import { StockManagementController } from './stock-management.controller.js';
import { StockManagementService } from './stock-management.service.js';
import { StockTraceService } from './stock-trace.service.js';
import { StockTransfersController } from './stock-transfers.controller.js';
import { StockTransfersService } from './stock-transfers.service.js';

/**
 * M04 — estoque de vacinas (ADR-0010: a `stock_post` é o único escritor do saldo e do razão), com a
 * conferência diária do razão (C-11) e a leitura da DANFE pela foto ou pelo PDF (ADR-0037, etapa 2).
 */
@Module({
  imports: [MaintenanceModule],
  // A leitura da DANFE antes do StockController: `receipts/read-document` não pode cair em `receipts/:id`.
  controllers: [
    ReceiptDocumentReadingController,
    // ADR-0045 (etapa 2): `receipts/match` também antes do StockController.
    StockAutomationController,
    // ADR-0061: a conferência da nota em andamento.
    ReceiptDraftsController,
    StockController,
    StockInventoriesController,
    ColdEquipmentsController,
    StockTransfersController,
    // ADR-0045 (etapa 1): central do estoque.
    StockCenterController,
    // ADR-0053: custo médio por CNPJ.
    StockCostsController,
    // ADR-0054 §11: insumos.
    ConsumableStockController,
    // ADR-0045 (etapa 3): inteligência comercial e financeira.
    StockIntelligenceController,
    // ADR-0045 (etapa 4): gestão sanitária.
    StockSanitaryController,
    StockManagementController,
    // ADR-0045 (etapa 5): gráficos e assistente sem IA.
    StockInsightsController,
    ColdEquipmentEventsController,
  ],
  providers: [
    StockReadsService,
    ReceiptsService,
    ReceiptDraftsService,
    ReceiptDocumentReadingService,
    StockOpsService,
    StockPendingService,
    InventoriesService,
    ColdChainService,
    StockAlertsService,
    StockReconciliationService,
    StockTransfersService,
    StockCenterService,
    StockCostsService,
    ConsumableStockService,
    StockAutomationService,
    StockIntelligenceService,
    StockSanitaryService,
    StockTraceService,
    StockExpiryService,
    StockManagementService,
    StockAuditHistoryService,
    StockInsightsService,
  ],
  // M14a (ADR-0025): a central de avisos lê os alertas do estoque.
  exports: [StockAlertsService],
})
export class StockModule {}
