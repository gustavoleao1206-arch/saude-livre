import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { CepLookupController } from './cep-lookup.controller.js';
import {
  BrasilApiCepLookupProvider,
  CEP_LOOKUP_PROVIDER,
  type CepLookupProvider,
  DisabledCepLookupProvider,
  SimulatedCepLookupProvider,
} from './cep-lookup.provider.js';
import { CepLookupService } from './cep-lookup.service.js';

/** ADR-0039 — a consulta do CEP no cadastro de endereço (paciente e unidade). */
@Module({
  controllers: [CepLookupController],
  providers: [
    CepLookupService,
    {
      provide: CEP_LOOKUP_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: Env): CepLookupProvider =>
        env.CEP_LOOKUP_PROVIDER === 'brasilapi'
          ? new BrasilApiCepLookupProvider()
          : env.CEP_LOOKUP_PROVIDER === 'simulated'
            ? new SimulatedCepLookupProvider()
            : new DisabledCepLookupProvider(),
    },
  ],
})
export class AddressesModule {}
