import { Module } from '@nestjs/common';
import { PatientsModule } from '../patients/patients.module.js';
import { CrmController } from './crm.controller.js';
import { CrmService } from './crm.service.js';

/** M11 — CRM comercial, modo A (ADR-0017): a lista de contatos da recepção e o registro dos contatos. */
@Module({
  imports: [PatientsModule],
  controllers: [CrmController],
  providers: [CrmService],
})
export class CrmModule {}
