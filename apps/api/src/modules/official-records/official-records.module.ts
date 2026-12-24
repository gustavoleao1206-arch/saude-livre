import { readFileSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import {
  OfficialRecordsSettingsController,
  OfficialRecordsWorkspaceController,
} from './official-records-workspace.controller.js';
import { OfficialRecordsSettingsService } from './official-records-settings.service.js';
import { OfficialRecordsWorkspaceService } from './official-records-workspace.service.js';
import { OfficialRecordsController } from './official-records.controller.js';
import { OfficialRecordsService } from './official-records.service.js';
import { RiaAssembler } from './ria-assembler.js';
import { RndsChannelService } from './rnds-channel.service.js';
import { FhirRndsProvider } from './rnds-fhir-provider.js';
import { DisabledRndsProvider, RNDS_PROVIDER, type RndsProvider, SimulatedRndsProvider } from './rnds-provider.js';
import { RndsQueueService } from './rnds-queue.service.js';

/**
 * O envio oficial das aplicações à RNDS (ADR-0013 e ADR-0066). O transmissor vem do ambiente do servidor: simulado fora de
 * produção, desligado em produção, e o oficial (`fhir`) só depois do credenciamento e da liberação do proprietário.
 */
@Module({
  imports: [MaintenanceModule],
  // A configuração vem antes: `settings` não pode cair numa rota com parâmetro.
  controllers: [OfficialRecordsSettingsController, OfficialRecordsWorkspaceController, OfficialRecordsController],
  providers: [
    RndsQueueService,
    OfficialRecordsService,
    OfficialRecordsWorkspaceService,
    OfficialRecordsSettingsService,
    RndsChannelService,
    RiaAssembler,
    {
      provide: RNDS_PROVIDER,
      inject: [APP_ENV, RndsChannelService, ClockService],
      useFactory: (env: Env, channels: RndsChannelService, clock: ClockService): RndsProvider => {
        if (env.RNDS_PROVIDER === 'simulated') return new SimulatedRndsProvider();
        if (env.RNDS_PROVIDER === 'disabled') return new DisabledRndsProvider();
        return new FhirRndsProvider(channels, clock, {
          tokenUrl: env.RNDS_AUTH_URL,
          servicesUrl: env.RNDS_SERVICES_URL,
          extraCaPem: env.RNDS_CA_FILE ? readFileSync(env.RNDS_CA_FILE, 'utf8') : null,
        });
      },
    },
  ],
  // A tela nova também responde à Central (o efeito da correção) e à central de avisos (o prazo).
  // O resumo da fila também alimenta a Visão geral da Central (ADR-0074).
  exports: [OfficialRecordsService, RndsQueueService, RiaAssembler, OfficialRecordsWorkspaceService],
})
export class OfficialRecordsModule {}
