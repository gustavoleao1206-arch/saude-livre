import { Module } from '@nestjs/common';
import { PermissionsController, RolesController } from './roles.controller.js';
import { RolesService } from './roles.service.js';

/** Papéis e catálogo de permissões (M01 4.3). */
@Module({
  controllers: [RolesController, PermissionsController],
  providers: [RolesService],
})
export class AccessAdminModule {}
