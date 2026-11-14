import { Module } from '@nestjs/common';
import { CashController } from './cash.controller.js';
import { CashService } from './cash.service.js';

/** M05 — caixa da unidade (Etapa 4a, 2.4.7): sessão, sangria, suprimento, despesa, fechamento cego e conferência. */
@Module({
  controllers: [CashController],
  providers: [CashService],
  exports: [CashService],
})
export class CashModule {}
