import { Module } from '@nestjs/common';
import { TenantExportsController } from './tenant-exports.controller.js';
import { TenantExportsService } from './tenant-exports.service.js';

/** M15a e M15c — exportação completa da rede (ADR-0027): pedido, entrega e confirmação; a geração é da plataforma. */
@Module({
  controllers: [TenantExportsController],
  providers: [TenantExportsService],
})
export class TenantExportsModule {}
