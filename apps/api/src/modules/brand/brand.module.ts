import { Module } from '@nestjs/common';
import { BrandController, BrandSettingsController, PublicBrandController } from './brand.controller.js';
import { BrandService } from './brand.service.js';

/** M15d — marca por rede (ADR-0029): nome de exibição, logotipo e a marca do endereço no login. */
@Module({
  controllers: [BrandSettingsController, BrandController, PublicBrandController],
  providers: [BrandService],
  exports: [BrandService],
})
export class BrandModule {}
