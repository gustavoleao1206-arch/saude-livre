import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import {
  BrasilApiCnpjLookupProvider,
  CNPJ_LOOKUP_PROVIDER,
  type CnpjLookupProvider,
  DisabledCnpjLookupProvider,
  SimulatedCnpjLookupProvider,
} from './cnpj-lookup.provider.js';
import { LegalEntitiesController } from './legal-entities.controller.js';
import { LegalEntitiesService } from './legal-entities.service.js';
import { UnitsController } from './units.controller.js';
import { UnitsService } from './units.service.js';

/** Estrutura organizacional: CNPJs e unidades (M01 4.3), com a consulta do cartão CNPJ na Receita (ADR-0022). */
@Module({
  controllers: [LegalEntitiesController, UnitsController],
  providers: [
    LegalEntitiesService,
    UnitsService,
    {
      provide: CNPJ_LOOKUP_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: Env): CnpjLookupProvider =>
        env.CNPJ_LOOKUP_PROVIDER === 'brasilapi'
          ? new BrasilApiCnpjLookupProvider()
          : env.CNPJ_LOOKUP_PROVIDER === 'simulated'
            ? new SimulatedCnpjLookupProvider()
            : new DisabledCnpjLookupProvider(),
    },
  ],
  // ADR-0037: a busca do fornecedor pelo CNPJ usa a mesma consulta.
  exports: [CNPJ_LOOKUP_PROVIDER],
})
export class OrganizationModule {}
