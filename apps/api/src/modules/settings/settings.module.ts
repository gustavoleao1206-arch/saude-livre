import { Module } from '@nestjs/common';
import { SecuritySettingsController } from './security-settings.controller.js';
import { SecuritySettingsService } from './security-settings.service.js';

/** Configurações do tenant (M01 4.3). */
@Module({
  controllers: [SecuritySettingsController],
  providers: [SecuritySettingsService],
})
export class SettingsModule {}
