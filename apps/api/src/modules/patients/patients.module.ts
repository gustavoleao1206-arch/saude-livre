import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import {
  AssertivaCpfLookupProvider,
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
import { SexBackfillController } from './sex-backfill.controller.js';
import { SexBackfillService } from './sex-backfill.service.js';

/** (ADR-0046) O fornecedor da consulta de CPF pela configuração (o esquema do ambiente já exige as chaves). */
export function cpfLookupProviderFor(env: Env): CpfLookupProvider {
  if (env.CPF_LOOKUP_PROVIDER === 'simulated') return new SimulatedCpfLookupProvider();
  if (env.CPF_LOOKUP_PROVIDER !== 'assertiva') return new DisabledCpfLookupProvider();
  const { ASSERTIVA_CLIENT_ID: clientId, ASSERTIVA_CLIENT_SECRET: clientSecret } = env;
  if (!clientId || !clientSecret) throw new Error('A consulta de CPF pela Assertiva exige as duas chaves');
  return new AssertivaCpfLookupProvider({ clientId, clientSecret });
}

/** M02 — cadastro único de pessoas, responsáveis, consentimentos e termos. */
@Module({
  // ADR-0040/ADR-0052: `patients/mother-links/*` e `patients/sex-backfill/*` não colidem com `patients/:id/*`
  // (segundo segmento literal).
  controllers: [PatientsController, ConsentTermsController, MotherLinksController, SexBackfillController],
  providers: [
    PatientStore,
    PatientsService,
    ConsentsService,
    MotherLinksService,
    SexBackfillService,
    {
      // ADR-0046: a Assertiva (só em produção, com as duas chaves), a simulada fora de produção ou desligada.
      provide: CPF_LOOKUP_PROVIDER,
      inject: [APP_ENV],
      useFactory: cpfLookupProviderFor,
    },
  ],
  // (ADR-0033) O serviço também vai para a importação de planilhas pela tela.
  exports: [ConsentsService, PatientStore, PatientsService],
})
export class PatientsModule {}
