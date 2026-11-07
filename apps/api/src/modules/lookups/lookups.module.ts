import { Module } from '@nestjs/common';
import { LookupsController } from './lookups.controller.js';
import { LookupsService } from './lookups.service.js';

/** Opções para selects das telas de administração (M01 4.4). */
@Module({
  controllers: [LookupsController],
  providers: [LookupsService],
})
export class LookupsModule {}
