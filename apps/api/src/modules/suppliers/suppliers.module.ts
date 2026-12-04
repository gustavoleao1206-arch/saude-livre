import { Module } from '@nestjs/common';
import { OrganizationModule } from '../organization/organization.module.js';
import { SupplierCnpjLookupService } from './supplier-cnpj-lookup.service.js';
import { SuppliersController } from './suppliers.controller.js';
import { SuppliersService } from './suppliers.service.js';

/** M03 — fornecedores da rede, com a busca pelo CNPJ na Receita (ADR-0037, o provedor do ADR-0022). */
@Module({
  imports: [OrganizationModule],
  controllers: [SuppliersController],
  providers: [SuppliersService, SupplierCnpjLookupService],
  exports: [SuppliersService],
})
export class SuppliersModule {}
