import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { FiscalAccountingExportController } from './accounting-export/accounting-export.controller.js';
import { FiscalAccountingExportService } from './accounting-export/accounting-export.service.js';
import {
  DisabledFiscalProvider,
  FISCAL_PROVIDER,
  type FiscalProvider,
  SimulatedFiscalProvider,
} from './fiscal-provider.js';
import { FiscalCertificatesService } from './fiscal-certificates.service.js';
import { FiscalConfigController } from './fiscal-config.controller.js';
import { FiscalConfigService } from './fiscal-config.service.js';
import { FiscalQueueService } from './fiscal-queue.service.js';
import { FiscalController } from './fiscal.controller.js';
import { FiscalService } from './fiscal.service.js';
import { NationalFiscalProvider } from './national/national-fiscal-provider.js';

/**
 * M13 — Fiscal (ADR-0015, ADR-0020 e ADR-0032): NFS-e na venda paga, o certificado A1 de cada CNPJ e a exportação
 * contábil mensal.
 */
@Module({
  imports: [MaintenanceModule],
  controllers: [FiscalController, FiscalConfigController, FiscalAccountingExportController],
  providers: [
    FiscalService,
    // ADR-0049: descrição automática, numeração da DPS, IBS/CBS por vigência, prévia, retrato e diagnóstico.
    FiscalConfigService,
    FiscalAccountingExportService,
    FiscalCertificatesService,
    FiscalQueueService,
    // ADR-0020: o emissor nacional atende os CNPJs com ele ligado na configuração fiscal.
    NationalFiscalProvider,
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
