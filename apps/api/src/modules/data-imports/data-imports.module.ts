import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import type { Env } from '../../core/config/env.js';
import { PatientsModule } from '../patients/patients.module.js';
import { SuppliersModule } from '../suppliers/suppliers.module.js';
import { DATA_IMPORT_POLICY, dataImportPolicy } from './data-import-policy.js';
import { DataImportsController } from './data-imports.controller.js';
import { DataImportsService } from './data-imports.service.js';

/** Importação de planilhas pela tela (ADR-0033): pacientes do SuaERPWeb e fornecedores, em CSV ou XLSX. */
@Module({
  imports: [MaintenanceModule, PatientsModule, SuppliersModule],
  controllers: [DataImportsController],
  providers: [
    DataImportsService,
    { provide: DATA_IMPORT_POLICY, inject: [APP_ENV], useFactory: (env: Env) => dataImportPolicy(env) },
  ],
})
export class DataImportsModule {}
