import { Module } from '@nestjs/common';
import { VaccineProductsController, VaccinesController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';

/** M04 — catálogo de vacinas e apresentações da rede. */
@Module({
  controllers: [VaccinesController, VaccineProductsController],
  providers: [CatalogService],
  exports: [CatalogService],
})
export class CatalogModule {}
