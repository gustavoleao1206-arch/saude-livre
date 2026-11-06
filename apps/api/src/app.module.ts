import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { APP_ENV, AppConfigModule } from './core/config/config.module.js';
import type { Env } from './core/config/env.js';
import { buildLoggerParams } from './core/logging/logger.js';
import { PrismaModule } from './core/prisma/prisma.module.js';
import { TenancyModule } from './core/tenancy/tenancy.module.js';
import { HealthModule } from './modules/health/health.module.js';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [APP_ENV],
      useFactory: (env: Env) => buildLoggerParams(env),
    }),
    // Limite global conservador; rotas sensíveis (login etc.) terão limites próprios no Módulo 01.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
    PrismaModule,
    TenancyModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
