import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import {
  CPF_LOOKUP_PROVIDER,
  type CpfLookupProvider,
  DisabledCpfLookupProvider,
  SimulatedCpfLookupProvider,
} from './cpf-lookup/cpf-lookup.provider.js';
import { ConsentTermsController } from './consent-terms.controller.js';
import { ConsentsService } from './consents.service.js';
import { MotherLinksController } from './mother-links.controller.js';
import { MotherLinksService } from './mother-links.service.js';
import { PatientStore } from './patient-store.js';
import { PatientsController } from './patients.controller.js';
import { PatientsService } from './patients.service.js';

/** M02 — cadastro único de pessoas, responsáveis, consentimentos e termos. */
@Module({
  // ADR-0040: `patients/mother-links/*` não colide com `patients/:id/*` (segundo segmento literal).
  controllers: [PatientsController, ConsentTermsController, MotherLinksController],
  providers: [
    PatientStore,
    PatientsService,
    ConsentsService,
    MotherLinksService,
    {
      // ADR-0012: `serpro` entra com o contrato; até lá, simulada fora de produção ou desligada.
      provide: CPF_LOOKUP_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: Env): CpfLookupProvider =>
        env.CPF_LOOKUP_PROVIDER === 'simulated' ? new SimulatedCpfLookupProvider() : new DisabledCpfLookupProvider(),
    },
  ],
  // (ADR-0033) O serviço também vai para a importação de planilhas pela tela.
  exports: [ConsentsService, PatientStore, PatientsService],
})
export class PatientsModule {}
