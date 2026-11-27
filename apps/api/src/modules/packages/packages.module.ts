import { Module } from '@nestjs/common';
import { PackageTermsController, VaccinePackagesController } from './packages.controller.js';
import { PackagesService } from './packages.service.js';

/** M09 — Pacotes de vacinação (ADR-0016): catálogo da rede, composição versionada e termo do pacote. */
@Module({
  controllers: [VaccinePackagesController, PackageTermsController],
  providers: [PackagesService],
  exports: [PackagesService],
})
export class PackagesModule {}
