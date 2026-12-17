import { Module } from '@nestjs/common';
import {
  PackageReportsController,
  PackageTermsController,
  PatientPackagesController,
  VaccinePackagesController,
} from './packages.controller.js';
import { PackageJourneyController } from './package-journey.controller.js';
import { PackageReportsService } from './package-reports.service.js';
import { PackageStatementService } from './package-statement.service.js';
import { PackagesService } from './packages.service.js';

/** M09 — Pacotes de vacinação (ADR-0016): catálogo da rede, composição versionada e termo do pacote. */
@Module({
  controllers: [
    PackageJourneyController,
    VaccinePackagesController,
    PackageTermsController,
    PatientPackagesController,
    PackageReportsController,
  ],
  providers: [PackagesService, PackageStatementService, PackageReportsService],
  exports: [PackagesService, PackageReportsService],
})
export class PackagesModule {}
