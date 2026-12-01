import { Module } from '@nestjs/common';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { CalendarFeedsController } from './calendar-feeds.controller.js';
import { CalendarFeedsService } from './calendar-feeds.service.js';

/** M07 — link de assinatura .ics da agenda (M07-calendario-externo.md). */
@Module({
  imports: [MaintenanceModule],
  controllers: [CalendarFeedsController],
  providers: [CalendarFeedsService],
})
export class CalendarFeedsModule {}
