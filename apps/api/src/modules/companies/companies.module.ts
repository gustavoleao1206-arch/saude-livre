import { Module } from '@nestjs/common';
import { ClientCompaniesController } from './client-companies.controller.js';
import { ClientCompaniesService } from './client-companies.service.js';
import { CompanyContractsController } from './company-contracts.controller.js';
import { CompanyContractsService } from './company-contracts.service.js';

/** M05, Etapa 4b — empresas clientes e contratos (módulo `companies`). */
@Module({
  controllers: [ClientCompaniesController, CompanyContractsController],
  providers: [ClientCompaniesService, CompanyContractsService],
  exports: [ClientCompaniesService, CompanyContractsService],
})
export class CompaniesModule {}
