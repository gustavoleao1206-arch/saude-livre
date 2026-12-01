import { Module } from '@nestjs/common';
import { SecuritySettingsController } from './security-settings.controller.js';
import { SecuritySettingsService } from './security-settings.service.js';
import { TenantLimitsController } from './tenant-limits.controller.js';

/** Configurações do tenant (M01 4.3). */
@Module({
  controllers: [SecuritySettingsController, TenantLimitsController],
  providers: [SecuritySettingsService],
})
export class SettingsModule {}
