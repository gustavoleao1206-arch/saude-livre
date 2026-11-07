import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { PermissionGuard } from './core/access/permission.guard.js';
import { UnitScopeGuard } from './core/access/unit-scope.guard.js';
import { AuthCoreModule } from './core/auth/auth-core.module.js';
import { CsrfGuard } from './core/auth/csrf.guard.js';
import { SessionGuard } from './core/auth/session.guard.js';
import { ClockModule } from './core/clock/clock.module.js';
import { APP_ENV, AppConfigModule } from './core/config/config.module.js';
import type { Env } from './core/config/env.js';
import { ProblemFilter } from './core/errors/problem.filter.js';
import { buildLoggerParams } from './core/logging/logger.js';
import { PrismaModule } from './core/prisma/prisma.module.js';
import { ResponseSerializerInterceptor } from './core/serialization/response-serializer.interceptor.js';
import { TenancyModule } from './core/tenancy/tenancy.module.js';
import { TenantContextInterceptor } from './core/tenancy/tenant-context.interceptor.js';
import { AppThrottlerGuard } from './core/throttling/app-throttler.guard.js';
import { throttlerOptions } from './core/throttling/auth-rate-limit.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { MeModule } from './modules/me/me.module.js';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [APP_ENV],
      useFactory: (env: Env) => buildLoggerParams(env),
    }),
    // Limite global + limites próprios das rotas de autenticação (@AuthRateLimit).
    ThrottlerModule.forRootAsync({ inject: [APP_ENV], useFactory: (env: Env) => throttlerOptions(env) }),
    ClockModule,
    PrismaModule,
    TenancyModule,
    AuthCoreModule,
    HealthModule,
    AuthModule,
    MeModule,
  ],
  providers: [
    // Guards globais — a ORDEM de registro é a ordem de execução:
    // limite de taxa → sessão → CSRF → permissão → unidade (M01 3.3).
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_GUARD, useClass: UnitScopeGuard },
    // Interceptors: o primeiro envolve o segundo (contexto de tenant → serialização da resposta).
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseSerializerInterceptor },
    { provide: APP_FILTER, useClass: ProblemFilter },
  ],
})
export class AppModule {}
