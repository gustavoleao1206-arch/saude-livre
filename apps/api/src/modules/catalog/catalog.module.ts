import { Module } from '@nestjs/common';
import { VaccineProductsController, VaccinesController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';
import { ConsumablesController } from './consumables.controller.js';
import { ConsumablesService } from './consumables.service.js';

/** M04 — catálogo da rede: vacinas, apresentações e insumos (ADR-0054 §11). */
@Module({
  controllers: [VaccinesController, VaccineProductsController, ConsumablesController],
  providers: [CatalogService, ConsumablesService],
  exports: [CatalogService],
})
export class CatalogModule {}
