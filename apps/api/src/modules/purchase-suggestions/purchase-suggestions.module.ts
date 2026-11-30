import { Module } from '@nestjs/common';
import { PurchaseSuggestionsController } from './purchase-suggestions.controller.js';
import { PurchaseSuggestionsService } from './purchase-suggestions.service.js';

/** M14b (decisão M14-2): a sugestão de compra, sem IA. */
@Module({
  controllers: [PurchaseSuggestionsController],
  providers: [PurchaseSuggestionsService],
  // M14c (0.30.1): a central de avisos lê a sugestão para o aviso da semana.
  exports: [PurchaseSuggestionsService],
})
export class PurchaseSuggestionsModule {}
