import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { DisabledRndsProvider, RNDS_PROVIDER, type RndsProvider, SimulatedRndsProvider } from './rnds-provider.js';
import { OfficialRecordsController } from './official-records.controller.js';
import { OfficialRecordsService } from './official-records.service.js';
import { RiaAssembler } from './ria-assembler.js';
import { RndsQueueService } from './rnds-queue.service.js';

/**
 * M09 C-27b (decisão Q4, ADR-0013): o envio oficial das aplicações à RNDS, com o transmissor simulado fora de produção.
 * O transmissor real entra com o credenciamento do estabelecimento (CNES) e o certificado digital.
 */
@Module({
  imports: [MaintenanceModule],
  controllers: [OfficialRecordsController],
  providers: [
    RndsQueueService,
    OfficialRecordsService,
    // F2 (envio à RNDS): o montador do RIA-R para o transmissor FHIR, que ainda não entra na configuração.
    RiaAssembler,
    {
      provide: RNDS_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: Env): RndsProvider =>
        env.RNDS_PROVIDER === 'simulated' ? new SimulatedRndsProvider() : new DisabledRndsProvider(),
    },
  ],
  exports: [RndsQueueService, RiaAssembler],
})
export class OfficialRecordsModule {}
