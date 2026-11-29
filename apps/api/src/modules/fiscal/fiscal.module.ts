import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import {
  DisabledFiscalProvider,
  FISCAL_PROVIDER,
  type FiscalProvider,
  SimulatedFiscalProvider,
} from './fiscal-provider.js';
import { FiscalCertificatesService } from './fiscal-certificates.service.js';
import { FiscalQueueService } from './fiscal-queue.service.js';
import { FiscalController } from './fiscal.controller.js';
import { FiscalService } from './fiscal.service.js';

/** M13 — Fiscal (ADR-0015 e ADR-0020): NFS-e na venda paga e o certificado A1 de cada CNPJ. */
@Module({
  imports: [MaintenanceModule],
  controllers: [FiscalController],
  providers: [
    FiscalService,
    FiscalCertificatesService,
    FiscalQueueService,
    {
      // ADR-0015: o emissor nacional entra com o certificado (F3); até lá, simulado fora de produção ou desligado.
      provide: FISCAL_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: Env): FiscalProvider =>
        env.FISCAL_PROVIDER === 'simulated' ? new SimulatedFiscalProvider() : new DisabledFiscalProvider(),
    },
  ],
  exports: [FiscalQueueService],
})
export class FiscalModule {}
