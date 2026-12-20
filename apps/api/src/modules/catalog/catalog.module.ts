import { Module } from '@nestjs/common';
import { CatalogFactsService } from './catalog-facts.service.js';
import { CatalogRecordsService } from './catalog-records.service.js';
import { CatalogWorkspaceController } from './catalog-workspace.controller.js';
import { CatalogWorkspaceService } from './catalog-workspace.service.js';
import { VaccineProductsController, VaccinesController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';
import { ConsumablesController } from './consumables.controller.js';
import { ConsumablesService } from './consumables.service.js';

/** M04 — catálogo da rede: vacinas, apresentações e insumos (ADR-0054 §11) e a ficha do catálogo (ADR-0060). */
@Module({
  controllers: [VaccinesController, VaccineProductsController, ConsumablesController, CatalogWorkspaceController],
  providers: [CatalogService, ConsumablesService, CatalogFactsService, CatalogWorkspaceService, CatalogRecordsService],
  exports: [CatalogService],
})
export class CatalogModule {}
