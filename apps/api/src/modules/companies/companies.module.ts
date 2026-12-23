import { Module } from '@nestjs/common';
import { DocumentParser } from '../../core/documents/document-parser.js';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { ClientCompaniesController } from './client-companies.controller.js';
import { ClientCompaniesService } from './client-companies.service.js';
import { CompanyContractsController } from './company-contracts.controller.js';
import { CompanyContractsService } from './company-contracts.service.js';
import { CompanyRecordsService } from './company-records.service.js';
import { ContractAmendmentsService } from './contract-amendments.service.js';
import { CONTRACT_PARSER, ContractImportQueueService } from './contract-import-queue.service.js';
import { ContractImportsController } from './contract-imports.controller.js';
import { ContractImportsService } from './contract-imports.service.js';

/** M05, Etapa 4b — empresas clientes e contratos (módulo `companies`); a importação do PDF e os aditivos são do ADR-0067. */
@Module({
  imports: [MaintenanceModule],
  controllers: [ClientCompaniesController, CompanyContractsController, ContractImportsController],
  providers: [
    ClientCompaniesService,
    CompanyContractsService,
    CompanyRecordsService,
    ContractAmendmentsService,
    ContractImportsService,
    ContractImportQueueService,
    // Um contrato tem dezenas de páginas: passo mais longo e mais memória que a conta a pagar, em leitor separado.
    { provide: CONTRACT_PARSER, useFactory: () => new DocumentParser({ stepMs: 20_000, heapMb: 320 }) },
  ],
  exports: [ClientCompaniesService, CompanyContractsService, CompanyRecordsService, ContractImportQueueService],
})
export class CompaniesModule {}
