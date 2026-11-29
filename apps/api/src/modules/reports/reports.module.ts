import { Module } from '@nestjs/common';
import { PackagesModule } from '../packages/packages.module.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

/** M12 — Relatórios (ADR-0021): catálogo, relatórios em tabela, CSV e impressão, só com agregados. */
@Module({
  imports: [PackagesModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
