import { Module } from '@nestjs/common';
import { ReceiptsService } from './receipts.service.js';
import { StockController } from './stock.controller.js';
import { StockOpsService } from './stock-ops.service.js';
import { StockReadsService } from './stock-reads.service.js';

/** M04 — estoque de vacinas (ADR-0010: a `stock_post` é o único escritor do saldo e do razão). */
@Module({
  controllers: [StockController],
  providers: [StockReadsService, ReceiptsService, StockOpsService],
})
export class StockModule {}
