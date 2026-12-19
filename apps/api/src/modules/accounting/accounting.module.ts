import { Module } from '@nestjs/common';
import { AccountingChartController } from './accounting-chart.controller.js';
import { AccountingChartService } from './accounting-chart.service.js';
import { AccountingClosingController } from './accounting-closing.controller.js';
import { AccountingClosingService } from './accounting-closing.service.js';
import { AccountingExportService } from './accounting-export.service.js';
import { AccountingLedgerController } from './accounting-ledger.controller.js';
import { AccountingLedgerService } from './accounting-ledger.service.js';
import { AccountingLossesService } from './accounting-losses.service.js';

/** ADR-0056 — Contábil: lê os fatos dos outros módulos e só grava o plano, os vínculos, as conferências e o fechamento. */
@Module({
  controllers: [AccountingChartController, AccountingLedgerController, AccountingClosingController],
  providers: [
    AccountingChartService,
    AccountingLedgerService,
    AccountingClosingService,
    AccountingLossesService,
    AccountingExportService,
  ],
})
export class AccountingModule {}
