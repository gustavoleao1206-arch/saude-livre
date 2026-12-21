import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { FiscalAccountingExportController } from './accounting-export/accounting-export.controller.js';
import { FiscalAccountingExportService } from './accounting-export/accounting-export.service.js';
import { FiscalAdvanceTaxesController } from './advance-taxes/fiscal-advance-taxes.controller.js';
import { FiscalAdvanceTaxesService } from './advance-taxes/fiscal-advance-taxes.service.js';
import { FiscalAssessmentsController } from './assessments/fiscal-assessments.controller.js';
import { FiscalAssessmentsService } from './assessments/fiscal-assessments.service.js';
import {
  DisabledFiscalProvider,
  FISCAL_PROVIDER,
  type FiscalProvider,
  SimulatedFiscalProvider,
} from './fiscal-provider.js';
import { FiscalCertificatesService } from './fiscal-certificates.service.js';
import { FiscalConfigController } from './fiscal-config.controller.js';
import { FiscalConfigService } from './fiscal-config.service.js';
import { FiscalCreditsController } from './credits/fiscal-credits.controller.js';
import { FiscalCreditsService } from './credits/fiscal-credits.service.js';
import { FiscalDistributionController } from './fiscal-distribution.controller.js';
import { FiscalDistributionService } from './fiscal-distribution.service.js';
import { FiscalDistributionSyncService } from './fiscal-distribution-sync.service.js';
import { FiscalQueueService } from './fiscal-queue.service.js';
import { FiscalController } from './fiscal.controller.js';
import { FiscalService } from './fiscal.service.js';
import { FiscalIbptController } from './ibpt/fiscal-ibpt.controller.js';
import { FiscalIbptService } from './ibpt/fiscal-ibpt.service.js';
import { DisabledIbptProvider, HttpIbptProvider, IBPT_PROVIDER, type IbptProvider } from './ibpt/ibpt-provider.js';
import { IbptSyncJobService } from './ibpt/ibpt-sync-job.service.js';
import { NationalFiscalProvider } from './national/national-fiscal-provider.js';
import { FiscalNationalTestController } from './national/national-test.controller.js';
import { FiscalNationalTestService } from './national/national-test.service.js';
import { NfeDocumentsController } from './nfe/nfe-documents.controller.js';
import { NfeDocumentsService } from './nfe/nfe-documents.service.js';
import { FiscalWithholdingsController } from './withholdings/fiscal-withholdings.controller.js';
import { FiscalWithholdingsService } from './withholdings/fiscal-withholdings.service.js';

/**
 * M13 — Fiscal (ADR-0015, ADR-0020, ADR-0032, ADR-0050 e ADR-0054): NFS-e na venda paga, o certificado A1 de cada CNPJ,
 * a exportação contábil mensal, a busca das notas emitidas e recebidas no Ambiente Nacional e as NF-e de entrada em XML.
 */
@Module({
  imports: [MaintenanceModule],
  controllers: [
    FiscalController,
    FiscalConfigController,
    FiscalIbptController,
    FiscalNationalTestController,
    FiscalAccountingExportController,
    FiscalDistributionController,
    NfeDocumentsController,
    FiscalCreditsController,
    FiscalAdvanceTaxesController,
    FiscalAssessmentsController,
    FiscalWithholdingsController,
  ],
  providers: [
    FiscalService,
    // ADR-0049: descrição automática, numeração da DPS, IBS/CBS por vigência, prévia, retrato e diagnóstico.
    FiscalConfigService,
    // ADR-0049 etapa 2: tributos aproximados pela tabela do IBPT, com a atualização periódica.
    FiscalIbptService,
    IbptSyncJobService,
    {
      provide: IBPT_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: Env): IbptProvider =>
        env.IBPT_PROVIDER === 'ibpt' ? new HttpIbptProvider() : new DisabledIbptProvider(),
    },
    FiscalAccountingExportService,
    FiscalCertificatesService,
    FiscalQueueService,
    // ADR-0050: as notas emitidas e recebidas de cada CNPJ, buscadas no Ambiente Nacional.
    FiscalDistributionSyncService,
    FiscalDistributionService,
    // ADR-0054: as NF-e de entrada, lidas do XML.
    NfeDocumentsService,
    // ADR-0054 §14: os créditos de CBS e IBS das compras.
    FiscalCreditsService,
    // ADR-0055 §3: CBS e IBS do pagamento antecipado.
    FiscalAdvanceTaxesService,
    // ADR-0057: a apuração mensal de CBS e IBS e as retenções na fonte.
    FiscalAssessmentsService,
    FiscalWithholdingsService,
    // ADR-0020: o emissor nacional atende os CNPJs com ele ligado na configuração fiscal.
    NationalFiscalProvider,
    // ADR-0049 §4.11: a DPS de teste de cada CNPJ na Produção Restrita, sem nota e sem fila.
    FiscalNationalTestService,
    {
      // ADR-0015: o emissor padrão dos demais CNPJs: simulado fora de produção ou desligado.
      provide: FISCAL_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: Env): FiscalProvider =>
        env.FISCAL_PROVIDER === 'simulated' ? new SimulatedFiscalProvider() : new DisabledFiscalProvider(),
    },
  ],
  exports: [FiscalQueueService],
})
export class FiscalModule {}
