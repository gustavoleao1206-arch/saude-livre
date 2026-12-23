import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AccessDenialAuditInterceptor } from './core/access/access-denial.interceptor.js';
import { PermissionGuard } from './core/access/permission.guard.js';
import { UnitScopeGuard } from './core/access/unit-scope.guard.js';
import { AuthCoreModule } from './core/auth/auth-core.module.js';
import { CsrfGuard } from './core/auth/csrf.guard.js';
import { SessionGuard } from './core/auth/session.guard.js';
import { ClockModule } from './core/clock/clock.module.js';
import { CryptoModule } from './core/crypto/crypto.module.js';
import { APP_ENV, AppConfigModule } from './core/config/config.module.js';
import type { Env } from './core/config/env.js';
import { ProblemFilter } from './core/errors/problem.filter.js';
import { IdempotencyModule } from './core/idempotency/idempotency.module.js';
import { MailModule } from './core/mail/mail.module.js';
import { MaintenanceModule } from './core/maintenance/maintenance.module.js';
import { buildLoggerParams } from './core/logging/logger.js';
import { PaginationModule } from './core/pagination/pagination.module.js';
import { PrismaModule } from './core/prisma/prisma.module.js';
import { ResponseSerializerInterceptor } from './core/serialization/response-serializer.interceptor.js';
import { TenancyModule } from './core/tenancy/tenancy.module.js';
import { TenantContextInterceptor } from './core/tenancy/tenant-context.interceptor.js';
import { UsageModule } from './core/usage/usage.module.js';
import { DocumentsModule } from './core/documents/documents.module.js';
import { AppThrottlerGuard } from './core/throttling/app-throttler.guard.js';
import { throttlerOptions } from './core/throttling/auth-rate-limit.js';
import { AccessAdminModule } from './modules/access/access-admin.module.js';
import { AuditEventsModule } from './modules/audit/audit-events.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { LookupsModule } from './modules/lookups/lookups.module.js';
import { MeModule } from './modules/me/me.module.js';
import { OrganizationModule } from './modules/organization/organization.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { AccountingModule } from './modules/accounting/accounting.module.js';
import { FinanceModule } from './modules/finance/finance.module.js';
import { SalesModule } from './modules/sales/sales.module.js';
import { CashModule } from './modules/cash/cash.module.js';
import { CompaniesModule } from './modules/companies/companies.module.js';
import { PatientsModule } from './modules/patients/patients.module.js';
import { PurchasesModule } from './modules/purchases/purchases.module.js';
import { StockModule } from './modules/stock/stock.module.js';
import { ApplicationsModule } from './modules/applications/applications.module.js';
import { FiscalModule } from './modules/fiscal/fiscal.module.js';
import { OfficialRecordsModule } from './modules/official-records/official-records.module.js';
import { CrmModule } from './modules/crm/crm.module.js';
import { PackagesModule } from './modules/packages/packages.module.js';
import { PackageTermsModule } from './modules/package-terms/package-terms.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { CalendarFeedsModule } from './modules/calendar-feeds/calendar-feeds.module.js';
import { AppointmentsModule } from './modules/appointments/appointments.module.js';
import { MessagingModule } from './modules/messaging/messaging.module.js';
import { SuppliersModule } from './modules/suppliers/suppliers.module.js';
import { AddressesModule } from './modules/addresses/addresses.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { TenantExportsModule } from './modules/tenant-exports/tenant-exports.module.js';
import { DataImportsModule } from './modules/data-imports/data-imports.module.js';
import { BrandModule } from './modules/brand/brand.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { PurchaseSuggestionsModule } from './modules/purchase-suggestions/purchase-suggestions.module.js';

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
    CryptoModule,
    AuthCoreModule,
    IdempotencyModule,
    UsageModule,
    DocumentsModule,
    MaintenanceModule,
    // ADR-0035: o envio de e-mail (redefinição de senha).
    MailModule,
    PaginationModule,
    HealthModule,
    AuthModule,
    MeModule,
    // Administração (C-03)
    OrganizationModule,
    IdentityModule,
    AccessAdminModule,
    LookupsModule,
    AuditEventsModule,
    SettingsModule,
    TenantExportsModule,
    DataImportsModule,
    BrandModule,
    NotificationsModule,
    PurchaseSuggestionsModule,
    PatientsModule,
    // ADR-0039: a consulta do CEP (cadastro do paciente e da unidade).
    AddressesModule,
    CatalogModule,
    SuppliersModule,
    PurchasesModule,
    StockModule,
    ApplicationsModule,
    FiscalModule,
    OfficialRecordsModule,
    CrmModule,
    PackagesModule,
    PackageTermsModule,
    ReportsModule,
    MessagingModule,
    AppointmentsModule,
    CalendarFeedsModule,
    FinanceModule,
    AccountingModule,
    DashboardModule,
    SalesModule,
    CashModule,
    CompaniesModule,
  ],
  providers: [
    // Guards globais — a ORDEM de registro é a ordem de execução:
    // limite de taxa → sessão → CSRF → permissão → unidade (M01 3.3).
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_GUARD, useClass: UnitScopeGuard },
    // Interceptors: cada um envolve os seguintes (contexto de tenant → auditoria das recusas das
    // regras de autorização lançadas pelos serviços → serialização da resposta).
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AccessDenialAuditInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseSerializerInterceptor },
    { provide: APP_FILTER, useClass: ProblemFilter },
  ],
})
export class AppModule {}
