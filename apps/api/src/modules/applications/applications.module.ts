import { Module } from '@nestjs/common';
import { ApplicationsController } from './applications.controller.js';
import { ApplicationsService } from './applications.service.js';
import { ExternalDosesController } from './external-doses.controller.js';
import { ExternalDosesService } from './external-doses.service.js';

/** M08 — Registro de aplicações (Etapa 5; ADR-0013) e o cartão de vacinas (ADR-0014). */
@Module({
  controllers: [ApplicationsController, ExternalDosesController],
  providers: [ApplicationsService, ExternalDosesService],
})
export class ApplicationsModule {}
