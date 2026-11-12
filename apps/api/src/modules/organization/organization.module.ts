import { Module } from '@nestjs/common';
import { LegalEntitiesController } from './legal-entities.controller.js';
import { LegalEntitiesService } from './legal-entities.service.js';
import { UnitsController } from './units.controller.js';
import { UnitsService } from './units.service.js';

/** Estrutura organizacional: CNPJs e unidades (M01 4.3). */
@Module({
  controllers: [LegalEntitiesController, UnitsController],
  providers: [LegalEntitiesService, UnitsService],
})
export class OrganizationModule {}
