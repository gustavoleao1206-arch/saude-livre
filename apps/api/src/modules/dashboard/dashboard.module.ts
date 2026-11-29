import { Module } from '@nestjs/common';
import { DashboardManagementController } from './dashboard-management.controller.js';
import { DashboardManagementService } from './dashboard-management.service.js';

/** Painel gerencial (C-24, 0.29.0): a agregação do comércio, do financeiro e do estoque, sem pessoa. */
@Module({
  controllers: [DashboardManagementController],
  providers: [DashboardManagementService],
})
export class DashboardModule {}
