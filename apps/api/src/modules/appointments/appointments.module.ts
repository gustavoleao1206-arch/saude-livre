import { Module } from '@nestjs/common';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { MessagingModule } from '../messaging/messaging.module.js';
import { AppointmentsJobService } from './appointments-job.service.js';
import { AppointmentsController } from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';
import { ScheduleController } from './schedule.controller.js';
import { ScheduleService } from './schedule.service.js';

/**
 * M07a — Agendamentos na unidade (ADR-0018): grade, agenda, reserva de estoque, chegada, falta, lista de pendências
 * e o job da agenda. As mensagens do serviço saem pelo canal do `MessagingModule` (ADR-0019).
 */
@Module({
  imports: [MaintenanceModule, MessagingModule],
  controllers: [ScheduleController, AppointmentsController],
  providers: [AppointmentsService, ScheduleService, AppointmentsJobService],
  exports: [AppointmentsJobService],
})
export class AppointmentsModule {}
