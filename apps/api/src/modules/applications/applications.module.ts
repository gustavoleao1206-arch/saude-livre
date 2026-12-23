import { Module } from '@nestjs/common';
import { OfficialRecordsModule } from '../official-records/official-records.module.js';
import { PatientsModule } from '../patients/patients.module.js';
import { ApplicationsController } from './applications.controller.js';
import { ApplicationsService } from './applications.service.js';
import { DoseContextService } from './center/dose-context.service.js';
import { VaccinationPeopleService } from './center/people.service.js';
import { VaccinationOverviewService } from './center/overview.service.js';
import { VaccinationQueueService } from './center/queue.service.js';
import { ReactionsService } from './center/reactions.service.js';
import { VaccinationRecordsService } from './center/records.service.js';
import { RectificationService } from './center/rectification.service.js';
import { ReturnsService } from './center/returns.service.js';
import { VaccinationRoomController } from './center/room.controller.js';
import { VaccinationRoomService } from './center/room.service.js';
import { VaccinationCenterController } from './center/vaccination-center.controller.js';
import { ExternalDosesController } from './external-doses.controller.js';
import { ExternalDosesService } from './external-doses.service.js';

/** M08 — Registro de aplicações (Etapa 5; ADR-0013), o cartão de vacinas (ADR-0014) e a Central de Vacinação (ADR-0068 e ADR-0074). */
@Module({
  imports: [PatientsModule, OfficialRecordsModule],
  controllers: [
    ApplicationsController,
    ExternalDosesController,
    VaccinationCenterController,
    VaccinationRoomController,
  ],
  providers: [
    ApplicationsService,
    ExternalDosesService,
    VaccinationQueueService,
    DoseContextService,
    VaccinationRecordsService,
    ReturnsService,
    ReactionsService,
    VaccinationPeopleService,
    RectificationService,
    VaccinationRoomService,
    VaccinationOverviewService,
  ],
})
export class ApplicationsModule {}
