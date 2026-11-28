import { Module } from '@nestjs/common';
import { PackageTermsController, PatientPackagesController, VaccinePackagesController } from './packages.controller.js';
import { PackageStatementService } from './package-statement.service.js';
import { PackagesService } from './packages.service.js';

/** M09 — Pacotes de vacinação (ADR-0016): catálogo da rede, composição versionada e termo do pacote. */
@Module({
  controllers: [VaccinePackagesController, PackageTermsController, PatientPackagesController],
  providers: [PackagesService, PackageStatementService],
  exports: [PackagesService],
})
export class PackagesModule {}
