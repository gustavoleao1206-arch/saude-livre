import { Module } from '@nestjs/common';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import {
  CardAcquirersController,
  FinanceAccountsController,
  FinanceCategoriesController,
  FinanceOpeningsController,
  FinanceUnitSettingsController,
} from './finance-config.controller.js';
import { CustomerAdvancesController } from './customer-advances.controller.js';
import { CustomerAdvancesService } from './customer-advances.service.js';
import { FinanceConfigService } from './finance-config.service.js';
import { BankReconciliationController, FinanceChecksController } from './bank-reconciliation.controller.js';
import { BankReconciliationService } from './bank-reconciliation.service.js';
import { BankStatementsService } from './bank-statements.service.js';
import { FinanceChecksService } from './finance-checks.service.js';
import { FinanceDocumentReadingController } from './finance-document-reading.controller.js';
import { FinanceDocumentReadingService } from './finance-document-reading.service.js';
import { BoletoDraftsController } from './boleto-drafts.controller.js';
import { BoletoDraftsService } from './boleto-drafts.service.js';
import { FinanceObligationsController } from './finance-obligations.controller.js';
import { FinanceObligationsService } from './finance-obligations.service.js';
import { FinanceTitleDocumentsController } from './finance-title-documents.controller.js';
import { FinanceTitleDocumentsService } from './finance-title-documents.service.js';
import { FinanceReconciliationService } from './finance-reconciliation.service.js';
import { FinanceRecurringController } from './finance-recurring.controller.js';
import { FinanceRecurringService } from './finance-recurring.service.js';
import { FinanceReportsController } from './finance-reports.controller.js';
import { FinanceReportsService } from './finance-reports.service.js';
import {
  FinanceStatementsController,
  FinanceTransfersController,
  SettlementBatchesController,
  SettlementsController,
} from './finance-settlements.controller.js';
import { FinanceSettlementsService } from './finance-settlements.service.js';
import { FinanceTitlesController } from './finance-titles.controller.js';
import { FinanceTitlesService } from './finance-titles.service.js';
import { IntercompanyController } from './intercompany.controller.js';
import { IntercompanyService } from './intercompany.service.js';

/**
 * M06 — base do financeiro (Etapa 4a): contas, saldo inicial, configurações, adquirentes e categorias,
 * e a conferência diária do razão (`FinanceReconciliationService`).
 */
@Module({
  imports: [MaintenanceModule],
  controllers: [
    FinanceAccountsController,
    FinanceOpeningsController,
    FinanceUnitSettingsController,
    CardAcquirersController,
    FinanceCategoriesController,
    // (ADR-0037) Antes dos títulos: `POST /finance/titles/read-document` não cai em nenhuma rota com `:id`.
    FinanceDocumentReadingController,
    // (ADR-0064) A busca, o vínculo e o arquivo do documento, também antes de `:id`.
    FinanceTitleDocumentsController,
    FinanceTitlesController,
    SettlementBatchesController,
    SettlementsController,
    FinanceTransfersController,
    FinanceStatementsController,
    FinanceReportsController,
    // ADR-0055: o que o cliente pagou antes da dose.
    CustomerAdvancesController,
    FinanceRecurringController,
    // M10c (ADR-0030): o acerto entre CNPJs da rede.
    IntercompanyController,
    // ADR-0059: o extrato do banco, os cartões e os documentos que faltam.
    BankReconciliationController,
    FinanceChecksController,
    // (ADR-0071) Os boletos vinculados à nota: a conferência e a compra com as parcelas.
    BoletoDraftsController,
    FinanceObligationsController,
  ],
  providers: [
    FinanceConfigService,
    FinanceReconciliationService,
    FinanceTitlesService,
    FinanceDocumentReadingService,
    FinanceTitleDocumentsService,
    FinanceObligationsService,
    BoletoDraftsService,
    FinanceSettlementsService,
    FinanceReportsService,
    CustomerAdvancesService,
    FinanceRecurringService,
    IntercompanyService,
    BankStatementsService,
    BankReconciliationService,
    FinanceChecksService,
  ],
  // M14a (ADR-0025): a central de avisos lê os alertas do financeiro.
  exports: [FinanceConfigService, FinanceReportsService],
})
export class FinanceModule {}
