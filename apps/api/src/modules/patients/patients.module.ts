import { Module } from '@nestjs/common';
import { ConsentTermsController } from './consent-terms.controller.js';
import { ConsentsService } from './consents.service.js';
import { PatientStore } from './patient-store.js';
import { PatientsController } from './patients.controller.js';
import { PatientsService } from './patients.service.js';

/** M02 — cadastro único de pessoas, responsáveis, consentimentos e termos. */
@Module({
  controllers: [PatientsController, ConsentTermsController],
  providers: [PatientStore, PatientsService, ConsentsService],
  exports: [ConsentsService, PatientStore],
})
export class PatientsModule {}
