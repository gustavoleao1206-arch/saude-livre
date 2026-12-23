import { Module } from '@nestjs/common';
import { PurchaseSuggestionsController } from './purchase-suggestions.controller.js';
import { PurchaseSuggestionsService } from './purchase-suggestions.service.js';

/** M14b (decisão M14-2): a sugestão de compra, sem IA. */
@Module({
  controllers: [PurchaseSuggestionsController],
  providers: [PurchaseSuggestionsService],
  // A central de avisos lê a sugestão para o aviso da semana (ADR-0025).
  exports: [PurchaseSuggestionsService],
})
export class PurchaseSuggestionsModule {}
