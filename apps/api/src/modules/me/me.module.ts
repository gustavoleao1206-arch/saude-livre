import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MeController } from './me.controller.js';
import { MeService } from './me.service.js';
import { BrandModule } from '../brand/brand.module.js';

@Module({
  imports: [AuthModule, BrandModule],
  controllers: [MeController],
  providers: [MeService],
})
export class MeModule {}
