import { Module } from '@nestjs/common';
import { SalesModule } from '../sales/sales.module.js';
import {
  PackageTermSettingsController,
  PatientPackageContractsController,
  SaleItemTermController,
} from './package-terms.controller.js';
import { PackageTermsService } from './package-terms.service.js';
import { SignatureProvider } from './signature-provider.js';

/** ADR-0065 — a contratação e o termo de cada pacote, da ficha à assinatura ou à impressão. */
@Module({
  imports: [SalesModule],
  controllers: [SaleItemTermController, PatientPackageContractsController, PackageTermSettingsController],
  providers: [PackageTermsService, SignatureProvider],
  exports: [PackageTermsService],
})
export class PackageTermsModule {}
