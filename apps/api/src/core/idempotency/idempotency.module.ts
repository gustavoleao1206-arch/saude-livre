import { Global, Module } from '@nestjs/common';
import { IdempotencyService } from './idempotency.service.js';

/** `Idempotency-Key` nos POSTs críticos (M01 3.4). */
@Global()
@Module({ providers: [IdempotencyService], exports: [IdempotencyService] })
export class IdempotencyModule {}
